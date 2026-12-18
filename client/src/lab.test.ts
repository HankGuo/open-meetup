import { expect, it } from 'vitest';
import { coverageSummary, labCsv, labDebriefHtml, ownReport } from './lab';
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

it('builds an offline facilitator report without serializing free text or any per-station row', () => {
  const html = labDebriefHtml({
    ...view,
    brief: '<img src="https://bad.invalid/secret">',
    own: { number: 7, station: 'PRIVATE STATION', goal: 'private goal', expected: 'private result' },
  });
  expect(html).toContain("default-src 'none'");
  expect(html).not.toMatch(/bad\.invalid|PRIVATE STATION|private goal|<script|<img/);
  expect(html).toContain('已分配但没有结果</th><td>1');
  expect(html).toContain('已登记改动，仍等复验</th><td>1');
  expect(html).toContain('原体验者复验已报告通过</th><td>0');
});
it('does not export another role, a running round or inconsistent counters', () => {
  expect(() => labDebriefHtml({ ...view, report: undefined })).toThrow();
  expect(() => labDebriefHtml({ ...view, stage: 'repair' })).toThrow();
  expect(() =>
    labDebriefHtml({ ...view, report: { ...view.report!, rows: [{ ...row, resolved: 1 }] } }),
  ).toThrow();
  const empty = labDebriefHtml({ ...view, report: { ...view.report!, rows: [] } });
  expect(empty).toContain('若计划数为零，不作通过判断');
});
