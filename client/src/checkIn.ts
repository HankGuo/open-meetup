import { emitWithAck } from './socket';
import type { CheckInChoice, CheckInRound } from './types';

type Result<T> = { success: true; data: T } | { success: false; error: { message: string } };

export async function request<T>(event: string, payload: object = {}) {
  const response = await emitWithAck<Result<T>>(event, payload, 5000).catch(() => null);
  if (!response) throw new Error('无法连接到房间，请检查连接后重试。');
  if (!response.success) throw new Error(response.error.message);
  return response.data;
}

export function hostCheckIn(action: 'list' | 'open' | 'close', round?: number) {
  return request<CheckInRound[]>('check-in:' + action, { round });
}

export function answerCheckIn(round: number, choice: CheckInChoice) {
  return request<{ round: number }>('check-in:answer', { round, choice });
}

export function buildCheckInCsv(rounds: CheckInRound[]) {
  const records = rounds.map(({ round, open, ready, moreTime, help }) => {
    const fields = [round, ready, moreTime, help];
    if (!fields.every((value) => Number.isSafeInteger(value) && value >= 0) || round === 0) {
      throw new Error('统计数据无效，未导出。');
    }
    return [round, open ? '进行中' : '已结束', ready + moreTime + help, ready, moreTime, help].join(',');
  });
  return '\uFEFF轮次,状态,答复数,可以继续,还需要时间,需要帮助\r\n' + records.join('\r\n') + '\r\n';
}
