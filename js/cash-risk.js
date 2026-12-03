import { addDays, dayDiff } from './util.js';

// A cash forecast is not a bank balance. In the downside case, dated confirmed
// receipts are available only after that day's payments and estimates aren't counted.
export function cashRisk(from, opening, events, days = 30) {
  const dated = new Map();
  const uncollected = [];
  for (const event of events) {
    if (event.done || !event.date || event.noDate) continue;
    const amount = event.remain ?? event.amount;
    if (!Number.isSafeInteger(amount) || amount <= 0) continue;
    if (event.kind === 'in') {
      uncollected.push({ ...event, amount });
      if (event.date < from) continue; // a past due receipt is not cash today
    }
    const date = event.date < from ? from : event.date;
    if (!dated.has(date)) dated.set(date, { out: 0, confirmed: 0, estimated: 0 });
    const bucket = dated.get(date);
    if (event.kind === 'out') bucket.out += amount;
    else if (event.kind === 'in') bucket[event.conf === 'confirmed' ? 'confirmed' : 'estimated'] += amount;
  }
  let scheduled = opening;
  let conservative = opening;
  const rows = [];
  for (let n = 0; n <= days; n++) {
    const date = addDays(from, n);
    const { out = 0, confirmed = 0, estimated = 0 } = dated.get(date) || {};
    const low = conservative - out;
    conservative = low + confirmed;
    scheduled += confirmed + estimated - out;
    rows.push({ date, n, out, confirmed, estimated, low, conservative, scheduled });
  }
  const date = rows.find(r => r.low < 0);
  const risk = date ? {
    ...date,
    short: -date.low,
    severity: date.scheduled < 0 ? 'risk' : 'watch',
    check: uncollected.filter(e => e.date <= date.date).sort((a, b) =>
      (a.date === date.date ? -1 : 0) - (b.date === date.date ? -1 : 0) ||
      Number(b.date >= from) - Number(a.date >= from) || b.date.localeCompare(a.date) ||
      b.amount - a.amount
    ).slice(0, 2),
  } : null;
  return { rows, risk, safe: Math.max(0, Math.min(opening, ...rows.map(r => r.low))) };
}
