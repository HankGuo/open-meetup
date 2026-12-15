import type { WorkshopOutcomes } from '../types';

// Fixed headers and numeric cells only. Do not add titles, display names or URLs.
export function buildOutcomesCsv(data: WorkshopOutcomes) {
  const { joinedSessions, submittingSessions, urlSubmissions, imageSubmissions } = data;
  const counts = [joinedSessions, submittingSessions, urlSubmissions, imageSubmissions];
  if (
    !counts.every((value) => Number.isSafeInteger(value) && value >= 0) ||
    submittingSessions > joinedSessions
  ) {
    throw new Error('Invalid workshop counters');
  }
  const rate = joinedSessions ? ((submittingSessions / joinedSessions) * 100).toFixed(1) + '%' : '';
  return (
    '\uFEFF参与会话数,有提交的会话数,会话提交率,链接提交次数（含更新）,图片提交次数（含更新）\r\n' +
    [joinedSessions, submittingSessions, rate, urlSubmissions, imageSubmissions].join(',') +
    '\r\n'
  );
}

export function downloadOutcomes(data: WorkshopOutcomes) {
  downloadCsv(buildOutcomesCsv(data), 'outcomes');
}

export function downloadCsv(csv: string, kind: 'check-in' | 'outcomes' | 'peer' | 'lab') {
  const file = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = 'open-meetup-' + kind + '-' + Date.now() + '.csv';
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  }
}
