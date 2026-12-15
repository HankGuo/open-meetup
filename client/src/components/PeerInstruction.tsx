import { useEffect, useRef, useState } from 'react';
import { ArrowRight, MessagesSquare } from 'lucide-react';
import { useMeeting } from '../context/MeetingContext';
import { request } from '../checkIn';
import { compareResponses, peerCsv, type PeerStats } from '../peer';
import type { PeerView } from '../types';
import { downloadCsv } from '../utils/outcomes';
import './peer.css';

const labels = { first: '独立作答', discuss: '交换理由', second: '再次选择', reveal: '全场对照' };
const next = { first: '锁票，开始讨论', discuss: '开启复投', second: '公布对照', reveal: '结束本题' };
const template = [
  'AI 写了一封客户邮件，下一步怎么做？',
  '自动发给客户',
  '先核对事实和收件人',
  '再生成一个版本',
  '',
];

function PeerHeader({ view }: { view: PeerView }) {
  return (
    <>
      <ol className="peer-steps" aria-label="同题再投进度">
        {Object.entries(labels).map(([key, label], i) => (
          <li key={key} aria-current={key === view.stage ? 'step' : undefined}>
            {i + 1} · {label}
          </li>
        ))}
      </ol>
      <h3 className="peer-prompt">{view.prompt}</h3>
    </>
  );
}

function Comparison({ view }: { view: PeerView }) {
  const report = compareResponses(view);
  if (!report)
    return (
      <p className="peer-muted" role="status">
        至少一轮不足 3 票。本题不公开分布，也不导出。
      </p>
    );
  return (
    <section className="peer-comparison" aria-label="两轮选择对照">
      <div className="peer-key">
        <span>初投 {report.n1} 票</span>
        <span>复投 {report.n2} 票</span>
      </div>
      {report.rows.map((row) => (
        <div key={row.key} className="peer-row">
          <div className="peer-split">
            <strong>
              {row.key} · {row.label}
            </strong>
            <small>
              {row.change > 0 ? '+' : ''}
              {row.change} 个百分点
            </small>
          </div>
          {[row.a, row.b].map((value, i) => (
            <div key={i} className="peer-line">
              <span>{i ? '复投' : '初投'}</span>
              <div aria-hidden="true">
                <i style={{ width: value + '%' }} />
              </div>
              <b>
                {i ? row.after : row.before} 票 · {value.toFixed(1)}%
              </b>
            </div>
          ))}
        </div>
      ))}
      <p className="peer-muted">两轮参与者可能不同。比较的是全场选择占比，不能推断谁改了答案。</p>
    </section>
  );
}

function Options({ view }: { view: PeerView }) {
  return (
    <ol>
      {view.options.map((s, i) => (
        <li key={s} className="peer-item">
          <b>{'ABCD'[i]}</b>
          {s}
        </li>
      ))}
    </ol>
  );
}

export function ParticipantPeer({ view }: { view: PeerView }) {
  const { isConnected, answeredPeer, recordPeerAnswer } = useMeeting();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [minimized, setMinimized] = useState(false);
  const answered = answeredPeer === view.id + ':' + view.stage;
  async function vote(option: number) {
    setBusy(true);
    setError('');
    try {
      const { ballot } = await request<{ ballot: string }>('peer:vote', {
        id: view.id,
        stage: view.stage,
        option,
      });
      recordPeerAnswer(ballot);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="peer peer-vote" aria-label="同题再投">
      <div className="peer-split">
        <strong aria-live="polite">
          第 {view.id} 题 · {labels[view.stage]}
        </strong>
        <button className="peer-link" type="button" onClick={() => setMinimized(!minimized)}>
          {minimized ? '展开' : '收起'}
        </button>
      </div>
      {!minimized && (
        <>
          <h3 className="peer-prompt">{view.prompt}</h3>
          {view.stage === 'reveal' ? (
            <Comparison view={view} />
          ) : view.stage === 'discuss' ? (
            <>
              <p className="peer-notice">先和邻座交换理由，说说什么能让你改变选择。等主持人开启复投。</p>
              <Options view={view} />
            </>
          ) : answered ? (
            <p role="status" className="peer-notice">
              本轮已投。两轮完成后再看全场对照。
            </p>
          ) : (
            <>
              <p className="peer-muted">可跳过。点击即提交，本轮不可更改。</p>
              {view.options.map((s, i) => (
                <button
                  key={s}
                  className="peer-item"
                  type="button"
                  disabled={busy || !isConnected}
                  onClick={() => void vote(i)}
                >
                  <b>{'ABCD'[i]}</b>
                  {s}
                </button>
              ))}
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </section>
  );
}

export function PeerLauncher() {
  const { peer } = useMeeting();
  const [visible, setVisible] = useState(false);
  return (
    <div className="peer-launch">
      <button type="button" aria-label="同题再投" onClick={() => setVisible(true)}>
        <MessagesSquare size={18} />
        同题再投
        <span>{peer ? '第 ' + peer.id + ' 题 · ' + labels[peer.stage] : '先投票，再讨论，最后对照'}</span>
        <ArrowRight size={15} />
      </button>
      {visible && <HostPeer onDismiss={() => setVisible(false)} />}
    </div>
  );
}

function HostPeer({ onDismiss }: { onDismiss: () => void }) {
  const { peer, isConnected, openCheckInRound } = useMeeting();
  const dialog = useRef<HTMLDialogElement>(null);
  const [stats, setStats] = useState<PeerStats | null>(null);
  const [draft, setDraft] = useState(['', '', '', '', '']);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmStop, setConfirmStop] = useState(false);
  const [statsError, setStatsError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const id = peer?.id,
    stage = peer?.stage;
  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    async function sync() {
      try {
        const result = await request<PeerStats>('peer:stats');
        if (live) {
          setStats(result);
          setStatsError(false);
        }
      } catch {
        if (live) setStatsError(true);
      } finally {
        if (live && (stage === 'first' || stage === 'second')) timer = window.setTimeout(sync, 1500);
      }
    }
    if (isConnected) void sync();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [isConnected, id, stage, refresh]);
  async function act(action: 'start' | 'advance' | 'stop') {
    setBusy(true);
    setError('');
    setConfirmStop(false);
    const [prompt, ...labels] = draft;
    if (action === 'start' && !labels[2].trim() && labels[3].trim()) {
      setBusy(false);
      setError('请先填写选项 C，保持复投前后的选项序号一致。');
      return;
    }
    try {
      await request(
        'peer:' + action,
        action === 'start'
          ? { id: stats?.next, draft: { prompt, options: labels.filter((s) => s.trim()) } }
          : { id, stage },
      );
      if (action === 'start') setDraft(['', '', '', '', '']);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      setRefresh((r) => r + 1);
    }
  }
  const count = stats?.current?.id === id ? stats?.current : null;
  const reports = stats?.history.filter((r) => compareResponses(r)) ?? [];
  const waiting = busy || !isConnected;
  return (
    <dialog ref={dialog} className="peer peer-host" aria-labelledby="peer-title" onCancel={onDismiss}>
      <div className="peer-split">
        <h2 id="peer-title">同题再投</h2>
        <button className="peer-link" type="button" onClick={onDismiss}>
          返回现场
        </button>
      </div>
      {peer ? (
        <div>
          <PeerHeader view={peer} />
          {peer.stage === 'reveal' ? (
            <Comparison view={peer} />
          ) : (
            <>
              <div className="peer-notice" role="status">
                {peer.stage === 'discuss' ? (
                  '暂停收票。请两人一组，分别讲讲选择的理由。'
                ) : (
                  <>
                    {statsError || !count
                      ? '正在同步票数…'
                      : '本轮已收 ' + (peer.stage === 'first' ? count.first : count.second) + ' 票'}
                    <p>两轮各满 3 票才可展示对照。公布前只显示总数。</p>
                  </>
                )}
              </div>
              <Options view={peer} />
            </>
          )}
          <div className="peer-buttons">
            <button
              type="button"
              className="peer-primary"
              disabled={waiting}
              onClick={() => void act(peer.stage === 'reveal' ? 'stop' : 'advance')}
            >
              {next[peer.stage]}
              <ArrowRight size={18} />
            </button>
            {peer.stage !== 'reveal' && (
              <button
                type="button"
                className="peer-link"
                disabled={waiting}
                onClick={() => setConfirmStop(!confirmStop)}
              >
                {confirmStop ? '继续本题' : '停止本题'}
              </button>
            )}
          </div>
          {confirmStop && (
            <button type="button" className="peer-link" disabled={waiting} onClick={() => void act('stop')}>
              确认停止且不公布结果
            </button>
          )}
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void act('start');
          }}
        >
          <p className="peer-muted">
            发一道选择题，先独立投票，再交流理由、重新选择。两轮各满 3 票才展示对照。
          </p>
          <button type="button" className="peer-link" onClick={() => setDraft(template)}>
            填入工作坊示例
          </button>
          {draft.map((value, i) => (
            <label key={i} className="peer-input">
              <span>{i ? 'ABCD'[i - 1] : '题目'}</span>
              <input
                aria-label={i ? '选项 ' + 'ABCD'[i - 1] : '题目'}
                maxLength={i ? 60 : 140}
                required={i < 3}
                value={value}
                placeholder={i === 0 ? '问题会同步到所有参与者的屏幕' : i < 3 ? '输入选项' : '可选'}
                onChange={(event) => setDraft(draft.map((s, j) => (j === i ? event.target.value : s)))}
              />
            </label>
          ))}
          {openCheckInRound !== null && <p role="alert">请先结束进度检查。</p>}
          {stats && stats.next > 12 && <p role="status">已达到本场 12 题上限。</p>}
          <button
            type="submit"
            className="peer-primary"
            disabled={waiting || !!stats?.current || !stats || stats.next > 12 || openCheckInRound !== null}
          >
            开始独立投票
            <ArrowRight size={18} />
          </button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {(!isConnected || statsError) && (
        <button
          className="peer-link"
          type="button"
          disabled={!isConnected}
          onClick={() => setRefresh((r) => r + 1)}
        >
          {isConnected ? '同步失败，重试' : '连接已断开'}
        </button>
      )}
      {reports.length > 0 && (
        <div className="peer-history">
          <button type="button" className="peer-link" onClick={() => downloadCsv(peerCsv(reports), 'peer')}>
            下载对照 CSV（{reports.length} 题）
          </button>
          <p className="peer-muted">只含题次、选项编号和票数统计。请在结束房间前下载。</p>
          {reports
            .filter((r) => r.id !== id)
            .map((r) => (
              <details key={r.id}>
                <summary>
                  第 {r.id} 题 · {r.prompt}
                </summary>
                <Comparison view={r} />
              </details>
            ))}
        </div>
      )}
    </dialog>
  );
}
