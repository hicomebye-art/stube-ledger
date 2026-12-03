// 자금 예측: 날짜별 잔액을 세 가지 경우로 계산하고, 위험한 날·미룰 수 있는 출금을 찾습니다.
//  - 예정대로: 확정·예상 입금이 모두 예정일에 들어옴
//  - 입금 늦어지면: 모든 입금이 N일 늦게 들어옴
//  - 입금 없으면: 오늘부터 입금이 하나도 없음
// 지출예상내역서(엑셀)를 장부의 예정 항목으로 넣을 때 중복을 찾는 일도 여기서 합니다.
import { store, live, put, patch, remove, setSettings } from './store.js';
import { occurrences, left } from './engine.js';
import { todayStr, addDays, dayDiff, normName, uid, nowTs, ymOf } from './util.js';

export const SCEN = [
  { id: 'plan', label: '예정대로' },
  { id: 'late', label: '입금 늦어지면' },
  { id: 'none', label: '입금 없으면' },
];
export const LATE_OPTS = [7, 14, 30];
export const BIG_OUT = 1000000; // "큰 출금일"로 보는 하루 출금 합계

// 출금: 미룰 수 없음(급여·세금·보험·자동이체·고정 지출) / 조정 가능(거래처 대금 등)
const FIXED_RE = /급여|주급|월급|상여|퇴직|보험|연금|세금|소득세|부가세|부가가치세|원천|지방세|임대료|월세|관리비|이자|대출|카드|주차비|기장료|통신|인터넷|SKT|LGU|KT\b/;
export function flexOf(o) {
  if (o.kind !== 'out') return '';
  const p = o.src === 'plan' ? store.state.plans[o.planId] : null;
  if (p && p.flex) return p.flex;
  if (o.src === 'pay' || o.src === 'vat' || o.src === 'rec' || o.recId) return 'fixed';
  if (['salary', 'tax', 'fixed'].includes(o.cat)) return 'fixed';
  if (o.pay && o.pay !== 'direct') return 'fixed';
  if (FIXED_RE.test(o.title || '')) return 'fixed';
  return 'flex';
}

function run(items, start, from, to, minBal, shift, noIn) {
  const map = new Map();
  let inSum = 0, outSum = 0;
  for (const x of items) {
    let d = x.d;
    if (x.o.kind === 'in') {
      if (noIn) continue;
      if (shift) { d = addDays(d, shift); if (d > to) continue; }
    }
    let r = map.get(d);
    if (!r) map.set(d, (r = { date: d, in: 0, out: 0, ins: [], outs: [] }));
    if (x.o.kind === 'in') { r.in += x.a; r.ins.push(x); inSum += x.a; } else { r.out += x.a; r.outs.push(x); outSum += x.a; }
  }
  const rows = [...map.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
  let bal = start, min = { bal, date: from }, firstBelow = start < minBal ? { date: from, bal: start, in: 0, out: 0, ins: [], outs: [] } : null;
  const pts = [{ date: from, bal }], after = new Map();
  for (const r of rows) {
    bal += r.in - r.out;
    r.bal = bal;
    for (const x of r.outs.concat(r.ins)) after.set(x.o.key, bal);
    pts.push({ date: r.date, bal });
    if (bal < min.bal) min = { bal, date: r.date };
    if (!firstBelow && bal < minBal) firstBelow = r;
  }
  return { from, to, start, pts, rows, min, end: bal, inSum, outSum, firstBelow, after };
}

const balAt = (sc, d) => { let b = sc.start; for (const r of sc.rows) { if (r.date > d) break; b = r.bal; } return b; };

export function forecast(S, M, days, lateDays) {
  const from = todayStr(), to = addDays(from, days);
  const minBal = S.settings.minBalance || 0;
  lateDays = lateDays || S.settings.lateDays || 14;
  const evs = occurrences(S, M, from, to).filter(o => !o.done && !o.noDate && (S.settings.includePersonal || !o.personal));
  const items = evs.map(o => ({ o, d: o.date < from ? from : o.date, a: left(o) })).filter(x => x.a > 0);
  const sc = {
    plan: run(items, M.totalEst, from, to, minBal, 0, false),
    late: run(items, M.totalEst, from, to, minBal, lateDays, false),
    none: run(items, M.totalEst, from, to, minBal, 0, true),
  };
  const level = sc.plan.firstBelow ? 'bad' : sc.late.firstBelow ? 'watch' : 'ok';
  const key = level === 'bad' ? 'plan' : 'late';
  const danger = level === 'ok' ? null : checkpoint(sc, sc[key].firstBelow.date, minBal);
  // 큰 출금일: 입금이 없으면 최소 유지금액 아래로 내려가는 날 중 하루 출금이 큰 날
  const big = sc.plan.rows.filter(r => r.out >= BIG_OUT && balAt(sc.none, r.date) < minBal).slice(0, 4).map(r => checkpoint(sc, r.date, minBal));
  const fix = level === 'ok' ? null : deferPlan(sc[key], minBal);
  return { from, to, days, minBal, lateDays, sc, level, key, danger, big, fix };
}

// 그날까지 들어와야 할 돈 = 최소 유지금액 - (입금이 하나도 없을 때 그날 잔액)
function checkpoint(sc, d, minBal) {
  const row = sc.plan.rows.find(r => r.date === d) || { in: 0, out: 0, ins: [], outs: [] };
  const need = Math.max(0, minBal - balAt(sc.none, d));
  let inBy = 0, confBy = 0;
  for (const r of sc.plan.rows) { if (r.date > d) break; for (const x of r.ins) { inBy += x.a; if (x.o.conf === 'confirmed') confBy += x.a; } }
  return { date: d, out: row.out, outs: row.outs.slice().sort((a, b) => b.a - a.a), need, inBy, confBy, bal: balAt(sc.plan, d) };
}

// 미룰 수 있는 출금을 가장 낮은 날 뒤로 미루면 부족이 없어지는지 (큰 금액부터)
function deferPlan(s, minBal) {
  const short = minBal - s.min.bal;
  if (!(short > 0)) return null;
  const cands = [];
  for (const r of s.rows) { if (r.date > s.min.date) break; for (const x of r.outs) if (flexOf(x.o) === 'flex') cands.push(x); }
  cands.sort((a, b) => b.a - a.a);
  const pick = []; let sum = 0;
  for (const x of cands) { if (sum >= short) break; pick.push(x); sum += x.a; }
  if (!pick.length) return { short, pick, sum, enough: false, after: '' };
  const enough = sum >= short;
  // 미룬 돈을 보내도 최소 유지금액이 지켜지는 첫날 (가장 낮은 날 이후, 그 뒤로 계속 지켜져야 함)
  let after = '';
  const later = s.rows.filter(r => r.date > s.min.date);
  for (let k = 0; k < later.length; k++) {
    if (later.slice(k).every(r => r.bal - sum >= minBal)) { after = later[k].date; break; }
  }
  return { short, pick, sum, enough, after };
}

// ───────── 지출예상내역서 → 예정 항목 ─────────
const keyOf = x => `${x.kind}|${x.po ? 'po' + x.po : normName(x.title) + '|' + x.date}`;

// 각 줄의 상태: new 새로 넣음 / update 이전 엑셀에서 넣은 것 고침 / same 이미 같음 / dup 장부에 이미 있음 / paid 이미 받음·보냄
// 이전 엑셀에서 넣었는데 새 엑셀에 없는 것: gone (지울지 고름)
export function planExpense(S, M, res) {
  const today = todayStr();
  const sheetPlans = live('plans').filter(p => p.sheetKey);
  const byKey = new Map(sheetPlans.map(p => [p.sheetKey, p]));
  const minD = res.rows.reduce((m, x) => (x.date < m ? x.date : m), today);
  const maxD = res.rows.reduce((m, x) => (x.date > m ? x.date : m), today);
  const occ = occurrences(S, M, addDays(minD, -30), addDays(maxD, 30)).filter(o => !(o.src === 'plan' && S.plans[o.planId]?.sheetKey));
  const emps = live('employees').filter(e => e.name);
  const runs = live('payruns').filter(r => r.status === 'confirmed');
  const used = new Set(), seen = new Map();
  const list = res.rows.map((x, i) => {
    // 같은 날 같은 이름 줄이 여러 개면 (LGU+ 2회선 등) 순서 번호를 붙여 따로 봄
    const k0 = keyOf(x), nth = (seen.get(k0) || 0) + 1;
    seen.set(k0, nth);
    const k = nth > 1 ? `${k0}#${nth}` : k0;
    const it = { i, x, key: k, st: 'new', why: '', planId: '' };
    const old = byKey.get(k);
    if (old) {
      it.planId = old.id;
      if (old.done) { it.st = 'same'; it.why = '완료 처리된 항목'; return it; }
      const ch = [];
      if (old.date !== x.date) ch.push(`날짜 ${old.date.slice(5)}→${x.date.slice(5)}`);
      if (old.amount !== x.amount) ch.push(`금액 ${old.amount.toLocaleString('ko-KR')}→${x.amount.toLocaleString('ko-KR')}`);
      if (old.title !== x.title) ch.push('내용');
      if (ch.length) { it.st = 'update'; it.why = ch.join(', '); } else { it.st = 'same'; it.why = '이전 엑셀과 같음'; }
      return it;
    }
    // 세금계산서 비고에 같은 PO가 있고 이미 다 받은/보낸 경우
    if (x.po) {
      const inv = M.inv.list.find(v => String(v.note || '').includes(x.po) || String(v.memo || '').includes(x.po));
      if (inv && M.inv.st[inv.id]?.state === 'paid') { it.st = 'paid'; it.why = `계산서 ${inv.name} 이미 ${x.kind === 'in' ? '입금' : '지급'} 완료`; return it; }
    }
    // 부가세는 앱이 홈택스 계산서로 따로 계산
    if (x.kind === 'out' && /부가세|부가가치세/.test(x.title) && occ.some(o => o.src === 'vat' && Math.abs(dayDiff(x.date, o.date)) <= 60)) {
      it.st = 'dup'; it.why = '부가세는 앱이 계산서 기준으로 따로 계산합니다'; return it;
    }
    // 확정한 급여 (직원 이름 + 같은 달)
    if (x.cat === 'salary') {
      const e = emps.find(e => x.title.includes(e.name));
      if (e && runs.some(r => r.empId === e.id && r.payDate && (x.title.includes('주급') ? Math.abs(dayDiff(r.payDate, x.date)) <= 3 : ymOf(r.payDate) === ymOf(x.date)))) {
        it.st = 'dup'; it.why = '급여 화면에서 확정한 급여가 있습니다'; return it;
      }
    }
    // 같은 종류·같은 금액(±1원)·가까운 날짜(±15일) 또는 같은 PO
    // 완료된 것은 ±3일만 같은 건으로 봄 (매주·매달 같은 금액이 반복되는 주급·보험료를 지난 회차와 묶지 않게)
    const gap = o => Math.abs(dayDiff(x.date, o.date || x.date));
    const hit = occ.filter(o => !used.has(o.key) && o.kind === x.kind && (
      (x.po && `${o.title} ${o.memo || ''}`.includes(x.po)) ||
      (Math.abs(o.amount - x.amount) <= 1 && gap(o) <= (o.done ? 3 : 15))))
      .sort((a, b) => gap(a) - gap(b))[0];
    if (hit) { used.add(hit.key); it.st = hit.done ? 'paid' : 'dup'; it.why = `장부에 있음: ${hit.date ? hit.date.slice(5).replace('-', '/') + ' ' : ''}${hit.title} ${hit.amount.toLocaleString('ko-KR')}원${hit.done ? ' (완료)' : ''}`; return it; }
    return it;
  });
  const keys = new Set(list.map(it => it.key));
  const gone = sheetPlans.filter(p => !p.done && !keys.has(p.sheetKey)).sort((a, b) => (a.date < b.date ? -1 : 1));
  return { list, gone };
}

export const DEFAULT_ON = { new: true, update: true, same: false, dup: false, paid: false };

export function commitExpense(res, plan, sel, goneSel) {
  const src = { file: res.file, sheet: res.sheet, made: res.made };
  let added = 0, updated = 0, removed = 0;
  for (const it of plan.list) {
    if (!sel.has(it.i)) continue;
    const x = it.x;
    const f = { date: x.date, kind: x.kind, amount: x.amount, title: x.title, memo: x.memo || '', sheetKey: it.key, sheet: src };
    if (x.kind === 'in') f.conf = x.conf; else { f.pay = x.pay || 'direct'; f.cat = x.cat || ''; }
    if (it.planId && store.state.plans[it.planId] && !store.state.plans[it.planId].deleted) { patch('plans', it.planId, f); updated++; }
    else { put('plans', { id: uid('pl'), ...f, done: false, createdAt: nowTs() }); added++; }
  }
  for (const p of plan.gone) if (goneSel.has(p.id)) { remove('plans', p.id); removed++; }
  setSettings({ expenseSheet: { ...src, at: nowTs(), startBal: res.startBal, added, updated, removed } });
  return { added, updated, removed };
}
