import { expect, it } from 'vitest';
import { coverageSummary, labCsv, ownReport } from './lab';
import type { LabView } from '../../server/src/labProtocol';
const row = {
  number: 7,
  withdrawn: false,
  assigned: 2,
  received: 1,
  blocked: 1,
  changed: 1,
  repeated: 0,
  resolved: 0,
  stranded: 0,
};
const view: LabView = {
  brief: 'private',
  round: 2,
  stage: 'closed',
  target: 2,
  report: { rows: [row], online: 2, helpers: 1, replacements: 0 },
};
it('keeps missing and unverified work visible; never serializes host free text in CSV', () => {
  const csv = labCsv(view);
  expect(csv).toContain('2,7,0,2,1,1,1,1,0,0,1');
  expect(csv).not.toContain('private');
  expect(coverageSummary([row], 2)).toMatchObject({ target: 2, received: 1, resolved: 0 });
  expect(() => labCsv({ ...view, target: 0 })).toThrow();
});
it('personal issue list only contains the owner’s feedback; a change is not a verified fix', () => {
  const own = { number: 7, station: 'A', goal: 'demo', expected: 'receipt' };
  const doc = ownReport({
    ...view,
    own,
    inbox: [{ id: 4, trial: { verdict: 'stuck', observation: 'button' }, change: 'new button' }],
    work: [{ id: 5, mission: { ...own, station: 'others' } }],
  });
  expect(doc).toContain('new button');
  expect(doc).toContain('未证实解决');
  expect(doc).not.toContain('others');
});
