import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_PRESET, SCENARIO_PRESETS, grantsClearance } from '../../scenarios/presets';
import { applyFix } from '../fixApplier';
import {
  DEFAULT_EXAM_SEED,
  EXAM_MAX_SCORE,
  HINT_PENALTY,
  emptyExamSession,
  endExamSession,
  gradeExam,
  injectRandomFaults,
  markExamPassRecorded,
  revertFaults,
  submitExam,
  type ExamSession,
} from '../faultInjector';
import {
  BASE_SCORE,
  buildReport,
  clearProfile,
  diagnosisMistakeOf,
  dimensionOfFaultKind,
  loadProfile,
  recordMistake,
  recordSuccess,
} from '../learningProfile';
import { buildReportHtml } from '../reportBuilder';
import { simulatePing } from '../simulator';
import type { Topology } from '../types';

const preset = (id: string) => SCENARIO_PRESETS.find((item) => item.id === id)!;

/**
 * 复刻 App.startExam 的出题流程：
 * 默认首屏（宿舍 ACL 本身不通）没有健康通路 → 回退到健康基线「① 同网段 vs 跨网段」出题。
 */
function startExamOnDefaultPage(count: 1 | 2 = 1): ExamSession {
  const broken = preset('trouble-dorm-acl').topology;
  const first = injectRandomFaults(broken, count, DEFAULT_EXAM_SEED + 1);
  const exam =
    first.faults.length === 0
      ? injectRandomFaults(preset('teach-same-cross').topology, count, DEFAULT_EXAM_SEED + 1)
      : first;
  expect(exam.faults.length).toBeGreaterThan(0);
  return { ...emptyExamSession(), exam };
}

// ============================================================
// 回归：盲排验通误判（验通必须绑定本场考题保存的源设备与目标 IP）
// ============================================================

describe('盲排验通回归：自由选点 Ping 不得影响判分', () => {
  it('路径②：原题未修复时，把自由选点 Ping 目标改成源设备自己的 IP，验通仍必须失败', () => {
    const session = startExamOnDefaultPage();
    const exam = session.exam!;
    const srcDevice = exam.faultedTopology.devices.find((device) => device.id === exam.srcDeviceId)!;
    const ownIp = srcDevice.interfaces.find((iface) => iface.ip)!.ip!;

    // 自身地址可以 Ping 通，但没有经过双向转发，底层验通也应拒绝。
    expect(simulatePing(exam.faultedTopology, exam.srcDeviceId, ownIp).success).toBe(true);
    expect(gradeExam(exam.faultedTopology, exam.srcDeviceId, ownIp)).toMatchObject({ passed: false, score: 0 });

    // 新判分入口始终用考题保存的源目：原题没修好 → 依然失败
    const grade = submitExam(exam.faultedTopology, session)!;
    expect(grade.passed).toBe(false);
    expect(grade.score).toBe(0);
    expect(grade.summary).toContain('验通失败');
  });

  it('路径②：把自由选点 Ping 源设备换成另一台主机，验通同样不受影响', () => {
    const session = startExamOnDefaultPage();
    const exam = session.exam!;
    const otherHost = exam.faultedTopology.devices.find(
      (device) => (device.type === 'pc' || device.type === 'server') && device.id !== exam.srcDeviceId,
    )!;
    const otherIp = otherHost.interfaces.find((iface) => iface.ip)!.ip!;

    expect(simulatePing(exam.faultedTopology, otherHost.id, otherIp).success).toBe(true);
    expect(gradeExam(exam.faultedTopology, otherHost.id, otherIp)).toMatchObject({ passed: false, score: 0 });

    // 新判分入口：判的仍然是本场考题的源目
    const grade = submitExam(exam.faultedTopology, session)!;
    expect(grade.result).toMatchObject({ srcDeviceId: exam.srcDeviceId, dstIp: exam.dstIp });
    expect(grade.passed).toBe(false);
    expect(grade.result.failure?.deviceId).toBeTruthy();
  });

  it('按题意修好原故障后可以通过，阶梯提示仍按每条 10 分扣', () => {
    const session = startExamOnDefaultPage();
    const exam = session.exam!;
    const fixed = revertFaults(exam.faultedTopology, exam.faults);

    expect(submitExam(fixed, session)!.score).toBe(EXAM_MAX_SCORE);
    expect(submitExam(fixed, { ...session, hintCount: 1 })!.score).toBe(EXAM_MAX_SCORE - HINT_PENALTY);
    expect(submitExam(fixed, { ...session, hintCount: 2 })!.score).toBe(EXAM_MAX_SCORE - 2 * HINT_PENALTY);
  });

  it('考场内排障操作（改设备 / CLI 写配置 / 断线恢复）保留当前考题，判分仍绑定考题源目', () => {
    const session = startExamOnDefaultPage();
    const exam = session.exam!;
    // 模拟一次合法的排障编辑：把链路状态整体恢复（等价于画布一键恢复连线 / CLI 写配置）
    const edited: Topology = {
      ...exam.faultedTopology,
      links: exam.faultedTopology.links.map((link) => ({ ...link, disabled: false })),
    };

    // 会话对象原样保留（没有被结束）
    expect(session.exam).toBe(exam);
    expect(session.hintCount).toBe(0);

    // 判分结果与「直接用考题源目判分」完全一致
    const grade = submitExam(edited, session)!;
    const expected = gradeExam(edited, exam.srcDeviceId, exam.dstIp, { hintCount: 0 });
    expect(grade.passed).toBe(expected.passed);
    expect(grade.score).toBe(expected.score);
  });
});

describe('盲排验通回归：整张拓扑被替换时结束当前考题', () => {
  it('路径①：切到健康场景后原考题已结束，提交验通不再出分', () => {
    const session = startExamOnDefaultPage();
    const ospf = preset('teach-ospf');

    // 旧判分表达式（当前画布 + 自由选点源目）会误判成满分
    const legacy = gradeExam(ospf.topology, ospf.srcDeviceId, ospf.dstIp, { hintCount: 0 });
    expect(legacy.passed).toBe(true);
    expect(legacy.score).toBe(EXAM_MAX_SCORE);

    // 切场景 / 重置 / JSON 导入 / AI 加载 / 分享链接都会结束考题
    const ended = endExamSession(session);
    expect(ended.exam).toBeNull();
    expect(ended.hintCount).toBe(0);
    expect(ended.revealed).toEqual([]);
    expect(submitExam(ospf.topology, ended)).toBeNull();
  });

  it('空闲考场不出分：没有进行中的考题时提交验通返回 null', () => {
    expect(submitExam(preset('teach-ospf').topology, emptyExamSession())).toBeNull();
  });

  it('结束考题是幂等的：空闲会话原样返回，不产生新对象', () => {
    const idle = emptyExamSession();
    expect(endExamSession(idle)).toBe(idle);

    const running = startExamOnDefaultPage();
    const ended = endExamSession(running);
    expect(ended).not.toBe(running);
    expect(endExamSession(ended)).toBe(ended);
  });

  it('结束考题不还原拓扑：结束后的会话里没有任何拓扑快照可回滚', () => {
    const session = startExamOnDefaultPage();
    const ended = endExamSession(session);

    expect(Object.keys(ended).sort()).toEqual(['exam', 'hintCount', 'passedRecorded', 'revealed']);
    expect(ended.exam).toBeNull();
    expect(ended.passedRecorded).toBe(false);
  });
});

// ============================================================
// 回归：普通关卡「已通关」徽章误判（自 Ping 不得授予徽章）
// ============================================================

describe('关卡徽章回归：只在成功诊断对应场景要求的源设备与目标时授予', () => {
  it('自 Ping 成功：诊断结果保留为成功，但不给徽章', () => {
    const scenario = DEFAULT_PRESET; // ⑤ 宿舍电脑连不上教务系统
    const srcDevice = scenario.topology.devices.find((device) => device.id === scenario.srcDeviceId)!;
    const ownIp = srcDevice.interfaces.find((iface) => iface.ip)!.ip!;

    const result = simulatePing(scenario.topology, scenario.srcDeviceId, ownIp);
    expect(result.success).toBe(true); // 自由 Ping 的正常诊断结果保留

    expect(
      grantsClearance({
        success: result.success,
        preset: scenario,
        scenarioIdAtStart: scenario.id,
        scenarioIdNow: scenario.id,
        src: scenario.srcDeviceId,
        dst: ownIp,
      }),
    ).toBe(false);
  });

  it('预设源目：ACL 修复前仍失败不给徽章，修复后双向连通才给徽章', () => {
    const scenario = DEFAULT_PRESET;

    const before = simulatePing(scenario.topology, scenario.srcDeviceId, scenario.dstIp);
    expect(before.success).toBe(false);
    expect(
      grantsClearance({
        success: before.success,
        preset: scenario,
        scenarioIdAtStart: scenario.id,
        scenarioIdNow: scenario.id,
        src: scenario.srcDeviceId,
        dst: scenario.dstIp,
      }),
    ).toBe(false);

    const fixed = applyFix(scenario.topology, before.failure!.fixSuggestion!);
    const after = simulatePing(fixed, scenario.srcDeviceId, scenario.dstIp);
    expect(after.success).toBe(true);
    expect(
      grantsClearance({
        success: after.success,
        preset: scenario,
        scenarioIdAtStart: scenario.id,
        scenarioIdNow: scenario.id,
        src: scenario.srcDeviceId,
        dst: scenario.dstIp,
      }),
    ).toBe(true);
  });

  it('源设备被换成别的设备：即使 Ping 通也不给徽章', () => {
    const scenario = DEFAULT_PRESET;
    const other = scenario.topology.devices.find((device) => device.id !== scenario.srcDeviceId)!;

    expect(
      grantsClearance({
        success: true,
        preset: scenario,
        scenarioIdAtStart: scenario.id,
        scenarioIdNow: scenario.id,
        src: other.id,
        dst: scenario.dstIp,
      }),
    ).toBe(false);
  });

  it('动画播放中切换场景：徽章不会记到别的场景', () => {
    const scenario = DEFAULT_PRESET;
    const ospf = preset('teach-ospf');

    expect(
      grantsClearance({
        success: true,
        preset: scenario,
        scenarioIdAtStart: scenario.id,
        scenarioIdNow: ospf.id,
        src: scenario.srcDeviceId,
        dst: scenario.dstIp,
      }),
    ).toBe(false);
  });

  it('自定义拓扑与失败诊断都不给徽章', () => {
    const scenario = DEFAULT_PRESET;

    expect(
      grantsClearance({
        success: true,
        preset: undefined,
        scenarioIdAtStart: 'custom',
        scenarioIdNow: 'custom',
        src: scenario.srcDeviceId,
        dst: scenario.dstIp,
      }),
    ).toBe(false);
    expect(
      grantsClearance({
        success: false,
        preset: scenario,
        scenarioIdAtStart: scenario.id,
        scenarioIdNow: scenario.id,
        src: scenario.srcDeviceId,
        dst: scenario.dstIp,
      }),
    ).toBe(false);
  });
});

// ============================================================
// 回归：非法目标 IP 不得计入错题画像
// ============================================================

describe('错题画像回归：非法目标 IP 不入错题本', () => {
  beforeEach(() => {
    clearProfile();
  });

  const invalidTargets = ['', 'not-an-ip', '999.1.1.1'];

  it.each(invalidTargets)('目标 IP「%s」：提示清晰且错题数与能力分保持不变', (dst) => {
    const scenario = DEFAULT_PRESET;
    const result = simulatePing(scenario.topology, scenario.srcDeviceId, dst);

    expect(result.success).toBe(false);
    expect(result.invalidInput).toBe(true);
    expect(result.summary).toContain('目标地址不合法');
    expect(diagnosisMistakeOf(result, scenario.id)).toBeNull();

    // 复刻 App.runDiagnosis：只有拿到错题记录才写入画像
    const before = loadProfile();
    const mistake = diagnosisMistakeOf(result, scenario.id);
    if (mistake) recordMistake(mistake);
    const after = loadProfile();

    expect(after.mistakes).toHaveLength(before.mistakes.length);
    expect(after.stats).toEqual(before.stats);
    expect(buildReport(after).radar.find((point) => point.key === 'route')?.score).toBe(BASE_SCORE);
  });

  it('空输入 / 格式错误 / 超出 IPv4 范围三类提示各不相同', () => {
    const messages = invalidTargets.map(
      (dst) => simulatePing(DEFAULT_PRESET.topology, DEFAULT_PRESET.srcDeviceId, dst).failure!.humanSummary,
    );

    expect(new Set(messages).size).toBe(3);
    expect(messages[0]).toContain('还没有填写目标 IP');
    expect(messages[1]).toContain('不是合法的 IPv4 地址');
    expect(messages[2]).toContain('超出了 0~255');
  });

  it('合法 IP 的真实回程故障仍入错题本并归入路由维度', () => {
    const scenario = preset('trouble-return-route'); // ⑦ 数据包「有去无回」
    const result = simulatePing(scenario.topology, scenario.srcDeviceId, scenario.dstIp);

    expect(result.success).toBe(false);
    expect(result.invalidInput).toBeUndefined();

    const mistake = diagnosisMistakeOf(result, scenario.id)!;
    expect(mistake).not.toBeNull();
    expect(mistake.source).toBe('diagnosis');
    recordMistake(mistake);

    const profile = loadProfile();
    expect(profile.mistakes).toHaveLength(1);
    expect(profile.mistakes[0].dimension).toBe('route');
    expect(profile.stats.route).toEqual({ attempts: 1, errors: 1 });
  });

  it('只排除非法输入：合法但拓扑里不存在的目标 IP 仍按真实丢包记录', () => {
    const scenario = DEFAULT_PRESET;
    const result = simulatePing(scenario.topology, scenario.srcDeviceId, '10.0.9.9');

    expect(result.invalidInput).toBeUndefined();
    expect(diagnosisMistakeOf(result, scenario.id)).not.toBeNull();
  });

  it('诊断成功不产生错题', () => {
    const scenario = preset('teach-same-cross');
    const result = simulatePing(scenario.topology, scenario.srcDeviceId, scenario.dstIp);

    expect(result.success).toBe(true);
    expect(diagnosisMistakeOf(result, scenario.id)).toBeNull();
  });
});

// ============================================================
// 回归：A4 报告把「Ping 成功」与「关卡验收」分开（自 Ping 不写已通关）
// ============================================================

describe('A4 报告回归：只有命中关卡指定源目才写「已通关」', () => {
  const dorm = DEFAULT_PRESET; // ⑤ 宿舍电脑连不上教务系统
  const ownIp = dorm.topology.devices
    .find((d) => d.id === dorm.srcDeviceId)!
    .interfaces.find((iface) => iface.ip)!.ip!;

  it('自 Ping 成功：报告展示源目与成功，但不写「已通关」', () => {
    const result = simulatePing(dorm.topology, dorm.srcDeviceId, ownIp);
    expect(result.success).toBe(true);

    const html = buildReportHtml({
      title: '报告',
      topology: dorm.topology,
      result,
      diagnostic: { srcDeviceId: dorm.srcDeviceId, dstIp: ownIp, cleared: false },
    });

    expect(html).toContain('本次诊断双向贯通');
    expect(html).toContain(ownIp);
    expect(html).not.toContain('已通关');
    expect(html).toContain('未命中当前关卡指定的验收目标');
  });

  it('命中关卡指定源目且验证通过：报告写「已通关」', () => {
    // 先修好 ACL 再按关卡源目验通
    const before = simulatePing(dorm.topology, dorm.srcDeviceId, dorm.dstIp);
    const fixed = applyFix(dorm.topology, before.failure!.fixSuggestion!);
    const result = simulatePing(fixed, dorm.srcDeviceId, dorm.dstIp);
    expect(result.success).toBe(true);

    const html = buildReportHtml({
      title: '报告',
      topology: fixed,
      result,
      diagnostic: { srcDeviceId: dorm.srcDeviceId, dstIp: dorm.dstIp, cleared: true },
    });

    expect(html).toContain('全链路双向贯通，已通关');
  });

  it('缺少 diagnostic：报告不写「已通关」，但保留逐跳证据', () => {
    const result = simulatePing(dorm.topology, dorm.srcDeviceId, ownIp);
    const html = buildReportHtml({ title: '报告', topology: dorm.topology, result });

    expect(html).not.toContain('已通关');
    expect(html).toContain('<table');
  });

  it('非法目标 IP：报告显示未发包，不写「已通关」', () => {
    const result = simulatePing(dorm.topology, dorm.srcDeviceId, 'not-an-ip');
    const html = buildReportHtml({ title: '报告', topology: dorm.topology, result, diagnostic: null });

    expect(html).not.toContain('已通关');
    expect(html).toContain('目标地址不合法');
  });
});

// ============================================================
// 回归：同一场盲排重复提交不重复抬升能力分
// ============================================================

describe('盲排能力分回归：同一场考试只在首次通过时记一次成功', () => {
  it('markExamPassRecorded 幂等：已标记或空闲时原样返回', () => {
    const idle = emptyExamSession();
    expect(markExamPassRecorded(idle)).toBe(idle);

    const running = startExamOnDefaultPage();
    const first = markExamPassRecorded(running);
    expect(first).not.toBe(running);
    expect(first.passedRecorded).toBe(true);
    expect(markExamPassRecorded(first)).toBe(first);
  });

  it('复刻 App.handleSubmitExam：连续重复提交只抬升一次能力分', () => {
    clearProfile();
    const session = startExamOnDefaultPage();
    const exam = session.exam!;
    const fixed = revertFaults(exam.faultedTopology, exam.faults);

    // 复刻 handleSubmitExam 的成功入账逻辑（仅首次 passedRecorded=false 时写入）
    const submit = (s: ExamSession): ExamSession => {
      const grade = submitExam(fixed, s);
      if (!grade || !grade.passed) return s;
      if (s.passedRecorded) return s;
      const next = markExamPassRecorded(s);
      const dimensions = new Set(exam.faults.map((fault) => dimensionOfFaultKind(fault.kind)));
      dimensions.forEach((dimension) => recordSuccess(dimension));
      return next;
    };

    let s = session;
    s = submit(s); // 第 1 次通过
    s = submit(s); // 第 2 次
    s = submit(s); // 第 3 次
    s = submit(s); // 第 4 次

    const profile = loadProfile();
    const dimensions = [...new Set(exam.faults.map((fault) => dimensionOfFaultKind(fault.kind)))];
    expect(dimensions.length).toBeGreaterThan(0);
    for (const dimension of dimensions) {
      expect(profile.stats[dimension].attempts).toBe(1);
      expect(profile.stats[dimension].errors).toBe(0);
    }
  });

  it('新开一场考题通过后可再次记录（passedRecorded 随出题重置）', () => {
    clearProfile();
    const first = markExamPassRecorded(startExamOnDefaultPage());
    expect(first.passedRecorded).toBe(true);

    const fresh = startExamOnDefaultPage();
    expect(fresh.passedRecorded).toBe(false);
  });
});
