import { describe, expect, it } from 'vitest';
import { assignmentAnalytics, LAB_DIMENSION, SCORE_BANDS } from '../assignmentAnalytics';
import {
  gradeSubmission,
  initialTopology,
  publishAssignment,
  reviewSubmission,
  submitWork,
  type Assignment,
  type Work,
} from '../classroom';
import { buildTemplate, LAB_TEMPLATES } from '../labTemplates';
import { SKILL_DIMENSIONS } from '../learningProfile';

const experiment = buildTemplate('static');
const work = (topology: Assignment['experiment']['base']): Work => ({ topology, note: '', log: [] });

function seedAssignments(): Assignment {
  const assignment = publishAssignment(experiment, ['学生A', '学生B', '学生C']);
  // A：直接提交参考解（满分）
  let next = submitWork(assignment, '学生A', work(experiment.base));
  // B：先提交未修复拓扑（低分），再重交参考解（最新一次为准，去重统计）
  next = submitWork(next, '学生B', work(initialTopology(experiment)));
  next = submitWork(next, '学生B', work(experiment.base));
  // C：只提交未修复拓扑（低分）
  next = submitWork(next, '学生C', work(initialTopology(experiment)));
  // 教师复核 A：复核分 95 优先于引擎分 100
  next = reviewSubmission(next, '学生A', 95, '步骤规范，扣 5 分');
  return next;
}

describe('assignmentAnalytics 口径与空数据', () => {
  it('空数据：无提交时如实返回空统计与「暂无数据」建议，禁止伪造', () => {
    const assignment = publishAssignment(experiment, ['学生A', '学生B']);
    const analytics = assignmentAnalytics(assignment);
    expect(analytics.submitted).toBe(0);
    expect(analytics.mean).toBeNull();
    expect(analytics.engineMean).toBeNull();
    expect(analytics.distribution.every((band) => band.count === 0)).toBe(true);
    expect(analytics.knowledge[0].rate).toBeNull();
    expect(analytics.knowledge[0].level).toBe('empty');
    expect(analytics.advice).toHaveLength(1);
    expect(analytics.advice[0].tone).toBe('empty');
    expect(analytics.advice[0].text).toContain('暂无');
  });

  it('分布档位定义完整覆盖 0~100', () => {
    expect(SCORE_BANDS[0].min).toBe(0);
    expect(SCORE_BANDS[SCORE_BANDS.length - 1].max).toBe(100);
  });
});

describe('assignmentAnalytics 基于真实提交', () => {
  const assignment = seedAssignments();
  const analytics = assignmentAnalytics(assignment);

  it('每位学生只计最新一次提交（重交去重），分母为已提交人数', () => {
    expect(analytics.submitted).toBe(3);
    expect(assignment.submissions).toHaveLength(3);
    expect(assignment.submissions.find((item) => item.name === '学生B')?.revision).toBe(2);
    // B 的低分历史不计入分布（最新一次为满分）
    expect(analytics.distribution.map((band) => band.count)).toEqual([1, 0, 0, 0, 2]);
  });

  it('分布与均值使用最终分：复核分 95 优先于引擎分 100', () => {
    expect(analytics.mean).toBeCloseTo((95 + 100 + 30) / 3, 5);
    expect(analytics.engineMean).toBeCloseTo((100 + 100 + 30) / 3, 5);
    expect(analytics.reviewed).toBe(1);
    expect(analytics.pendingReview).toBe(2);
  });

  it('知识点按实验类型归入学习画像维度并聚合通过率', () => {
    expect(LAB_DIMENSION[experiment.kind]).toBe('route');
    const knowledge = analytics.knowledge[0];
    expect(knowledge.dimension).toBe('route');
    expect(knowledge.total).toBe(9); // 3 项评分项 × 3 人
    // A 3/3 + B（最新提交）3/3 + C 1/3（只有去程静态路由存在）
    expect(knowledge.passed).toBe(7);
    expect(knowledge.rate).toBeCloseTo(7 / 9, 5);
    expect(knowledge.level).toBe('ok');
    expect(SKILL_DIMENSIONS.some((item) => item.key === 'route')).toBe(true);
  });

  it('建议由真实数据推导：待复核提示存在，不出现虚构结论', () => {
    expect(analytics.advice.length).toBeGreaterThanOrEqual(1);
    expect(analytics.advice.some((item) => item.text.includes('待教师复核'))).toBe(true);
    expect(analytics.advice.every((item) => item.tone !== 'empty')).toBe(true);
  });

  it('无薄弱项且全员提交且平均分高时给出正向建议', () => {
    // 全员满分并全部复核
    let all = publishAssignment(experiment, ['甲', '乙']);
    all = submitWork(all, '甲', work(experiment.base));
    all = submitWork(all, '乙', work(experiment.base));
    const okAnalytics = assignmentAnalytics(all);
    expect(okAnalytics.mean).toBe(100);
    expect(okAnalytics.advice.some((item) => item.tone === 'ok')).toBe(true);
    expect(okAnalytics.advice.some((item) => item.text.includes('已提交学生平均最终分 100.0，掌握良好'))).toBe(true);
    expect(okAnalytics.knowledge[0].rate).toBe(1);
    // 结论限定在已提交学生，不得出现「全班掌握良好」的绝对表述
    expect(okAnalytics.advice.every((item) => !item.text.includes('全班掌握良好'))).toBe(true);
  });

  it('1 人交满分其余未交：有提交率提醒，高均分只能代表已交样本，不得宣称全班掌握良好', () => {
    let partial = publishAssignment(experiment, ['甲', '乙', '丙', '丁']);
    partial = submitWork(partial, '甲', work(experiment.base));
    const partialAnalytics = assignmentAnalytics(partial);
    expect(partialAnalytics.submitted).toBe(1);
    expect(partialAnalytics.mean).toBe(100);
    // 提交率提醒
    expect(
      partialAnalytics.advice.some((item) => item.tone === 'warn' && item.text.includes('提交率仅 25%')),
    ).toBe(true);
    // 高均分结论必须限定「已提交样本」，且明确不能代表全班
    expect(
      partialAnalytics.advice.some((item) => item.tone === 'info' && item.text.includes('不能代表全班')),
    ).toBe(true);
    expect(partialAnalytics.advice.every((item) => !item.text.includes('全班掌握良好'))).toBe(true);
  });

  it('薄弱项（通过率 < 60%）产生针对性建议，并聚合具体失分原因与人次', () => {
    // 三人全部未修复：reach 与回程静态路由通过率 0
    let all = publishAssignment(experiment, ['甲', '乙', '丙']);
    for (const name of ['甲', '乙', '丙']) {
      all = submitWork(all, name, work(initialTopology(experiment)));
    }
    const weakAnalytics = assignmentAnalytics(all);
    expect(weakAnalytics.knowledge[0].rate).toBeCloseTo(1 / 3, 5);
    expect(weakAnalytics.knowledge[0].level).toBe('weak');
    expect(weakAnalytics.advice.some((item) => item.tone === 'warn' && item.text.includes('通过率仅'))).toBe(true);
    expect(weakAnalytics.advice.some((item) => item.text.includes('平均最终分'))).toBe(true);
    // 建议必须包含从失分行 detail 聚合出的具体失分原因（带人次），而不是只提知识主题
    const weakAdvice = weakAnalytics.advice.find((item) => item.tone === 'warn' && item.text.includes('通过率仅'));
    expect(weakAdvice?.text).toContain('主要失分原因');
    expect(weakAdvice?.text).toMatch(/人次/);
    // 失分原因与引擎逐行 detail 一致：三人同一初始故障，reach 项同一原因出现 3 人次
    const reachDetail = gradeSubmission(experiment, initialTopology(experiment)).rows[0].detail;
    const reachReason = reachDetail.replace(/^失分原因：/, '').trim();
    expect(reachReason.length).toBeGreaterThan(0);
    expect(weakAdvice?.text).toContain(reachReason);
    expect(weakAdvice?.text).toContain('（3 人次）');
  });
});

describe('LAB_DIMENSION 覆盖全部模板', () => {
  it('8 套模板都有对应的能力维度', () => {
    for (const template of LAB_TEMPLATES) {
      expect(LAB_DIMENSION[template.kind], template.id).toBeDefined();
    }
  });
});
