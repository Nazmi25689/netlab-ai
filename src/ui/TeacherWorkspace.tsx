import { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  ClipboardCheck,
  Download,
  GraduationCap,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Users,
} from 'lucide-react';
import ExperimentEditor from './ExperimentEditor';
import LabCanvas from './LabCanvas';
import { Badge, Evidence, LinkBox, Stat, downloadCsv } from './ClassroomShared';
import {
  assignmentStats,
  finalScore,
  submissionStatus,
  toCsv,
  type Assignment,
  type Experiment,
} from '../engine/classroom';
import { assignmentAnalytics, distributionBarMax } from '../engine/assignmentAnalytics';
import { assignmentClassId, type ClassRecord, type ClassroomStore, type TeacherData } from '../engine/classroomStore';

type Tab = 'workbench' | 'classes' | 'authoring' | 'grading' | 'online';

const TABS: { id: Tab; label: string; icon: typeof BookOpen }[] = [
  { id: 'workbench', label: '教学工作台', icon: BookOpen },
  { id: 'classes', label: '班级与课程', icon: Users },
  { id: 'authoring', label: '创建实验', icon: Plus },
  { id: 'grading', label: '批改复核', icon: ClipboardCheck },
  { id: 'online', label: '联机发布', icon: Send },
];

const parseRoster = (text: string) =>
  text
    .split(/[,，、\n\r]+/)
    .map((name) => name.trim())
    .filter(Boolean);

export default function TeacherWorkspace({
  store,
  onHome,
  teacherKey = '',
}: {
  store: ClassroomStore;
  onHome: () => void;
  teacherKey?: string;
}) {
  const [data, setData] = useState<TeacherData>({ classes: [], assignments: [], expiresAt: 0 });
  const [tab, setTab] = useState<Tab>('workbench');
  const [assignmentId, setAssignmentId] = useState('');
  const [studentName, setStudentName] = useState('');
  const [courseFilter, setCourseFilter] = useState('all');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [form, setForm] = useState({ id: '', name: '', course: '', roster: '' });
  const [invites, setInvites] = useState<{ id: string; list: { name: string; key: string }[] } | null>(null);

  async function run(action: () => Promise<TeacherData | void>, success?: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const next = await action();
      if (next) setData(next);
      if (success) setMessage(success);
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void run(() => store.teacher());
  }, [store]);

  const courses = useMemo(() => [...new Set(data.classes.map((item) => item.course))], [data.classes]);
  const visibleClasses = useMemo(
    () => data.classes.filter((item) => courseFilter === 'all' || item.course === courseFilter),
    [data.classes, courseFilter],
  );
  const visibleAssignments = useMemo(
    () => data.assignments.filter((item) => visibleClasses.some((klass) => klass.id === assignmentClassId(item))),
    [data.assignments, visibleClasses],
  );
  const assignment: Assignment | undefined =
    visibleAssignments.find((item) => item.id === assignmentId) ?? visibleAssignments[0];
  const stats = assignment ? assignmentStats(assignment) : null;
  const analytics = assignment ? assignmentAnalytics(assignment) : null;
  const submissions = assignment?.submissions ?? [];
  const current = submissions.find((item) => item.name === studentName) ?? submissions[0];
  const classOf = (item: Assignment) => data.classes.find((klass) => klass.id === assignmentClassId(item));

  async function publish(classId: string, experiment: Experiment) {
    const result = await store.publish(classId, experiment);
    setData(result.data);
    setAssignmentId(result.assignment.id);
    setInvites({ id: result.assignment.id, list: result.invites });
    setTab('online');
    setMessage('已发布，可在「联机发布」里复制学生专属链接。');
  }

  function exportCsv(item: Assignment) {
    downloadCsv(`${item.experiment.title}-成绩.csv`, toCsv(item));
    setMessage('成绩已导出为 CSV。');
  }

  const origin = typeof location === 'undefined' ? '' : location.origin + location.pathname;
  const teacherLink = store.kind === 'online' && teacherKey ? `${origin}#teacher=${teacherKey}` : '';
  const assignmentInvites = (item: Assignment | undefined) =>
    item
      ? Object.entries((item as Assignment & { invites?: Record<string, string> }).invites ?? {}).map(([name, key]) => ({
          name,
          key,
        }))
      : [];
  /** 只使用与当前作业匹配的邀请列表，避免切换作业后显示上一份作业的链接 */
  const currentInvites = (item: Assignment | undefined) =>
    item && invites && invites.id === item.id ? invites.list : assignmentInvites(item);

  return (
    <div className="mx-auto w-full max-w-[1440px] px-3 py-3">
      <header className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2">
        <button
          type="button"
          onClick={onHome}
          className="rounded border border-line px-2 py-1 text-xs text-ink-muted hover:border-brand hover:text-brand"
        >
          首页
        </button>
        <strong className="text-sm text-ink">
          NetLab AI <span className="font-mono text-[11px] text-brand">v5.2.1</span> · 教师工作台
        </strong>
        <Badge tone={store.kind === 'online' ? 'ok' : 'warn'}>{store.label}</Badge>
        {data.expiresAt > 0 && (
          <span className="text-[11px] text-ink-faint">体验到期：{new Date(data.expiresAt).toLocaleString()}</span>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => run(() => store.teacher(), '已刷新')}
          className="ml-auto flex items-center gap-1 rounded border border-line px-2 py-1 text-xs text-ink-muted hover:border-brand hover:text-brand"
        >
          <RefreshCw size={13} />
          刷新
        </button>
      </header>

      <nav className="mb-3 flex flex-wrap gap-2" aria-label="教师功能">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            aria-pressed={tab === id}
            onClick={() => {
              setTab(id);
              setMessage('');
              setError('');
              setConfirm('');
            }}
            className={`flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs transition-colors ${
              tab === id ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-ink-muted hover:border-brand'
            }`}
          >
            <Icon size={14} />
            {label}
          </button>
        ))}
      </nav>

      {message && <p className="mb-2 rounded border border-ok/40 bg-ok-soft px-3 py-1.5 text-xs text-ok-deep">{message}</p>}
      {error && <p className="mb-2 rounded border border-danger/40 bg-danger-soft px-3 py-1.5 text-xs text-danger-deep">{error}</p>}

      {tab === 'workbench' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-xs text-ink-muted">
              课程筛选
              <select
                value={courseFilter}
                onChange={(event) => setCourseFilter(event.target.value)}
                className="ml-1 rounded border border-line bg-white px-2 py-1 text-xs text-ink"
              >
                <option value="all">全部课程</option>
                {courses.map((course) => (
                  <option key={course} value={course}>
                    {course}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs text-ink-muted">
              当前作业
              <select
                value={assignment?.id ?? ''}
                onChange={(event) => setAssignmentId(event.target.value)}
                className="ml-1 max-w-[360px] rounded border border-line bg-white px-2 py-1 text-xs text-ink"
              >
                {visibleAssignments.map((item) => (
                  <option key={item.id} value={item.id}>
                    {classOf(item)?.name ?? item.experiment.group} / {item.experiment.title}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => setTab('authoring')}
              className="flex items-center gap-1 rounded bg-brand px-3 py-1 text-xs font-medium text-white hover:bg-brand-hover"
            >
              <Plus size={13} />
              创建实验
            </button>
            {assignment && (
              <button
                type="button"
                onClick={() => exportCsv(assignment)}
                className="flex items-center gap-1 rounded border border-line px-2 py-1 text-xs text-ink-muted hover:border-brand hover:text-brand"
              >
                <Download size={13} />
                导出成绩
              </button>
            )}
          </div>

          {!assignment && (
            <p className="rounded-lg border border-line bg-surface p-6 text-center text-xs text-ink-muted">
              还没有作业。点击「创建实验」发布第一份作业。
            </p>
          )}

          {assignment && stats && (
            <>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
                <Stat label="班级人数" value={stats.roster} />
                <Stat label="已提交作业" value={stats.submitted} />
                <Stat label="作业提交率" value={`${Math.round(stats.rate * 100)}%`} />
                <Stat label="已提交平均分" value={stats.mean === null ? '—' : stats.mean.toFixed(1)} />
                <Stat label="待批改作业" value={stats.pendingReview} hint={`已复核 ${stats.reviewed} 份`} />
              </div>

              <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_380px]">
                <section className="rounded-lg border border-line bg-surface p-3">
                  <h2 className="text-sm font-semibold text-ink">学生作业列表</h2>
                  <div className="mt-2 overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-line text-ink-faint">
                        <tr>
                          <th className="py-1.5">学生</th>
                          <th className="py-1.5">状态</th>
                          <th className="py-1.5">自动分</th>
                          <th className="py-1.5">最终分</th>
                          <th className="py-1.5">提交时间</th>
                          <th className="py-1.5">操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {assignment.roster.map((name) => {
                          const submission = submissions.find((item) => item.name === name);
                          return (
                            <tr key={name} className="border-b border-line/60">
                              <td className="py-1.5 font-medium text-ink">{name}</td>
                              <td className="py-1.5">
                                {submission ? (
                                  <Badge tone={submission.review ? 'ok' : 'brand'}>{submissionStatus(submission)}</Badge>
                                ) : (
                                  <Badge tone="muted">未提交</Badge>
                                )}
                              </td>
                              <td className="py-1.5 font-mono tabular-nums">{submission?.auto.score ?? '—'}</td>
                              <td className="py-1.5 font-mono tabular-nums">{submission ? finalScore(submission) : '—'}</td>
                              <td className="py-1.5 text-ink-faint">{submission?.time ?? '—'}</td>
                              <td className="py-1.5">
                                {submission ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setStudentName(name);
                                      setTab('grading');
                                    }}
                                    className="text-brand hover:underline"
                                  >
                                    查看批改
                                  </button>
                                ) : (
                                  <span className="text-ink-faint">待提交</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>

                <section className="space-y-3">
                  <div className="rounded-lg border border-line bg-surface p-3">
                    <h2 className="text-sm font-semibold text-ink">各项验收通过率</h2>
                    <p className="mt-0.5 text-[11px] text-ink-faint">按 {stats.submitted} 份最新提交的引擎验收统计</p>
                    <div className="mt-2 space-y-2">
                      {stats.itemRates.map((item) => (
                        <div key={item.label}>
                          <div className="flex justify-between text-xs text-ink-muted">
                            <span>{item.label}</span>
                            <span className="font-mono tabular-nums">
                              {item.passed} / {item.total}
                            </span>
                          </div>
                          <progress
                            max={item.total || 1}
                            value={item.passed}
                            className="h-1.5 w-full accent-brand"
                          />
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-lg border border-line bg-surface p-3">
                    <h2 className="text-sm font-semibold text-ink">高频错误统计</h2>
                    {stats.topErrors.length === 0 ? (
                      <p className="mt-1 text-xs text-ink-muted">暂无失分项。</p>
                    ) : (
                      <ul className="mt-2 space-y-1 text-xs text-ink-muted">
                        {stats.topErrors.map((item) => (
                          <li key={item.label} className="flex justify-between">
                            <span>{item.label}</span>
                            <span className="font-mono tabular-nums text-danger-deep">{item.count} 人次</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </section>
              </div>

              {analytics && (
                <>
                  <p className="text-[11px] text-ink-faint">
                    统计口径：按 {analytics.submitted} 份最新提交计算（每位学生只计最新一次，重交不重复计入）；成绩分布与平均分使用最终分（教师复核分优先，未复核用引擎判定分）；知识点通过率按「评分项次数」统计（评分项 × 已交人数），高频错误与失分原因为「人次」，两者口径不同；部分提交时结论只代表已交样本，不代表全班；无人提交时如实显示暂无数据，不做任何推断。
                  </p>
                  <div className="grid gap-3 lg:grid-cols-3">
                    <section className="rounded-lg border border-line bg-surface p-3">
                      <h2 className="text-sm font-semibold text-ink">成绩分布</h2>
                      <p className="mt-0.5 text-[11px] text-ink-faint">
                        最终分：{analytics.mean === null ? '—' : analytics.mean.toFixed(1)} 均值
                        {analytics.engineMean !== null && analytics.engineMean !== analytics.mean && (
                          <> · 引擎判定分均值 {analytics.engineMean.toFixed(1)}（未复核口径）</>
                        )}
                      </p>
                      <div className="mt-2 space-y-1.5">
                        {analytics.distribution.map((band) => (
                          <div key={band.label} className="flex items-center gap-2">
                            <span className="w-14 shrink-0 font-mono text-[11px] text-ink-faint tabular-nums">{band.label}</span>
                            <div className="h-4 flex-1 overflow-hidden rounded-sm border border-line/60 bg-canvas">
                              <div
                                className="h-full bg-brand/80"
                                style={{ width: `${(band.count / distributionBarMax(analytics.distribution)) * 100}%` }}
                              />
                            </div>
                            <span className="w-6 text-right font-mono text-[11px] tabular-nums text-ink">{band.count}</span>
                          </div>
                        ))}
                      </div>
                      {analytics.submitted === 0 && (
                        <p className="mt-2 text-[11px] text-ink-faint">暂无提交数据。</p>
                      )}
                    </section>

                    <section className="rounded-lg border border-line bg-surface p-3">
                      <h2 className="text-sm font-semibold text-ink">知识点掌握与薄弱项</h2>
                      <div className="mt-2 space-y-2">
                        {analytics.knowledge.map((item) => (
                          <div key={item.dimension} className="rounded border border-line p-2">
                            <div className="flex items-center gap-2">
                              <strong className="text-xs text-ink">{item.label}（{item.topic}）</strong>
                              {item.level === 'good' && <Badge tone="ok">掌握良好</Badge>}
                              {item.level === 'ok' && <Badge tone="brand">基本掌握</Badge>}
                              {item.level === 'weak' && <Badge tone="danger">薄弱项</Badge>}
                              {item.level === 'empty' && <Badge tone="muted">暂无数据</Badge>}
                            </div>
                            <div className="mt-1 flex justify-between text-[11px] text-ink-muted">
                              <span>评分项通过 {item.passed} / {item.total} 次</span>
                              <span className="font-mono tabular-nums">
                                {item.rate === null ? '—' : `${Math.round(item.rate * 100)}%`}
                              </span>
                            </div>
                            <progress
                              max={item.total || 1}
                              value={item.passed}
                              className="mt-1 h-1.5 w-full accent-brand"
                            />
                          </div>
                        ))}
                      </div>
                      <p className="mt-2 text-[11px] text-ink-faint">
                        按本实验类型（{assignment?.experiment.kind ?? '—'}）归入学习画像能力维度；通过数/总数是「评分项次数」（{assignment?.experiment.checks.length ?? 0} 项 × 已交 {analytics.submitted} 人），不是人数；空数据显示「暂无数据」。
                      </p>
                    </section>

                    <section className="rounded-lg border border-line bg-surface p-3">
                      <h2 className="text-sm font-semibold text-ink">针对性教学建议</h2>
                      <ul className="mt-2 space-y-1.5">
                        {analytics.advice.map((item) => (
                          <li
                            key={item.text}
                            className={`rounded border px-2 py-1.5 text-xs ${
                              item.tone === 'ok'
                                ? 'border-ok/40 bg-ok-soft text-ok-deep'
                                : item.tone === 'warn'
                                  ? 'border-warn/40 bg-warn-soft text-warn-deep'
                                  : item.tone === 'empty'
                                    ? 'border-line bg-canvas text-ink-faint'
                                    : 'border-brand/30 bg-brand-soft text-brand'
                            }`}
                          >
                            {item.text}
                          </li>
                        ))}
                      </ul>
                      <p className="mt-2 text-[11px] text-ink-faint">
                        建议仅由真实提交数据推导；复核分与引擎判定分的区别已在上方口径中说明。
                      </p>
                    </section>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      )}

      {tab === 'classes' && (
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_380px]">
          <section className="rounded-lg border border-line bg-surface p-3">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-ink">班级列表</h2>
              <label className="ml-auto text-xs text-ink-muted">
                课程筛选
                <select
                  value={courseFilter}
                  onChange={(event) => setCourseFilter(event.target.value)}
                  className="ml-1 rounded border border-line bg-white px-2 py-1 text-xs text-ink"
                >
                  <option value="all">全部课程</option>
                  {courses.map((course) => (
                    <option key={course} value={course}>
                      {course}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="mt-2 space-y-2">
              {visibleClasses.map((klass: ClassRecord) => (
                <div key={klass.id} className="rounded border border-line p-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <strong className="text-xs text-ink">{klass.name}</strong>
                    <Badge tone="muted">{klass.course}</Badge>
                    <Badge tone={klass.archived ? 'warn' : 'ok'}>{klass.archived ? '已归档' : '进行中'}</Badge>
                    <span className="text-[11px] text-ink-faint">{klass.roster.length} 人</span>
                    {klass.demo && <Badge tone="warn">演示数据</Badge>}
                  </div>
                  <p className="mt-1 text-[11px] text-ink-muted">{klass.roster.join('、')}</p>
                  <div className="mt-2 flex flex-wrap gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() =>
                        setForm({
                          id: klass.id,
                          name: klass.name,
                          course: klass.course,
                          roster: klass.roster.join('，'),
                        })
                      }
                      className="text-brand hover:underline"
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      onClick={() => run(() => store.archiveClass(klass.id, !klass.archived), '班级状态已更新')}
                      className="text-ink-muted hover:text-brand"
                    >
                      {klass.archived ? '取消归档' : '归档'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (confirm === klass.id) {
                          setConfirm('');
                          void run(() => store.resetClass(klass.id), '该班级的作业与成绩已清空');
                        } else setConfirm(klass.id);
                      }}
                      className="flex items-center gap-1 text-danger-deep hover:underline"
                    >
                      <RotateCcw size={12} />
                      {confirm === klass.id ? '确认清空该班作业' : '重置班级数据'}
                    </button>
                  </div>
                </div>
              ))}
              {visibleClasses.length === 0 && <p className="text-xs text-ink-muted">还没有班级。</p>}
            </div>
            <p className="mt-3 text-[11px] text-ink-faint">
              Excel 导入、正式账号体系与邀请码加入班级为预留扩展接口，当前版本未开放。
            </p>
          </section>

          <section className="rounded-lg border border-line bg-surface p-3">
            <h2 className="text-sm font-semibold text-ink">{form.id ? '修改班级' : '创建班级'}</h2>
            <label className="mt-2 block text-xs text-ink-muted">
              班级名称
              <input
                value={form.name}
                maxLength={60}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                className="mt-1 w-full rounded border border-line bg-white px-2 py-1 text-xs text-ink"
              />
            </label>
            <label className="mt-2 block text-xs text-ink-muted">
              所属课程
              <input
                value={form.course}
                maxLength={60}
                onChange={(event) => setForm({ ...form, course: event.target.value })}
                className="mt-1 w-full rounded border border-line bg-white px-2 py-1 text-xs text-ink"
              />
            </label>
            <label className="mt-2 block text-xs text-ink-muted">
              学生编号（逗号或换行分隔，可批量粘贴）
              <textarea
                value={form.roster}
                rows={5}
                onChange={(event) => setForm({ ...form, roster: event.target.value })}
                className="mt-1 w-full rounded border border-line bg-white p-2 font-mono text-xs text-ink"
              />
            </label>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  run(
                    () =>
                      store.saveClass({
                        id: form.id || undefined,
                        name: form.name,
                        course: form.course,
                        roster: parseRoster(form.roster),
                      }),
                    form.id ? '班级已更新' : '班级已创建',
                  ).then(() => setForm({ id: '', name: '', course: '', roster: '' }))
                }
                className="rounded bg-brand px-3 py-1 text-xs font-medium text-white hover:bg-brand-hover disabled:opacity-50"
              >
                {form.id ? '保存修改' : '创建班级'}
              </button>
              {form.id && (
                <button
                  type="button"
                  onClick={() => setForm({ id: '', name: '', course: '', roster: '' })}
                  className="rounded border border-line px-3 py-1 text-xs text-ink-muted"
                >
                  取消编辑
                </button>
              )}
            </div>
          </section>
        </div>
      )}

      {tab === 'authoring' && (
        <ExperimentEditor
          classes={data.classes}
          busy={busy}
          onCancel={() => setTab('workbench')}
          onPublish={async (classId, experiment) => {
            setBusy(true);
            setError('');
            try {
              await publish(classId, experiment);
            } catch (publishError) {
              setError(publishError instanceof Error ? publishError.message : '发布失败');
              throw publishError;
            } finally {
              setBusy(false);
            }
          }}
        />
      )}

      {tab === 'grading' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-xs text-ink-muted">
              作业
              <select
                value={assignment?.id ?? ''}
                onChange={(event) => setAssignmentId(event.target.value)}
                className="ml-1 max-w-[360px] rounded border border-line bg-white px-2 py-1 text-xs text-ink"
              >
                {visibleAssignments.map((item) => (
                  <option key={item.id} value={item.id}>
                    {classOf(item)?.name ?? item.experiment.group} / {item.experiment.title}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs text-ink-muted">
              已提交学生
              <select
                value={current?.name ?? ''}
                onChange={(event) => setStudentName(event.target.value)}
                className="ml-1 rounded border border-line bg-white px-2 py-1 text-xs text-ink"
              >
                {submissions.map((item) => (
                  <option key={item.name} value={item.name}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            {assignment && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => run(() => store.regrade(assignment.id), '已用引擎重新验收全部提交')}
                  className="flex items-center gap-1 rounded border border-line px-2 py-1 text-xs text-ink-muted hover:border-brand hover:text-brand"
                >
                  <RefreshCw size={13} />
                  批量验收
                </button>
                <button
                  type="button"
                  onClick={() => exportCsv(assignment)}
                  className="flex items-center gap-1 rounded border border-line px-2 py-1 text-xs text-ink-muted hover:border-brand hover:text-brand"
                >
                  <Download size={13} />
                  导出 CSV
                </button>
              </>
            )}
          </div>

          {!assignment || !current ? (
            <p className="rounded-lg border border-line bg-surface p-6 text-center text-xs text-ink-muted">
              还没有收到作业。
            </p>
          ) : (
            <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_380px]">
              <section className="space-y-3">
                <div className="rounded-lg border border-line bg-surface p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-semibold text-ink">{current.name} 的提交</h2>
                    <Badge tone={current.review ? 'ok' : 'brand'}>{submissionStatus(current)}</Badge>
                    <span className="text-[11px] text-ink-faint">
                      {current.time} · 第 {current.revision} 次提交
                    </span>
                  </div>
                  <div className="mt-2">
                    <LabCanvas topology={current.topology} height="260px" ariaLabel="学生提交的拓扑" />
                  </div>
                  <p className="mt-2 text-xs text-ink-muted">操作记录：{current.log.join(' → ') || '直接提交'}</p>
                  <p className="mt-1 text-xs text-ink-muted">排错思路：{current.note || '未填写'}</p>
                </div>
                <Evidence result={current.auto} title={`自动评分 · ${current.auto.score} / 100`} />
              </section>

              <section className="rounded-lg border border-line bg-surface p-3">
                <h2 className="text-sm font-semibold text-ink">人工复核</h2>
                <form
                  key={`${current.name}-${current.revision}`}
                  onSubmit={(event) => {
                    event.preventDefault();
                    const values = new FormData(event.currentTarget);
                    void run(
                      () =>
                        store.review(
                          assignment.id,
                          current.name,
                          Number(values.get('score')),
                          String(values.get('comment')),
                        ),
                      '复核已保存，学生可以查看反馈。',
                    );
                  }}
                >
                  <label className="mt-2 block text-xs text-ink-muted">
                    最终成绩
                    <input
                      name="score"
                      type="number"
                      min={0}
                      max={100}
                      required
                      defaultValue={finalScore(current)}
                      className="mt-1 w-full rounded border border-line bg-white px-2 py-1 font-mono text-xs tabular-nums"
                    />
                  </label>
                  <label className="mt-2 block text-xs text-ink-muted">
                    教师评语
                    <textarea
                      name="comment"
                      required
                      maxLength={500}
                      rows={4}
                      defaultValue={current.review?.comment ?? ''}
                      className="mt-1 w-full rounded border border-line bg-white p-2 text-xs"
                    />
                  </label>
                  <button
                    type="submit"
                    disabled={busy}
                    className="mt-2 rounded bg-brand px-3 py-1 text-xs font-medium text-white hover:bg-brand-hover disabled:opacity-50"
                  >
                    保存复核
                  </button>
                </form>
                {current.review && (
                  <p className="mt-2 text-[11px] text-ink-faint">复核时间：{current.review.time}</p>
                )}
              </section>
            </div>
          )}
        </div>
      )}

      {tab === 'online' && (
        <div className="space-y-3">
          {store.kind !== 'online' ? (
            <div className="rounded-lg border border-line bg-surface p-4 text-xs text-ink-muted">
              <p className="font-medium text-ink">当前是离线演示模式</p>
              <p className="mt-1">
                演示模式下作业只保存在本标签页，无法生成跨设备链接。用 <code className="font-mono">npm start</code>{' '}
                启动 Node 服务后，教师发布作业会自动生成教师管理链接与每个学生的专属作答链接。
              </p>
            </div>
          ) : (
            <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_380px]">
              <section className="rounded-lg border border-line bg-surface p-3">
                <h2 className="text-sm font-semibold text-ink">作业与学生专属链接</h2>
                <label className="mt-2 block text-xs text-ink-muted">
                  选择作业
                  <select
                    value={assignment?.id ?? ''}
                    onChange={(event) => {
                      setAssignmentId(event.target.value);
                      setInvites(null);
                    }}
                    className="ml-1 rounded border border-line bg-white px-2 py-1 text-xs text-ink"
                  >
                    {visibleAssignments.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.experiment.title}
                      </option>
                    ))}
                  </select>
                </label>
                {assignment && (
                  <div className="mt-3 space-y-2">
                    {currentInvites(assignment).map((invite) => (
                      <div key={invite.name} className="rounded border border-line p-2">
                        <div className="mb-1 flex items-center justify-between">
                          <strong className="text-xs text-ink">{invite.name}</strong>
                          {assignment.submissions.find((item) => item.name === invite.name) ? (
                            <Badge tone="ok">已提交</Badge>
                          ) : (
                            <Badge tone="muted">待提交</Badge>
                          )}
                        </div>
                        <LinkBox value={`${origin}#room=${invite.key}`} label={`${invite.name} 专属链接`} />
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="space-y-3">
                <div className="rounded-lg border border-line bg-surface p-3">
                  <h2 className="text-sm font-semibold text-ink">教师管理链接</h2>
                  <p className="mt-1 text-xs text-ink-muted">
                    凭此链接可管理全部班级与作业，请勿公开分享。体验班级默认 24 小时后自动清理。
                  </p>
                  <div className="mt-2">
                    <LinkBox value={teacherLink || `${origin}#teacher`} label="教师管理链接" />
                  </div>
                </div>

              </section>
            </div>
          )}
        </div>
      )}

      <footer className="mt-4 flex flex-wrap items-center gap-2 text-[11px] text-ink-faint">
        <GraduationCap size={13} />
        {store.kind === 'online'
          ? '联机模式：成绩由服务端用同一套引擎重新计算，学生端提交的分数不会被采信。'
          : '演示模式：数据仅保存在当前标签页，关闭或超过 24 小时后重置。请勿录入真实个人信息。'}
      </footer>
    </div>
  );
}
