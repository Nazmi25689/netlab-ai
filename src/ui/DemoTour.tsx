import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Bot, CheckCircle2, Pause, Play, SkipForward, XCircle } from 'lucide-react';
import LabCanvas from './LabCanvas';
import { Badge, Evidence, Stat } from './ClassroomShared';
import {
  assignmentStats,
  cloneTopology,
  precheck,
  publishAssignment,
  reviewSubmission,
  submitWork,
  type Experiment,
} from '../engine/classroom';
import { buildTemplate } from '../engine/labTemplates';
import { simulatePing } from '../engine/simulator';
import { assignmentAnalytics } from '../engine/assignmentAnalytics';
import { AI_PRESET_EXAMPLES, applyAiDraft, parseAiDraft } from '../engine/aiAssist';
import { LAB_DIFFICULTY_LABEL } from '../engine/classroom';

/** 8 个阶段的时间轴（秒）：0/10/25/35/55/65/75/85，90 秒结束 */
const STAGE_BOUNDS = [0, 10, 25, 35, 55, 65, 75, 85];
const TOTAL_SECONDS = 90;
const STAGES = [
  '教学痛点：实验出题靠手写、逐份批改耗时、学情统计口径容易失真。',
  '教师输入中文教学目标，选用免 Key 预置示例（明确未调用模型）生成结构化方案。',
  '引擎预检：参考解 100 分、初始故障低分，教师确认后手动发布。',
  '学生排错：主链路正常，断开 R1↔R3 后备用路径失效。',
  '学生修复 R2 的 OSPF 配置，发包验证断链绕行恢复。',
  '学生提交，服务端同一套引擎自动评分，教师复核后生成最终分。',
  '学情分析：基于已提交样本的分布、知识点薄弱项与针对性建议（口径透明）。',
  '总结：出题 → 预检发布 → 排错修复 → 评分复核 → 学情建议，全流程闭环。',
];
const ROSTER = ['学生 01', '学生 02', '学生 03', '学生 04'];
const REVIEW_COMMENT = '提交说明未完整描述断链复测过程，扣 5 分';

type Props = { onExit: () => void };

/** 紧凑分数流：提交前 → 修复后 → 复核，一行呈现 30 → 100 → 95 */
function ScoreLine({ before, after, review }: { before: number; after: number; review: number | null }) {
  return (
    <p className="font-mono text-xs tabular-nums text-ink">
      提交前 <strong className="text-danger-deep">{before} / 100</strong>
      <ArrowRight size={11} className="mx-1 inline text-ink-faint" />
      修复后 <strong className="text-ok-deep">{after} / 100</strong>
      {review !== null && (
        <>
          <ArrowRight size={11} className="mx-1 inline text-ink-faint" />
          教师复核 <strong className="text-brand">{review} / 100</strong>
        </>
      )}
    </p>
  );
}

export default function DemoTour({ onExit }: Props) {
  const [seconds, setSeconds] = useState(0);
  const [paused, setPaused] = useState(false);

  const demo = useMemo(() => {
    // 与 AI 辅助出题面板相同的预置示例，走同一条解析校验链路（演示数据全部在内存构建）
    const example = AI_PRESET_EXAMPLES.find((item) => item.id === 'ospf-20min') ?? AI_PRESET_EXAMPLES[0];
    const parsed = parseAiDraft(example.content, 'preset');
    const draft = parsed.ok ? parsed.draft : null;
    const experiment: Experiment = { ...(draft ? applyAiDraft(draft) : buildTemplate('ospf')), demo: true };
    const report = precheck(experiment);
    const initial = report.initialTopology;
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
    let assignment = publishAssignment(experiment, ROSTER, Date.now());
    assignment = submitWork(assignment, ROSTER[0], {
      topology: fixed,
      note: '断链复测后开启 R2 OSPF，绕行恢复。',
      log: ['断链复测', '开启 R2 OSPF'],
    });
    assignment = submitWork(assignment, ROSTER[1], { topology: initial, note: '还没排查完。', log: ['查看拓扑'] });
    assignment = reviewSubmission(assignment, ROSTER[0], 95, REVIEW_COMMENT);
    return {
      experiment,
      draft,
      exampleGoal: example.goal,
      initial,
      fixed,
      cutId,
      normal,
      cutBefore,
      cutAfter,
      gradeInitial: report.initial,
      gradeFixed: report.reference,
      reportOk: report.ok,
      stats: assignmentStats(assignment),
      analytics: assignmentAnalytics(assignment),
      reviewScore: 95,
    };
  }, []);

  let stage = 0;
  for (let index = 0; index < STAGE_BOUNDS.length; index += 1) {
    if (seconds >= STAGE_BOUNDS[index]) stage = index;
  }
  const finished = seconds >= TOTAL_SECONDS;
  const displayed = useMemo(() => {
    const base = stage >= 4 ? demo.fixed : demo.initial;
    const cut = stage >= 3 && stage <= 5 && demo.cutId;
    if (!cut) return base;
    return { ...base, links: base.links.map((link) => (link.id === demo.cutId ? { ...link, disabled: true } : link)) };
  }, [demo, stage]);

  useEffect(() => {
    if (paused || finished) return;
    const timer = setInterval(() => setSeconds((value) => Math.min(TOTAL_SECONDS, value + 1)), 1000);
    return () => clearInterval(timer);
  }, [paused, finished]);

  const ping = stage >= 4 ? demo.cutAfter : demo.cutBefore;

  return (
    <div className="mx-auto w-full max-w-[1200px] px-3 py-3">
      <header className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-1.5">
        <strong className="text-sm text-ink">NetLab AI v5.2.1 · 90 秒评委自动演示</strong>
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
            onClick={() => setSeconds(stage + 1 < STAGE_BOUNDS.length ? STAGE_BOUNDS[stage + 1] : TOTAL_SECONDS)}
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

      <div className="mb-2 rounded-lg border border-line bg-surface px-3 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong className="text-xs text-ink">
            第 {stage + 1} / 8 步 · {Math.round((seconds / TOTAL_SECONDS) * 100)}%
          </strong>
          <span className="font-mono text-xs tabular-nums text-ink-faint">{TOTAL_SECONDS - seconds}s</span>
        </div>
        <progress max={TOTAL_SECONDS} value={seconds} className="mt-1 h-1.5 w-full accent-brand" />
        <p className="mt-1.5 text-xs text-ink-muted">{STAGES[stage]}</p>
      </div>

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_380px]">
        <section className="space-y-3">
          <LabCanvas topology={displayed} height="270px" ariaLabel="演示拓扑" />
          <div className="rounded-lg border border-line bg-surface p-3">
            <h2 className="text-sm font-semibold text-ink">
              {stage === 0 && '教学痛点：出题、批改、学情统计都靠人工'}
              {stage === 1 && '教师输入教学目标，免 Key 示例出方案（未调用模型）'}
              {stage === 2 && '引擎预检通过，教师手动发布'}
              {stage === 3 && '学生排错：断链后备用路径失效'}
              {stage === 4 && '修复 R2 OSPF，发包验证断链绕行'}
              {stage === 5 && '自动评分与教师复核：30 → 100 → 95'}
              {stage === 6 && '学情分析与针对性建议（已提交样本）'}
              {stage === 7 && '90 秒演示总结'}
            </h2>

            {stage === 0 && (
              <ul className="mt-2 space-y-1 text-xs text-ink-muted">
                <li>· 每次实验要手写拓扑、初始故障与评分项，出题成本高；</li>
                <li>· 几十份提交逐份批改耗时长，引擎分与复核分口径容易混淆；</li>
                <li>· 学情统计若不分「人次 / 评分项次数」与「已提交样本」，容易得出「全班掌握良好」的错误结论。</li>
              </ul>
            )}

            {stage === 1 && (
              <div className="mt-2 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-ink-muted">中文教学目标：</span>
                  <span className="rounded border border-line bg-white px-2 py-1 font-mono text-[11px] text-ink">
                    {demo.exampleGoal}
                  </span>
                  <Badge tone="muted">预置示例 · 未调用模型</Badge>
                </div>
                <p className="flex items-center gap-1 text-[11px] text-ink-faint">
                  <Bot size={12} />
                  本演示未配置任何 API Key，选用免 Key 预置示例（与真实模型同构、走同一条解析与预检链路），未调用任何模型。
                </p>
                {demo.draft && (
                  <div className="rounded border border-line p-2 text-[11px] leading-relaxed text-ink-muted">
                    <p className="font-medium text-ink">{demo.draft.title}</p>
                    <p>
                      难度 · {LAB_DIFFICULTY_LABEL[demo.draft.difficulty]} · {demo.draft.minutes} 分钟 · 可提交{' '}
                      {demo.draft.maxSubmits} 次 · 提示已开启 · 参考答案关闭
                    </p>
                    <p>
                      初始故障：<strong className="text-ink">R2 未启用 OSPF</strong> · 评分项：正常通信 30 / OSPF
                      协议配置 30 / 断链后备用路径绕行 40
                    </p>
                  </div>
                )}
              </div>
            )}

            {stage === 2 && (
              <div className="mt-2 space-y-1.5 text-xs text-ink-muted">
                <p className={demo.reportOk ? 'text-ok-deep' : 'text-danger-deep'}>
                  引擎预检{demo.reportOk ? '通过' : '未通过'}：参考解 {demo.gradeFixed.score} 分，初始故障状态{' '}
                  {demo.gradeInitial.score} 分（同一套仿真引擎实测，不采信外部分数）。
                </p>
                <p>
                  教师核对标题、目标要求、拓扑、故障、分级提示、时长、评分与参考方案后「应用到编辑器」，可继续修改；发布前必须再次通过引擎预检，由教师手动发布。
                </p>
                <p>
                  已发布到「网络工程 · 1 班（演示数据）」，共 {ROSTER.length} 名学生，每人有独立作答链接。
                </p>
                <p className="font-mono text-[11px] tabular-nums">
                  评分项：正常通信 30 · OSPF 协议配置 30 · 断链后备用路径绕行 40（合计 100）
                </p>
              </div>
            )}

            {stage === 3 && (
              <div className="mt-2 space-y-1.5 text-xs">
                <p className="flex items-center gap-1 text-ok-deep">
                  <CheckCircle2 size={14} />
                  主链路正常：{demo.normal.summary}
                </p>
                <p className="flex items-center gap-1 text-danger-deep">
                  <XCircle size={14} />
                  断开 R1↔R3 后：{ping.summary}
                </p>
                <p className="text-ink-faint">排查提示（分级提示已开启）：备用路径失效的原因是 R2 未启用 OSPF。</p>
                <details className="rounded border border-line bg-canvas px-2 py-1">
                  <summary className="cursor-pointer text-[11px] text-ink-muted">查看逐跳路径</summary>
                  <ol className="mt-1 space-y-1">
                    {ping.steps.map((step, index) => (
                      <li key={index} className="rounded border border-line bg-white px-2 py-1 text-[11px] text-ink-muted">
                        <strong className="text-ink">{step.deviceName}</strong>：{step.humanSummary}
                      </li>
                    ))}
                  </ol>
                </details>
              </div>
            )}

            {stage === 4 && (
              <div className="mt-2 space-y-1.5 text-xs">
                <p className="text-ink-muted">学生开启 R2 的 OSPF，重新发包验收（主链路仍断开）：</p>
                <p className={`flex items-center gap-1 ${ping.success ? 'text-ok-deep' : 'text-danger-deep'}`}>
                  {ping.success ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                  断开 R1↔R3 后：{ping.summary}
                </p>
                <details className="rounded border border-line bg-canvas px-2 py-1">
                  <summary className="cursor-pointer text-[11px] text-ink-muted">查看逐跳路径</summary>
                  <ol className="mt-1 space-y-1">
                    {ping.steps.map((step, index) => (
                      <li key={index} className="rounded border border-line bg-white px-2 py-1 text-[11px] text-ink-muted">
                        <strong className="text-ink">{step.deviceName}</strong>：{step.humanSummary}
                      </li>
                    ))}
                  </ol>
                </details>
              </div>
            )}

            {stage === 5 && (
              <div className="mt-2 space-y-1.5">
                <ScoreLine
                  before={demo.gradeInitial.score}
                  after={demo.gradeFixed.score}
                  review={demo.reviewScore}
                />
                <p className="text-xs text-ink-muted">
                  复核扣分原因：<strong className="text-ink">{REVIEW_COMMENT}</strong>。
                </p>
                <p className="text-[11px] text-ink-faint">
                  最终成绩以复核分为准；未复核的提交按引擎判定分展示，两个口径在统计中分开标注。
                </p>
                <details className="rounded border border-line bg-canvas px-2 py-1">
                  <summary className="cursor-pointer text-[11px] text-ink-muted">查看分项证据（引擎逐项实测）</summary>
                  <div className="mt-1.5 grid gap-2 lg:grid-cols-2">
                    <Evidence result={demo.gradeInitial} title={`提交前 · ${demo.gradeInitial.score} / 100`} />
                    <Evidence result={demo.gradeFixed} title={`修复后 · ${demo.gradeFixed.score} / 100`} />
                  </div>
                </details>
              </div>
            )}

            {stage === 6 && (
              <div className="mt-2 space-y-1.5">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <Stat label="班级人数" value={demo.stats.roster} />
                  <Stat label="已提交" value={demo.stats.submitted} />
                  <Stat label="提交率" value={`${Math.round(demo.stats.rate * 100)}%`} />
                  <Stat label="平均分" value={demo.stats.mean?.toFixed(1) ?? '—'} />
                </div>
                <div className="rounded border border-line p-2 text-[11px] text-ink-muted">
                  <p>
                    <strong className="text-ink">知识点掌握</strong>（评分项次数口径：3 项 × 已交 2 人）：
                    {demo.analytics.knowledge.map((item) => (
                      <span key={item.dimension} className="font-mono tabular-nums">
                        {' '}
                        {item.label} {item.passed} / {item.total} 次
                      </span>
                    ))}
                  </p>
                  <p className="mt-1">
                    <strong className="text-ink">教学建议</strong>（仅基于已提交样本）：
                    {demo.analytics.advice.slice(0, 2).map((item) => (
                      <span key={item.text}> · {item.text}</span>
                    ))}
                  </p>
                  <p className="mt-1 text-ink-faint">
                    结论只代表已交样本：2 人已交、2 人未交，绝不下「全班掌握良好」的结论。
                  </p>
                </div>
              </div>
            )}

            {stage === 7 && (
              <div className="mt-2 space-y-1.5">
                <p className="text-xs text-ink-muted">
                  出题（AI 辅助 · 免 Key 示例）→ 引擎预检与手动发布 → 学生排错修复 → 自动评分与教师复核 →
                  学情分析建议，全流程闭环；全程未写入任何真实作业与学习记录。
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      location.hash = 'teacher';
                    }}
                    className="flex items-center gap-1 rounded bg-brand px-3 py-1.5 text-xs font-medium text-white hover:bg-brand-hover"
                  >
                    进入教师工作台
                    <ArrowRight size={13} />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      location.hash = 'student';
                    }}
                    className="flex items-center gap-1 rounded border border-brand px-3 py-1.5 text-xs text-brand hover:bg-brand-soft"
                  >
                    进入学生学习
                    <ArrowRight size={13} />
                  </button>
                  <button
                    type="button"
                    onClick={onExit}
                    className="rounded border border-line px-3 py-1.5 text-xs text-ink-muted hover:border-danger hover:text-danger-deep"
                  >
                    退出演示回首页
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>

        <aside className="space-y-3">
          <div className="rounded-lg border border-line bg-surface p-3">
            <h2 className="text-sm font-semibold text-ink">演示说明</h2>
            <p className="mt-1 text-xs text-ink-muted">当前步骤：{STAGES[stage]}</p>
            <details className="mt-1.5 rounded border border-line bg-canvas px-2 py-1">
              <summary className="cursor-pointer text-[11px] text-ink-muted">展开全部 8 步</summary>
              <ol className="mt-1 space-y-1 text-[11px] text-ink-muted">
                {STAGES.map((text, index) => (
                  <li key={text} className={index === stage ? 'font-medium text-brand' : ''}>
                    {index + 1}. {text}
                  </li>
                ))}
              </ol>
            </details>
          </div>
          <div className="rounded-lg border border-line bg-surface p-3">
            <h2 className="text-sm font-semibold text-ink">当前评分</h2>
            <div className="mt-1">
              <ScoreLine
                before={demo.gradeInitial.score}
                after={demo.gradeFixed.score}
                review={stage >= 5 ? demo.reviewScore : null}
              />
            </div>
            <details className="mt-1.5 rounded border border-line bg-canvas px-2 py-1">
              <summary className="cursor-pointer text-[11px] text-ink-muted">查看分项证据</summary>
              <div className="mt-1.5">
                <Evidence result={stage >= 4 ? demo.gradeFixed : demo.gradeInitial} />
              </div>
            </details>
            <p className="mt-1.5 text-[11px] text-ink-faint">演示数据全部在内存中构建，与真实教学数据完全隔离。</p>
          </div>
          {finished && (
            <p className="rounded border border-ok/40 bg-ok-soft p-2 text-xs text-ok-deep">
              演示结束。可点击「进入教师工作台 / 进入学生学习」继续操作，或「退出演示回首页」。
            </p>
          )}
        </aside>
      </div>
    </div>
  );
}
