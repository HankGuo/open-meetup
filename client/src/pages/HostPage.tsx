import { TrialLab } from '../components/TrialLab';
import { PeerLauncher } from '../components/PeerInstruction';
import { CoCreateReportDialog, downloadCoCreateReport } from '../components/CoCreateReportDialog';
import { useEffect, useState } from 'react';
import { useMeeting } from '../context/MeetingContext';
import { MeetingStage } from '../components/MeetingStage';
import { CheckInExportButton, HostCheckIn } from '../components/WorkshopCheckIn';
import { HostControls } from '../components/HostControls';
import { HostSetupBoard } from '../components/HostSetupBoard';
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

export function HostPage() {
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
  const [closeAction, setCloseAction] = useState<'leave' | 'end' | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportingCheckIn, setExportingCheckIn] = useState(false);
  const [exportMessage, setExportMessage] = useState('');
  const [checkInVisible, setCheckInVisible] = useState(false);
  const [reportVisible, setReportVisible] = useState(false);
  const [endingRoom, setEndingRoom] = useState(false);
  const shareAddress = typeof window !== 'undefined' ? window.location.origin : '';

  useEffect(() => {
    setCopied(false);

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
    setCloseAction('end');
  }

  function handleRequestLeaveRoom() {
    setExportMessage('');
    setCloseAction('leave');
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
    setExporting(true);
    setExportMessage('');
    try {
      await downloadCoCreateReport(roomCode || 'current', format, myTicket);
      setExportMessage(
        format === 'html'
          ? '已下载独立单文件 HTML 共创报告，请确认保存后再结束。'
          : '已下载 Markdown 共创报告，请确认保存后再结束。',
      );
    } catch {
      setExportMessage('导出共创报告失败，请确认连接后重试。');
    } finally {
      setExporting(false);
    }
  }

  async function handleConfirmEndRoom() {
    if (endingRoom || exporting || exportingCheckIn) {
      return;
    }
    setEndingRoom(true);
    const success = closeAction === 'leave' ? await leaveRoom() : await endRoom();
    if (!success) {
      setEndingRoom(false);
      return;
    }
    setCloseAction(null);
    setEndingRoom(false);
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
      window.setTimeout(() => {
        setCopied(false);
      }, 1800);
    } catch {
      setCopied(false);
    }
  }

  async function handleCopyShareAddress() {
    if (!shareAddress) {
      return;
    }
    try {
      await navigator.clipboard.writeText(shareAddress);
      setCopiedShareAddress(true);
      window.setTimeout(() => {
        setCopiedShareAddress(false);
      }, 1800);
    } catch {
      setCopiedShareAddress(false);
    }
  }

  function handleConfirmTicket() {
    if (!myTicket) {
      return;
    }

    try {
      localStorage.setItem(STORAGE_KEYS.ticketAcknowledged, myTicket);
    } catch {}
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
          onCopyShareAddress={() => void handleCopyShareAddress()}
          ticketCode={myTicket}
          copiedTicket={copied}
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
        <div className="dialog-overlay fixed inset-0 z-[70] flex items-center justify-center p-4">
          <div
            className="dialog-panel w-full max-w-xl overflow-hidden"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="border-b border-[var(--border)] px-6 py-4">
              <p className="text-xs font-semibold tracking-[0.08em] text-[var(--accent)]">重要提醒</p>
              <h2 className="mt-1 text-2xl font-bold text-[var(--text)]">请务必牢记你的 Ticket</h2>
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

              <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:justify-end">
                <button type="button" onClick={handleCopyTicket} className="btn-base btn-secondary">
                  <Copy className="h-4 w-4" />
                  {copied ? '已复制到剪贴板' : '复制 Ticket'}
                </button>
                <button type="button" onClick={handleConfirmTicket} className="btn-base btn-primary">
                  <CheckCircle2 className="h-4 w-4" />
                  我已牢记，继续主持
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {closeAction ? (
        <div className="dialog-overlay fixed inset-0 z-[72] flex items-center justify-center p-4">
          <div
            className="dialog-panel w-full max-w-md overflow-hidden"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="border-b border-[var(--border)] px-5 py-4">
              <p className="text-xs font-semibold tracking-[0.08em] text-rose-600">结束确认</p>
              <h3 className="mt-1 text-lg font-semibold text-[var(--text)]">确定结束房间？</h3>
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
                  导出共创报告 (HTML)
                </button>
              </div>
              <div className="mt-2">
                <CheckInExportButton disabled={endingRoom || exporting} onBusyChange={setExportingCheckIn} />
              </div>
              <p className="mt-1 text-xs" role="status">
                {isConnected ? exportMessage : '网络已断开，重连后可导出。'}
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 px-5 py-3">
              <button
                type="button"
                onClick={() => setCloseAction(null)}
                className="btn-base btn-secondary h-9 rounded-md px-3 text-sm"
                disabled={endingRoom || exporting || exportingCheckIn}
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmEndRoom()}
                className="btn-base btn-danger-soft h-9 rounded-md px-3 text-sm disabled:cursor-not-allowed disabled:opacity-50"
                disabled={endingRoom || exporting || exportingCheckIn}
              >
                {endingRoom ? '结束中...' : '确认结束'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
