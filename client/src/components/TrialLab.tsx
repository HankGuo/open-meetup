import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { readLabDraft, writeLabDraft } from '../labDraft';
import { ClipboardCheck, ArrowRight, Check, X } from 'lucide-react';
import type { LabView, Mission, Receipt } from '../../../server/src/labProtocol';
import { request } from '../checkIn';
import { useMeeting } from '../context/MeetingContext';
import { coverageSummary, labCsv, labDebriefHtml, ownReport } from '../lab';
import { downloadCsv } from '../utils/outcomes';
import './trial-lab.css';

const labels = { collect: '登记展位', trial: '交叉体验', repair: '改版复验', closed: '带走反馈' };
type Actions = { send: (action: string, data?: Record<string, unknown>) => Promise<void>; busy: boolean };
type Panel = Actions & { view: LabView };
const tag = (n: number) => 'P' + String(n).padStart(2, '0');

export function TrialLab() {
  const { myUserId, myRole, lab } = useMeeting();
  const [visible, setVisible] = useState(false);
  if (myRole !== 'host' && !lab) return null;
  const active = lab && lab.stage !== 'closed';
  return (
    <div className="lab-bar">
      <button
        type="button"
        className={active ? 'live' : ''}
        aria-label="验收工坊"
        onClick={() => setVisible(true)}
      >
        <ClipboardCheck size={18} />
        验收工坊
        <span>{lab ? labels[lab.stage] : '分配互测 · 卡点复验'}</span>
        <ArrowRight size={16} />
      </button>
      {visible && <LabDialog key={myUserId} onDismiss={() => setVisible(false)} />}
    </div>
  );
}

function LabDialog({ onDismiss }: { onDismiss: () => void }) {
  const { myRole, isConnected, lab, peer, openCheckInRound } = useMeeting();
  const [snapshot, setSnapshot] = useState<LabView | null | undefined>(undefined);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const serial = useRef(0);
  const host = myRole === 'host';
  const stage = lab?.stage,
    round = lab?.round;
  const current = snapshot?.round === round && snapshot?.stage === stage ? snapshot : undefined;
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);
  useEffect(() => {
    let live = true;
    let timer: number;
    async function read() {
      const id = ++serial.current;
      try {
        const view = await request<LabView | null>('lab:view');
        if (live && id === serial.current) {
          setSnapshot(view);
          setStale(false);
        }
      } catch {
        if (live && id === serial.current) setStale(true);
      } finally {
        if (live) timer = window.setTimeout(read, host ? 1700 : 3100);
      }
    }
    if (!busy && isConnected) void read();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [host, isConnected, stage, round, busy]);
  async function send(action: string, data: Record<string, unknown> = {}) {
    if (busy || !isConnected) return;
    setBusy(true);
    setError('');
    ++serial.current;
    try {
      const view = await request<LabView>('lab:' + action, { round, stage, ...data });
      setSnapshot(view);
      setStale(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const controls = { send, busy: busy || !isConnected || stale };
  const other = peer || openCheckInRound !== null;
  return (
    <dialog className="lab" ref={dialog} aria-label="现场验收工坊" onCancel={onDismiss}>
      <header>
        <div>
          <small>FIELD LAB{round ? '  /  ' + String(round).padStart(2, '0') : ''}</small>
          <h2>现场验收工坊</h2>
        </div>
        <button type="button" aria-label="返回现场" onClick={onDismiss}>
          <X size={21} />
        </button>
      </header>
      {(error || !isConnected || stale) && (
        <p role="alert" className="lab-warn">
          {!isConnected || stale ? '连接中断，显示上次结果。恢复后自动同步。' : error}
        </p>
      )}
      {current ? (
        <div key={current.round + current.stage}>
          <ol aria-label="现场互测进度">
            {Object.entries(labels).map(([s, title]) => (
              <li key={s} aria-current={s === stage ? 'step' : undefined}>
                {title}
              </li>
            ))}
          </ol>
          <h3>{current.brief}</h3>
          {host ? <Facilitator {...controls} view={current} /> : <Participant {...controls} view={current} />}
        </div>
      ) : (
        snapshot !== null && <p role="status">同步中…</p>
      )}
      {host &&
        (current?.stage === 'closed' || current === null) &&
        (other ? <p>请先结束进度检查或投票。</p> : <Setup {...controls} previous={round ?? 0} />)}
    </dialog>
  );
}

function Setup({ send, busy, previous }: Actions & { previous: number }) {
  const [target, setTarget] = useState(1);
  const [brief, setBrief] = useState('把你的原型交给邻桌，让他们独立完成一件事。');
  const [replace, setReplace] = useState(false);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void send('open', { round: previous + 1, brief, target, replace });
      }}
    >
      <h3>{previous ? '再开一轮' : '让每份作品都有人用'}</h3>
      <p>一人登记一个展位，互测不评名次。冻结任务后随机轮换，卡住的步骤改完由原体验者再试。</p>
      <label>
        本轮挑战
        <input required maxLength={140} value={brief} onChange={(e) => setBrief(e.target.value)} />
      </label>
      <label>
        每个展位由几人独立体验？
        <select value={target} onChange={(e) => setTarget(Number(e.target.value))}>
          {[1, 2, 3].map((n) => (
            <option value={n} key={n}>
              {n} 人 · 至少 {n + 1} 份作品
            </option>
          ))}
        </select>
      </label>
      {previous > 0 && (
        <label className="lab-tick">
          <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
          已提醒所有人保存，允许清除上一轮的个人反馈及汇总
        </label>
      )}
      <button className="primary" disabled={busy || !brief.trim() || (previous > 0 && !replace)}>
        开放登记
        <ArrowRight size={16} />
      </button>
    </form>
  );
}

function Facilitator({ view, send, busy }: Panel) {
  const [confirm, setConfirm] = useState('');
  const [message, setMessage] = useState('');
  const report = view.report!;
  const { rows, online } = report;
  const { stage, target } = view;
  const totals = coverageSummary(rows, target);
  const ready = rows.length > target && online === rows.length;
  const trial = stage === 'trial';
  const repair = stage === 'repair';
  const collect = stage === 'collect';
  const status = collect
    ? [
        [rows.length, '已登记作品'],
        [online, '展位在线'],
        [totals.target, '计划互测'],
      ]
    : [
        [totals.received + ' / ' + totals.target, '已收初测'],
        [totals.blocked, '首次卡住'],
        [totals.resolved + ' / ' + totals.blocked, '复验通过'],
      ];
  return (
    <>
      <section className="lab-stats" aria-label="本轮概览">
        {status.map(([v, title]) => (
          <div key={title}>
            <strong>{v}</strong>
            <small>{title}</small>
          </div>
        ))}
      </section>
      {collect ? (
        <p>
          每份作品需要 {target} 人互测，不分配自己的任务。
          {!ready ? '须至少 ' + (target + 1) + ' 份，且全部展位在线。' : '发放后任务和标准锁定。'}
        </p>
      ) : (
        <>
          <p>
            已改 {totals.changed} · 复验 {totals.repeated} · 仍未证实解决 {totals.blocked - totals.resolved} ·
            已退出 {totals.withdrawn}。缺失不计通过。
          </p>
          {trial && (
            <div className="lab-rescue">
              <p>
                离线待补 {totals.stranded} · 志愿者在线 {report.helpers} · 已补 {report.replacements}
              </p>
              <button type="button" disabled={busy || !totals.stranded} onClick={() => void send('rescue')}>
                给离线任务补位
              </button>
              <small>仅转派未提交的初测，每人最多多接一份。找不到替代者时保留缺口。</small>
            </div>
          )}
          <details open={stage !== 'closed'}>
            <summary>展位覆盖 · {rows.length} 份</summary>
            <div className="lab-sheet">
              <table>
                <thead>
                  <tr>
                    <th>展位</th>
                    <th>初测</th>
                    <th>卡住</th>
                    <th>已改</th>
                    <th>复验通过</th>
                  </tr>
                </thead>
                <tbody>
                  {[...rows]
                    .sort((a, b) => a.received - b.received || a.number - b.number)
                    .map((r) => (
                      <tr key={r.number}>
                        <td>
                          {tag(r.number)}
                          {r.withdrawn ? ' 退出' : ''}
                        </td>
                        <td className={r.received < target ? 'warn' : ''}>
                          {r.received}/{target}
                        </td>
                        <td>{r.blocked}</td>
                        <td>{r.changed}</td>
                        <td>{r.blocked ? r.resolved + '/' + r.blocked : '—'}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
      {confirm ? (
        <section className="lab-warn">
          <strong>
            {confirm === 'reveal' ? '公开反馈给作者后，不能再提交初测。' : '结束后不能再写反馈或复验。'}
          </strong>
          <p>
            初测缺口 {totals.target - totals.received}；未复验的卡点 {totals.blocked - totals.repeated}。
          </p>
          <div className="lab-actions">
            <button type="button" className="primary" disabled={busy} onClick={() => void send(confirm)}>
              {confirm === 'reveal' ? '确认进入复验' : '确认结束本轮'}
            </button>
            <button type="button" onClick={() => setConfirm('')}>
              返回
            </button>
          </div>
        </section>
      ) : (
        <div className="lab-actions">
          {collect && (
            <button
              type="button"
              className="primary"
              disabled={busy || !ready}
              onClick={() => void send('dispatch')}
            >
              冻结任务并分配
            </button>
          )}
          {trial && (
            <button type="button" className="primary" disabled={busy} onClick={() => setConfirm('reveal')}>
              发回反馈，开始复验
            </button>
          )}
          {stage !== 'closed' && (
            <button
              type="button"
              className={repair ? 'primary' : ''}
              disabled={busy}
              onClick={() => setConfirm('close')}
            >
              结束互测
            </button>
          )}
          {stage === 'closed' && (
            <>
              <button
                type="button"
                className="primary"
                onClick={() => {
                  try {
                    saveLabFile(
                      labDebriefHtml(view),
                      'open-meetup-debrief-' + view.round + '.html',
                      'text/html',
                    );
                    setMessage('已请求下载离线报告，请检查文件。');
                  } catch {
                    setMessage('导出失败，请重试。');
                  }
                }}
              >
                下载离线交接报告
              </button>
              <button
                type="button"
                onClick={() => {
                  try {
                    downloadCsv(labCsv(view), 'lab');
                    setMessage('已请求下载，请检查文件。');
                  } catch {
                    setMessage('导出失败，请重试。');
                  }
                }}
              >
                下载汇总 CSV
              </button>
            </>
          )}
        </div>
      )}
      {message && <p role="status">{message}</p>}
      <p>主持台不展示评语和身份。结果为参与者自报；非独立质量证明。请在结束房间前保存。</p>
    </>
  );
}

function useLabDraft<T>(key: string, fallback: T): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => readLabDraft(key, fallback));
  useEffect(() => {
    setValue(readLabDraft(key, fallback));
  }, [key, fallback]);
  useEffect(() => {
    writeLabDraft(key, value);
  }, [key, value]);
  return [value, setValue];
}

function Enroll({ view, send, busy }: Panel) {
  const { myUserId } = useMeeting();
  const [station, setStation] = useLabDraft(`${myUserId}:${view.round}:station`, view.own?.station ?? '');
  const [goal, setGoal] = useLabDraft(`${myUserId}:${view.round}:goal`, view.own?.goal ?? '');
  const [expected, setExpected] = useLabDraft(`${myUserId}:${view.round}:expected`, view.own?.expected ?? '');
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void send('enroll', { station, goal, expected });
      }}
    >
      {view.own && <strong className="lab-pill">{tag(view.own.number)} 已登记 · 等待分配</strong>}
      <label>
        展位名称和位置
        <input
          required
          maxLength={50}
          placeholder="靠窗 3 号桌 · 记账助手"
          value={station}
          onChange={(e) => setStation(e.target.value)}
        />
      </label>
      <label>
        交给别人做的一件事
        <textarea
          required
          maxLength={140}
          placeholder="用样例小票记一笔午餐并导出"
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
        />
      </label>
      <label>
        怎样才算完成？
        <textarea
          required
          maxLength={140}
          placeholder="表格含今天日期、午餐分类和 26 元"
          value={expected}
          onChange={(e) => setExpected(e.target.value)}
        />
      </label>
      <p>
        这三项只发给分配到的体验者。每人互测 {view.target}{' '}
        份，补位至多多接一份。只用现场样例，不要输入个人资料。
      </p>
      <div className="lab-actions">
        <button className="primary" disabled={busy}>
          {view.own ? '更新任务' : '登记互测'}
        </button>
        {view.own && (
          <button type="button" disabled={busy} onClick={() => void send('withdraw')}>
            撤回
          </button>
        )}
      </div>
    </form>
  );
}

function TestCard({ item, view, busy, send }: Panel & { item: Receipt & { mission: Mission } }) {
  const { myUserId } = useMeeting();
  const [observation, setObservation] = useLabDraft(
    `${myUserId}:${view.round}:${view.stage}:${item.id}:observation`,
    '',
  );
  const [verdict, setVerdict] = useLabDraft(`${myUserId}:${view.round}:${view.stage}:${item.id}:verdict`, '');
  const first = view.stage === 'trial' && !item.trial;
  const repeat = view.stage === 'repair' && item.change && !item.retest;
  return (
    <article>
      <small>
        {tag(item.mission.number)} · {item.mission.station}
      </small>
      <h4>{item.mission.goal}</h4>
      <p>预期：{item.mission.expected}</p>
      {item.trial && (
        <p>
          初测已交 · {item.trial.verdict === 'done' ? '完成' : '卡住'}：{item.trial.observation}
        </p>
      )}
      {item.change && <p className="lab-pill">作者改动：{item.change}</p>}
      {item.retest && (
        <strong>
          复验已交 · {item.retest.verdict === 'done' ? '完成' : '仍卡住'}：{item.retest.observation}
        </strong>
      )}
      {first || repeat ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send(repeat ? 'repeat' : 'record', { job: item.id, verdict, observation });
          }}
        >
          <div className="lab-choice" role="group" aria-label="体验结果">
            <button type="button" aria-pressed={verdict === 'done'} onClick={() => setVerdict('done')}>
              独立完成
            </button>
            <button type="button" aria-pressed={verdict === 'stuck'} onClick={() => setVerdict('stuck')}>
              卡住了
            </button>
          </div>
          <label>
            {repeat ? '复验记录' : '体验记录'}
            <textarea
              maxLength={240}
              value={observation}
              required
              placeholder="做了哪一步？看到了什么？"
              onChange={(e) => setObservation(e.target.value)}
            />
          </label>
          <button className="primary" disabled={busy || !verdict || !observation.trim()}>
            {repeat ? '提交复验' : '提交初测'}
            <Check size={16} />
          </button>
        </form>
      ) : !item.trial ? (
        <p>未提交，已停止初测。</p>
      ) : item.trial.verdict === 'stuck' && view.stage === 'repair' && !item.change ? (
        <p>等待作者记录改动。</p>
      ) : null}
    </article>
  );
}

function Issue({ item, view, busy, send }: Panel & { item: Receipt }) {
  const { myUserId } = useMeeting();
  const [change, setChange] = useLabDraft(`${myUserId}:${view.round}:${view.stage}:${item.id}:change`, '');
  const stuck = item.trial?.verdict === 'stuck';
  return (
    <article>
      <small>
        反馈 #{item.id} · {stuck ? '卡住了' : '独立完成'}
      </small>
      <h4>{item.trial?.observation}</h4>
      {item.change && <p>已记录改动：{item.change}</p>}
      {item.retest ? (
        <strong>
          原体验者复验 · {item.retest.verdict === 'done' ? '已完成' : '仍卡住'}：{item.retest.observation}
        </strong>
      ) : item.testerLeft ? (
        <p>体验者已离场，无法再复验。</p>
      ) : stuck && !item.change && view.stage === 'repair' ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send('change', { job: item.id, change });
          }}
        >
          <label>
            改动和复验方法
            <textarea
              required
              maxLength={240}
              value={change}
              onChange={(e) => setChange(e.target.value)}
              placeholder="具体改了什么？对方应如何再试？"
            />
          </label>
          <button className="primary" disabled={busy || !change.trim()}>
            请原体验者复验
          </button>
        </form>
      ) : (
        stuck && <p>未证实解决。</p>
      )}
    </article>
  );
}
function saveLabFile(text: string, filename: string, mime: string) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([text], { type: mime + ';charset=utf-8' }));
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
}

function saveOwn(view: LabView) {
  saveLabFile(ownReport(view), 'meetup-' + tag(view.own!.number) + '-notes.txt', 'text/plain');
}
function Participant({ view, busy, send }: Panel) {
  const { stage, own, work = [], inbox = [] } = view;
  if (stage === 'collect') return <Enroll view={view} busy={busy} send={send} />;
  const incoming = stage === 'repair' || stage === 'closed';
  return (
    <>
      {own && (
        <div className="lab-pill">
          {tag(own.number)} · {own.station}
        </div>
      )}
      {!own && !view.helper && stage === 'trial' && (
        <>
          <p>错过登记？加入候补，主持人可把未提交的离线初测转给你。最多 {view.target + 1} 份。</p>
          <button type="button" className="primary" disabled={busy} onClick={() => void send('help')}>
            加入候补
          </button>
        </>
      )}
      {incoming && own && (
        <>
          <h3>
            我的反馈 · {inbox.length} / {view.target}
          </h3>
          {inbox.map((item) => (
            <Issue item={item} view={view} key={item.id} send={send} busy={busy} />
          ))}
          <button type="button" onClick={() => saveOwn(view)}>
            保存个人改进单
          </button>
        </>
      )}
      <h3>我要体验 · {work.length} 份</h3>
      {work.length === 0 && <p>{stage === 'trial' ? '等候主持人分配。' : '暂无记录。'}</p>}
      {work.map((item) => (
        <TestCard item={item} view={view} key={item.id} send={send} busy={busy} />
      ))}
      <p>不要在反馈中写入身份或隐私信息。记录和改动提交后锁定。请在离场前下载个人改进单。</p>
    </>
  );
}
