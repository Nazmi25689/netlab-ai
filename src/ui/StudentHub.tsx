import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, GraduationCap, Play } from 'lucide-react';
import StudentLab from './StudentLab';
import { Badge, Stat } from './ClassroomShared';
import { assignmentClassId, type ClassroomStore, type StudentSession, type TeacherData } from '../engine/classroomStore';
import type { Work } from '../engine/classroom';
import { go } from './LearningHome';

type Props = {
  store: ClassroomStore;
  onHome: () => void;
  /** 联机模式下学生专属链接里的密钥 */
  roomKey?: string;
  /** 打开学习中心（错题画像，含错题与成绩） */
  onStart?: (action: 'profile') => void;
};

/** 学生学习导航：整合课程学习 / 厂商实训 / 故障挑战 / 学习中心（专属链接直达实验时不显示） */
function LearnNav({ onStart }: { onStart?: (action: 'profile') => void }) {
  const item = 'rounded border border-line bg-white px-2.5 py-1 text-xs text-ink-muted hover:border-brand hover:text-brand';
  return (
    <nav
      aria-label="学习导航"
      className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2"
    >
      <span className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-ink-faint">
        <GraduationCap size={13} />
        学习导航
      </span>
      <button type="button" className={item} onClick={() => go('courses', 'student')}>课程学习</button>
      <button type="button" className={item} onClick={() => go('vendors', 'student')}>厂商实训</button>
      <button type="button" className={item} onClick={() => go('challenge', 'student')}>故障挑战</button>
      <button type="button" className={item} onClick={() => onStart?.('profile')}>学习中心 · 错题与成绩</button>
    </nav>
  );
}

export default function StudentHub({ store, onHome, roomKey, onStart }: Props) {
  const [data, setData] = useState<TeacherData>({ classes: [], assignments: [], expiresAt: 0 });
  const [session, setSession] = useState<StudentSession>();
  const [classId, setClassId] = useState('');
  const [assignmentId, setAssignmentId] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (roomKey) {
      setBusy(true);
      store
        .student({ key: roomKey })
        .then(setSession)
        .catch((loadError: Error) => setError(loadError.message))
        .finally(() => setBusy(false));
      return;
    }
    if (store.kind === 'demo') {
      store
        .teacher()
        .then((next) => {
          setData(next);
          const firstClass = next.classes.find((item) => !item.archived) ?? next.classes[0];
          if (firstClass) {
            setClassId(firstClass.id);
            setName(firstClass.roster[0] ?? '');
          }
        })
        .catch((loadError: Error) => setError(loadError.message));
    }
  }, [store, roomKey]);

  const klass = data.classes.find((item) => item.id === classId);
  const assignments = useMemo(
    () => data.assignments.filter((item) => assignmentClassId(item) === classId),
    [data.assignments, classId],
  );
  const assignment = assignments.find((item) => item.id === assignmentId) ?? assignments[0];

  async function open() {
    if (!assignment || !name) {
      setError('请选择班级、作业并确认你的姓名或编号');
      return;
    }
    setBusy(true);
    setError('');
    try {
      setSession(await store.student({ assignmentId: assignment.id, name }));
    } catch (openError) {
      setError(openError instanceof Error ? openError.message : '无法进入实验');
    } finally {
      setBusy(false);
    }
  }

  if (session) {
    return (
      <StudentLab
        session={session}
        demo={store.kind === 'demo'}
        onBack={() => (roomKey ? onHome() : setSession(undefined))}
        onSubmit={async (work: Work) => {
          const next = await store.submit(
            roomKey ? { key: roomKey } : { assignmentId: session.assignmentId, name: session.name },
            work,
            session.submission?.revision ?? 0,
          );
          if (store.kind === 'demo') setData(await store.teacher());
          setSession(next);
          return next;
        }}
      />
    );
  }

  const mine = assignment?.submissions.find((item) => item.name === name);

  return (
    <div className="mx-auto w-full max-w-[1100px] px-3 py-3">
      <header className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2">
        <button
          type="button"
          onClick={onHome}
          className="flex items-center gap-1 rounded border border-line px-2 py-1 text-xs text-ink-muted hover:border-brand hover:text-brand"
        >
          <ArrowLeft size={14} />
          首页
        </button>
        <strong className="text-sm text-ink">
          NetLab AI <span className="font-mono text-[11px] text-brand">v5.2.0</span> · 学生作业
        </strong>
        <Badge tone={store.kind === 'online' ? 'ok' : 'warn'}>{store.label}</Badge>
      </header>

      {!roomKey && <LearnNav onStart={onStart} />}

      {!roomKey && store.kind === 'demo' && (
        <p className="mb-2 text-xs text-ink-muted">这里可独立试做样例。正式提交班级作业，请打开老师发给你的专属链接。</p>
      )}
      {store.kind === 'online' && (
        <p className="mb-2 text-xs text-ink-muted">体验数据默认保留 24 小时，服务重新部署后可能清空；请勿录入真实个人信息。</p>
      )}
      {error && <p className="mb-2 rounded border border-danger/40 bg-danger-soft px-3 py-1.5 text-xs text-danger-deep">{error}</p>}
      {busy && <p className="mb-2 text-xs text-ink-muted">加载中…</p>}

      {roomKey ? (
        <p className="rounded-lg border border-line bg-surface p-6 text-center text-xs text-ink-muted">
          {error ? '请核对链接，或联系老师重新获取。' : '正在打开老师发给你的作业…'}
        </p>
      ) : store.kind !== 'demo' ? (
        <div className="rounded-lg border border-line bg-surface p-6 text-xs text-ink-muted">
          <p className="font-medium text-ink">请通过老师发给你的专属链接进入作业</p>
          <p className="mt-1">每位学生的链接都是独立的，只能看到自己的作业与成绩。</p>
        </div>
      ) : (
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_360px]">
          <section className="space-y-3">
            <div className="rounded-lg border border-line bg-surface p-3">
              <h2 className="text-sm font-semibold text-ink">我的班级</h2>
              <div className="mt-2 flex flex-wrap gap-2">
                {data.classes.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={item.id === classId}
                    onClick={() => {
                      setClassId(item.id);
                      setAssignmentId('');
                      setName(item.roster[0] ?? '');
                    }}
                    className={`rounded-lg border px-3 py-1.5 text-xs ${
                      item.id === classId ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-ink-muted'
                    }`}
                  >
                    {item.name} · {item.course}
                  </button>
                ))}
                {data.classes.length === 0 && <p className="text-xs text-ink-muted">还没有班级。</p>}
              </div>
            </div>

            <div className="rounded-lg border border-line bg-surface p-3">
              <h2 className="text-sm font-semibold text-ink">我的作业</h2>
              <div className="mt-2 space-y-2">
                {assignments.map((item) => {
                  const submission = item.submissions.find((entry) => entry.name === name);
                  return (
                    <div
                      key={item.id}
                      className={`rounded border p-2 ${item.id === assignment?.id ? 'border-brand' : 'border-line'}`}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <strong className="text-xs text-ink">{item.experiment.title}</strong>
                        {submission ? <Badge tone="ok">已提交</Badge> : <Badge tone="warn">待完成</Badge>}
                        {item.closed && <Badge tone="muted">已结束</Badge>}
                      </div>
                      <p className="mt-1 text-[11px] text-ink-muted">{item.experiment.brief}</p>
                      <div className="mt-2 flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setAssignmentId(item.id)}
                          className={`rounded border px-2 py-1 text-xs ${
                            item.id === assignment?.id ? 'border-brand text-brand' : 'border-line text-ink-muted'
                          }`}
                        >
                          {item.id === assignment?.id ? '当前作业' : '选择'}
                        </button>
                        {submission && (
                          <span className="font-mono text-xs tabular-nums text-ink-muted">
                            自动分 {submission.auto.score} · 最终分 {submission.review?.score ?? submission.auto.score}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
                {assignments.length === 0 && <p className="text-xs text-ink-muted">这个班级还没有作业。</p>}
              </div>
            </div>
          </section>

          <aside className="space-y-3">
            <div className="rounded-lg border border-line bg-surface p-3">
              <h2 className="text-sm font-semibold text-ink">进入实验</h2>
              <label className="mt-2 block text-xs text-ink-muted">
                我的姓名或编号
                <select
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  className="mt-1 w-full rounded border border-line bg-white px-2 py-1 text-xs text-ink"
                >
                  {(klass?.roster ?? []).map((student) => (
                    <option key={student} value={student}>
                      {student}
                    </option>
                  ))}
                </select>
              </label>
              <p className="mt-2 text-[11px] text-ink-faint">
                演示模式下可以切换不同学生查看各自的成绩与教师反馈。
              </p>
              <button
                type="button"
                disabled={busy || !assignment}
                onClick={open}
                className="mt-2 flex w-full items-center justify-center gap-1 rounded bg-brand px-3 py-1.5 text-xs font-medium text-white hover:bg-brand-hover disabled:opacity-50"
              >
                <Play size={13} />
                开始实验
              </button>
            </div>

            {assignment && (
              <div className="rounded-lg border border-line bg-surface p-3">
                <h2 className="text-sm font-semibold text-ink">我的成绩与反馈</h2>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <Stat label="自动评分" value={mine?.auto.score ?? '—'} />
                  <Stat label="最终成绩" value={mine ? mine.review?.score ?? mine.auto.score : '—'} />
                </div>
                <p className="mt-2 text-xs text-ink-muted">
                  教师反馈：{mine?.review?.comment ?? '老师还没有复核'}
                </p>
                <p className="mt-1 text-[11px] text-ink-faint">
                  提交时间：{mine?.time ?? '尚未提交'} · 已提交 {mine?.revision ?? 0} 次
                </p>
              </div>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
