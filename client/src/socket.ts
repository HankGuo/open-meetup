import { SessionCredentials } from './types';
import { buildServerApiUrl } from './serverUrl';

const ACK_TIMEOUT_MS = Number(import.meta.env.VITE_SOCKET_ACK_TIMEOUT_MS || 15000);
const RECONNECT_MIN_DELAY_MS = 1000;
const RECONNECT_MAX_DELAY_MS = 5000;

type EventHandler = (...args: never[]) => void;

const SSE_EVENTS = [
  'state:sync',
  'content:update',
  'content:reset',
  'rate:limited',
  'room:kicked',
  'room:closed',
  'cocreate:summary',
] as const;

function createClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `cli-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export class MeetupRealtimeClient {
  public connected = false;
  public auth: Partial<SessionCredentials> = {};
  public readonly clientId: string;

  private listeners = new Map<string, Set<EventHandler>>();
  private source: EventSource | null = null;
  private reconnectTimer: number | null = null;
  private reconnectDelay = RECONNECT_MIN_DELAY_MS;
  private closed = false;
  private authGeneration = 0;

  constructor(initialAuth?: Partial<SessionCredentials>) {
    this.clientId = createClientId();
    if (initialAuth) {
      this.auth = { ...initialAuth };
    }
    this.connect();
  }

  public on(event: string, handler: EventHandler): this {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(handler);
    return this;
  }

  public off(event: string, handler: EventHandler): this {
    this.listeners.get(event)?.delete(handler);
    return this;
  }

  public setAuth(creds: Partial<SessionCredentials> | null): void {
    if (!creds) {
      this.authGeneration += 1;
    }
    this.auth = creds ? { ...creds } : {};
  }

  public captureAuthGeneration(): number {
    return this.authGeneration;
  }

  public hasAuthGeneration(generation: number): boolean {
    return this.authGeneration === generation;
  }

  public getAuthHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'X-Open-Meetup-Client-Id': this.clientId,
    };
    if (this.auth.userId) {
      headers['X-Open-Meetup-User-Id'] = this.auth.userId;
    }
    if (this.auth.sessionId) {
      headers['X-Open-Meetup-Session-Id'] = this.auth.sessionId;
    }
    return headers;
  }

  public close(): void {
    this.closed = true;
    if (this.reconnectTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.source) {
      this.source.close();
      this.source = null;
    }
    if (this.connected) {
      this.connected = false;
      this.dispatch('disconnect');
    }
  }

  private dispatch(event: string, ...args: unknown[]): void {
    const handlers = this.listeners.get(event);
    if (!handlers) return;
    for (const handler of Array.from(handlers)) {
      try {
        Reflect.apply(handler, undefined, args);
      } catch {
        // Keep other listeners running
      }
    }
  }

  private buildStreamUrl(): string {
    const params = new URLSearchParams({ clientId: this.clientId });
    return buildServerApiUrl(`/api/realtime/events?${params.toString()}`);
  }

  private connect(): void {
    if (this.closed || typeof EventSource === 'undefined') {
      return;
    }
    if (this.source) {
      this.source.close();
      this.source = null;
    }

    const es = new EventSource(this.buildStreamUrl());
    this.source = es;

    es.addEventListener('connected', () => {
      if (this.source !== es) return;
      this.reconnectDelay = RECONNECT_MIN_DELAY_MS;
      if (!this.connected) {
        this.connected = true;
        this.dispatch('connect');
      }
    });

    for (const eventName of SSE_EVENTS) {
      es.addEventListener(eventName, (ev: MessageEvent) => {
        if (this.source !== es) return;
        let parsed: unknown = {};
        if (typeof ev.data === 'string' && ev.data.length > 0) {
          try {
            parsed = JSON.parse(ev.data);
          } catch {
            parsed = ev.data;
          }
        }
        if (eventName === 'room:kicked' || eventName === 'room:closed') {
          this.auth = {};
        }
        this.dispatch(eventName, parsed);
      });
    }

    es.onerror = () => {
      if (this.source !== es) return;
      es.close();
      this.source = null;
      if (this.connected) {
        this.connected = false;
        this.dispatch('disconnect');
      }
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.closed || typeof window === 'undefined' || this.reconnectTimer !== null) {
      return;
    }
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, RECONNECT_MAX_DELAY_MS);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }
}

let client: MeetupRealtimeClient | null = null;

export function initSocket(initialAuth?: Partial<SessionCredentials>): MeetupRealtimeClient {
  if (!client) {
    client = new MeetupRealtimeClient(initialAuth);
  } else if (initialAuth) {
    client.setAuth(initialAuth);
  }
  return client;
}

export function getSocket(): MeetupRealtimeClient {
  if (!client) {
    return initSocket();
  }
  return client;
}

export function getAuthHeaders(): Record<string, string> {
  return getSocket().getAuthHeaders();
}

export async function emitWithAck<T>(
  event: string,
  payload?: unknown,
  timeoutMs: number = ACK_TIMEOUT_MS,
): Promise<T> {
  const current = getSocket();
  const authGeneration = current.captureAuthGeneration();
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetch(buildServerApiUrl(`/api/rpc/${encodeURIComponent(event)}`), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...current.getAuthHeaders(),
      },
      body: JSON.stringify(payload ?? {}),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const result = (await response.json()) as {
      success?: boolean;
      data?: { userId?: string; sessionId?: string };
    };

    if (
      (event === 'room:create' || event === 'room:join' || event === 'room:reconnect') &&
      result?.success &&
      result.data?.userId &&
      result.data?.sessionId &&
      current.hasAuthGeneration(authGeneration)
    ) {
      current.setAuth({
        userId: result.data.userId,
        sessionId: result.data.sessionId,
      });
    } else if ((event === 'room:leave' || event === 'room:end') && result?.success) {
      current.setAuth(null);
    }

    return result as T;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('timeout');
    }
    throw err;
  } finally {
    globalThis.clearTimeout(timer);
  }
}
