/** A host advances a fixed question; no per-participant choices or paired trajectories. */
export interface PeerDraft {
  prompt: string;
  options: string[];
}
export type PeerStage = 'first' | 'discuss' | 'second' | 'reveal';
export interface PeerRound extends PeerDraft {
  id: number;
  stage: PeerStage;
  first: number[];
  second: number[];
  closed: boolean;
}
export interface PeerView extends PeerDraft {
  id: number;
  stage: PeerStage;
  comparison?: { first: number[]; second: number[] } | null;
}
export type PeerAction = 'start' | 'advance' | 'stop';

export const MAX_PEER_ROUNDS = 12;
const MIN_RESPONSES = 3;

function clean(value: unknown, max: number) {
  if (typeof value !== 'string' || value.length > max) return '';
  return value.trim().replace(/\s+/gu, ' ');
}
export function parseDraft(value: unknown): PeerDraft | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const prompt = clean(raw.prompt, 140);
  const opts = raw.options;
  if (!prompt || !Array.isArray(opts) || opts.length < 2 || opts.length > 4) return null;
  const options = Array.from(opts, (label) => clean(label, 60));
  if (options.includes('') || new Set(options).size !== options.length) return null;
  return { prompt, options };
}

export function currentPeer(rounds: PeerRound[]) {
  const last = rounds[rounds.length - 1];
  return last && !last.closed ? last : null;
}

export function totals(round: PeerRound) {
  const sum = (counts: number[]) => counts.reduce((n, count) => n + count, 0);
  return { id: round.id, first: sum(round.first), second: sum(round.second) };
}

export function peerView(round: PeerRound | null): PeerView | null {
  if (!round) return null;
  const { id, prompt, options, stage } = round;
  const view: PeerView = { id, prompt, options: [...options], stage };
  if (stage === 'reveal') {
    const counts = totals(round);
    view.comparison =
      counts.first >= MIN_RESPONSES && counts.second >= MIN_RESPONSES
        ? { first: [...round.first], second: [...round.second] }
        : null;
  }
  return view;
}

export function advancePeer(rounds: PeerRound[], action: PeerAction, payload: unknown) {
  const active = currentPeer(rounds);
  const data = payload as { id?: unknown; stage?: unknown; draft?: unknown } | undefined;
  if (action === 'start') {
    // An obsolete browser must never reopen a completed question on retry.
    if (active || data?.id !== rounds.length + 1) return '题次已更新，请重新打开面板。';
    if (rounds.length >= MAX_PEER_ROUNDS) return '本场已达到 12 题上限。';
    const draft = parseDraft(data.draft);
    if (!draft) return '请填写问题和 2 到 4 个不重复的选项。';
    const counts = draft.options.map(() => 0);
    rounds.push({
      ...draft,
      id: rounds.length + 1,
      first: counts,
      second: [...counts],
      stage: 'first',
      closed: false,
    });
  } else {
    if (!active || data?.id !== active.id || data?.stage !== active.stage)
      return '当前阶段已切换，请查看最新进度。';
    if (action === 'stop') active.closed = true;
    else if (active.stage === 'reveal') return '本题已经公布。';
    else active.stage = ({ first: 'discuss', discuss: 'second', second: 'reveal' } as const)[active.stage];
  }
  return null;
}
