import type { Coverage, LabView } from '../../server/src/labProtocol';

export function coverageSummary(rows: Coverage[], target: number) {
  const totals = {
    target: rows.length * target,
    received: 0,
    blocked: 0,
    changed: 0,
    resolved: 0,
    repeated: 0,
    stranded: 0,
    withdrawn: 0,
  };
  for (const r of rows) {
    totals.received += r.received;
    totals.blocked += r.blocked;
    totals.changed += r.changed;
    totals.resolved += r.resolved;
    totals.repeated += r.repeated;
    totals.stranded += r.stranded;
    totals.withdrawn += Number(r.withdrawn);
  }
  return totals;
}

/** Numeric allowlist only: no station names, free text, links or user identifiers. */
export function labCsv({ round, report, target }: LabView) {
  if (!report) throw new Error('仅主持人可导出汇总。');
  const rows = report.rows.map((r) => {
    const values = [
      round,
      r.number,
      Number(r.withdrawn),
      target,
      r.received,
      target - r.received,
      r.blocked,
      r.changed,
      r.repeated,
      r.resolved,
      r.blocked - r.resolved,
    ];
    if (!values.every((n) => Number.isSafeInteger(n) && n >= 0)) throw new Error('统计异常，未导出。');
    return values.join(',');
  });
  return (
    '\uFEFF轮次,作品号,已退出,目标初测,收到初测,缺口,首测卡住,作者已改,完成复验,复验通过,未证实解决\r\n' +
    rows.join('\r\n') +
    '\r\n'
  );
}

export function ownReport(view: LabView) {
  if (!view.own || !view.inbox) throw new Error('未登记作品。');
  const v = { done: '完成', stuck: '卡住' };
  const rows = [
    '现场验收工坊 · 个人改进单（非独立质量证明）',
    '展位：' + view.own.station,
    '任务：' + view.own.goal,
    '预期：' + view.own.expected,
    '已收初测：' + view.inbox.length + ' / ' + view.target + '，缺失不算通过。',
  ];
  for (const job of view.inbox) {
    if (!job.trial) continue;
    rows.push('', '反馈 #' + job.id + ' · ' + v[job.trial.verdict], job.trial.observation);
    if (job.trial.verdict === 'stuck') {
      rows.push('改动：' + (job.change ?? '尚未记录'));
      rows.push(
        '原体验者复验：' +
          (job.retest ? v[job.retest.verdict] + ' · ' + job.retest.observation : '未证实解决'),
      );
    }
  }
  return rows.join('\n');
}
