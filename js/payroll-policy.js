// 연도별 참고 기준. 실제 임금대장·고지액을 덮어쓰지 않는다.
export const CUTOVER = '2027-01-01';
export const minimumWage = ym => ym >= '2027-01' ? { hourly: 10700, monthly40: 2236300 } : { hourly: 10320, monthly40: 2156880 };
export const policy2027 = Object.freeze({ pensionTotal: 10, healthTotal: 7.19, careOfHealth: 13.90, unemploymentTotalProposed: 2, serviceRateProposed: 2.2 });
export function serviceRate(mode, payDate) {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(payDate || '')) return null;
  if (mode === 'service') return payDate >= CUTOVER ? 2 : 3;
  if (mode === 'service-exception') return 3;
  // 이전 3.3% 선택값은 2027년부터 대상/예외 구분을 다시 확인해야 한다.
  if (mode === '3.3') return payDate < CUTOVER ? 3 : null;
  return null;
}
export const isServiceMode = mode => ['3.3', 'service', 'service-exception'].includes(mode);
export function serviceWithholding(gross, incomePercent) {
  if (!Number.isSafeInteger(gross) || gross < 0 || ![2, 3].includes(incomePercent)) return null;
  const tax = Math.floor((gross * incomePercent) / 1000) * 10;
  const local = Math.floor(tax / 100) * 10;
  return { tax, local, total: tax + local };
}
export function monthlyFilingDue(payYm) {
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(payYm) || payYm < '2027-01') return '';
  const [y,m] = payYm.split('-').map(Number);
  const d = new Date(Date.UTC(y, m+1, 0));
  return d.toISOString().slice(0,10);
}
