// 화면: 자금 예측 (다음 위험일, 세 가지 경우 잔액, 날짜별 잔액, 미룰 수 있는 출금) + 지출예상내역서 불러오기
import { store, patch, setSettings, commit } from './store.js';
import { model } from './engine.js';
import { esc, won, todayStr, dayDiff, fmtMD } from './util.js';
import { parseExpenseBook } from './parsers.js';
import { SCEN, LATE_OPTS, forecast, flexOf, planExpense, commitExpense, DEFAULT_ON } from './forecast.js';
import { render, toast, chartSvg } from './views.js';

export const fv = { scen: 'plan' };
const S = () => store.state;
const WD = ['일', '월', '화', '수', '목', '금', '토'];
const mdw = d => { if (!d) return ''; const [y, m, dd] = d.split('-').map(Number); return `${fmtMD(d)}(${WD[new Date(Date.UTC(y, m - 1, dd)).getUTCDay()]})`; };
const man = n => { const v = Math.round(Math.abs(n) / 10000); return (n < 0 ? '-' : '') + (v >= 1 ? v.toLocaleString('ko-KR') + '만' : Math.abs(n).toLocaleString('ko-KR')); };
const tag = (t, cls = '') => `<span class="tag ${cls}">${esc(t)}</span>`;
const dotCls = (bal, minBal) => (bal < 0 ? 'neg' : bal < minBal ? 'low' : 'ok');
const names = (xs, n = 3) => xs.slice(0, n).map(x => `${esc(x.o.title)} ${man(x.a)}`).join(', ') + (xs.length > n ? ` 외 ${xs.length - n}건` : '');

export function fcOf(M, days) { return forecast(S(), M, days || 30, S().settings.lateDays || 14); }

// 맨 위 한 줄: 다음 위험일
function headline(f) {
  if (f.level === 'ok') {
    return `<div class="risk ok"><div class="rh"><b>✓ ${f.days >= 365 ? '1년' : f.days >= 90 ? '3개월' : '30일'} 안에 위험한 날 없음</b></div>
      <div>입금이 ${f.lateDays}일 늦어져도 잔액이 최소 유지금액(${won(f.minBal)}원) 아래로 내려가지 않습니다.</div></div>`;
  }
  const c = f.danger, s = f.sc[f.key];
  const when = f.level === 'bad' ? '입금이 예정대로 들어와도' : `입금이 ${f.lateDays}일 늦어지면`;
  return `<div class="risk ${f.level}">
    <div class="rh"><b>⚠ 다음 위험일 ${mdw(c.date)}</b><span>${c.date === f.from ? '오늘' : 'D-' + dayDiff(f.from, c.date)}</span></div>
    <div>${when} 이날 잔액이 <b>${won(s.firstBelow.bal)}원</b>${f.minBal ? ` (최소 유지 ${won(f.minBal)}원)` : ''}이 됩니다.</div>
    ${c.out ? `<div>이날 나갈 돈 ${won(c.out)}원 — ${names(c.outs)}</div>` : ''}
    ${c.need ? `<div>이날까지 들어와야 할 돈 <b>${won(c.need)}원</b> · 예정 입금 ${won(c.inBy)}원 (확정 ${won(c.confBy)}원)</div>` : ''}
  </div>`;
}

function bigDays(f, compact) {
  if (!f.big.length) return '';
  const st = c => (c.need <= c.confBy ? ['확정 입금으로 충분', 'green'] : c.need <= c.inBy ? ['예상 입금까지 와야 함', 'amber'] : ['예정 입금으로도 부족', 'red']);
  return `<div class="bigdays"><div class="muted s">큰 출금일 — 그날까지 들어와야 할 돈</div>${f.big.map(c => {
    const [t, cls] = st(c);
    return `<div class="kv"><span><span class="nowrap">${mdw(c.date)}</span> <span class="nowrap">출금 ${man(c.out)}</span>${compact ? '' : `<div class="muted s">${names(c.outs, 2)}</div>`}</span><b>${won(c.need)} ${tag(t, cls)}<div class="muted s">예정 입금 ${man(c.inBy)} (확정 ${man(c.confBy)})</div></b></div>`;
  }).join('')}</div>`;
}

function fixBox(f, compact) {
  const x = f.fix;
  if (!x) return '';
  const when = f.level === 'bad' ? '' : `(입금이 ${f.lateDays}일 늦어질 때) `;
  if (!x.pick.length) return `<div class="errline">${when}미룰 수 있는 출금이 없습니다. ${won(x.short)}원을 입금 앞당기기·자금 마련으로 채워야 합니다.</div>`;
  const list = x.pick.slice(0, 5).map(p => `${esc(p.o.title)} ${man(p.a)} (${fmtMD(p.d)})`).join(', ') + (x.pick.length > 5 ? ` 외 ${x.pick.length - 5}건` : '');
  if (!x.enough) return `<div class="errline">${when}미룰 수 있는 출금 ${x.pick.length}건(${won(x.sum)}원)을 모두 미뤄도 <b>${won(x.short - x.sum)}원</b>이 부족합니다. 입금을 앞당기거나 자금을 마련해야 합니다.${compact ? '' : `<div class="s">큰 것부터: ${list}</div>`}</div>`;
  return `<div class="fixline">${when}<b>${list}</b>을 ${x.after ? `<b>${mdw(x.after)} 이후</b>로` : '뒤로'} 미루면 부족(${won(x.short)}원)이 없어집니다.${x.after ? '' : ' 다만 보는 기간 안에 잔액이 다시 충분해지지 않습니다.'}
    <div class="muted s">급여·세금·보험·자동이체는 미룰 수 없는 돈으로 보고 뺐습니다. 자금 계획 표에서 항목마다 바꿀 수 있습니다.</div></div>`;
}

function scenBar(f) {
  return `<div class="scen">${SCEN.map(s => `<button class="sm ${fv.scen === s.id ? 'on' : ''}" data-act="fcScen" data-s="${s.id}">${s.label}${s.id === 'late' ? ` (+${f.lateDays}일)` : ''}</button>`).join('')}
    ${fv.scen === 'late' ? `<select class="sm" data-chg="fcLate" aria-label="늦어지는 날 수">${LATE_OPTS.map(d => `<option value="${d}" ${d === f.lateDays ? 'selected' : ''}>${d}일 늦게</option>`).join('')}</select>` : ''}</div>`;
}

function scenSummary(f, s) {
  const bad = s.min.bal < f.minBal || s.min.bal < 0;
  return `<div class="kv"><span>가장 낮은 날</span><b class="${bad ? 'red' : ''}">${won(s.min.bal)}원 <span class="muted s">${mdw(s.min.date)}</span></b></div>
    <div class="kv"><span>${f.days >= 365 ? '1년' : f.days >= 90 ? '3개월' : '30일'} 뒤 잔액</span><b>${won(s.end)}원</b></div>
    <div class="kv"><span>들어올 돈 · 나갈 돈</span><b><span class="in">+${man(s.inSum)}</span> <span class="out">-${man(s.outSum)}</span></b></div>`;
}

function dayRows(f, s, limit) {
  const rows = s.rows.slice(0, limit || s.rows.length);
  if (!rows.length) return '<div class="muted">이 기간에 들어오거나 나갈 돈이 없습니다.</div>';
  return rows.map(r => `<div class="drow"><span class="dot ${dotCls(r.bal, f.minBal)}"></span><span class="d">${mdw(r.date)}</span>
    <span class="t">${r.in ? `<span class="in">+${man(r.in)}</span> ` : ''}${r.out ? `<span class="out">-${man(r.out)}</span>` : ''}</span><b class="${r.bal < 0 ? 'red' : ''}">${won(r.bal)}</b></div>`).join('');
}

const LEGEND = '<div class="legend muted s"><span class="dot ok"></span>여유 <span class="dot low"></span>최소 유지금액 아래 <span class="dot neg"></span>마이너스</div>';

// 핸드폰 첫 화면
export function riskMobile(M) {
  const f = fcOf(M, 30);
  const s = f.sc[fv.scen] || f.sc.plan;
  return `<section class="mcard fc"><h2>자금 예측 (30일)</h2>${headline(f)}${bigDays(f, true)}${fixBox(f, true)}
    ${scenBar(f)}${chartSvg(s, f.minBal)}${scenSummary(f, s)}
    <details><summary class="muted">날짜별 잔액 (${SCEN.find(x => x.id === fv.scen).label})</summary>${LEGEND}${dayRows(f, s, 14)}</details>
    <a class="more" href="#plan">자금 계획 전체</a></section>`;
}

// PC 홈 카드
export function riskHome(M) {
  const f = fcOf(M, 30);
  return `<section class="card"><div class="row-h"><h2>자금 예측 (30일)</h2><a href="#plan" class="more">자세히</a></div>
    ${headline(f)}${chartSvg(f.sc.plan, f.minBal)}${bigDays(f, true)}</section>`;
}

// 자금 계획 화면 윗부분. 표의 "예상 잔액"에 쓸 값(after)도 돌려줌
export function riskPlan(M, days) {
  const f = fcOf(M, days);
  const s = f.sc[fv.scen] || f.sc.plan;
  const ex = S().settings.expenseSheet;
  const html = `<section class="card fc">
    ${headline(f)}
    <div class="two">
      <div>${bigDays(f, false)}${fixBox(f)}</div>
      <div>${scenBar(f)}${scenSummary(f, s)}</div>
    </div>
    ${chartSvg(s, f.minBal)}
    <details><summary>날짜별 잔액 — ${SCEN.find(x => x.id === fv.scen).label} (${s.rows.length}일)</summary>${LEGEND}<div class="drows">${dayRows(f, s)}</div></details>
    <div class="hint">예정 항목·고정 지출·확정 급여·부가세 예상액으로 계산합니다. <b>${fv.scen === 'plan' ? '확정·예상 입금을 모두 예정일에 넣었습니다' : fv.scen === 'late' ? `모든 입금을 ${f.lateDays}일 늦게 넣었습니다` : '입금은 하나도 넣지 않았습니다'}</b>.
    ${ex ? ` 지출예상내역서: ${esc(ex.sheet)} 시트 (${esc(String(ex.at).slice(5, 16))} 불러옴).` : ' <a href="#import">자료 넣기</a>에 지출예상내역서 엑셀을 넣으면 예정 항목으로 들어갑니다.'}</div>
  </section>`;
  return { html, f, after: s.after };
}

export function flexTag(o) {
  if (o.kind !== 'out' || o.done) return '';
  return flexOf(o) === 'flex' ? tag('조정 가능', 'blue') : '';
}
export function flexBtn(o) {
  if (o.kind !== 'out' || o.done || o.src !== 'plan' || o.recId) return '';
  const fl = flexOf(o) === 'flex';
  return `<button class="sm ghost" data-act="planFlex" data-id="${esc(o.planId)}" data-v="${fl ? 'fixed' : 'flex'}">${fl ? '미룰 수 없음으로' : '미룰 수 있음으로'}</button>`;
}

// ───────── 지출예상내역서 불러오기 카드 ─────────
const ST = { new: ['새로 넣음', 'green'], update: ['고침', 'blue'], same: ['이미 같음', 'gray'], dup: ['장부에 있음', 'gray'], paid: ['이미 완료', 'gray'] };

export function expenseCard(M, p, i) {
  const r = p.res;
  const plan = planExpense(S(), M, r);
  // 지난번보다 이전 날짜 시트를 고르면 지우기는 기본으로 하지 않음 (실수로 최신 예정을 지우지 않게)
  const last = S().settings.expenseSheet;
  const older = !!(last && last.made && r.made && r.made < last.made);
  if (!p.sel) { p.sel = new Set(plan.list.filter(it => DEFAULT_ON[it.st]).map(it => it.i)); p.goneSel = older ? new Set() : new Set(plan.gone.map(g => g.id)); }
  const n = plan.list.filter(it => p.sel.has(it.i)).length;
  const sumOk = r.sumRow ? [r.sumRow.in === r.inSum || r.sumRow.in === r.inSum + (r.startBal || 0), r.sumRow.out === r.outSum] : null;
  const checks = [];
  if (older) checks.push(`<li class="bad">! 지난번에 넣은 시트(${esc(last.sheet)})보다 이전 날짜 시트입니다. 최신 예정을 지우지 않도록 "지우기"는 체크하지 않았습니다.</li>`);
  if (r.startBal != null) checks.push(`<li class="${Math.abs(r.startBal - M.totalEst) <= 1 ? 'ok' : 'bad'}">${Math.abs(r.startBal - M.totalEst) <= 1 ? '✓' : '!'} 엑셀 통장잔액 ${won(r.startBal)}원 · 앱 잔액 ${won(M.totalEst)}원${Math.abs(r.startBal - M.totalEst) > 1 ? ` (차이 ${won(r.startBal - M.totalEst)}원 — 예측은 앱 잔액으로 합니다)` : ''}</li>`);
  if (sumOk) checks.push(`<li class="${sumOk[0] ? 'ok' : 'bad'}">${sumOk[0] ? '✓' : '!'} 입금 합계 ${won(r.inSum)}원 ${sumOk[0] ? '— 엑셀 합계와 맞음' : `— 엑셀 합계 ${won(r.sumRow.in)}원과 다름`}</li>`,
    `<li class="${sumOk[1] ? 'ok' : 'bad'}">${sumOk[1] ? '✓' : '!'} 출금 합계 ${won(r.outSum)}원 ${sumOk[1] ? '— 엑셀 합계와 맞음' : `— 엑셀 합계 ${won(r.sumRow.out)}원과 다름 (합계 칸 범위에 빠진 줄이 있는지 확인)`}</li>`);
  if (r.paidN) checks.push(`<li class="ok">✓ "입금 완료" 칸 ${r.paidN}건 (${won(r.paidSum)}원)은 이미 보낸 돈이라 넣지 않습니다</li>`);
  const rowsHtml = plan.list.map(it => {
    const x = it.x, [t, cls] = ST[it.st];
    return `<tr class="${p.sel.has(it.i) ? '' : 'off'}"><td class="ck"><input type="checkbox" data-chg="exSel" data-i="${i}" data-k="${it.i}" ${p.sel.has(it.i) ? 'checked' : ''} aria-label="넣기"></td>
      <td class="nowrap">${mdw(x.date)}</td><td>${esc(x.title)}${x.kind === 'in' ? ' ' + tag(x.conf === 'confirmed' ? '확정' : '예상', x.conf === 'confirmed' ? 'green' : 'gray') : ''}${x.memo ? `<div class="muted s">${esc(x.memo)}</div>` : ''}</td>
      <td class="r">${x.kind === 'in' ? `<span class="in">${won(x.amount)}</span>` : ''}</td><td class="r">${x.kind === 'out' ? `<span class="out">${won(x.amount)}</span>` : ''}</td>
      <td>${tag(t, cls)}${it.why ? `<div class="muted s">${esc(it.why)}</div>` : ''}</td></tr>`;
  }).join('');
  return `<section class="card imp">
    <div class="row-h"><h3>${esc(p.file)}</h3><button class="sm ghost" data-act="impDrop" data-i="${i}">빼기</button></div>
    <div class="impgrid">
      <div><span class="muted">종류</span><b>지출예상내역서</b></div>
      <div><span class="muted">시트</span>${r.sheets.length > 1 ? `<select data-chg="exSheet" data-i="${i}">${r.sheets.map(s => `<option value="${esc(s.name)}" ${s.name.trim() === r.sheet ? 'selected' : ''}>${esc(s.name.trim())}</option>`).join('')}</select>` : `<b>${esc(r.sheet)}</b>`}</div>
      <div><span class="muted">입금 · 출금</span><b>${r.rows.filter(x => x.kind === 'in').length}건 · ${r.rows.filter(x => x.kind === 'out').length}건</b></div>
      <div><span class="muted">넣을 것</span><b>${n}건</b></div>
    </div>
    <ul class="checks">${checks.join('')}</ul>
    <div class="hint">비고 칸(계좌번호)은 읽지 않습니다. 장부에 이미 있는 항목(같은 금액·가까운 날짜, 같은 PO, 확정 급여, 부가세)은 기본으로 빼 두었습니다. 체크를 바꿔서 고를 수 있습니다.</div>
    <div class="scroll"><table class="tbl"><thead><tr><th class="ck">넣기</th><th>날짜</th><th>내용</th><th class="r">입금</th><th class="r">출금</th><th>상태</th></tr></thead><tbody>${rowsHtml}</tbody></table></div>
    ${r.issues.length ? `<h4>넣지 않은 줄 (엑셀에서 확인)</h4><ul class="checks">${r.issues.map(x => `<li class="bad">! ${x.date ? mdw(x.date) + ' ' : ''}${esc(x.title)} — ${esc(x.why)} <span class="muted s">(${x.row}행)</span></li>`).join('')}</ul>` : ''}
    ${plan.gone.length ? `<h4>이전 엑셀에서 넣었는데 이번 엑셀에 없는 항목</h4><ul class="checks">${plan.gone.map(g => `<li><label class="chk"><input type="checkbox" data-chg="exGone" data-i="${i}" data-id="${esc(g.id)}" ${p.goneSel.has(g.id) ? 'checked' : ''}> 지우기</label> ${mdw(g.date)} ${esc(g.title)} ${won(g.amount)}원</li>`).join('')}</ul>` : ''}
    <div class="btns"><button class="primary" data-act="exDo" data-i="${i}">장부에 넣기 (${n}건${plan.gone.filter(g => p.goneSel.has(g.id)).length ? ` · 지우기 ${plan.gone.filter(g => p.goneSel.has(g.id)).length}건` : ''})</button></div>
  </section>`;
}

export function extendFcUI({ ACT, CHG }, ui) {
  ACT.fcScen = el => { fv.scen = el.dataset.s; render(); };
  ACT.planFlex = el => { patch('plans', el.dataset.id, { flex: el.dataset.v }); commit('plan'); };
  ACT.exDo = el => {
    const p = ui.imports[+el.dataset.i];
    if (!p || !p.res) return;
    const M = model();
    const plan = planExpense(S(), M, p.res);
    const r = commitExpense(p.res, plan, p.sel, p.goneSel);
    ui.imports.splice(+el.dataset.i, 1);
    commit('plan');
    toast(`지출예상내역서: 새로 ${r.added}건${r.updated ? `, 고침 ${r.updated}건` : ''}${r.removed ? `, 지움 ${r.removed}건` : ''}`);
    location.hash = '#plan';
  };
  CHG.fcLate = el => { setSettings({ lateDays: +el.value }); commit('settings'); };
  CHG.exSel = el => { const p = ui.imports[+el.dataset.i]; const k = +el.dataset.k; if (el.checked) p.sel.add(k); else p.sel.delete(k); render(); };
  CHG.exGone = el => { const p = ui.imports[+el.dataset.i]; if (el.checked) p.goneSel.add(el.dataset.id); else p.goneSel.delete(el.dataset.id); render(); };
  CHG.exSheet = el => {
    const p = ui.imports[+el.dataset.i];
    const res = parseExpenseBook(p.res.wb, p.file, el.value);
    if (res) { p.res = res; p.sel = null; p.goneSel = null; }
    render();
  };
}
