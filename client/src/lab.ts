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

/**
 * Portable facilitator handoff: only aggregate numeric counters are serialized.
 * The output contains no scripts, assets, links, labels from users or row identities.
 */
export function labDebriefHtml({ round, stage, report, target }: LabView) {
  if (stage !== 'closed' || !report) throw new Error('仅主持人可在本轮结束后导出交接报告。');
  if (!Number.isSafeInteger(round) || round < 1 || ![1, 2, 3].includes(target)) {
    throw new Error('轮次资料不完整，未导出。');
  }
  for (const row of report.rows) {
    const { assigned, received, blocked, changed, repeated, resolved } = row;
    if (
      ![assigned, received, blocked, changed, repeated, resolved].every(
        (v) => Number.isSafeInteger(v) && v >= 0,
      ) ||
      !(
        target >= assigned &&
        assigned >= received &&
        received >= blocked &&
        blocked >= changed &&
        changed >= repeated &&
        repeated >= resolved
      )
    ) {
      throw new Error('统计异常，未导出。');
    }
  }
  const totals = coverageSummary(report.rows, target);
  if (!Number.isSafeInteger(totals.target)) throw new Error('统计异常，未导出。');
  const assigned = report.rows.reduce((sum, row) => sum + row.assigned, 0);
  const missing = assigned - totals.received;
  const undispatched = totals.target - assigned;
  const notChanged = totals.blocked - totals.changed;
  const notRetested = totals.changed - totals.repeated;
  const retestFailed = totals.repeated - totals.resolved;
  return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>现场验收工坊 · 交接报告</title>
<style>
body{font:16px/1.65 system-ui,sans-serif;color:#152334;max-width:48rem;margin:3rem auto;padding:0 1.25rem}
h1,h2{line-height:1.2} h2{margin-top:2rem} .meta{color:#4b5868} table{border-collapse:collapse;width:100%}
th,td{text-align:left;vertical-align:top;padding:.55rem;border-bottom:1px solid #d3dae2}
td:last-child{text-align:right;font-variant-numeric:tabular-nums;font-weight:650}
@media print{body{margin:.5cm auto}h2{break-after:avoid}tr{break-inside:avoid}}
</style></head>
<body><main>
<h1>现场验收工坊 · 交接报告</h1>
<p class="meta">第 ${round} 轮 · 已结束 · ${report.rows.length} 份作品（其中退出 ${totals.withdrawn} 份）</p>
<h2>初测覆盖</h2>
<table aria-label="初测覆盖"><tbody>
<tr><th scope="row">计划初测</th><td>${totals.target}</td></tr>
<tr><th scope="row">已收到初测</th><td>${totals.received}</td></tr>
<tr><th scope="row">没有分配的初测</th><td>${undispatched}</td></tr>
<tr><th scope="row">已分配但没有结果</th><td>${missing}</td></tr>
</tbody></table>
<h2>卡点怎么了</h2>
<table aria-label="卡点复验"><tbody>
<tr><th scope="row">报告卡住的初测</th><td>${totals.blocked}</td></tr>
<tr><th scope="row">原体验者复验已报告通过</th><td>${totals.resolved}</td></tr>
<tr><th scope="row">尚未登记改动</th><td>${notChanged}</td></tr>
<tr><th scope="row">已登记改动，仍等复验</th><td>${notRetested}</td></tr>
<tr><th scope="row">复验过但仍卡住</th><td>${retestFailed}</td></tr>
</tbody></table>
<h2>下一场先做什么</h2>
<ul>
<li>${undispatched + missing > 0 ? '先补初测缺口；未收到结果不能按通过或失败计算。' : '本轮没有初测缺口；若计划数为零，不作通过判断。'}</li>
<li>${notChanged > 0 ? '请对应作者先登记可复验的改动；不要用口头说明代替。' : '没有尚待登记改动的已报告卡点。'}</li>
<li>${notRetested + retestFailed > 0 ? '为未通过或未做复验的卡点安排一次原体验者复验。' : '没有已改而尚待确认的已报告卡点。'}</li>
</ul>
<p class="meta">仅汇总现场参与者自报，不含姓名、票据、作品内容和评语，不是正式验收或质量证明。小场次的汇总也可能帮助熟悉现场的人反推情况，外发前请检查。可离线打开或用浏览器打印。</p>
</main></body></html>`;
}
