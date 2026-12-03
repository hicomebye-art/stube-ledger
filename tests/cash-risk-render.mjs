import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
globalThis.location = { search: '?test=cashrisk', hash: '#home', hostname: 'localhost' };
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: '', onLine: true }, configurable: true });
const root = { innerHTML: '' };
globalThis.document = { getElementById: id => id === 'app' ? root : null, activeElement: null, addEventListener() {} };
const { store, emptyState } = await import('../js/store.js');
const { render } = await import('../js/views.js');
const { todayStr, addDays, fmtMD } = await import('../js/util.js');
const d = todayStr(), due = addDays(d, 3);
store.state = emptyState();
render();
assert.match(root.innerHTML, /자료 미완성: 통장 잔액 자료/);
store.state.txns.t = { id:'t', acct:'suhyup', ts:d+' 10:00:00', date:d, in:0, out:0, bal:800000, desc:'기준 잔액' };
store.state.plans = {
  a:{ id:'a', kind:'out', title:'급여·거래처', cat:'salary', date:due, amount:1000000 },
  b:{ id:'b', kind:'in', title:'수금A', date:due, conf:'confirmed', amount:400000 },
  c:{ id:'c', kind:'in', title:'수금B', date:due, conf:'confirmed', amount:350000 }
};
store.rev++;
const original = JSON.stringify(store.state);
for (const route of ['#home','#m','#plan']) {
  location.hash = route;
  render();
  assert.match(root.innerHTML,/D-3 · 주의/);
  assert.ok(root.innerHTML.includes(fmtMD(due) + ' · 200,000원 부족 예상'));
  assert.match(root.innerHTML, /먼저 확인할 입금: 수금A 400,000원 · 수금B 350,000원/);
  if (route !== '#home') assert.match(root.innerHTML,/30일 날짜별 예상 잔액/);
  assert.equal(JSON.stringify(store.state), original);
}
assert.match(readFileSync(new URL('../sw.js', import.meta.url),'utf8'), /'js\/cash-risk\.js'/);
console.log('Desktop/mobile/planning render, safe empty state and read-only ledger verified.');
