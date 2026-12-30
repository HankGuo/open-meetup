// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly url: string;
  onerror: (() => void) | null = null;
  closed = false;
  private listeners = new Map<string, Array<(event: MessageEvent) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(event: string, handler: (event: MessageEvent) => void) {
    const handlers = this.listeners.get(event) ?? [];
    handlers.push(handler);
    this.listeners.set(event, handlers);
  }

  close() {
    this.closed = true;
  }

  emit(event: string, data = '{}') {
    for (const handler of this.listeners.get(event) ?? []) handler(new MessageEvent(event, { data }));
  }

  fail() {
    this.onerror?.();
  }
}

async function loadSocket() {
  vi.resetModules();
  return import('./socket');
}

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('MeetupRealtimeClient', () => {
  it('connects with identity, parses events and clears credentials on closure', async () => {
    const { MeetupRealtimeClient } = await loadSocket();
    const client = new MeetupRealtimeClient({ userId: 'user-1', sessionId: 'session-1' });
    const source = FakeEventSource.instances[0]!;
    expect(source.url).toContain(encodeURIComponent(client.clientId));
    expect(source.url).not.toContain('userId=user-1');
    expect(source.url).not.toContain('sessionId=session-1');

    const connected = vi.fn();
    const disconnected = vi.fn();
    const sync = vi.fn();
    client.on('connect', connected).on('disconnect', disconnected).on('state:sync', sync);
    source.emit('connected');
    expect(client.connected).toBe(true);
    expect(connected).toHaveBeenCalledOnce();
    source.emit('state:sync', '{"phase":"live"}');
    expect(sync).toHaveBeenCalledWith({ phase: 'live' });
    source.emit('state:sync', 'not-json');
    expect(sync).toHaveBeenLastCalledWith('not-json');

    client.off('state:sync', sync);
    source.emit('state:sync', '{}');
    expect(sync).toHaveBeenCalledTimes(2);
    source.emit('room:closed', '{"reason":"HOST_ENDED"}');
    expect(client.auth).toEqual({});
    client.close();
    expect(disconnected).toHaveBeenCalledOnce();
    expect(source.closed).toBe(true);
    client.close();
    expect(disconnected).toHaveBeenCalledOnce();
  });

  it('keeps other listeners alive when one listener throws', async () => {
    const { MeetupRealtimeClient } = await loadSocket();
    const client = new MeetupRealtimeClient();
    const listener = vi.fn();
    client.on('state:sync', () => {
      throw new Error('listener failure');
    });
    client.on('state:sync', listener);
    FakeEventSource.instances[0]!.emit('state:sync', '{"phase":"setup"}');
    expect(listener).toHaveBeenCalledWith({ phase: 'setup' });
    client.close();
  });

  it('reconnects with backoff and stops permanently after close', async () => {
    const { MeetupRealtimeClient } = await loadSocket();
    const client = new MeetupRealtimeClient();
    const first = FakeEventSource.instances[0]!;
    first.emit('connected');
    first.fail();
    expect(client.connected).toBe(false);
    expect(first.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(999);
    expect(FakeEventSource.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeEventSource.instances).toHaveLength(2);
    FakeEventSource.instances[1]!.fail();
    await vi.advanceTimersByTimeAsync(2000);
    expect(FakeEventSource.instances).toHaveLength(3);
    FakeEventSource.instances[2]!.fail();
    await vi.advanceTimersByTimeAsync(4000);
    expect(FakeEventSource.instances).toHaveLength(4);
    client.close();
    await vi.runAllTimersAsync();
    expect(FakeEventSource.instances).toHaveLength(4);
  });

  it('creates a fallback client ID when randomUUID is unavailable', async () => {
    vi.stubGlobal('crypto', { randomUUID: undefined });
    const { MeetupRealtimeClient } = await loadSocket();
    const client = new MeetupRealtimeClient();
    expect(client.clientId).toMatch(/^cli-/);
    client.close();
  });
});

describe('socket singleton and RPC acknowledgements', () => {
  it('shares authentication headers and updates them after identity actions', async () => {
    const socket = await loadSocket();
    const client = socket.initSocket({ userId: 'old-user', sessionId: 'old-session' });
    expect(socket.getSocket()).toBe(client);
    expect(socket.getAuthHeaders()).toMatchObject({
      'X-Open-Meetup-Client-Id': client.clientId,
      'X-Open-Meetup-User-Id': 'old-user',
      'X-Open-Meetup-Session-Id': 'old-session',
    });

    const fetcher = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          data: { userId: 'new-user', sessionId: 'new-session', ticket: 'TKT-1' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetcher);
    const result = await socket.emitWithAck<{ success: boolean }>('room:create', { userName: 'Host' });
    expect(result.success).toBe(true);
    expect(client.auth).toEqual({ userId: 'new-user', sessionId: 'new-session' });
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ method: 'POST', body: '{"userName":"Host"}' });

    fetcher.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, data: { roomClosed: false } }), { status: 200 }),
    );
    await socket.emitWithAck('room:leave', {});
    expect(client.auth).toEqual({});
    client.close();
  });

  it('does not restore authentication from a stale identity response', async () => {
    const socket = await loadSocket();
    const client = socket.initSocket();
    let resolveFetch: ((value: Response) => void) | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          }),
      ),
    );
    const request = socket.emitWithAck('room:join', {});
    client.setAuth(null);
    resolveFetch?.(
      new Response(
        JSON.stringify({ success: true, data: { userId: 'late-user', sessionId: 'late-session' } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    await request;
    expect(client.auth).toEqual({});
    client.close();
  });

  it('propagates HTTP failures and converts aborted requests to timeout errors', async () => {
    const socket = await loadSocket();
    const client = socket.initSocket();
    const fetcher = vi.fn().mockResolvedValueOnce(new Response('unavailable', { status: 503 }));
    vi.stubGlobal('fetch', fetcher);
    await expect(socket.emitWithAck('room:join', {})).rejects.toThrow('HTTP 503');

    fetcher.mockImplementationOnce((_url, init: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    });
    const request = socket.emitWithAck('room:join', {}, 1000);
    const rejection = expect(request).rejects.toThrow('timeout');
    await vi.advanceTimersByTimeAsync(1000);
    await rejection;
    client.close();
  });
});
