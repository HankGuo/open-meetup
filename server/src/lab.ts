import { randomInt } from 'node:crypto';
import type { Coverage, LabBadge, LabView, Mission, Receipt } from './labProtocol';

type Job = Receipt & { owner: string; tester: string };
export type Lab = LabBadge & {
  brief: string;
  target: number;
  missions: Map<string, Mission>;
  helpers: Set<string>;
  jobs: Job[];
  retired: Coverage[];
  nextJob: number;
  nextStation: number;
  replacements: number;
  final?: Coverage[];
};

const stale = '阶段或任务已更新，请按最新面板操作。';
const clean = (value: unknown, max: number) =>
  typeof value === 'string' && value.length <= max ? value.trim().replace(/\s+/gu, ' ') : '';

export function openLab(previous: Lab | undefined, data: Record<string, unknown>): Lab | null {
  const brief = clean(data.brief, 140);
  if (
    !brief ||
    (previous && previous.stage !== 'closed') ||
    data.round !== (previous?.round ?? 0) + 1 ||
    (previous && data.replace !== true) ||
    (data.target !== 1 && data.target !== 2 && data.target !== 3)
  )
    return null;
  return {
    brief,
    round: data.round as number,
    stage: 'collect',
    target: data.target,
    missions: new Map(),
    jobs: [],
    helpers: new Set(),
    nextJob: 1,
    nextStation: 1,
    replacements: 0,
    retired: [],
  };
}

export function badge(lab?: Lab): LabBadge | null {
  return lab ? { round: lab.round, stage: lab.stage } : null;
}

export function labActive(lab?: Lab) {
  return !!lab && lab.stage !== 'closed';
}

function row(number: number): Coverage {
  return {
    number,
    withdrawn: false,
    assigned: 0,
    received: 0,
    blocked: 0,
    changed: 0,
    repeated: 0,
    resolved: 0,
    stranded: 0,
  };
}

/** Count the initial test separately from the outcome of the same tester's repeat. */
export function coverage(lab: Lab, online: Set<string>): Coverage[] {
  if (lab.final) return lab.final;
  const rows = new Map<string, Coverage>();
  for (const [id, m] of lab.missions) rows.set(id, row(m.number));
  for (const job of lab.jobs) {
    const r = rows.get(job.owner)!;
    r.assigned++;
    if (!job.trial) {
      if (!online.has(job.tester)) r.stranded++;
      continue;
    }
    r.received++;
    if (job.trial.verdict === 'stuck') r.blocked++;
    if (job.change) r.changed++;
    if (job.retest) r.repeated++;
    if (job.retest?.verdict === 'done') r.resolved++;
  }
  return [...rows.values(), ...lab.retired].sort((a, b) => a.number - b.number);
}

function receipt({ id, trial, change, retest, tester }: Job): Receipt {
  return { id, trial, change, retest, testerLeft: !tester };
}
export function project(lab: Lab, actor: string, host: boolean, online: Set<string>): LabView {
  const view: LabView = { ...badge(lab)!, brief: lab.brief, target: lab.target };
  if (host) {
    view.report = {
      rows: coverage(lab, online),
      online: [...lab.missions.keys()].filter((id) => online.has(id)).length,
      helpers: [...lab.helpers].filter((id) => online.has(id)).length,
      replacements: lab.replacements,
    };
    return view;
  }
  view.own = lab.missions.get(actor);
  view.helper = lab.helpers.has(actor);
  view.work = [];
  view.inbox = [];
  for (const job of lab.jobs) {
    if (job.tester === actor) view.work.push({ ...receipt(job), mission: lab.missions.get(job.owner)! });
    if (job.owner === actor && job.trial && (lab.stage === 'repair' || lab.stage === 'closed'))
      view.inbox.push(receipt(job));
  }
  return view;
}

/** Every participant receives exactly k tasks; no repeated pair or self-review. */
function dispatch(lab: Lab, online: Set<string>): string | null {
  const ids = [...lab.missions.keys()];
  if (ids.length <= lab.target) return '每份作品需要不同的体验者，报名数必须大于目标人数。';
  if (ids.some((id) => !online.has(id))) return '有报名者离线，请等候其重连或退出后发放。';
  for (let i = ids.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  ids.forEach((owner, i) => {
    for (let offset = 1; offset <= lab.target; offset++)
      lab.jobs.push({ id: lab.nextJob++, owner, tester: ids[(i + offset) % ids.length] });
  });
  lab.stage = 'trial';
  return null;
}

/** Only reallocate offline, unanswered work; don't erase someone else's draft.
 * Keep the old assignment if no eligible substitute is online. Best effort:
 * prioritize least-covered projects; never promise maximum matching. */
function rescue(lab: Lab, online: Set<string>) {
  const load = new Map<string, number>();
  const paired = new Map<string, Set<string>>();
  const counts = new Map<string, number>();
  for (const id of [...lab.helpers, ...lab.missions.keys()]) if (online.has(id)) load.set(id, 0);
  for (const id of lab.missions.keys()) paired.set(id, new Set([id]));
  for (const j of lab.jobs) {
    paired.get(j.owner)!.add(j.tester);
    if (load.has(j.tester)) load.set(j.tester, load.get(j.tester)! + 1);
    if (j.trial || online.has(j.tester)) counts.set(j.owner, (counts.get(j.owner) ?? 0) + 1);
  }
  const waiting = lab.jobs
    .filter((j) => !j.trial && !online.has(j.tester))
    .sort((a, b) => (counts.get(a.owner) ?? 0) - (counts.get(b.owner) ?? 0));
  let changes = 0;
  for (const j of waiting) {
    let selected: string | undefined;
    let best = lab.target + 1;
    const used = paired.get(j.owner)!;
    for (const [id, count] of load) {
      if (count < best && !used.has(id)) {
        selected = id;
        best = count;
      }
    }
    if (!selected) continue;
    used.add(selected);
    load.set(selected, best + 1);
    j.tester = selected;
    j.id = lab.nextJob++;
    changes++;
  }
  lab.replacements += changes;
  return changes;
}

export function hostAction(lab: Lab, action: string, online: Set<string>) {
  if (action === 'close' && labActive(lab)) {
    lab.final = coverage(lab, online);
    lab.stage = 'closed';
    return null;
  }
  if (lab.stage === 'collect' && action === 'dispatch') return dispatch(lab, online);
  if (lab.stage === 'trial') {
    if (action === 'rescue') return rescue(lab, online) ? null : '暂无可补位的体验者，请邀请旁听者加入。';
    if (action === 'reveal') {
      lab.stage = 'repair';
      return null;
    }
  }
  return stale;
}

export function participantAction(lab: Lab, actor: string, action: string, data: Record<string, unknown>) {
  if (action === 'enroll' && lab.stage === 'collect') {
    const station = clean(data.station, 50),
      goal = clean(data.goal, 140),
      expected = clean(data.expected, 140);
    if (!station || !goal || !expected) return '请完整填写展位、体验任务和预期结果。';
    if (
      [...lab.missions].some(([id, m]) => id !== actor && m.station.toLowerCase() === station.toLowerCase())
    )
      return '展位名称已存在，请换一个。';
    const number = lab.missions.get(actor)?.number ?? lab.nextStation++;
    lab.missions.set(actor, { number, station, goal, expected });
    return null;
  }
  if (action === 'withdraw' && lab.stage === 'collect') {
    lab.missions.delete(actor);
    return null;
  }
  if (action === 'help' && lab.stage === 'trial' && !lab.missions.has(actor)) {
    lab.helpers.add(actor);
    return null;
  }
  const job = lab.jobs.find((j) => j.id === data.job);
  if (!job) return stale;
  if (
    action === 'change' &&
    lab.stage === 'repair' &&
    !!job.tester &&
    job.owner === actor &&
    job.trial?.verdict === 'stuck' &&
    !job.change
  ) {
    const note = clean(data.change, 240);
    if (!note) return '请写明实际改动和复验方法。';
    job.change = note;
    return null;
  }
  if (job.tester !== actor) return stale;
  const observation = clean(data.observation, 240),
    verdict = data.verdict;
  if (!observation || (verdict !== 'done' && verdict !== 'stuck')) return '请记录观察到的结果和关键操作。';
  if (action === 'record' && lab.stage === 'trial' && !job.trial) {
    job.trial = { verdict, observation };
    return null;
  }
  if (action === 'repeat' && lab.stage === 'repair' && job.change && !job.retest) {
    job.retest = { verdict, observation };
    return null;
  }
  return stale;
}

/** A permanent departure removes private text. Preserve the denominator
 * after dispatch; keep a submitted verdict but don't reassign its retest. */
export function forgetLabMember(lab: Lab | undefined, actor: string) {
  if (!lab) return;
  lab.helpers.delete(actor);
  const own = lab.missions.get(actor);
  if (own) {
    if (lab.stage === 'trial' || lab.stage === 'repair') {
      const snapshot = coverage(lab, new Set()).find((r) => r.number === own.number)!;
      lab.retired.push({ ...snapshot, withdrawn: true, stranded: 0 });
    }
    lab.missions.delete(actor);
    lab.jobs = lab.jobs.filter((j) => j.owner !== actor);
  }
  for (const j of lab.jobs)
    if (j.tester === actor) {
      j.tester = '';
      if (j.trial) j.trial = { ...j.trial, observation: '体验者已离场，内容已移除。' };
      if (j.retest) j.retest = { ...j.retest, observation: '体验者已离场，内容已移除。' };
    }
}
