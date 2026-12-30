// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ParticipantPeer, PeerLauncher } from './PeerInstruction';
import { request } from '../checkIn';
import { downloadCsv } from '../utils/outcomes';
import type { PeerView } from '../types';

const meeting = vi.hoisted(() => ({
  peer: null as PeerView | null,
  isConnected: true,
  openCheckInRound: null as number | null,
  answeredPeer: null as string | null,
  recordPeerAnswer: vi.fn(),
}));

vi.mock('../context/MeetingContext', () => ({ useMeeting: () => meeting }));
vi.mock('../checkIn', () => ({ request: vi.fn() }));
vi.mock('../utils/outcomes', () => ({ downloadCsv: vi.fn() }));

const firstView: PeerView = {
  id: 1,
  stage: 'first',
  prompt: '带有外部链接的邮件，下一步怎么做？',
  options: ['自动发送', '先核对事实和收件人', '再生成一版'],
  comparison: null,
};
const revealView: PeerView = {
  ...firstView,
  stage: 'reveal',
  comparison: { first: [1, 1, 1], second: [0, 3, 0] },
};
let root: Root | undefined;

async function render(element: React.ReactNode) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(element));
  await act(async () => Promise.resolve());
}

function button(label: string): HTMLButtonElement {
  const element = Array.from(document.querySelectorAll('button')).find((item) =>
    item.textContent?.includes(label),
  );
  if (!(element instanceof HTMLButtonElement)) throw new Error(`Missing button ${label}`);
  return element;
}

async function click(label: string) {
  await act(async () => {
    button(label).click();
    await Promise.resolve();
  });
}

async function changeInput(label: string, value: string) {
  const input = document.querySelector(`input[aria-label="${label}"]`);
  if (!(input instanceof HTMLInputElement)) throw new Error(`Missing input ${label}`);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(HTMLDialogElement.prototype, { showModal: vi.fn(), close: vi.fn() });
  meeting.peer = null;
  meeting.isConnected = true;
  meeting.openCheckInRound = null;
  meeting.answeredPeer = null;
  meeting.recordPeerAnswer.mockReset();
  vi.mocked(request).mockReset();
  vi.mocked(downloadCsv).mockReset();
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

describe('ParticipantPeer', () => {
  it('submits one ballot and replaces options with the acknowledged state', async () => {
    vi.mocked(request).mockResolvedValue({ ballot: '1:first' });
    await render(<ParticipantPeer view={firstView} />);
    await click('先核对事实和收件人');
    expect(request).toHaveBeenCalledWith('peer:vote', { id: 1, stage: 'first', option: 1 });
    expect(meeting.recordPeerAnswer).toHaveBeenCalledWith('1:first');

    meeting.answeredPeer = '1:first';
    await act(async () => root!.render(<ParticipantPeer view={firstView} />));
    expect(document.querySelector('[role="status"]')?.textContent).toContain('本轮已投');
    expect(document.querySelectorAll('button.peer-item')).toHaveLength(0);
  });

  it('shows vote errors and discussion guidance without ballot controls', async () => {
    vi.mocked(request).mockRejectedValue(new Error('本题已锁票'));
    await render(<ParticipantPeer view={firstView} />);
    await click('自动发送');
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('本题已锁票');

    await act(async () => root!.render(<ParticipantPeer view={{ ...firstView, stage: 'discuss' }} />));
    expect(document.body.textContent).toContain('先和邻座交换理由');
    expect(document.querySelectorAll('button.peer-item')).toHaveLength(0);
  });

  it('compares independent ballot denominators and suppresses low-response results', async () => {
    await render(<ParticipantPeer view={revealView} />);
    expect(document.body.textContent).toContain('+66.7 个百分点');
    expect(document.body.textContent).toContain('初投 3 票');
    expect(document.body.textContent).toContain('复投 3 票');

    await act(async () =>
      root!.render(
        <ParticipantPeer view={{ ...revealView, comparison: { first: [1, 0, 0], second: [0, 3, 0] } }} />,
      ),
    );
    expect(document.body.textContent).toContain('至少一轮不足 3 票');
    expect(document.querySelector('.peer-comparison')).toBeNull();
  });
});

describe('PeerLauncher and host controls', () => {
  it('fills the workshop example and starts a bounded question', async () => {
    vi.mocked(request).mockImplementation((event) =>
      Promise.resolve(event === 'peer:stats' ? { next: 1, current: null, history: [] } : {}),
    );
    await render(<PeerLauncher />);
    await click('同题再投');
    await click('填入工作坊示例');
    await click('开始独立投票');
    expect(request).toHaveBeenCalledWith('peer:start', {
      id: 1,
      draft: {
        prompt: 'AI 写了一封客户邮件，下一步怎么做？',
        options: ['自动发给客户', '先核对事实和收件人', '再生成一个版本'],
      },
    });
  });

  it('rejects a missing option C when D is present and blocks during check-in', async () => {
    vi.mocked(request).mockImplementation((event) =>
      Promise.resolve(event === 'peer:stats' ? { next: 1, current: null, history: [] } : {}),
    );
    await render(<PeerLauncher />);
    await click('同题再投');
    await changeInput('题目', '一个测试问题');
    await changeInput('选项 A', 'A');
    await changeInput('选项 B', 'B');
    await changeInput('选项 D', 'D');
    await click('开始独立投票');
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('请先填写选项 C');
    expect(request).not.toHaveBeenCalledWith('peer:start', expect.anything());

    meeting.openCheckInRound = 2;
    await act(async () => root!.render(<PeerLauncher />));
    expect(document.body.textContent).toContain('请先结束进度检查');
    expect(button('开始独立投票').disabled).toBe(true);
  });

  it('shows only totals before reveal and advances the exact current stage', async () => {
    meeting.peer = firstView;
    vi.mocked(request).mockImplementation((event) =>
      Promise.resolve(
        event === 'peer:stats' ? { next: 2, current: { id: 1, first: 2, second: 0 }, history: [] } : {},
      ),
    );
    await render(<PeerLauncher />);
    await click('同题再投');
    expect(document.body.textContent).toContain('本轮已收 2 票');
    expect(document.querySelector('.peer-comparison')).toBeNull();
    await click('锁票，开始讨论');
    expect(request).toHaveBeenCalledWith('peer:advance', { id: 1, stage: 'first' });
  });

  it('exports only revealed comparisons and stops the current question', async () => {
    meeting.peer = revealView;
    vi.mocked(request).mockImplementation((event) =>
      Promise.resolve(event === 'peer:stats' ? { next: 2, current: null, history: [revealView] } : {}),
    );
    await render(<PeerLauncher />);
    await click('同题再投');
    await click('下载对照 CSV（1 题）');
    expect(downloadCsv).toHaveBeenCalledWith(expect.stringContaining('占比变化'), 'peer');
    await click('结束本题');
    expect(request).toHaveBeenCalledWith('peer:stop', { id: 1, stage: 'reveal' });
  });
});
