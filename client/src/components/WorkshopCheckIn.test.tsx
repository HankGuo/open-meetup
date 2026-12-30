// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CheckInExportButton, HostCheckIn, ParticipantCheckIn } from './WorkshopCheckIn';
import { answerCheckIn, buildCheckInCsv, hostCheckIn } from '../checkIn';
import { downloadCsv } from '../utils/outcomes';

const meeting = vi.hoisted(() => ({
  answeredCheckInRound: null as number | null,
  openCheckInRound: null as number | null,
  isConnected: true,
  recordCheckInAnswer: vi.fn(),
}));

vi.mock('../context/MeetingContext', () => ({ useMeeting: () => meeting }));
vi.mock('../checkIn', () => ({
  answerCheckIn: vi.fn(),
  hostCheckIn: vi.fn(),
  buildCheckInCsv: vi.fn(),
}));
vi.mock('../utils/outcomes', () => ({ downloadCsv: vi.fn() }));

let root: Root | undefined;

async function render(element: React.ReactNode) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(element));
  await act(async () => Promise.resolve());
}

async function click(label: string) {
  const button = Array.from(document.querySelectorAll('button')).find((item) =>
    item.textContent?.includes(label),
  );
  if (!(button instanceof HTMLButtonElement)) throw new Error(`Missing button ${label}`);
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(HTMLDialogElement.prototype, { showModal: vi.fn(), close: vi.fn() });
  meeting.answeredCheckInRound = null;
  meeting.openCheckInRound = null;
  meeting.isConnected = true;
  meeting.recordCheckInAnswer.mockReset();
  vi.mocked(answerCheckIn).mockReset();
  vi.mocked(hostCheckIn).mockReset();
  vi.mocked(buildCheckInCsv).mockReset().mockReturnValue('csv');
  vi.mocked(downloadCsv).mockReset();
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

describe('ParticipantCheckIn', () => {
  it('records one private answer and exposes the acknowledged state', async () => {
    vi.mocked(answerCheckIn).mockResolvedValue({ round: 3 });
    await render(<ParticipantCheckIn round={3} />);
    await click('需要帮助');
    expect(answerCheckIn).toHaveBeenCalledWith(3, 'help');
    expect(meeting.recordCheckInAnswer).toHaveBeenCalledWith(3);

    meeting.answeredCheckInRound = 3;
    await act(async () => root!.render(<ParticipantCheckIn round={3} />));
    expect(document.querySelector('[role="status"]')?.textContent).toBe('已记录本轮答复。');
    expect(document.querySelectorAll('button')).toHaveLength(0);
  });

  it('shows an answer failure without recording it', async () => {
    vi.mocked(answerCheckIn).mockRejectedValue(new Error('本轮已结束'));
    await render(<ParticipantCheckIn round={1} />);
    await click('可以继续');
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('本轮已结束');
    expect(meeting.recordCheckInAnswer).not.toHaveBeenCalled();
  });
});

describe('CheckInExportButton', () => {
  it('handles an empty history and busy transitions', async () => {
    vi.mocked(hostCheckIn).mockResolvedValue([]);
    const onBusyChange = vi.fn();
    await render(<CheckInExportButton onBusyChange={onBusyChange} />);
    await click('下载进度检查 CSV');
    expect(document.querySelector('[role="status"]')?.textContent).toBe('本场没有发起过进度检查。');
    expect(downloadCsv).not.toHaveBeenCalled();
    expect(onBusyChange.mock.calls).toEqual([[true], [false]]);
  });

  it('exports only aggregate CSV data', async () => {
    const rounds = [{ round: 1, open: false, ready: 2, moreTime: 1, help: 0 }];
    vi.mocked(hostCheckIn).mockResolvedValue(rounds);
    await render(<CheckInExportButton />);
    await click('下载进度检查 CSV');
    expect(buildCheckInCsv).toHaveBeenCalledWith(rounds);
    expect(downloadCsv).toHaveBeenCalledWith('csv', 'check-in');
    expect(document.querySelector('[role="status"]')?.textContent).toContain('已发起下载');
  });
});

describe('HostCheckIn', () => {
  it('loads aggregate rounds and closes the active round', async () => {
    vi.mocked(hostCheckIn).mockResolvedValue([{ round: 1, open: true, ready: 2, moreTime: 1, help: 1 }]);
    meeting.openCheckInRound = 1;
    const dismiss = vi.fn();
    await render(<HostCheckIn onDismiss={dismiss} />);
    expect(document.body.textContent).toContain('答复 4 份');
    expect(document.body.textContent).toContain('需要帮助 1');
    await click('结束本轮');
    expect(hostCheckIn).toHaveBeenCalledWith('close', 1);
    await click('刷新汇总');
    expect(hostCheckIn).toHaveBeenCalledWith('list', 1);
    await click('返回工作坊');
    expect(dismiss).toHaveBeenCalled();
  });

  it('opens a new round and reports list failures', async () => {
    vi.mocked(hostCheckIn).mockRejectedValueOnce(new Error('同步失败'));
    await render(<HostCheckIn onDismiss={() => {}} />);
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('同步失败');

    vi.mocked(hostCheckIn).mockResolvedValue([]);
    await click('发起进度检查');
    expect(hostCheckIn).toHaveBeenCalledWith('open', undefined);
    expect(document.body.textContent).toContain('还没有进度检查');
  });
});
