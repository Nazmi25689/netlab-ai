import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, CheckCircle2, Play, Save, Send, XCircle } from 'lucide-react';
import ConfigPanel from './ConfigPanel';
import LabCanvas, { type CanvasStatus } from './LabCanvas';
import { Badge, Evidence } from './ClassroomShared';
import { simulatePing } from '../engine/simulator';
import { updateDevicePorts } from './canvasUtils';
import { cloneTopology, type Work } from '../engine/classroom';
import type { StudentSession } from '../engine/classroomStore';
import type { Device, PingResult, Topology } from '../engine/types';

type Props = {
  session: StudentSession;
  onSubmit: (work: Work) => Promise<StudentSession>;
  onBack: () => void;
  demo?: boolean;
};

const draftKey = (session: StudentSession) => `netlab.draft.${session.assignmentId}.${session.name}`;

type Draft = { topology: Topology; note: string; log: string[] };

function loadDraft(session: StudentSession): Draft | null {
  try {
    const raw = sessionStorage.getItem(draftKey(session));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Draft & { revision?: number };
    if ((parsed?.revision ?? 0) !== session.submits) return null;
    return parsed?.topology?.devices ? parsed : null;
  } catch {
    return null;
  }
}

export default function StudentLab({ session, onSubmit, onBack, demo }: Props) {
  const { experiment } = session;
  const seed = useMemo<Draft>(() => {
    const draft = loadDraft(session);
    if (draft) return draft;
    if (session.submission)
      return { topology: cloneTopology(session.submission.topology), note: session.submission.note, log: session.submission.log };
    return { topology: cloneTopology(experiment.initial), note: '', log: [] };
  }, [session.assignmentId, session.name, session.submission?.revision]);

  const [topology, setTopology] = useState<Topology>(seed.topology);
  const [note, setNote] = useState(seed.note);
  const [log, setLog] = useState<string[]>(seed.log);
  const [selectedId, setSelectedId] = useState<string>();
  const [srcId, setSrcId] = useState(experiment.initial.devices.find((d) => d.type === 'pc')?.id ?? experiment.initial.devices[0]?.id ?? '');
  const [dstIp, setDstIp] = useState('');
  const [result, setResult] = useState<PingResult>();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const latest = session.submission;
  const history = latest ? [
    { time: latest.time, score: latest.review?.score ?? latest.auto.score, revision: latest.revision },
    ...(latest.previousAttempts ?? []),
  ] : [];
  const end = useMemo(() => session.deadline == null ? undefined
    : performance.now() + session.deadline - (session.serverTime ?? Date.now()), [session.deadline, session.serverTime]);
  const [clock, setClock] = useState(() => performance.now());
  const seconds = end == null ? undefined : Math.max(0, Math.ceil((end - clock) / 1000));
  const expired = seconds === 0;
  useEffect(() => {
    if (end == null || expired || session.closed) return;
    const timer = window.setInterval(() => setClock(performance.now()), 1000);
    return () => window.clearInterval(timer);
  }, [end, expired, session.closed]);
  const [showReference, setShowReference] = useState(false);

  useEffect(() => {
    setTopology(seed.topology);
    setNote(seed.note);
    setLog(seed.log);
    setResult(undefined);
  }, [seed]);

  const selected = topology.devices.find((device) => device.id === selectedId) ?? null;
  const cutLinks = topology.links.filter((link) => link.disabled).length;
  const remaining = experiment.maxSubmits - session.submits;
  const hostIps = useMemo(
    () =>
      topology.devices.flatMap((device) =>
        device.interfaces.filter((iface) => iface.ip).map((iface) => ({ id: device.id, ip: iface.ip! })),
      ),
    [topology],
  );

  const status = useMemo<CanvasStatus>(() => {
    if (!result) return {};
    const map: CanvasStatus = {};
    for (const step of [...result.forward, ...result.return]) map[step.deviceId] = step.status === 'drop' ? 'drop' : 'pass';
    if (result.failure) map[result.failure.deviceId] = 'drop';
    return map;
  }, [result]);

  const bubbles = useMemo(() => {
    if (!result?.failure) return {};
    return { [result.failure.deviceId]: result.failure.humanSummary };
  }, [result]);

  function editDevice(next: Device) {
    setTopology((current) => updateDevicePorts(current, next));
    setLog((current) => [...current, `修改 ${next.name} 配置`].slice(-60));
    setResult(undefined);
  }

  function toggleLink(linkId: string) {
    setTopology((current) => ({
      ...current,
      links: current.links.map((link) => (link.id === linkId ? { ...link, disabled: !link.disabled } : link)),
    }));
    setLog((current) => [...current, `切换链路 ${linkId} 状态`].slice(-60));
    setResult(undefined);
  }

  function runPing() {
    setError('');
    const ping = simulatePing(topology, srcId, dstIp);
    setResult(ping);
    setLog((current) => [...current, `发包测试 ${srcId} → ${dstIp || '(空)'}：${ping.success ? '通' : '不通'}`].slice(-60));
  }

  function saveDraft() {
    try {
      sessionStorage.setItem(draftKey(session), JSON.stringify({ topology, note, log, revision: session.submits }));
      setMessage('进度已保存到本标签页，刷新后可以继续。');
      setError('');
    } catch {
      setError('浏览器存储不可用，进度无法保存，请直接提交。');
    }
  }

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await onSubmit({ topology, note, log });
      try {
        // 提交成功后以服务端保存的版本为准，清掉本地草稿避免回显旧配置
        sessionStorage.removeItem(draftKey(session));
      } catch {
        /* 存储不可用时忽略 */
      }
      setMessage(demo ? '已提交，成绩由本地模拟引擎计算。' : '已提交，成绩由服务端用同一套引擎重新计算。');
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : '提交失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-[1440px] px-3 py-3">
      <header className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2">
        <button
          type="button"
          onClick={onBack}
          className="flex items-center gap-1 rounded border border-line px-2 py-1 text-xs text-ink-muted hover:border-brand hover:text-brand"
        >
          <ArrowLeft size={14} />
          返回作业列表
        </button>
        <strong className="text-sm text-ink">{experiment.title}</strong>
        <Badge tone="muted">
          {experiment.course} · {experiment.group}
        </Badge>
        <Badge tone="brand">学生：{session.name}</Badge>
        {demo && <Badge tone="warn">演示数据</Badge>}
        <span className="ml-auto flex items-center gap-2 text-xs text-ink-muted">
          已提交 {session.submits} / {experiment.maxSubmits} 次 · 限时 {experiment.minutes} 分钟
          {!session.closed && seconds != null && (
            <strong className={seconds <= 60 ? 'text-red-700' : 'text-brand tabular-nums'}>
              {expired ? '时间已到，已停止提交' : `剩余 ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`}
            </strong>
          )}
        </span>
      </header>

      <div className="grid gap-3 lg:grid-cols-[320px_minmax(0,1fr)_360px]">
        <aside className="space-y-3">
          <section className="rounded-lg border border-line bg-surface p-3">
            <h2 className="text-sm font-semibold text-ink">实验要求</h2>
            <p className="mt-1 text-xs leading-relaxed text-ink-muted">{experiment.brief}</p>
            <h3 className="mt-3 text-xs font-semibold text-ink">评分项</h3>
            <ul className="mt-1 space-y-1">
              {experiment.checks.map((check) => (
                <li key={check.label} className="flex justify-between text-xs text-ink-muted">
                  <span>{check.label}</span>
                  <span className="font-mono tabular-nums">{check.points} 分</span>
                </li>
              ))}
            </ul>
            {experiment.hintTexts.length > 0 && (
              <details className="mt-3 rounded border border-line bg-canvas p-2">
                <summary className="cursor-pointer text-xs font-medium text-ink">排查提示</summary>
                <ul className="mt-1 space-y-1 text-xs text-ink-muted">
                  {experiment.hintTexts.map((hint) => (
                    <li key={hint}>{hint}</li>
                  ))}
                </ul>
              </details>
            )}
            {experiment.reference && (
              <div className="mt-3">
                <button
                  type="button"
                  className="rounded border border-line px-2 py-1 text-xs text-ink-muted hover:border-brand hover:text-brand"
                  onClick={() => setShowReference(!showReference)}
                >
                  {showReference ? '收起参考答案' : '查看参考答案'}
                </button>
                {showReference && (
                  <div className="mt-2">
                    <LabCanvas topology={experiment.reference} height="220px" ariaLabel="参考答案拓扑" />
                  </div>
                )}
              </div>
            )}
          </section>

          <section className="rounded-lg border border-line bg-surface p-3">
            <h2 className="text-sm font-semibold text-ink">排错思路</h2>
            <textarea
              value={note}
              maxLength={1500}
              rows={4}
              onChange={(event) => setNote(event.target.value)}
              placeholder="记录你的排查过程：先测了什么、为什么怀疑这里、最后怎么改的。"
              className="mt-2 w-full rounded border border-line bg-white p-2 text-xs text-ink focus:border-brand focus:outline-none"
            />
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={saveDraft}
                className="flex items-center gap-1 rounded border border-line px-2 py-1 text-xs text-ink-muted hover:border-brand hover:text-brand"
              >
                <Save size={13} />
                保存进度
              </button>
              <button
                type="button"
                disabled={busy || expired || session.closed || remaining <= 0}
                onClick={submit}
                className="flex items-center gap-1 rounded bg-brand px-3 py-1 text-xs font-medium text-white hover:bg-brand-hover disabled:opacity-50"
              >
                <Send size={13} />
                {session.submits ? '重新提交' : '提交作业'}
              </button>
            </div>
            {session.closed && <p className="mt-2 text-xs text-danger-deep">本次作业已结束，不能再提交。</p>}
            {remaining <= 0 && !session.closed && (
              <p className="mt-2 text-xs text-danger-deep">已达到提交次数上限。</p>
            )}
            {message && <p className="mt-2 text-xs text-ok-deep">{message}</p>}
            {error && <p className="mt-2 text-xs text-danger-deep">{error}</p>}
          </section>

          {session.submission && (
            <section className="rounded-lg border border-line bg-surface p-3">
              <h2 className="text-sm font-semibold text-ink">
                最近一次成绩 · <span className="font-mono">{session.submission.auto.score}</span> / 100
              </h2>
              <p className="mt-1 text-xs text-ink-muted">
                {session.submission.time} · 第 {session.submission.revision} 次提交
              </p>
              {session.submission.review && (
                <div className="mt-2 rounded border border-ok/40 bg-ok-soft p-2 text-xs text-ok-deep">
                  教师复核 {session.submission.review.score} 分：{session.submission.review.comment}
                </div>
              )}
              <div className="mt-2">
                <Evidence result={session.submission.auto} />
              </div>
            </section>
          )}

          {history.length > 0 && (
            <section className="rounded-lg border border-line bg-surface p-3">
              <h2 className="text-sm font-semibold text-ink">实验历史</h2>
              <ul className="mt-1 space-y-1 text-xs text-ink-muted">
                {history.map((item) => (
                  <li key={`${item.revision}-${item.time}`} className="flex justify-between">
                    <span>第 {item.revision} 次 · {item.time}</span>
                    <span className="font-mono tabular-nums">{item.score} 分</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>

        <main className="space-y-3">
          <LabCanvas
            topology={topology}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onToggleLink={toggleLink}
            status={status}
            bubbles={bubbles}
            height="420px"
          />
          <section className="rounded-lg border border-line bg-surface p-3">
            <div className="flex flex-wrap items-end gap-2">
              <label className="text-xs text-ink-muted">
                源设备
                <select
                  value={srcId}
                  onChange={(event) => setSrcId(event.target.value)}
                  className="ml-1 rounded border border-line bg-white px-2 py-1 text-xs text-ink"
                >
                  {topology.devices.map((device) => (
                    <option key={device.id} value={device.id}>
                      {device.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-ink-muted">
                目标 IP
                <input
                  list="lab-ips"
                  value={dstIp}
                  onChange={(event) => setDstIp(event.target.value)}
                  placeholder="例如 10.0.3.10"
                  className="ml-1 w-36 rounded border border-line bg-white px-2 py-1 font-mono text-xs tabular-nums text-ink"
                />
              </label>
              <datalist id="lab-ips">
                {hostIps.map((host) => (
                  <option key={`${host.id}-${host.ip}`} value={host.ip} />
                ))}
              </datalist>
              <button
                type="button"
                onClick={runPing}
                className="flex items-center gap-1 rounded bg-brand px-3 py-1 text-xs font-medium text-white hover:bg-brand-hover"
              >
                <Play size={13} />
                发包测试
              </button>
              {cutLinks > 0 && <Badge tone="danger">已模拟断开 {cutLinks} 条链路</Badge>}
            </div>
            {result && (
              <div className="mt-3 space-y-1">
                <p className={`flex items-center gap-1 text-xs font-medium ${result.success ? 'text-ok-deep' : 'text-danger-deep'}`}>
                  {result.success ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                  {result.summary}
                </p>
                <ol className="space-y-1">
                  {result.steps.map((step, index) => (
                    <li key={`${step.direction}-${index}`} className="rounded border border-line bg-canvas px-2 py-1">
                      <div className="flex items-center gap-2 text-[11px] text-ink-muted">
                        <span className="font-mono">
                          {step.direction === 'forward' ? '去程' : '回程'} {step.hopIndex}
                        </span>
                        <strong className="text-ink">{step.deviceName}</strong>
                        {step.inPort && <span className="font-mono">{step.inPort}</span>}
                        {step.outPort && <span className="font-mono">→ {step.outPort}</span>}
                        <Badge tone={step.status === 'drop' ? 'danger' : 'ok'}>
                          {step.status === 'drop' ? '丢包' : step.status === 'delivered' ? '送达' : '转发'}
                        </Badge>
                      </div>
                      <p className="text-[11px] text-ink-muted">{step.humanSummary}</p>
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </section>
        </main>

        <aside className="rounded-lg border border-line bg-surface p-3">
          <h2 className="mb-2 text-sm font-semibold text-ink">设备配置</h2>
          <ConfigPanel
            device={selected}
            topology={topology}
            onChange={editDevice}
            onUpdateTopology={(next) => {
              setTopology(next);
              setLog((current) => [...current, 'CLI 写入配置'].slice(-60));
              setResult(undefined);
            }}
          />
        </aside>
      </div>
    </div>
  );
}
