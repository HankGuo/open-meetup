import { it, expect } from 'vitest';
import { compareResponses, peerCsv } from './peer';
import type { PeerView } from './types';

const question: PeerView = {
  id: 1,
  stage: 'reveal',
  prompt: 'private',
  options: ['=private', 'private'],
  comparison: { first: [1, 2], second: [3, 1] },
};
it('compares proportions using independent denominators, not vote counts', () => {
  const data = compareResponses(question)!;
  expect([data.n1, data.n2]).toEqual([3, 4]);
  expect(data.rows.map((r) => r.change)).toEqual([41.7, -41.7]);
});
it('does not disclose text or suppressed/invalid results in exported data', () => {
  const csv = peerCsv([
    question,
    { ...question, id: 2, comparison: null },
    { ...question, id: 3, stage: 'discuss' },
  ]);
  expect(csv.split('\r\n').slice(1)).toEqual(['1,A,1,3,3,4,41.7', '1,B,2,3,1,4,-41.7', '']);
  expect(csv).not.toContain('private');
  for (const first of [
    [1, 1],
    [2, -1],
    [1, 2, 3],
    [Infinity, 1],
  ])
    expect(compareResponses({ ...question, comparison: { first, second: [1, 2] } })).toBeNull();
});
