import type { PeerView } from './types';

export interface PeerStats {
  next: number;
  current: { id: number; first: number; second: number } | null;
  history: PeerView[];
}

export function compareResponses(view: PeerView) {
  const result = view.comparison;
  if (view.stage !== 'reveal' || !result) return null;
  const { first, second } = result;
  if (
    [first, second].some(
      (a) => a.length !== view.options.length || a.some((n) => !Number.isSafeInteger(n) || n < 0),
    )
  )
    return null;
  const n1 = first.reduce((sum, n) => sum + n, 0);
  const n2 = second.reduce((sum, n) => sum + n, 0);
  if (!Number.isSafeInteger(n1) || !Number.isSafeInteger(n2) || n1 < 3 || n2 < 3) return null;
  return {
    n1,
    n2,
    rows: view.options.map((label, i) => {
      const a = (100 * first[i]) / n1,
        b = (100 * second[i]) / n2;
      return {
        label,
        key: 'ABCD'[i],
        before: first[i],
        after: second[i],
        a,
        b,
        change: Number((b - a).toFixed(1)),
      };
    }),
  };
}

export function peerCsv(history: PeerView[]) {
  const rows = ['题次,选项,初投票数,初投总数,复投票数,复投总数,占比变化（百分点）'];
  for (const view of history) {
    const summary = compareResponses(view);
    if (!summary || !Number.isSafeInteger(view.id) || view.id < 1) continue;
    for (const row of summary.rows)
      rows.push([view.id, row.key, row.before, summary.n1, row.after, summary.n2, row.change].join(','));
  }
  return '\uFEFF' + rows.join('\r\n') + '\r\n';
}
