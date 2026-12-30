// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JoinPage } from './JoinPage';
import { verifyTicket } from '../ticket';

const meeting = vi.hoisted(() => ({
  joinRoom: vi.fn(),
  isConnected: true,
  isReconnecting: false,
  error: null as string | null,
  clearError: vi.fn(),
}));

vi.mock('../context/MeetingContext', () => ({ useMeeting: () => meeting }));
vi.mock('../ticket', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ticket')>()),
  verifyTicket: vi.fn(),
}));

let root: Root | undefined;

async function renderJoinPage() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<JoinPage />));
  await act(async () => Promise.resolve());
}

function input(placeholder: string): HTMLInputElement {
  const element = document.querySelector(`input[placeholder="${placeholder}"]`);
  if (!(element instanceof HTMLInputElement)) throw new Error(`Missing input ${placeholder}`);
  return element;
}

async function change(element: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function submit() {
  const form = document.querySelector('form');
  if (!form) throw new Error('Missing form');
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
}

async function clickButton(label: string) {
  const button = Array.from(document.querySelectorAll('button')).find((item) =>
    item.textContent?.includes(label),
  );
  if (!button) throw new Error(`Missing button ${label}`);
  await act(async () => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  meeting.joinRoom.mockReset();
  meeting.clearError.mockReset();
  meeting.isConnected = true;
  meeting.isReconnecting = false;
  meeting.error = null;
  vi.mocked(verifyTicket).mockReset();
  localStorage.clear();
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
  localStorage.clear();
});

describe('JoinPage', () => {
  it('validates a first-time nickname and joins with trimmed input', async () => {
    await renderJoinPage();
    await submit();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('请输入您的昵称');
    await change(input('请输入您的昵称'), '  邻桌体验者  ');
    await submit();
    expect(meeting.joinRoom).toHaveBeenCalledWith('邻桌体验者');
  });

  it('automatically restores a valid stored ticket', async () => {
    localStorage.setItem('open-meetup:ticket', 'tkt-abc12345');
    vi.mocked(verifyTicket).mockResolvedValue({ status: 'valid' });
    await renderJoinPage();

    expect(verifyTicket).toHaveBeenCalledWith('TKT-ABC12345');
    expect(meeting.joinRoom).toHaveBeenCalledWith('', 'TKT-ABC12345');
  });

  it('discards only a ticket confirmed invalid by the server', async () => {
    localStorage.setItem('open-meetup:ticket', 'TKT-ABC12345');
    vi.mocked(verifyTicket).mockResolvedValue({ status: 'invalid', error: 'Ticket 无效' });
    await renderJoinPage();

    expect(meeting.joinRoom).not.toHaveBeenCalled();
    expect(localStorage.getItem('open-meetup:ticket')).toBeNull();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('Ticket 无效');
  });

  it('preserves a stored ticket and allows manual retry after a network failure', async () => {
    localStorage.setItem('open-meetup:ticket', 'TKT-ABC12345');
    vi.mocked(verifyTicket).mockResolvedValue({ status: 'unavailable', error: 'Ticket 已保留' });
    await renderJoinPage();

    expect(meeting.joinRoom).not.toHaveBeenCalled();
    expect(localStorage.getItem('open-meetup:ticket')).toBe('TKT-ABC12345');
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('Ticket 已保留');

    vi.mocked(verifyTicket).mockResolvedValue({ status: 'valid' });
    await submit();
    expect(meeting.joinRoom).toHaveBeenCalledWith('', 'TKT-ABC12345');
  });

  it('switches between nickname and ticket modes and rejects an empty ticket', async () => {
    await renderJoinPage();
    await clickButton('有 Ticket');
    await submit();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('请输入您的Ticket');
    expect(meeting.joinRoom).not.toHaveBeenCalled();
    await clickButton('首次加入');
    expect(input('请输入您的昵称')).toBeDefined();
  });
});
