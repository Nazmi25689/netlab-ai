import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Pause, Play, SkipForward, XCircle } from 'lucide-react';
import LabCanvas from './LabCanvas';
import { Badge, Evidence, Stat } from './ClassroomShared';
import {
  assignmentStats,
  cloneTopology,
  gradeSubmission,
  initialTopology,
  publishAssignment,
  submitWork,
  type Experiment,
} from '../engine/classroom';
import { buildTemplate } from '../engine/labTemplates';
import { simulatePing } from '../engine/simulator';

const STAGE_SECONDS = 15;
const STAGES = [
  '教师工作台：选择 OSPF 三角拓扑模板，指定 R2 为故障设备，预检通过。',
  '教师发布实验，学生收到任务：PC1 与 PC2 必须双向互通，且主链路断开后能绕行。',
  '学生测试网络：主链路正常时能通；断开 R1↔R3 后备用路径失效。',
  '学生修复 R2 的 OSPF 配置，重新验收，备用路径恢复。',
  '学生提交作业，服务端用同一套引擎自动评分：30 分 → 100 分。',
  '教师查看学生提交、分项得分、批改结果与班级学情分析。',
];
const ROSTER = ['学生 01', '学生 02', '学生 03', '学生 04'];

type Props = { onExit: () => void };

export default function DemoTour({ onExit }: Props) {
  const [seconds, setSeconds] = useState(0);
  const [paused, setPaused] = useState(false);

  const demo = useMemo(() => {
    const experiment: Experiment = { ...buildTemplate('ospf'), demo: true };
    const initial = initialTopology(experiment);
    const fixed = cloneTopology(initial);
    const r2 = fixed.devices.find((device) => device.id === 'r2');
    if (r2) r2.ospfEnabled = true;
    const mainLink = experiment.checks.find((check) => check.kind === 'reach' && check.cutLinkIds?.length);
    const cutId = mainLink && mainLink.kind === 'reach' ? mainLink.cutLinkIds![0] : undefined;
    const withCut = (topology: typeof initial) => ({
      ...topology,
      links: topology.links.map((link) => (link.id === cutId ? { ...link, disabled: true } : link)),
    });
    const normal = simulatePing(initial, 'pc1', '10.0.3.10');
    const cutBefore = simulatePing(withCut(initial), 'pc1', '10.0.3.10');
    const cutAfter = simulatePing(withCut(fixed), 'pc1', '10.0.3.10');
    const gradeInitial = gradeSubmission(experiment, initial);
    const gradeFixed = gradeSubmission(experiment, fixed);
    let assignment = publishAssignment(experiment, ROSTER, Date.now());
    assignment = submitWork(assignment, ROSTER[0], { topology: fixed, note: 'R2 未启用 OSPF，断链后才发现。', log: ['断链复测', '开启 R2 OSPF'] });
    assignment = submitWork(assignment, ROSTER[1], { topology: initial, note: '还没排查完。', log: ['查看拓扑'] });
    return {
      experiment,
      initial,
      fixed,
      cutId,
      normal,
      cutBefore,
      cutAfter,
      gradeInitial,
      gradeFixed,
      stats: assignmentStats(assignment),
      assignment,
    };
  }, []);

  const stage = Math.min(5, Math.floor(seconds / STAGE_SECONDS));
  const finished = seconds >= 90;
  const displayed = useMemo(() => {
    const base = stage >= 3 ? demo.fixed : demo.initial;
    if (stage < 2 || !demo.cutId) return base;
    return { ...base, links: base.links.map((link) => (link.id === demo.cutId ? { ...link, disabled: true } : link)) };
  }, [demo, stage]);

  useEffect(() => {
    if (paused || finished) return;
    const timer = setInterval(() => setSeconds((value) => Math.min(90, value + 1)), 1000);
    return () => clearInterval(timer);
  }, [paused, finished]);

  const ping = stage < 3 ? demo.cutBefore : demo.cutAfter;

  return (
    <div className="mx-auto w-full max-w-[1200px] px-3 py-3">
      <header className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2">
        <strong className="text-sm text-ink">NetLab AI v5.1.3 · 90 秒评委自动演示</strong>
        <Badge tone="warn">独立演示数据 · 不写入任何真实作业与学习记录</Badge>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setPaused(!paused)}
            className="flex items-center gap-1 rounded border border-line px-2 py-1 text-xs text-ink-muted hover:border-brand hover:text-brand"
          >
            {paused ? <Play size={13} /> : <Pause size={13} />}
            {paused ? '继续' : '暂停'}
          </button>
          <button
            type="button"
            disabled={finished}
            onClick={() => setSeconds(Math.min(90, (stage + 1) * STAGE_SECONDS))}
            className="flex items-center gap-1 rounded border border-line px-2 py-1 text-xs text-ink-muted hover:border-brand hover:text-brand disabled:opacity-40"
          >
            <SkipForward size={13} />
            下一步
          </button>
          <button
            type="button"
            onClick={onExit}
            className="rounded border border-line px-2 py-1 text-xs text-ink-muted hover:border-danger hover:text-danger-deep"
          >
            退出演示
          </button>
        </div>
      </header>

      <div className="mb-3 rounded-lg border border-line bg-surface p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong className="text-xs text-ink">
            第 {stage + 1} / 6 步 · {Math.round((seconds / 90) * 100)}%
          </strong>
          <span className="font-mono text-xs tabular-nums text-ink-faint">{90 - seconds}s</span>
        </div>
        <progress max={90} value={seconds} className="mt-1 h-1.5 w-full accent-brand" />
        <p className="mt-2 text-xs text-ink-muted">{STAGES[stage]}</p>
      </div>

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_400px]">
        <section className="space-y-3">
          <LabCanvas topology={displayed} height="300px" ariaLabel="演示拓扑" />
          <div className="rounded-lg border border-line bg-surface p-3">
            <h2 className="text-sm font-semibold text-ink">
              {stage === 0 && '教师出题：OSPF 三角拓扑综合实验'}
              {stage === 1 && '学生收到的任务'}
              {stage === 2 && '学生测试网络'}
              {stage === 3 && '学生修复 R2 的 OSPF 配置'}
              {stage === 4 && '服务端自动评分'}
              {stage === 5 && '教师批改与学情分析'}
            </h2>
            {stage === 0 && (
              <div className="mt-2 space-y-2 text-xs text-ink-muted">
                <p>{demo.experiment.brief}</p>
                <p>
                  初始故障：<strong className="text-ink">R2 未启用 OSPF</strong> · 评分项：正常通信 30 / OSPF 配置 30 /
                  断链绕行 40
                </p>
                <p className="text-ok-deep">预检通过：参考解 {demo.gradeFixed.score} 分，初始状态 {demo.gradeInitial.score} 分。</p>
              </div>
            )}
            {stage === 1 && (
              <div className="mt-2 space-y-2 text-xs text-ink-muted">
                <p>实验已发布到「网络工程 · 1 班（演示数据）」，共 {ROSTER.length} 名学生，每人有独立作答链接。</p>
                <ul className="space-y-1">
                  {demo.experiment.checks.map((check) => (
                    <li key={check.label} className="flex justify-between">
                      <span>{check.label}</span>
                      <span className="font-mono tabular-nums">{check.points} 分</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {stage >= 2 && stage <= 3 && (
              <div className="mt-2 space-y-2 text-xs">
                {stage === 2 && (
                  <p className="flex items-center gap-1 text-ok-deep">
                    <CheckCircle2 size={14} />
                    主链路正常：{demo.normal.summary}
                  </p>
                )}
                <p className={`flex items-center gap-1 ${ping.success ? 'text-ok-deep' : 'text-danger-deep'}`}>
                  {ping.success ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                  断开 R1↔R3 后：{ping.summary}
                </p>
                <ol className="space-y-1">
                  {ping.steps.map((step, index) => (
                    <li key={index} className="rounded border border-line bg-canvas px-2 py-1 text-[11px] text-ink-muted">
                      <strong className="text-ink">{step.deviceName}</strong>：{step.humanSummary}
                    </li>
                  ))}
                </ol>
              </div>
            )}
            {stage === 4 && (
              <div className="mt-2 space-y-2">
                <p className="text-xs text-ink-muted">同一套确定性引擎分别给「初始状态」和「修复后」打分：</p>
                <Evidence result={demo.gradeInitial} title={`提交前 · ${demo.gradeInitial.score} / 100`} />
                <Evidence result={demo.gradeFixed} title={`修复后 · ${demo.gradeFixed.score} / 100`} />
              </div>
            )}
            {stage === 5 && (
              <div className="mt-2 space-y-2">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <Stat label="班级人数" value={demo.stats.roster} />
                  <Stat label="已提交" value={demo.stats.submitted} />
                  <Stat label="提交率" value={`${Math.round(demo.stats.rate * 100)}%`} />
                  <Stat label="平均分" value={demo.stats.mean?.toFixed(1) ?? '—'} />
                </div>
                <div className="rounded border border-line p-2">
                  <h3 className="text-xs font-semibold text-ink">各项验收通过率</h3>
                  {demo.stats.itemRates.map((item) => (
                    <div key={item.label} className="mt-1 flex justify-between text-xs text-ink-muted">
                      <span>{item.label}</span>
                      <span className="font-mono tabular-nums">
                        {item.passed} / {item.total}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="rounded border border-line p-2">
                  <h3 className="text-xs font-semibold text-ink">高频错误</h3>
                  {demo.stats.topErrors.map((item) => (
                    <div key={item.label} className="mt-1 flex justify-between text-xs text-ink-muted">
                      <span>{item.label}</span>
                      <span className="font-mono tabular-nums text-danger-deep">{item.count} 人次</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>

        <aside className="space-y-3">
          <div className="rounded-lg border border-line bg-surface p-3">
            <h2 className="text-sm font-semibold text-ink">演示说明</h2>
            <ol className="mt-2 space-y-1 text-xs text-ink-muted">
              {STAGES.map((text, index) => (
                <li key={text} className={index === stage ? 'font-medium text-brand' : ''}>
                  {index + 1}. {text}
                </li>
              ))}
            </ol>
          </div>
          <div className="rounded-lg border border-line bg-surface p-3">
            <h2 className="text-sm font-semibold text-ink">当前评分</h2>
            <p className="mt-1 text-xs text-ink-muted">
              引擎实时计算：初始 {demo.gradeInitial.score} 分 → 修复后 {demo.gradeFixed.score} 分。
            </p>
            <div className="mt-2">
              <Evidence result={stage >= 3 ? demo.gradeFixed : demo.gradeInitial} />
            </div>
          </div>
          {finished && (
            <p className="rounded border border-ok/40 bg-ok-soft p-2 text-xs text-ok-deep">
              演示结束。可以点击「退出演示」回到首页，或进入教师工作台、学生学习继续操作。
            </p>
          )}
        </aside>
      </div>
    </div>
  );
}
