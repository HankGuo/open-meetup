// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ParticipantRosterBar } from './ParticipantRosterBar';
import type { User } from '../types';

const meeting = vi.hoisted(() => ({
  participants: [] as User[],
  hostId: 'host-1',
  myUserId: 'host-1',
  myRole: 'host',
  kickParticipant: vi.fn(),
}));

vi.mock('../context/MeetingContext', () => ({ useMeeting: () => meeting }));
let root: Root | undefined;

function participant(index: number): User {
  return { userId: `user-${index}`, userName: `成员${index}`, role: 'participant', joinedAt: 12 - index };
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  meeting.participants = [
    { userId: 'host-1', userName: '主持人', role: 'host', joinedAt: 0 },
    ...Array.from({ length: 11 }, (_, index) => participant(index + 1)),
  ];
  meeting.myUserId = 'host-1';
  meeting.myRole = 'host';
  meeting.kickParticipant.mockReset().mockResolvedValue(true);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

describe('ParticipantRosterBar', () => {
  it('opens the full time-sorted roster and kicks a participant with confirmation', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root!.render(<ParticipantRosterBar topActions={<button>动作</button>} />));
    expect(document.body.textContent).toContain('成员 12');
    expect(document.body.textContent).toContain('动作');

    await act(async () => {
      document
        .querySelector('button.stage-topbar-trigger')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(document.body.textContent).toContain('查看完整名单（12 人）');
    await act(async () => {
      const button = Array.from(document.querySelectorAll('button')).find((item) =>
        item.textContent?.includes('查看完整名单'),
      );
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(document.body.textContent).toContain('完整人员名单（按加入时间）');
    const rows = Array.from(document.querySelectorAll('.max-h-\\[70vh\\] > div'));
    expect(rows[0]?.textContent).toContain('主持人');
    expect(rows[1]?.textContent).toContain('成员11');

    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const kickButton = Array.from(document.querySelectorAll('button')).find((item) =>
      item.textContent?.includes('移出'),
    );
    await act(async () => kickButton?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(meeting.kickParticipant).toHaveBeenCalledWith('user-11');
    expect(document.querySelector('.dialog-panel')).toBeNull();
  });

  it('closes the menu with Escape and does not kick when confirmation is rejected', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root!.render(<ParticipantRosterBar />));
    await act(async () => {
      document
        .querySelector('button.stage-topbar-trigger')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(document.querySelector('.stage-topbar-popover')).not.toBeNull();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.querySelector('.stage-topbar-popover')).toBeNull();

    vi.spyOn(window, 'confirm').mockReturnValue(false);
    await act(async () => {
      document
        .querySelector('button.stage-topbar-trigger')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await act(async () => {
      document
        .querySelector('button[aria-label="移出 成员11"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(meeting.kickParticipant).not.toHaveBeenCalled();
  });
});
