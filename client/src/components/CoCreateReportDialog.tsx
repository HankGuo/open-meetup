import { useEffect, useRef, useState } from 'react';
import { FileCode2, FileText, Settings2, Sparkles, X } from 'lucide-react';
import { useMeeting } from '../context/MeetingContext';
import { buildServerApiUrl } from '../serverUrl';
import { getAuthHeaders } from '../socket';
import type { CoCreateConfigStatus, CoCreateSummary } from '../types';

const REQUEST_TIMEOUT_MS = 15_000;
const AGGREGATE_TIMEOUT_MS = 60_000;

function createRequestControl(timeoutMs: number, parentSignal?: AbortSignal) {
  const controller = new AbortController();
  let timedOut = false;
  const abort = () => controller.abort();
  if (parentSignal?.aborted) {
    abort();
  } else {
    parentSignal?.addEventListener('abort', abort, { once: true });
  }
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    dispose: () => {
      window.clearTimeout(timer);
      parentSignal?.removeEventListener('abort', abort);
    },
  };
}

async function requestJson<T>(url: string, init: RequestInit, parentSignal?: AbortSignal): Promise<T> {
  const request = createRequestControl(REQUEST_TIMEOUT_MS, parentSignal);
  try {
    const response = await fetch(url, { ...init, signal: request.signal });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return (await response.json()) as T;
  } finally {
    request.dispose();
  }
}

export async function downloadCoCreateReport(
  roomCode: string,
  format: 'md' | 'html',
  hostTicket?: string,
  signal?: AbortSignal,
): Promise<void> {
  const code = encodeURIComponent(roomCode.trim() || 'current');
  const headers: Record<string, string> = { ...getAuthHeaders() };
  if (hostTicket) {
    headers['X-Open-Meetup-Ticket'] = hostTicket;
  }

  const request = createRequestControl(REQUEST_TIMEOUT_MS, signal);
  try {
    const response = await fetch(buildServerApiUrl(`/api/rooms/${code}/report.${format}`), {
      method: 'GET',
      headers,
      signal: request.signal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const text = await response.text();
    const mime = format === 'html' ? 'text/html;charset=utf-8' : 'text/markdown;charset=utf-8';
    const blob = new Blob([text], { type: mime });
    const link = document.createElement('a');
    const safeCode = (roomCode || 'room').toLowerCase().replace(/[^a-z0-9_-]/g, '');
    link.href = URL.createObjectURL(blob);
    link.download = `open-meetup-${safeCode || 'room'}-report.${format}`;
    document.body.appendChild(link);
    try {
      link.click();
    } finally {
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    }
  } catch (error) {
    if (request.timedOut()) {
      throw new Error('报告请求超时，请重试。');
    }
    throw error;
  } finally {
    request.dispose();
  }
}

export function CoCreateReportDialog({ onDismiss }: { onDismiss: () => void }) {
  const { roomCode, myTicket, isConnected } = useMeeting();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const previouslyFocusedRef = useRef<Element | null>(
    typeof document !== 'undefined' ? document.activeElement : null,
  );
  const aggregateControllerRef = useRef<AbortController | null>(null);
  const exportControllerRef = useRef<AbortController | null>(null);
  const configControllerRef = useRef<AbortController | null>(null);

  const [summary, setSummary] = useState<CoCreateSummary | null>(null);
  const [config, setConfig] = useState<CoCreateConfigStatus | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState('gpt-4o-mini');

  const [aggregating, setAggregating] = useState(false);
  const [streamPreview, setStreamPreview] = useState('');
  const [savingConfig, setSavingConfig] = useState(false);
  const [exportingFmt, setExportingFmt] = useState<'md' | 'html' | null>(null);
  const [statusMessage, setStatusMessage] = useState('');

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    const previouslyFocused = previouslyFocusedRef.current;
    if (!el.open) el.showModal();
    return () => {
      if (el.open) el.close();
      if (previouslyFocused instanceof HTMLElement && previouslyFocused.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, []);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const headers: Record<string, string> = { ...getAuthHeaders() };
    if (myTicket) {
      headers['X-Open-Meetup-Ticket'] = myTicket;
    }

    void requestJson<CoCreateConfigStatus>(
      buildServerApiUrl('/api/cocreate/config'),
      { headers },
      controller.signal,
    )
      .then((data) => {
        if (!active) return;
        setConfig(data);
        setBaseUrl(data.baseUrl || '');
        setModel(data.model || 'gpt-4o-mini');
      })
      .catch(() => {});

    void requestJson<CoCreateSummary>(
      buildServerApiUrl('/api/cocreate/summary'),
      { headers },
      controller.signal,
    )
      .then((data) => {
        if (active) {
          setSummary(data);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      controller.abort();
    };
  }, [myTicket]);

  function cancelRequests() {
    aggregateControllerRef.current?.abort();
    exportControllerRef.current?.abort();
    configControllerRef.current?.abort();
  }

  function handleCancelRequests() {
    cancelRequests();
    setStatusMessage('已取消当前请求，可重试。');
  }

  function dismiss() {
    cancelRequests();
    dialogRef.current?.close();
    onDismiss();
  }

  async function handleRunAggregate() {
    if (aggregating || !isConnected) return;
    const controller = new AbortController();
    const request = createRequestControl(AGGREGATE_TIMEOUT_MS, controller.signal);
    aggregateControllerRef.current = controller;
    setAggregating(true);
    setStreamPreview('');
    setStatusMessage('');

    const headers: Record<string, string> = { ...getAuthHeaders() };
    if (myTicket) {
      headers['X-Open-Meetup-Ticket'] = myTicket;
    }

    try {
      const response = await fetch(buildServerApiUrl('/api/cocreate/aggregate?stream=1'), {
        method: 'POST',
        headers,
        signal: request.signal,
      });
      if (!response.ok || !response.body) {
        throw new Error('聚合请求失败');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let currentEvent = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            const payload = line.slice(5).trim();
            if (!payload) continue;
            try {
              const parsed = JSON.parse(payload);
              if (currentEvent === 'chunk' && typeof parsed.delta === 'string') {
                setStreamPreview((prev) => prev + parsed.delta);
              } else if (currentEvent === 'failed') {
                setStreamPreview('');
                setStatusMessage(
                  typeof parsed.message === 'string' ? parsed.message : '未能确认保存，请重试。',
                );
              } else if (currentEvent === 'done') {
                setSummary(parsed as CoCreateSummary);
                setStreamPreview('');
                setStatusMessage(
                  parsed.mode === 'llm_streaming'
                    ? '已完成 AI 流式共创聚类。'
                    : '已通过本地离线引擎完成共创聚类（零外网依赖）。',
                );
              }
            } catch {
              // ignore malformed SSE fragment
            }
          }
        }
      }
    } catch {
      if (request.timedOut()) {
        setStatusMessage('聚类请求超时，可重试或先导出报告。');
      } else if (controller.signal.aborted) {
        setStatusMessage('已取消聚类，可重试。');
      } else {
        setStatusMessage('聚合遇到网络波动，请稍后重试。');
      }
    } finally {
      request.dispose();
      if (aggregateControllerRef.current === controller) {
        aggregateControllerRef.current = null;
      }
      setAggregating(false);
    }
  }

  async function handleSaveConfig() {
    if (savingConfig) return;
    const controller = new AbortController();
    configControllerRef.current = controller;
    setSavingConfig(true);
    setStatusMessage('');

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    };
    if (myTicket) {
      headers['X-Open-Meetup-Ticket'] = myTicket;
    }

    try {
      const nextCfg = await requestJson<CoCreateConfigStatus>(
        buildServerApiUrl('/api/cocreate/config'),
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            baseUrl: baseUrl.trim(),
            apiKey: apiKey.trim(),
            model: model.trim() || 'gpt-4o-mini',
          }),
        },
        controller.signal,
      );
      setConfig(nextCfg);
      setApiKey('');
      setShowSettings(false);
      setStatusMessage(
        nextCfg.configured
          ? `已启用 BYOK AI 流式聚类（${nextCfg.model}），断网时自动静默降级。`
          : '已切换为纯局域网本地离线聚类模式。',
      );
    } catch {
      setStatusMessage(controller.signal.aborted ? '已取消保存配置。' : '保存配置失败或请求超时，请重试。');
    } finally {
      if (configControllerRef.current === controller) {
        configControllerRef.current = null;
      }
      setSavingConfig(false);
    }
  }

  async function handleExport(format: 'md' | 'html') {
    if (exportingFmt || !isConnected) return;
    const controller = new AbortController();
    exportControllerRef.current = controller;
    setExportingFmt(format);
    setStatusMessage('');
    try {
      await downloadCoCreateReport(roomCode || 'current', format, myTicket, controller.signal);
      setStatusMessage(format === 'html' ? '已下载独立单文件 HTML 共创报告。' : '已下载 Markdown 共创报告。');
    } catch (error) {
      if (controller.signal.aborted) {
        setStatusMessage('已取消报告导出，可重试。');
      } else {
        setStatusMessage(
          error instanceof Error && error.message.includes('超时')
            ? error.message
            : '导出报告失败，请确认连接后重试。',
        );
      }
    } finally {
      if (exportControllerRef.current === controller) {
        exportControllerRef.current = null;
      }
      setExportingFmt(null);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="dialog-panel w-[min(95vw,44rem)] bg-[var(--panel)] p-5 text-[var(--text)]"
      aria-labelledby="cocreate-report-title"
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] pb-3">
        <div>
          <p className="text-xs font-semibold tracking-[0.08em] text-[var(--accent)]">
            CO-CREATE · REPORT {roomCode ? ` / ${roomCode}` : ''}
          </p>
          <h2 id="cocreate-report-title" className="mt-0.5 text-lg font-bold text-[var(--text)]">
            共创成果聚类与报告导出
          </h2>
        </div>
        <button
          type="button"
          autoFocus
          onClick={dismiss}
          aria-label="关闭共创报告面板"
          className="btn-base btn-secondary h-9 w-9 p-0"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!isConnected || aggregating}
          onClick={() => void handleRunAggregate()}
          className="btn-base btn-primary min-h-10 disabled:opacity-50"
        >
          <Sparkles className="h-4 w-4" />
          {aggregating ? '聚类分析中…' : '生成共创聚类与亮点'}
        </button>
        <button
          type="button"
          disabled={!isConnected || exportingFmt !== null}
          onClick={() => void handleExport('md')}
          className="btn-base btn-secondary min-h-10 disabled:opacity-50"
        >
          <FileText className="h-4 w-4" />
          {exportingFmt === 'md' ? '导出中…' : '导出 Markdown 报告'}
        </button>
        <button
          type="button"
          disabled={!isConnected || exportingFmt !== null}
          onClick={() => void handleExport('html')}
          className="btn-base btn-secondary min-h-10 disabled:opacity-50"
        >
          <FileCode2 className="h-4 w-4" />
          {exportingFmt === 'html' ? '导出中…' : '导出独立 HTML 报告'}
        </button>
        {aggregating || exportingFmt || savingConfig ? (
          <button type="button" onClick={handleCancelRequests} className="btn-base btn-secondary min-h-10">
            取消当前请求
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => setShowSettings((prev) => !prev)}
          className="btn-base btn-secondary min-h-10"
          title="可选 BYOK AI 接口配置"
        >
          <Settings2 className="h-4 w-4" />
          {config?.configured ? 'AI 已配置' : 'BYOK AI（可选）'}
        </button>
      </div>

      {statusMessage ? (
        <p role="status" className="mt-2.5 text-xs text-[var(--accent)]">
          {statusMessage}
        </p>
      ) : null}

      {showSettings ? (
        <div className="app-card mt-3 space-y-2.5 p-3.5 text-sm">
          <p className="text-xs text-[var(--text-soft)]">
            可选填入任意 OpenAI
            兼容接口（仅保存在当前进程内存，不落盘）。留空或离线时自动静默降级为本地离线聚类，绝不报错阻塞现场。
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-[var(--text-soft)]">Base URL</span>
              <input
                type="url"
                className="app-input app-input-light h-9 text-xs"
                placeholder="https://api.openai.com/v1"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-[var(--text-soft)]">Model</span>
              <input
                type="text"
                className="app-input app-input-light h-9 text-xs"
                placeholder="gpt-4o-mini"
                value={model}
                onChange={(e) => setModel(e.target.value)}
              />
            </label>
          </div>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-[var(--text-soft)]">
              API Key（留空保存将切回本地离线模式）
            </span>
            <input
              type="password"
              autoComplete="off"
              className="app-input app-input-light h-9 text-xs"
              placeholder={config?.hasApiKey ? '已配置（重新输入以替换，留空则清除）' : 'sk-...'}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
          </label>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowSettings(false)}
              className="btn-base btn-secondary h-8 px-3 text-xs"
            >
              取消
            </button>
            <button
              type="button"
              disabled={savingConfig}
              onClick={() => void handleSaveConfig()}
              className="btn-base btn-primary h-8 px-3 text-xs"
            >
              {savingConfig ? '保存中…' : '保存配置'}
            </button>
          </div>
        </div>
      ) : null}

      {streamPreview ? (
        <pre className="app-card mt-3 max-h-32 overflow-auto p-3 text-xs text-[var(--text-soft)]">
          {streamPreview}
        </pre>
      ) : null}

      <div className="mt-4 max-h-[48vh] space-y-3 overflow-auto pr-1">
        {summary ? (
          <>
            <div className="app-card p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="status-pill text-[11px]">
                  {summary.mode === 'llm_streaming'
                    ? `AI 流式聚类 · ${summary.model || 'LLM'}`
                    : '本地离线聚类 · LAN-first'}
                </span>
                <span className="text-xs text-[var(--text-soft)]">共 {summary.totalSubmissions} 份作品</span>
              </div>
              <p className="mt-2 text-sm text-[var(--text)]">{summary.summary}</p>
              {summary.tags.length > 0 ? (
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {summary.tags.map((t) => (
                    <span
                      key={t.tag}
                      className="rounded-full border border-[var(--border)] bg-[var(--panel-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text)]"
                    >
                      #{t.tag} · {t.count}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>

            {summary.clusters.map((cluster, idx) => (
              <div key={`${cluster.title}-${idx}`} className="app-card p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[var(--text)]">
                    {idx + 1}. {cluster.title}
                  </h3>
                  <span className="text-xs text-[var(--text-soft)]">{cluster.count} 份</span>
                </div>
                {cluster.summary ? (
                  <p className="mt-1 text-xs text-[var(--text-soft)]">{cluster.summary}</p>
                ) : null}
                <ul className="mt-2 space-y-1 text-xs text-[var(--text)]">
                  {cluster.items.map((item, itemIdx) => (
                    <li key={`${item.userName}-${item.pageId}-${itemIdx}`}>
                      <strong>{item.userName}</strong>：{item.description}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </>
        ) : (
          <p className="text-sm text-[var(--text-soft)]">点击上方按钮生成本场共创聚类或直接导出完整报告。</p>
        )}
      </div>
    </dialog>
  );
}
