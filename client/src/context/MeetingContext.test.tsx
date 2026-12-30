// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MeetingProvider, useMeeting } from './MeetingContext';
import type { MeetingContextType, MeetingPageDefinition, UserRole } from '../types';

type Handler = (...args: unknown[]) => void;

const mocks = vi.hoisted(() => {
  const handlers = new Map<string, Set<Handler>>();
  const socket = {
    connected: true,
    on(event: string, handler: Handler) {
      const listeners = handlers.get(event) ?? new Set<Handler>();
      listeners.add(handler);
      handlers.set(event, listeners);
      return socket;
    },
    off(event: string, handler: Handler) {
      handlers.get(event)?.delete(handler);
      return socket;
    },
    setAuth: vi.fn(),
    emit(event: string, payload?: unknown) {
      for (const handler of handlers.get(event) ?? []) handler(payload);
    },
    clear() {
      handlers.clear();
    },
  };
  return { socket, emitWithAck: vi.fn(), initSocket: vi.fn(() => socket) };
});

vi.mock('../socket', () => ({ emitWithAck: mocks.emitWithAck, initSocket: mocks.initSocket }));

let root: Root | undefined;
let latest: MeetingContextType;

function Capture() {
  latest = useMeeting();
  return null;
}

function syncData(role: UserRole = 'host') {
  return {
    roomId: 'room-1',
    roomCode: 'ROOM-1',
    title: 'LAN workshop',
    participants: [],
    hostId: 'host-1',
    phase: 'setup',
    currentStep: 0,
    pages: [
      { id: 'page-1', kind: 'showcase', theme: 3, title: '作品墙', submissionMode: 'url' },
    ] as MeetingPageDefinition[],
    userId: role === 'host' ? 'host-1' : 'participant-1',
    userRole: role,
    sessionId: 'session-1',
    ticket: role === 'host' ? 'HOST-ABC12345' : 'TKT-ABC12345',
    answeredCheckInRound: null,
    answeredPeer: null,
    openCheckInRound: null,
    lab: null,
    peer: null,
    pageContents: [['page-1', { type: 'markdown', content: 'original' }]],
  };
}

async function renderProvider() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MeetingProvider>
        <Capture />
      </MeetingProvider>,
    );
  });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mocks.socket.connected = true;
  mocks.socket.setAuth.mockReset();
  mocks.emitWithAck.mockReset();
  mocks.emitWithAck.mockResolvedValue({ success: true, data: null });
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  mocks.socket.clear();
  localStorage.clear();
  document.body.innerHTML = '';
});

describe('MeetingProvider state and protocol', () => {
  it('applies full state, incremental content and reset events', async () => {
    await renderProvider();
    expect(latest.isConnected).toBe(true);
    await act(async () => {
      mocks.socket.emit('state:sync', {
        participants: [{ userId: 'participant-1', userName: 'A', role: 'participant', joinedAt: 1 }],
        hostId: 'host-1',
        phase: 'live',
        currentStep: 1,
        pages: [
          { id: 'page-1', kind: 'showcase', theme: 3, title: '一' },
          { id: 'page-2', kind: 'canvas', theme: 1, title: '二' },
        ],
        openCheckInRound: 2,
        lab: null,
        peer: null,
      });
    });
    expect(latest.phase).toBe('live');
    expect(latest.currentStep).toBe(1);
    expect(latest.participants).toHaveLength(1);
    expect(latest.openCheckInRound).toBe(2);

    await act(async () => {
      mocks.socket.emit('content:update', {
        entries: [
          ['page-1', { type: 'markdown', content: 'changed' }],
          ['page-2', { type: 'canvas', content: '{"elements":[]}' }],
          ['', { type: 'markdown', content: 'ignored' }],
        ],
      });
    });
    expect(latest.pageContents.get('page-1')?.content).toBe('changed');
    expect(latest.pageContents.has('page-2')).toBe(true);
    await act(async () => {
      mocks.socket.emit('content:update', { entries: [['page-2', null]] });
      mocks.socket.emit('content:update', { entries: [] });
    });
    expect(latest.pageContents.has('page-2')).toBe(false);
    await act(async () => {
      mocks.socket.emit('content:reset', { pageContents: [['page-3', { type: 'url', content: '/result' }]] });
    });
    expect([...latest.pageContents.keys()]).toEqual(['page-3']);
  });

  it('creates a room, persists its ticket and executes typed actions', async () => {
    await renderProvider();
    mocks.emitWithAck.mockResolvedValueOnce({ success: true, data: syncData() });
    let created = false;
    await act(async () => {
      created = await latest.createRoom('Host', 'Title', 'secret', 50);
    });
    expect(created).toBe(true);
    expect(latest.myRole).toBe('host');
    expect(latest.title).toBe('LAN workshop');
    expect(localStorage.getItem('open-meetup:ticket')).toBe('HOST-ABC12345');
    expect(mocks.socket.setAuth).toHaveBeenCalledWith({ userId: 'host-1', sessionId: 'session-1' });

    for (const [action, invoke] of [
      ['control:start-live', () => latest.startLive()],
      ['control:next', () => latest.nextStep()],
      ['control:prev', () => latest.prevStep()],
      ['control:return-setup', () => latest.returnToSetup()],
    ] as const) {
      let result = false;
      await act(async () => {
        result = await invoke();
      });
      expect(result).toBe(true);
      expect(mocks.emitWithAck).toHaveBeenCalledWith(action, {});
    }

    await act(async () => {
      await latest.updatePages(syncData().pages);
      await latest.updatePageContent('page-1', { type: 'markdown', content: 'new' });
      await latest.submitMyWork('page-1', 'https://example.test/work', 'result');
      await latest.kickParticipant('participant-1');
      await latest.revertUploadedImage(' /uploads/room-1/a.png ');
    });
    expect(mocks.emitWithAck).toHaveBeenCalledWith('pages:update', { pages: syncData().pages });
    expect(mocks.emitWithAck).toHaveBeenCalledWith('page:update', {
      pageId: 'page-1',
      content: { type: 'markdown', content: 'new' },
    });
    expect(mocks.emitWithAck).toHaveBeenCalledWith('work:submit', {
      pageId: 'page-1',
      url: 'https://example.test/work',
      description: 'result',
    });
    expect(mocks.emitWithAck).toHaveBeenCalledWith('room:kick', { userId: 'participant-1' });
    expect(mocks.emitWithAck).toHaveBeenCalledWith('upload:revert', { url: '/uploads/room-1/a.png' });
  });

  it('reconnects with the current session and handles terminal reconnect errors', async () => {
    await renderProvider();
    mocks.emitWithAck.mockResolvedValueOnce({ success: true, data: syncData('participant') });
    await act(async () => {
      await latest.joinRoom('Participant');
    });
    expect(latest.myRole).toBe('participant');
    expect(localStorage.getItem('open-meetup:ticket')).toBe('TKT-ABC12345');

    mocks.emitWithAck.mockResolvedValueOnce({
      success: true,
      data: { ...syncData('participant'), phase: 'live', currentStep: 1 },
    });
    await act(async () => {
      mocks.socket.emit('disconnect');
      mocks.socket.emit('connect');
      await Promise.resolve();
    });
    expect(mocks.emitWithAck).toHaveBeenCalledWith('room:reconnect', {
      userId: 'participant-1',
      sessionId: 'session-1',
    });
    expect(latest.phase).toBe('live');
    expect(latest.isReconnecting).toBe(false);

    mocks.emitWithAck.mockResolvedValueOnce({
      success: false,
      error: { code: 'ROOM_NOT_FOUND', message: 'missing' },
    });
    await act(async () => {
      mocks.socket.emit('disconnect');
      mocks.socket.emit('connect');
      await Promise.resolve();
    });
    expect(latest.myUserId).toBe('');
    expect(latest.title).toBe('');
    expect(latest.error).toBeNull();
  });

  it('surfaces service, network and disconnected failures', async () => {
    await renderProvider();
    mocks.emitWithAck.mockResolvedValueOnce({
      success: false,
      error: { code: 'BAD_REQUEST', message: '输入无效' },
    });
    let result = true;
    await act(async () => {
      result = await latest.createRoom('Host', 'Title', 'bad', 50);
    });
    expect(result).toBe(false);
    expect(latest.error).toBe('输入无效');

    mocks.emitWithAck.mockRejectedValueOnce(new Error('timeout'));
    await act(async () => {
      result = await latest.joinRoom('Participant');
    });
    expect(result).toBe(false);
    expect(latest.error).toBe('请求超时，请检查网络连接后重试');

    mocks.emitWithAck.mockRejectedValueOnce(new TypeError('offline'));
    await act(async () => {
      result = await latest.nextStep();
    });
    expect(result).toBe(false);
    expect(latest.error).toBe('网络连接异常，请稍后重试');
  });

  it('ignores a join response that arrives after the room has closed', async () => {
    let resolveJoin: ((value: unknown) => void) | undefined;
    mocks.emitWithAck.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveJoin = resolve;
        }),
    );
    await renderProvider();
    let joining!: Promise<boolean>;
    await act(async () => {
      joining = latest.joinRoom('Participant');
      mocks.socket.emit('room:closed', { reason: 'HOST_ENDED' });
    });
    let joined: boolean | undefined;
    await act(async () => {
      resolveJoin?.({ success: true, data: syncData('participant') });
      joined = await joining;
    });

    expect(joined).toBe(false);
    expect(latest.myUserId).toBe('');
    expect(latest.myRole).toBe('participant');
    expect(latest.title).toBe('');
    expect(localStorage.getItem('open-meetup:ticket')).toBeNull();
  });

  it('exports outcomes, closes the room and clears local credentials', async () => {
    await renderProvider();
    mocks.emitWithAck.mockResolvedValueOnce({ success: true, data: syncData() });
    await act(async () => {
      await latest.createRoom('Host', 'Title', 'secret', 50);
    });
    mocks.emitWithAck.mockResolvedValueOnce({
      success: true,
      data: { joinedSessions: 2, submittingSessions: 1, urlSubmissions: 1, imageSubmissions: 0 },
    });
    let outcomes;
    await act(async () => {
      outcomes = await latest.getOutcomes();
    });
    expect(outcomes).toMatchObject({ joinedSessions: 2, submittingSessions: 1 });

    localStorage.setItem('open-meetup:ticket', 'HOST-ABC12345');
    await act(async () => {
      mocks.socket.emit('room:closed', { reason: 'HOST_ENDED' });
    });
    expect(latest.myUserId).toBe('');
    expect(latest.title).toBe('');
    expect(latest.error).toBe('主持人已结束房间');
    expect(localStorage.getItem('open-meetup:ticket')).toBeNull();
  });
});
