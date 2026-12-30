import { beforeEach, describe, expect, it, vi } from 'vitest';
import { answerCheckIn, buildCheckInCsv, hostCheckIn } from './checkIn';
import { emitWithAck } from './socket';

vi.mock('./socket', () => ({ emitWithAck: vi.fn() }));

const emit = vi.mocked(emitWithAck);

beforeEach(() => emit.mockReset());

describe('check-in requests', () => {
  it('uses bounded host and participant actions', async () => {
    emit.mockResolvedValueOnce({ success: true, data: [{ round: 2 }] });
    await expect(hostCheckIn('close', 2)).resolves.toEqual([{ round: 2 }]);
    expect(emit).toHaveBeenCalledWith('check-in:close', { round: 2 }, 5000);

    emit.mockResolvedValueOnce({ success: true, data: { round: 2 } });
    await expect(answerCheckIn(2, 'help')).resolves.toEqual({ round: 2 });
    expect(emit).toHaveBeenCalledWith('check-in:answer', { round: 2, choice: 'help' }, 5000);
  });

  it('surfaces server and network failures without inventing statistics', async () => {
    emit.mockResolvedValueOnce({ success: false, error: { message: '本轮已结束' } });
    await expect(hostCheckIn('list')).rejects.toThrow('本轮已结束');
    emit.mockRejectedValueOnce(new TypeError('offline'));
    await expect(hostCheckIn('open')).rejects.toThrow('无法连接到房间');
  });

  it('rejects invalid counters and an empty round number in CSV exports', () => {
    const row = { round: 1, open: true, ready: 1, moreTime: 1, help: 1 };
    expect(() => buildCheckInCsv([{ ...row, round: 0 }])).toThrow('统计数据无效');
    expect(() => buildCheckInCsv([{ ...row, ready: 1.5 }])).toThrow('统计数据无效');
    expect(buildCheckInCsv([])).toContain('轮次,状态,答复数');
  });
});
