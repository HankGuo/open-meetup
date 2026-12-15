import { expect, it } from 'vitest';
import { buildCheckInCsv } from './checkIn';

it('exports deterministic round totals without session or participant details', () => {
  const row = { round: 1, open: false, ready: 3, moreTime: 2, help: 1, participant: 'Private' };
  const csv = buildCheckInCsv([row]);
  expect(csv.split('\r\n')[1]).toBe('1,已结束,6,3,2,1');
  expect(csv).not.toContain('Private');
  expect(() => buildCheckInCsv([{ ...row, help: -1 }])).toThrow();
});
