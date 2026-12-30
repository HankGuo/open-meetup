// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Lobby } from './Lobby';

const meeting = vi.hoisted(() => ({
  createRoom: vi.fn(),
  isConnected: true,
  error: null as string | null,
  clearError: vi.fn(),
}));

vi.mock('../context/MeetingContext', () => ({ useMeeting: () => meeting }));

let root: Root | undefined;

async function renderLobby() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<Lobby />));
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

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  meeting.createRoom.mockReset();
  meeting.clearError.mockReset();
  meeting.isConnected = true;
  meeting.error = null;
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

describe('Lobby', () => {
  it('validates required fields and integer participant limits before creating', async () => {
    await renderLobby();
    await submit();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('请输入您的姓名');

    await change(input('请输入姓名'), '  主持人  ');
    await submit();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('请输入房间标题');
    await change(input('请输入房间标题'), '  局域网工作坊  ');
    await submit();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('请输入授权口令');
    await change(input('请输入授权口令'), 'secret');

    await change(input('默认 50'), '1.5');
    await submit();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('人数上限必须是整数');
    await change(input('默认 50'), '501');
    await submit();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('人数上限需在 1-500 之间');
    expect(meeting.createRoom).not.toHaveBeenCalled();

    await change(input('默认 50'), '1');
    await submit();
    expect(meeting.createRoom).toHaveBeenCalledWith('主持人', '局域网工作坊', 'secret', 1);
  });

  it('shows service errors and clears only the password after a rejected creation', async () => {
    meeting.createRoom.mockResolvedValue(false);
    meeting.error = '密码错误';
    await renderLobby();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('密码错误');
    await change(input('请输入姓名'), '主持人');
    await change(input('请输入房间标题'), '工作坊');
    await change(input('请输入授权口令'), 'wrong');
    await submit();

    expect(meeting.clearError).toHaveBeenCalled();
    expect(input('请输入授权口令').value).toBe('');
    expect(input('请输入姓名').value).toBe('主持人');
  });

  it('disables creation while disconnected and renders connection status', async () => {
    meeting.isConnected = false;
    await renderLobby();
    const button = document.querySelector('button[type="submit"]');
    expect(button).toBeInstanceOf(HTMLButtonElement);
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(document.body.textContent).toContain('Offline');
  });
});
