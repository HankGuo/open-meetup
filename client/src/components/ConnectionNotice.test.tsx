// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectionNotice } from './ConnectionNotice';

const meeting = vi.hoisted(() => ({ error: null as string | null, clearError: vi.fn() }));
vi.mock('../context/MeetingContext', () => ({ useMeeting: () => meeting }));

let root: Root | undefined;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  meeting.error = null;
  meeting.clearError.mockReset();
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

describe('ConnectionNotice', () => {
  it('renders nothing when there is no room error', async () => {
    const container = document.createElement('div');
    root = createRoot(container);
    await act(async () => root!.render(<ConnectionNotice />));
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it('announces a failed room operation and lets the user dismiss it', async () => {
    meeting.error = '切换步骤失败';
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root!.render(<ConnectionNotice />));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('切换步骤失败');

    const dismiss = document.querySelector('button[aria-label="关闭错误提示"]');
    await act(async () => dismiss?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(meeting.clearError).toHaveBeenCalledOnce();
  });
});
