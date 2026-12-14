/**
 * V5.2 教学版 —— 教师学情统计增强（纯函数，基于真实提交数据，禁止伪造）。
 *
 * 口径说明（界面必须如实展示）：
 * - 分母 = 已提交学生人数；每位学生只计最新一次提交（仓库层保证每人至多一条最新记录）。
 * - 分布与平均分使用最终分（教师复核分优先，未复核使用引擎判定分），两者在界面中区分展示。
 * - knowledge.passed/total 是「评分项次数」= 评分项数 × 已交人数，不是人数；失分原因聚合为失分「人次」。
 * - 部分提交且高均分时只能说「已提交样本掌握良好」，不能下「全班掌握良好」的结论。
 * - 空数据（无人提交）时统计为 0 / 空，建议区明确提示「暂无数据」，绝不生成虚构结论。
 */
import {
  finalScore,
  type Assignment,
  type Submission,
} from './classroom';
import { SKILL_DIMENSIONS, type SkillDimension } from './learningProfile';
import type { LabKind } from './classroom';

/** 实验类型 → 技能维度（与学习画像的 5 维能力雷达对齐） */
export const LAB_DIMENSION: Record<LabKind, SkillDimension> = {
  ospf: 'ospf',
  vlan: 'vlan',
  trunk: 'vlan',
  'router-on-stick': 'vlan',
  static: 'route',
  'default-route': 'route',
  acl: 'acl',
  nat: 'natGateway',
};

export type ScoreBand = {
  label: string;
  min: number;
  max: number;
  count: number;
};

export type KnowledgeRate = {
  dimension: SkillDimension;
  label: string;
  topic: string;
  passed: number;
  total: number;
  /** 通过率 0~1；total 为 0 时为 null */
  rate: number | null;
  level: 'good' | 'ok' | 'weak' | 'empty';
};

export type TeachingAdvice = {
  tone: 'ok' | 'warn' | 'info' | 'empty';
  text: string;
};

export type AssignmentAnalytics = {
  /** 已提交人数（最新提交去重后） */
  submitted: number;
  roster: number;
  /** 最终分平均（复核分优先），无提交为 null */
  mean: number | null;
  /** 最终分分布（复核分优先） */
  distribution: ScoreBand[];
  /** 按技能维度聚合的评分项通过率（同一维度的多个评分项合并统计） */
  knowledge: KnowledgeRate[];
  /** 基于真实数据的教学建议；空数据时只有一条「暂无数据」说明 */
  advice: TeachingAdvice[];
  /** 引擎判定分平均（未复核口径），无提交为 null */
  engineMean: number | null;
  reviewed: number;
  pendingReview: number;
};

export const SCORE_BANDS: Omit<ScoreBand, 'count'>[] = [
  { label: '0-59', min: 0, max: 59 },
  { label: '60-69', min: 60, max: 69 },
  { label: '70-79', min: 70, max: 79 },
  { label: '80-89', min: 80, max: 89 },
  { label: '90-100', min: 90, max: 100 },
];

function bandOf(score: number): number {
  if (score < 60) return 0;
  if (score < 70) return 1;
  if (score < 80) return 2;
  if (score < 90) return 3;
  return 4;
}

/** 汇总某一评分项上所有失分行（!ok）的具体失分原因，按失分人次降序 */
function failureReasons(submissions: Submission[], index: number): { text: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const item of submissions) {
    const row = item.auto.rows[index];
    if (!row || row.ok) continue;
    const text = row.detail.replace(/^失分原因：/, '').trim() || '验收未通过';
    counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([text, count]) => ({ text, count }))
    .sort((a, b) => b.count - a.count);
}

/** 最新提交（每人一条）去重口径说明 + 空数据兜底 */
export function assignmentAnalytics(a: Assignment): AssignmentAnalytics {
  const submissions: Submission[] = a.submissions;
  const submitted = submissions.length;
  const finalScores = submissions.map(finalScore);
  const engineScores = submissions.map((item) => item.auto.score);
  const mean = submitted ? finalScores.reduce((sum, value) => sum + value, 0) / submitted : null;
  const engineMean = submitted ? engineScores.reduce((sum, value) => sum + value, 0) / submitted : null;

  const distribution: ScoreBand[] = SCORE_BANDS.map((band) => ({ ...band, count: 0 }));
  for (const score of finalScores) distribution[bandOf(score)].count += 1;

  // ---- 知识点掌握：评分项按实验类型映射到技能维度后聚合 ----
  const dimension = LAB_DIMENSION[a.experiment.kind];
  const meta = SKILL_DIMENSIONS.find((item) => item.key === dimension) ?? SKILL_DIMENSIONS[0];
  const totalSlots = a.experiment.checks.length;
  const passed = a.experiment.checks.reduce(
    (sum, _check, index) =>
      sum + submissions.filter((item) => item.auto.rows[index]?.ok).length,
    0,
  );
  const slotTotal = submitted * totalSlots;
  const rate = slotTotal === 0 ? null : passed / slotTotal;
  const knowledge: KnowledgeRate[] = [
    {
      dimension,
      label: meta.label,
      topic: meta.topic,
      passed,
      total: slotTotal,
      rate,
      level: slotTotal === 0 ? 'empty' : rate! >= 0.8 ? 'good' : rate! >= 0.6 ? 'ok' : 'weak',
    },
  ];

  // ---- 教学建议：只从真实数据推导 ----
  const advice: TeachingAdvice[] = [];
  if (submitted === 0) {
    advice.push({
      tone: 'empty',
      text: '暂无学生提交。统计与教学建议将在学生提交后基于真实数据生成，不会展示任何虚构结论。',
    });
    return {
      submitted,
      roster: a.roster.length,
      mean,
      engineMean,
      distribution,
      knowledge,
      advice,
      reviewed: submissions.filter((item) => item.review).length,
      pendingReview: submitted,
    };
  }

  const submitRate = a.roster.length ? submitted / a.roster.length : 0;
  if (submitRate < 0.5) {
    advice.push({
      tone: 'warn',
      text: `提交率仅 ${Math.round(submitRate * 100)}%（${submitted}/${a.roster.length} 人），建议提醒未提交的学生及时完成。`,
    });
  }
  const weakItems = a.experiment.checks
    .map((check, index) => {
      const ok = submissions.filter((item) => item.auto.rows[index]?.ok).length;
      return { index, label: check.label, passed: ok, total: submitted, rate: ok / submitted };
    })
    .filter((item) => item.rate < 0.6)
    .sort((x, y) => x.rate - y.rate)
    .slice(0, 3);
  for (const item of weakItems) {
    const reasons = failureReasons(submissions, item.index).slice(0, 2);
    const reasonText = reasons.map((reason) => `${reason.text}（${reason.count} 人次）`).join('；');
    advice.push({
      tone: 'warn',
      text:
        `「${item.label}」通过率仅 ${Math.round(item.rate * 100)}%（${item.passed}/${item.total} 人），失分 ${item.total - item.passed} 人次。` +
        (reasonText
          ? `主要失分原因：${reasonText}。建议课堂针对该原因演示对应配置步骤，让学生对照自查修正。`
          : `建议课堂重点讲解${meta.topic}并安排针对性练习。`),
    });
  }
  if (mean !== null && mean < 60) {
    advice.push({
      tone: 'warn',
      text: `已提交样本平均最终分仅 ${mean.toFixed(1)}，整体掌握不足，建议复习${meta.topic}相关基础后重做实验。`,
    });
  }
  if (mean !== null && mean >= 85 && weakItems.length === 0) {
    // 部分提交时高均分只代表已交样本，不得下「全班掌握良好」的结论
    const coversClass = submitRate >= 0.8;
    advice.push({
      tone: coversClass ? 'ok' : 'info',
      text: coversClass
        ? `已提交学生平均最终分 ${mean.toFixed(1)}，掌握良好，可以进入下一知识点。`
        : `已提交样本平均最终分 ${mean.toFixed(1)}，掌握良好；但提交率仅 ${Math.round(submitRate * 100)}%，该结论仅代表已交样本，不能代表全班。`,
    });
  }
  const pending = submissions.filter((item) => !item.review).length;
  if (pending > 0) {
    advice.push({
      tone: 'info',
      text: `还有 ${pending} 份提交待教师复核。最终成绩以复核分为准，未复核前按引擎判定分展示。`,
    });
  }
  if (advice.length === 0) {
    advice.push({ tone: 'ok', text: '各项验收通过率与成绩分布正常，暂无需特别干预。' });
  }

  return {
    submitted,
    roster: a.roster.length,
    mean,
    engineMean,
    distribution,
    knowledge,
    advice,
    reviewed: submissions.filter((item) => item.review).length,
    pendingReview: pending,
  };
}

/** 分布条形图数据（界面直接渲染） */
export function distributionBarMax(distribution: ScoreBand[]): number {
  return Math.max(1, ...distribution.map((band) => band.count));
}
