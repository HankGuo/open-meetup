import { describe, it, expect } from 'vitest';
import { buildOutcomesCsv } from './outcomes';

describe('outcome CSV', () => {
  const empty = { joinedSessions: 0, submittingSessions: 0, urlSubmissions: 0, imageSubmissions: 0 };
  it('leaves the rate blank before anybody joins', () => {
    expect(buildOutcomesCsv(empty).split('\r\n')[1]).toBe('0,0,,0,0');
  });
  it('counts submitters once and omits free text fields', () => {
    const sample = {
      joinedSessions: 3,
      submittingSessions: 1,
      urlSubmissions: 2,
      imageSubmissions: 1,
      title: 'Private room',
    };
    const csv = buildOutcomesCsv(sample);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv.split('\r\n')[1]).toBe('3,1,33.3%,2,1');
    expect(csv).not.toContain('Private room');
  });
  it('rejects invalid counters rather than emitting text as a spreadsheet cell', () => {
    expect(() => buildOutcomesCsv({ ...empty, urlSubmissions: NaN })).toThrow();
    expect(() => buildOutcomesCsv({ ...empty, submittingSessions: 1 })).toThrow();
  });
});
