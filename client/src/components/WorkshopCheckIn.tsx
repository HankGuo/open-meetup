import { useEffect, useRef, useState } from 'react';
import { answerCheckIn, buildCheckInCsv, hostCheckIn } from '../checkIn';
import { useMeeting } from '../context/MeetingContext';
import type { CheckInChoice, CheckInRound } from '../types';
import { downloadCsv } from '../utils/outcomes';

const choices: Array<{ key: CheckInChoice; label: string }> = [
  { key: 'ready', label: '可以继续' },
  { key: 'moreTime', label: '还需要时间' },
  { key: 'help', label: '需要帮助' },
];

export function ParticipantCheckIn({ round }: { round: number }) {
  const { answeredCheckInRound, isConnected, recordCheckInAnswer } = useMeeting();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function answer(choice: CheckInChoice) {
    setBusy(true);
    setError('');
    try {
      const response = await answerCheckIn(round, choice);
      recordCheckInAnswer(response.round);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const answered = answeredCheckInRound === round;
  return (
    <section className="app-card mx-3 mb-3 shrink-0 p-3" aria-label="工作坊进度检查">
      <h2 className="text-sm font-semibold">当前步骤可以继续了吗？</h2>
      {answered ? (
        <p className="mt-1 text-sm" role="status">
          已记录本轮答复。
        </p>
      ) : (
        <>
          <p className="mb-2 text-xs text-[var(--text-soft)]">可跳过。主持人只看到汇总，不看到你选了什么。</p>
          <div className="flex flex-wrap gap-2">
            {choices.map(({ key, label }) => (
              <button
                className="btn-base btn-secondary min-h-11 disabled:opacity-50"
                key={key}
                type="button"
                disabled={!isConnected || busy}
                onClick={() => void answer(key)}
              >
                {label}
              </button>
            ))}
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="mt-1 text-sm text-[var(--danger)]">
          {error}
        </p>
      )}
    </section>
  );
}

export function CheckInExportButton({
  disabled,
  onBusyChange,
}: {
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
}) {
  const { isConnected } = useMeeting();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function download() {
    setBusy(true);
    onBusyChange?.(true);
    setMessage('');
    try {
      const rounds = await hostCheckIn('list');
      if (rounds.length === 0) {
        setMessage('本场没有发起过进度检查。');
      } else {
        downloadCsv(buildCheckInCsv(rounds), 'check-in');
        setMessage('已发起下载，请确认文件已保存。');
      }
    } catch (cause) {
      setMessage((cause as Error).message);
    } finally {
      setBusy(false);
      onBusyChange?.(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="btn-base btn-secondary min-h-11 disabled:opacity-50"
        disabled={disabled || busy || !isConnected}
        onClick={() => void download()}
      >
        下载进度检查 CSV
      </button>
      {message && (
        <p role="status" className="mt-1 text-xs">
          {message}
        </p>
      )}
    </>
  );
}

export function HostCheckIn({ onDismiss }: { onDismiss: () => void }) {
  const { openCheckInRound, isConnected } = useMeeting();
  const dialog = useRef<HTMLDialogElement>(null);
  const [rounds, setRounds] = useState<CheckInRound[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = typeof openCheckInRound === 'number';

  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    return () => modal?.close();
  }, []);
  useEffect(() => {
    let mounted = true;
    if (isConnected)
      hostCheckIn('list')
        .then((data) => {
          if (mounted) setRounds(data);
        })
        .catch((cause) => {
          if (mounted) setError(cause.message);
        });
    return () => {
      mounted = false;
    };
  }, [isConnected]);

  async function update(action: 'list' | 'open' | 'close') {
    setBusy(true);
    setError('');
    try {
      setRounds(await hostCheckIn(action, openCheckInRound ?? undefined));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="dialog-panel w-[min(94vw,32rem)] bg-[var(--panel)] p-5 text-[var(--text)]"
      aria-labelledby="host-check-in-title"
      onCancel={onDismiss}
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id="host-check-in-title" className="text-lg font-semibold">
          进度检查
        </h2>
        <button type="button" className="btn-base btn-secondary min-h-11" onClick={onDismiss}>
          返回工作坊
        </button>
      </div>
      <p className="my-3 text-sm text-[var(--text-soft)]">
        发起后，参与者会看到一道可跳过的问题。每会话每轮限答一次，只汇总，不记录选项与姓名的对应关系。
        {active && '返回工作坊不会关闭当前检查。'}
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn-base btn-primary min-h-11 disabled:opacity-50"
          disabled={!isConnected || busy}
          onClick={() => void update(active ? 'close' : 'open')}
        >
          {active ? '结束本轮' : '发起进度检查'}
        </button>
        <button
          type="button"
          className="btn-base btn-secondary min-h-11 disabled:opacity-50"
          disabled={!isConnected || busy}
          onClick={() => void update('list')}
        >
          刷新汇总
        </button>
      </div>
      {error && (
        <p className="mt-2 text-sm text-[var(--danger)]" role="alert">
          {error}
        </p>
      )}
      <div className="my-3 max-h-[35vh] overflow-auto" aria-live="polite">
        {rounds.length === 0 && <p className="text-sm">还没有进度检查。</p>}
        {rounds
          .slice()
          .reverse()
          .map((round) => (
            <section key={round.round} className="app-card mb-2 p-3">
              <h3 className="text-sm font-semibold">
                第 {round.round} 轮 · {round.open ? '进行中' : '已结束'}
              </h3>
              <p className="mt-1 text-sm">答复 {round.ready + round.moreTime + round.help} 份</p>
              <ul className="mt-1 flex flex-wrap gap-3 text-sm">
                {choices.map(({ key, label }) => (
                  <li key={key}>
                    {label} {round[key]}
                  </li>
                ))}
              </ul>
            </section>
          ))}
      </div>
      {rounds.length > 0 && <CheckInExportButton disabled={busy} />}
    </dialog>
  );
}
