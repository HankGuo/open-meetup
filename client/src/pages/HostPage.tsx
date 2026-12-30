import { TrialLab } from '../components/TrialLab';
import { PeerLauncher } from '../components/PeerInstruction';
import { CoCreateReportDialog, downloadCoCreateReport } from '../components/CoCreateReportDialog';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useMeeting } from '../context/MeetingContext';
import { MeetingStage } from '../components/MeetingStage';
import { CheckInExportButton, HostCheckIn } from '../components/WorkshopCheckIn';
import { HostControls } from '../components/HostControls';
import { HostSetupBoard, isLoopbackShareAddress } from '../components/HostSetupBoard';
import {
  ArrowLeftCircle,
  CheckCircle2,
  Copy,
  FileText,
  ListChecks,
  LogOut,
  Ticket,
  XCircle,
} from 'lucide-react';
import { STORAGE_KEYS } from '../context/storage';
import { downloadOutcomes } from '../utils/outcomes';

export interface HostPageProps {
  lanUrls?: readonly string[];
}

export function HostPage({ lanUrls = [] }: HostPageProps = {}) {
  const {
    leaveRoom,
    endRoom,
    isConnected,
    getOutcomes,
    phase,
    returnToSetup,
    pages,
    currentStep,
    myTicket,
    roomCode,
    title,
  } = useMeeting();
  const [setupFocusPageId, setSetupFocusPageId] = useState<string | null>(null);
  const [ticketConfirmed, setTicketConfirmed] = useState(true);
  const [copied, setCopied] = useState(false);
  const [copiedShareAddress, setCopiedShareAddress] = useState(false);
  const [copyFailure, setCopyFailure] = useState<'ticket' | 'share' | null>(null);
  const [closeAction, setCloseAction] = useState<'leave' | 'end' | null>(null);
  const [closeSavedConfirmed, setCloseSavedConfirmed] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportingCheckIn, setExportingCheckIn] = useState(false);
  const [exportMessage, setExportMessage] = useState('');
  const [checkInVisible, setCheckInVisible] = useState(false);
  const [reportVisible, setReportVisible] = useState(false);
  const [endingRoom, setEndingRoom] = useState(false);
  const reportExportControllerRef = useRef<AbortController | null>(null);
  const shareAddress = resolveShareAddress(lanUrls);

  useEffect(() => {
    setCopied(false);
    setCopyFailure(null);

    if (!myTicket) {
      setTicketConfirmed(true);
      return;
    }

    try {
      const acknowledgedTicket = localStorage.getItem(STORAGE_KEYS.ticketAcknowledged);
      setTicketConfirmed(acknowledgedTicket === myTicket);
    } catch {
      setTicketConfirmed(false);
    }
  }, [myTicket]);

  function handleRequestEndRoom() {
    setExportMessage('');
    setCloseSavedConfirmed(false);
    setCloseAction('end');
  }

  function handleRequestLeaveRoom() {
    setExportMessage('');
    setCloseSavedConfirmed(false);
    setCloseAction('leave');
  }

  function handleDismissCloseDialog() {
    reportExportControllerRef.current?.abort();
    setCloseAction(null);
  }

  async function handleExport() {
    if (exporting || exportingCheckIn || endingRoom) return;
    setExporting(true);
    setExportMessage('');
    try {
      const data = await getOutcomes();
      if (!data) {
        setExportMessage('获取统计失败，请确认连接后重试。');
        return;
      }
      downloadOutcomes(data);
      setExportMessage('已发起下载，请确认文件已保存后再结束。');
    } catch {
      setExportMessage('导出失败，请检查浏览器下载设置后重试。');
    } finally {
      setExporting(false);
    }
  }

  async function handleExportReport(format: 'md' | 'html') {
    if (exporting || exportingCheckIn || endingRoom) return;
    const controller = new AbortController();
    reportExportControllerRef.current = controller;
    setExporting(true);
    setExportMessage('');
    try {
      await downloadCoCreateReport(roomCode || 'current', format, myTicket, controller.signal);
      setExportMessage(
        format === 'html'
          ? '已下载独立单文件 HTML 共创报告，请确认保存后再结束。'
          : '已下载 Markdown 共创报告，请确认保存后再结束。',
      );
    } catch (error) {
      if (!controller.signal.aborted) {
        setExportMessage(
          error instanceof Error && error.message.includes('超时')
            ? error.message
            : '导出共创报告失败，请确认连接后重试。',
        );
      }
    } finally {
      if (reportExportControllerRef.current === controller) {
        reportExportControllerRef.current = null;
      }
      setExporting(false);
    }
  }

  async function handleConfirmEndRoom() {
    if (endingRoom || exporting || exportingCheckIn) {
      return;
    }
    setEndingRoom(true);
    try {
      const success = closeAction === 'leave' ? await leaveRoom() : await endRoom();
      if (success) {
        setCloseAction(null);
      }
    } catch {
      setExportMessage('操作失败，请检查连接后重试。');
    } finally {
      setEndingRoom(false);
    }
  }

  async function handleReturnToSetup() {
    const focusedPageId = pages[currentStep]?.id || null;
    setSetupFocusPageId(focusedPageId);
    await returnToSetup();
  }

  async function handleCopyTicket() {
    if (!myTicket) {
      return;
    }

    try {
      await navigator.clipboard.writeText(myTicket);
      setCopied(true);
      setCopyFailure(null);
      window.setTimeout(() => {
        setCopied(false);
      }, 1800);
    } catch {
      setCopied(false);
      setCopyFailure('ticket');
    }
  }

  async function handleCopyShareAddress() {
    if (!shareAddress) {
      return;
    }
    try {
      await navigator.clipboard.writeText(shareAddress);
      setCopiedShareAddress(true);
      setCopyFailure(null);
      window.setTimeout(() => {
        setCopiedShareAddress(false);
      }, 1800);
    } catch {
      setCopiedShareAddress(false);
      setCopyFailure('share');
    }
  }

  function handleConfirmTicket() {
    if (!myTicket) {
      return;
    }

    try {
      localStorage.setItem(STORAGE_KEYS.ticketAcknowledged, myTicket);
    } catch {}
    setCopyFailure(null);
    setTicketConfirmed(true);
  }

  const showTicketReminder = Boolean(myTicket) && !ticketConfirmed;
  const liveTicket =
    myTicket && ticketConfirmed ? (
      <div
        className="inline-flex h-7 max-w-[46vw] items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--panel-light)] px-2 text-[11px] font-semibold text-[var(--text)] md:max-w-[220px]"
        title={`我的 Ticket：${myTicket}`}
      >
        <Ticket className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
        <span className="truncate font-mono">{myTicket}</span>
      </div>
    ) : null;

  const liveTopActions = (
    <>
      {liveTicket}
      <button
        type="button"
        onClick={() => setReportVisible(true)}
        className="stage-action-btn min-h-11"
        aria-label="共创报告与聚类"
        title="共创报告与聚类"
      >
        <FileText className="h-4 w-4" />
      </button>
      <button
        type="button"
        onClick={() => setCheckInVisible(true)}
        className="stage-action-btn min-h-11"
        aria-label="进度检查"
        title="进度检查"
      >
        <ListChecks className="h-4 w-4" />
      </button>

      <button
        type="button"
        onClick={handleRequestLeaveRoom}
        aria-label="退出"
        title="退出"
        className="stage-action-btn"
      >
        <LogOut className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        onClick={handleReturnToSetup}
        aria-label="返回编辑页"
        title="返回编辑页"
        className="stage-action-btn stage-action-btn--accent"
      >
        <ArrowLeftCircle className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        onClick={handleRequestEndRoom}
        aria-label="结束房间"
        title="结束房间"
        className="stage-action-btn stage-action-btn--danger"
      >
        <XCircle className="h-3.5 w-3.5" />
      </button>
    </>
  );

  return (
    <div className="page-enter relative flex h-full w-full flex-col overflow-hidden">
      {phase === 'setup' ? (
        <HostSetupBoard
          defaultSelectedPageId={setupFocusPageId}
          roomTitle={title}
          shareAddress={shareAddress}
          copiedShareAddress={copiedShareAddress}
          shareAddressCopyFailed={copyFailure === 'share'}
          onCopyShareAddress={() => void handleCopyShareAddress()}
          ticketCode={myTicket}
          copiedTicket={copied}
          ticketCopyFailed={copyFailure === 'ticket' && !showTicketReminder}
          onCopyTicket={() => void handleCopyTicket()}
          onLeaveRoom={handleRequestLeaveRoom}
          onEndRoom={handleRequestEndRoom}
        />
      ) : (
        <MeetingStage
          topActions={liveTopActions}
          beforeContent={
            <div className="lab-tools">
              <PeerLauncher />
              <TrialLab />
            </div>
          }
        />
      )}

      {phase === 'live' ? <HostControls /> : null}
      {phase === 'live' && checkInVisible && <HostCheckIn onDismiss={() => setCheckInVisible(false)} />}
      {reportVisible && <CoCreateReportDialog onDismiss={() => setReportVisible(false)} />}

      {showTicketReminder ? (
        <HostDialog
          labelledby="host-ticket-title"
          onDismiss={handleConfirmTicket}
          className="w-full max-w-xl overflow-hidden"
        >
          <div className="border-b border-[var(--border)] px-6 py-4">
            <p className="text-xs font-semibold tracking-[0.08em] text-[var(--accent)]">重要提醒</p>
            <h2 id="host-ticket-title" className="mt-1 text-2xl font-bold text-[var(--text)]">
              请务必牢记你的 Ticket
            </h2>
            <p className="mt-2 text-sm text-[var(--text-soft)]">
              更换浏览器或使用隐私模式时，需要凭 Ticket 重新进入主持台，建议先复制或截图保存。
            </p>
          </div>

          <div className="px-6 py-5">
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--panel-soft)] p-5 text-center">
              <p className="text-xs uppercase tracking-[0.16em] text-[var(--text-soft)]">Host Ticket</p>
              <p className="mt-2 break-all font-mono text-2xl font-bold tracking-[0.08em] text-[var(--text)]">
                {myTicket}
              </p>
            </div>

            {copyFailure === 'ticket' ? (
              <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3">
                <p role="alert" className="text-xs text-amber-800">
                  浏览器未允许自动复制。下方 Ticket 已全选，请按 Ctrl/Cmd+C，或长按后选择“复制”。
                </p>
                <input
                  autoFocus
                  readOnly
                  aria-label="手动复制 Ticket"
                  value={myTicket}
                  onFocus={(event) => event.currentTarget.select()}
                  onClick={(event) => event.currentTarget.select()}
                  className="app-input app-input-light mt-2 h-9 w-full font-mono text-sm"
                />
              </div>
            ) : null}

            <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:justify-end">
              <button type="button" autoFocus onClick={handleCopyTicket} className="btn-base btn-secondary">
                <Copy className="h-4 w-4" />
                {copied ? '已复制到剪贴板' : '复制 Ticket'}
              </button>
              <button type="button" onClick={handleConfirmTicket} className="btn-base btn-primary">
                <CheckCircle2 className="h-4 w-4" />
                我已牢记，继续主持
              </button>
            </div>
          </div>
        </HostDialog>
      ) : null}

      {closeAction ? (
        <HostDialog
          labelledby="close-room-title"
          onDismiss={handleDismissCloseDialog}
          className="w-full max-w-md overflow-hidden"
        >
          <div className="border-b border-[var(--border)] px-5 py-4">
            <p className="text-xs font-semibold tracking-[0.08em] text-rose-600">结束确认</p>
            <h3 id="close-room-title" className="mt-1 text-lg font-semibold text-[var(--text)]">
              确定结束房间？
            </h3>
            <p className="mt-2 text-sm text-[var(--text-soft)]">
              主持人退出也会结束房间。结束后统计与作品都会清除，需要统计请先下载。
            </p>
            <button
              type="button"
              className="btn-base btn-secondary mt-3 w-full"
              disabled={!isConnected || exporting || exportingCheckIn || endingRoom}
              onClick={() => void handleExport()}
            >
              {exporting ? '正在导出…' : '导出匿名统计 CSV'}
            </button>
            <p className="mt-2 text-xs text-[var(--text-soft)]">
              按参与会话统计，含提前离场；不含姓名、链接或作品。导出不会结束房间。
            </p>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <button
                type="button"
                className="btn-base btn-secondary text-xs"
                disabled={!isConnected || exporting || exportingCheckIn || endingRoom}
                onClick={() => void handleExportReport('md')}
              >
                导出共创报告 (MD)
              </button>
              <button
                type="button"
                className="btn-base btn-secondary text-xs"
                disabled={!isConnected || exporting || exportingCheckIn || endingRoom}
                onClick={() => void handleExportReport('html')}
              >
                保存完整成果 (HTML)
              </button>
            </div>
            <div className="mt-2">
              <CheckInExportButton disabled={endingRoom || exporting} onBusyChange={setExportingCheckIn} />
            </div>
            <p className="mt-1 text-xs" role="status">
              {isConnected ? exportMessage : '网络已断开，重连后可导出。'}
            </p>
            <label className="mt-3 flex cursor-pointer items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-5 text-amber-900">
              <input
                type="checkbox"
                className="mt-1 shrink-0"
                checked={closeSavedConfirmed}
                onChange={(event) => setCloseSavedConfirmed(event.target.checked)}
              />
              我已保存需要保留的报告与反馈，理解结束后会清除当前房间。个人改进单需由参与者各自保存。
            </label>
          </div>
          <div className="flex items-center justify-end gap-2 px-5 py-3">
            <button
              type="button"
              autoFocus
              onClick={handleDismissCloseDialog}
              className="btn-base btn-secondary h-9 rounded-md px-3 text-sm"
            >
              返回房间
            </button>
            <button
              type="button"
              onClick={() => void handleConfirmEndRoom()}
              className="btn-base btn-danger-soft h-9 rounded-md px-3 text-sm disabled:cursor-not-allowed disabled:opacity-50"
              disabled={endingRoom || exporting || exportingCheckIn || !closeSavedConfirmed}
            >
              {endingRoom ? '结束中...' : '确认结束'}
            </button>
          </div>
        </HostDialog>
      ) : null}
    </div>
  );
}

function resolveShareAddress(lanUrls: readonly string[]): string {
  for (const candidate of lanUrls) {
    const address = candidate.trim();
    try {
      const url = new URL(address);
      if ((url.protocol === 'http:' || url.protocol === 'https:') && !isLoopbackShareAddress(address)) {
        return address;
      }
    } catch {}
  }
  return typeof window !== 'undefined' ? window.location.origin : '';
}

function HostDialog({
  labelledby,
  onDismiss,
  className,
  children,
}: {
  labelledby: string;
  onDismiss: () => void;
  className: string;
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const previouslyFocusedRef = useRef<Element | null>(
    typeof document !== 'undefined' ? document.activeElement : null,
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previouslyFocused = previouslyFocusedRef.current;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
      if (previouslyFocused instanceof HTMLElement && previouslyFocused.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, []);

  function dismiss() {
    dialogRef.current?.close();
    onDismiss();
  }

  return (
    <dialog
      ref={dialogRef}
      className={`dialog-panel ${className}`}
      aria-labelledby={labelledby}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      {children}
    </dialog>
  );
}
