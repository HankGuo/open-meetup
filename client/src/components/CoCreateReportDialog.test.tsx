// @vitest-environment jsdom

import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CoCreateReportDialog, downloadCoCreateReport } from './CoCreateReportDialog';
import type { CoCreateSummary } from '../types';

const meeting = vi.hoisted(() => ({
  roomCode: 'ROOM1',
  myTicket: 'HOST-TICKET',
  isConnected: true,
}));

vi.mock('../context/MeetingContext', () => ({ useMeeting: () => meeting }));
vi.mock('../serverUrl', () => ({ buildServerApiUrl: (path: string) => path }));
vi.mock('../socket', () => ({ getAuthHeaders: () => ({}) }));

const summary: CoCreateSummary = {
  mode: 'offline_fallback',
  generatedAt: 1,
  totalSubmissions: 0,
  summary: '本地摘要',
  highlights: [],
  tags: [],
  clusters: [],
};

let root: Root | undefined;
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

function responseJson(data: unknown): Response {
  return { ok: true, json: async () => data } as Response;
}

function defaultFetch(input: RequestInfo | URL): Promise<Response> {
  const url = String(input);
  if (url.includes('/api/cocreate/config')) {
    return Promise.resolve(responseJson({ configured: false, baseUrl: '', model: '', hasApiKey: false }));
  }
  if (url.includes('/api/cocreate/summary')) {
    return Promise.resolve(responseJson(summary));
  }
  return Promise.reject(new Error(`Unexpected fetch: ${url}`));
}

async function renderDialog(onDismiss: () => void) {
  function Harness() {
    const [visible, setVisible] = useState(true);
    return visible ? (
      <CoCreateReportDialog
        onDismiss={() => {
          onDismiss();
          setVisible(false);
        }}
      />
    ) : null;
  }

  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<Harness />));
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

function stalledRequest(init?: RequestInit): Promise<Response> {
  return new Promise((_, reject) => {
    const signal = init?.signal;
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
      once: true,
    });
  });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(HTMLDialogElement.prototype, {
    showModal: vi.fn(function (this: HTMLDialogElement) {
      this.open = true;
    }),
    close: vi.fn(function (this: HTMLDialogElement) {
      this.open = false;
    }),
  });
  fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockImplementation(defaultFetch);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('CoCreateReportDialog requests', () => {
  it('aborts a stalled report download after 15 seconds', async () => {
    vi.useFakeTimers();
    let requestSignal: AbortSignal | null | undefined;
    fetchMock.mockImplementation((_input: RequestInfo | URL, init?: RequestInit) => {
      requestSignal = init?.signal;
      return stalledRequest(init);
    });

    const download = downloadCoCreateReport('ROOM1', 'md', 'HOST-TICKET');
    const rejection = expect(download).rejects.toThrow('报告请求超时，请重试。');
    await vi.advanceTimersByTimeAsync(15_000);

    await rejection;
    expect(requestSignal?.aborted).toBe(true);
  });

  it('cancels a stalled aggregate and allows an immediate retry', async () => {
    let aggregateSignal: AbortSignal | null | undefined;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/cocreate/aggregate')) {
        aggregateSignal = init?.signal;
        return stalledRequest(init);
      }
      return defaultFetch(input);
    });
    await renderDialog(() => {});

    expect(document.querySelector('dialog')?.getAttribute('aria-labelledby')).toBe('cocreate-report-title');
    expect(document.activeElement).toBe(document.querySelector('button[aria-label="关闭共创报告面板"]'));
    await click('生成共创聚类与亮点');
    expect(button('聚类分析中').disabled).toBe(true);

    await click('取消当前请求');
    expect(aggregateSignal?.aborted).toBe(true);
    expect(document.body.textContent).toContain('已取消聚类，可重试。');
    expect(button('生成共创聚类与亮点').disabled).toBe(false);

    const event = new TextEncoder().encode(`event: done\ndata: ${JSON.stringify(summary)}\n\n`);
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      if (String(input).includes('/api/cocreate/aggregate')) {
        const read = vi
          .fn()
          .mockResolvedValueOnce({ value: event, done: false })
          .mockResolvedValueOnce({ value: undefined, done: true });
        return Promise.resolve({ ok: true, body: { getReader: () => ({ read }) } } as unknown as Response);
      }
      return defaultFetch(input);
    });
    await click('生成共创聚类与亮点');
    expect(document.body.textContent).toContain('已通过本地离线引擎完成共创聚类');
  });

  it('closes with Escape while exporting, aborts work, and restores trigger focus', async () => {
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();
    let exportSignal: AbortSignal | null | undefined;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/report.md')) {
        exportSignal = init?.signal;
        return stalledRequest(init);
      }
      return defaultFetch(input);
    });
    const dismiss = vi.fn();
    await renderDialog(dismiss);
    await click('导出 Markdown 报告');
    expect(button('导出中').disabled).toBe(true);

    const dialog = document.querySelector('dialog');
    expect(dialog).not.toBeNull();
    await act(async () => {
      dialog!.dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    expect(dismiss).toHaveBeenCalledOnce();
    expect(exportSignal?.aborted).toBe(true);
    expect(document.querySelector('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
