import { beforeEach, describe, expect, it } from 'vitest';
import type { Device, Topology } from '../types';
import { simulatePing } from '../simulator';
import {
  DEFAULT_EXAM_SEED,
  EXAM_MAX_SCORE,
  FAULT_KIND_LABEL,
  HINT_PENALTY,
  gradeExam,
  injectRandomFaults,
  listFaultCandidates,
  revealNextHint,
  revertFaults,
  type FaultKind,
} from '../faultInjector';
import {
  HUNTER_CHALLENGES,
  HUNTER_FAULT_KINDS,
  HUNTER_PENALTY,
  HUNTER_REWARD,
  getHunterChallenge,
  judgeHunterAnswer,
} from '../hallucinationHunter';
import {
  BASE_SCORE,
  SKILL_DIMENSIONS,
  buildDemoProfile,
  buildReport,
  clearProfile,
  dimensionOfFaultKind,
  emptyProfile,
  isDemoActive,
  loadProfile,
  recordIrrelevantClick,
  recordMistake,
  recordSuccess,
  restoreUserProfile,
  saveProfile,
  useDemoProfile,
  type LearningProfileData,
  type SkillDimension,
} from '../learningProfile';
import { SCENARIO_PRESETS } from '../../scenarios/presets';

const preset = (id: string) => SCENARIO_PRESETS.find((item) => item.id === id)!;

// ============================================================
// 测试夹具：一张「六类故障都能注入」的健康拓扑
// ============================================================

/**
 * PC1(VLAN10) → SW1(Trunk) → R1(单臂 + ACL) → R2(出口 NAT) → 公网服务器
 * 双向全绿，且六类候选故障都能把这次 ping 弄断。
 */
function kitchenSink(): Topology {
  return {
    devices: [
      {
        id: 'pc1',
        name: 'PC1',
        type: 'pc',
        position: { x: 40, y: 240 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.10.10', mask: '255.255.255.0', gateway: '192.168.10.1' }],
      },
      {
        id: 'sw1',
        name: 'SW1',
        type: 'switch',
        position: { x: 280, y: 240 },
        interfaces: [
          { name: 'G0/0/1', mode: 'access', pvid: 10 },
          { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10] },
        ],
      },
      {
        id: 'r1',
        name: 'R1',
        type: 'router',
        position: { x: 520, y: 240 },
        interfaces: [
          { name: 'G0/0/0', mode: 'routed' },
          {
            name: 'G0/0/0.10',
            ip: '192.168.10.1',
            mask: '255.255.255.0',
            mode: 'routed',
            vlanId: 10,
            parentInterface: 'G0/0/0',
            inboundAclId: '3000',
          },
          { name: 'G0/0/1', ip: '10.0.12.1', mask: '255.255.255.0', mode: 'routed' },
        ],
        acls: [
          { id: '10', aclId: '3000', action: 'permit', srcCidr: '192.168.10.0/24', dstCidr: '0.0.0.0/0', protocol: 'icmp' },
          { id: '20', aclId: '3000', action: 'deny', srcCidr: '0.0.0.0/0', dstCidr: '0.0.0.0/0', protocol: 'any' },
        ],
        staticRoutes: [{ destination: '0.0.0.0/0', nextHop: '10.0.12.2' }],
      },
      {
        id: 'r2',
        name: 'R2',
        type: 'router',
        position: { x: 760, y: 240 },
        interfaces: [
          { name: 'G0/0/0', ip: '10.0.12.2', mask: '255.255.255.0', mode: 'routed' },
          { name: 'G0/0/1', ip: '202.100.1.1', mask: '255.255.255.0', mode: 'routed' },
        ],
        staticRoutes: [{ destination: '192.168.10.0/24', nextHop: '10.0.12.1' }],
        natOutbound: { egressInterface: 'G0/0/1' },
      },
      {
        id: 'srv',
        name: '公网服务器',
        type: 'server',
        position: { x: 1000, y: 240 },
        interfaces: [{ name: 'G0/0/1', ip: '202.100.1.100', mask: '255.255.255.0', gateway: '202.100.1.1' }],
      },
    ],
    links: [
      { id: 'K1', source: { deviceId: 'pc1', port: 'G0/0/1' }, target: { deviceId: 'sw1', port: 'G0/0/1' } },
      { id: 'K2', source: { deviceId: 'sw1', port: 'G0/0/24' }, target: { deviceId: 'r1', port: 'G0/0/0' } },
      { id: 'K3', source: { deviceId: 'r1', port: 'G0/0/1' }, target: { deviceId: 'r2', port: 'G0/0/0' } },
      { id: 'K4', source: { deviceId: 'r2', port: 'G0/0/1' }, target: { deviceId: 'srv', port: 'G0/0/1' } },
    ],
  };
}

const SINK_SRC = 'pc1';
const SINK_DST = '202.100.1.100';

function deviceOf(topology: Topology, id: string): Device {
  return topology.devices.find((device) => device.id === id)!;
}

// ============================================================
// 盲排故障注入考场
// ============================================================

describe('盲排故障注入：确定性与可修复性', () => {
  it('健康基线拓扑本身双向全绿', () => {
    expect(simulatePing(kitchenSink(), SINK_SRC, SINK_DST).success).toBe(true);
  });

  it('同一拓扑 + 同一 seed + 同一 count → 完全相同的考题（确定性）', () => {
    const a = injectRandomFaults(kitchenSink(), 2, 42);
    const b = injectRandomFaults(kitchenSink(), 2, 42);

    expect(a.faults.map((fault) => `${fault.kind}:${fault.deviceId}`)).toEqual(
      b.faults.map((fault) => `${fault.kind}:${fault.deviceId}`),
    );
    expect(JSON.stringify(a.faultedTopology)).toBe(JSON.stringify(b.faultedTopology));
    expect(a.hints).toEqual(b.hints);
    expect(a.srcDeviceId).toBe(b.srcDeviceId);
    expect(a.dstIp).toBe(b.dstIp);
  });

  it('注入必断：注入后从考题指定的源目发包一定不通', () => {
    for (const seed of [1, 7, 99, DEFAULT_EXAM_SEED]) {
      const exam = injectRandomFaults(kitchenSink(), 1, seed);
      expect(exam.faults.length).toBe(1);
      const result = simulatePing(exam.faultedTopology, exam.srcDeviceId, exam.dstIp);
      expect(result.success).toBe(false);
      expect(result.failure?.status).toBe('drop');
    }
  });

  it('可修：revertFaults 还原后恢复全绿，且与原拓扑完全一致', () => {
    const base = kitchenSink();
    const exam = injectRandomFaults(base, 2, 2026);

    const restored = revertFaults(exam.faultedTopology, exam.faults);
    expect(simulatePing(restored, exam.srcDeviceId, exam.dstIp).success).toBe(true);
    expect(JSON.stringify(restored)).toBe(JSON.stringify(base));
  });

  it('注入过程不修改入参拓扑（纯函数）', () => {
    const base = kitchenSink();
    const snapshot = JSON.stringify(base);
    injectRandomFaults(base, 2, 5);

    expect(JSON.stringify(base)).toBe(snapshot);
  });

  it('count=2 注入 2 处复合故障，且落在不同设备上', () => {
    const exam = injectRandomFaults(kitchenSink(), 2, 31);

    expect(exam.faults).toHaveLength(2);
    expect(exam.faults[0].deviceId).not.toBe(exam.faults[1].deviceId);
    expect(simulatePing(exam.faultedTopology, exam.srcDeviceId, exam.dstIp).success).toBe(false);
  });

  it('六类候选故障全部可枚举，且每一类都能把健康 ping 弄断', () => {
    const base = kitchenSink();
    const kinds = new Set<FaultKind>();
    for (const candidate of listFaultCandidates(base)) {
      const broken = !simulatePing(candidate.apply(base), SINK_SRC, SINK_DST).success;
      if (!broken) continue;
      kinds.add(candidate.fault.kind);
      // 每个候选故障都必须能被精确还原
      const restored = revertFaults(candidate.apply(base), [candidate.fault]);
      expect(simulatePing(restored, SINK_SRC, SINK_DST).success).toBe(true);
    }

    expect([...kinds].sort()).toEqual(
      [
        'acl-order-reversed',
        'link-down',
        'missing-gateway',
        'nat-disabled',
        'return-route-missing',
        'trunk-vlan-missing',
      ].sort(),
    );
  });

  it('故障描述字段齐全：标题、修复方向与原始数据都在', () => {
    const exam = injectRandomFaults(kitchenSink(), 1, 8);
    const fault = exam.faults[0];

    expect(FAULT_KIND_LABEL[fault.kind]).toBeTruthy();
    expect(fault.deviceName).toBe(deviceOf(kitchenSink(), fault.deviceId).name);
    expect(fault.title.length).toBeGreaterThan(4);
    expect(fault.fixHint.length).toBeGreaterThan(4);
    expect(fault.original).toBeTypeOf('object');
  });

  it('没有任何健康通路时返回空考题（不硬造故障）', () => {
    const broken = preset('trouble-dorm-acl').topology;
    const exam = injectRandomFaults(broken, 1, 3);

    expect(exam.faults).toEqual([]);
    expect(exam.hints).toEqual([]);
    expect(exam.faultedTopology).toBe(broken);
  });

  it('没有终端设备时返回空考题', () => {
    const routersOnly: Topology = {
      devices: [
        { id: 'r1', name: 'R1', type: 'router', position: { x: 0, y: 0 }, interfaces: [{ name: 'G0/0/0', ip: '10.0.0.1', mask: '255.255.255.0' }] },
      ],
      links: [],
    };
    const exam = injectRandomFaults(routersOnly, 2, 1);

    expect(exam.faults).toEqual([]);
    expect(exam.hints).toEqual([]);
    expect(exam.srcDeviceId).toBe('r1');
    expect(exam.faultedTopology).toBe(routersOnly);
  });
});

describe('盲排故障注入：阶梯提示与判分', () => {
  it('每处故障 3 级提示，先方向、再设备、后点破', () => {
    const exam = injectRandomFaults(kitchenSink(), 2, 17);

    expect(exam.hints).toHaveLength(exam.faults.length * 3);
    expect(exam.hints.map((hint) => hint.level)).toEqual([1, 1, 2, 2, 3, 3]);
    expect(exam.hints.every((hint) => hint.text.length > 6)).toBe(true);
    expect(exam.hints.every((hint) => hint.faultIndex >= 0 && hint.faultIndex < exam.faults.length)).toBe(true);
  });

  it('revealNextHint 按顺序逐条揭晓，揭晓完返回 undefined', () => {
    const exam = injectRandomFaults(kitchenSink(), 1, 4);

    expect(revealNextHint(exam, 0)).toEqual(exam.hints[0]);
    expect(revealNextHint(exam, 1)).toEqual(exam.hints[1]);
    expect(revealNextHint(exam, 2)).toEqual(exam.hints[2]);
    expect(revealNextHint(exam, 3)).toBeUndefined();
  });

  it('未修复时提交验通：不过关且 0 分', () => {
    const exam = injectRandomFaults(kitchenSink(), 1, 11);
    const grade = gradeExam(exam.faultedTopology, exam.srcDeviceId, exam.dstIp, { hintCount: 0 });

    expect(grade.passed).toBe(false);
    expect(grade.score).toBe(0);
    expect(grade.summary).toContain('验通失败');
  });

  it('源设备访问自身地址不能通过双向验收', () => {
    const base = kitchenSink();
    const ip = deviceOf(base, SINK_SRC).interfaces[0].ip!;
    expect(simulatePing(base, SINK_SRC, ip).success).toBe(true);
    expect(gradeExam(base, SINK_SRC, ip)).toMatchObject({ passed: false, score: 0 });
  });

  it('修复后提交验通：双向全绿满分 100', () => {
    const exam = injectRandomFaults(kitchenSink(), 1, 11);
    const restored = revertFaults(exam.faultedTopology, exam.faults);
    const grade = gradeExam(restored, exam.srcDeviceId, exam.dstIp, { hintCount: 0 });

    expect(grade.passed).toBe(true);
    expect(grade.score).toBe(EXAM_MAX_SCORE);
    expect(grade.summary).toContain('双向全绿');
    expect(grade.result.steps.every((step) => step.status !== 'drop')).toBe(true);
  });

  it('每查看一条提示扣 10 分，且分数不会跌成负数', () => {
    const exam = injectRandomFaults(kitchenSink(), 1, 11);
    const restored = revertFaults(exam.faultedTopology, exam.faults);

    expect(gradeExam(restored, exam.srcDeviceId, exam.dstIp, { hintCount: 3 }).score).toBe(EXAM_MAX_SCORE - 3 * HINT_PENALTY);
    expect(gradeExam(restored, exam.srcDeviceId, exam.dstIp, { hintCount: 99 }).score).toBe(0);
  });
});

// ============================================================
// AI 幻觉猎手
// ============================================================

describe('AI 幻觉猎手：题库', () => {
  it('内置 5 道挑战题，覆盖 5 种互不相同的幻觉类型', () => {
    expect(HUNTER_CHALLENGES).toHaveLength(5);
    expect(new Set(HUNTER_CHALLENGES.map((item) => item.answer.faultKind)).size).toBe(5);
    expect(HUNTER_CHALLENGES.map((item) => item.answer.faultKind).sort()).toEqual(
      HUNTER_FAULT_KINDS.map((item) => item.kind).sort(),
    );
  });

  it('每道题的 AI 配置片段、需求与因果链解析都完整', () => {
    for (const challenge of HUNTER_CHALLENGES) {
      expect(challenge.aiConfig.length).toBeGreaterThan(20);
      expect(challenge.prompt.length).toBeGreaterThan(10);
      expect(challenge.causalChain.length).toBeGreaterThanOrEqual(3);
      expect(challenge.fixHint.length).toBeGreaterThan(5);
      expect(getHunterChallenge(challenge.id)).toBe(challenge);
    }
  });

  it('每道题的拓扑实测都不通，且丢包点正是标准答案设备', () => {
    for (const challenge of HUNTER_CHALLENGES) {
      const result = simulatePing(challenge.topology, challenge.srcDeviceId, challenge.dstIp);
      expect(result.success).toBe(false);
      expect(result.failure?.deviceId).toBe(challenge.answer.deviceId);
    }
  });

  it('挑战 ① 的因果链：去程全绿、丢在回程（漏配回程路由）', () => {
    const challenge = getHunterChallenge('hunter-return-route')!;
    const result = simulatePing(challenge.topology, challenge.srcDeviceId, challenge.dstIp);

    expect(result.forward.every((step) => step.status !== 'drop')).toBe(true);
    expect(result.failure?.direction).toBe('return');
    expect(result.failure?.deviceId).toBe('r2');
  });

  it('挑战 ③ 的因果链：物理口收到带 VLAN 10 标签的帧找不到子接口', () => {
    const challenge = getHunterChallenge('hunter-physical-ip')!;
    const result = simulatePing(challenge.topology, challenge.srcDeviceId, challenge.dstIp);

    expect(result.failure?.deviceId).toBe('r1');
    expect(result.failure?.fixSuggestion?.kind).toBe('add-subinterface');
  });
});

describe('AI 幻觉猎手：裁判函数', () => {
  it('设备与幻觉类型都答对：+10 分并返回完整因果链', () => {
    const challenge = HUNTER_CHALLENGES[1];
    const verdict = judgeHunterAnswer(challenge.id, challenge.answer.deviceId, challenge.answer.faultKind);

    expect(verdict.correct).toBe(true);
    expect(verdict.deviceCorrect).toBe(true);
    expect(verdict.kindCorrect).toBe(true);
    expect(verdict.delta).toBe(HUNTER_REWARD);
    expect(verdict.explanation[0]).toContain('回答正确');
    expect(verdict.explanation.length).toBe(challenge.causalChain.length + 2);
  });

  it('只答对设备、幻觉类型答错：判错 -5 分', () => {
    const challenge = getHunterChallenge('hunter-trunk-vlan')!;
    const verdict = judgeHunterAnswer(challenge.id, challenge.answer.deviceId, 'nat-missing');

    expect(verdict.correct).toBe(false);
    expect(verdict.deviceCorrect).toBe(true);
    expect(verdict.kindCorrect).toBe(false);
    expect(verdict.delta).toBe(-HUNTER_PENALTY);
    expect(verdict.answer.faultKind).toBe('trunk-vlan-missing');
  });

  it('设备答错：判错 -5 分，并点明真正的答案', () => {
    const challenge = getHunterChallenge('hunter-nat')!;
    const verdict = judgeHunterAnswer(challenge.id, 'pc-office', challenge.answer.faultKind);

    expect(verdict.correct).toBe(false);
    expect(verdict.deviceCorrect).toBe(false);
    expect(verdict.delta).toBe(-HUNTER_PENALTY);
    expect(verdict.explanation[0]).toContain('回答错误');
    expect(verdict.answer.deviceName).toBe('R1');
  });

  it('题目不存在时判错且不抛异常', () => {
    const verdict = judgeHunterAnswer('hunter-not-exist', 'r1', 'nat-missing');

    expect(verdict.correct).toBe(false);
    expect(verdict.delta).toBe(-HUNTER_PENALTY);
    expect(verdict.explanation[0]).toContain('题目不存在');
  });
});

// ============================================================
// 错题本 + 5 维能力画像
// ============================================================

describe('学习画像：记录与持久化', () => {
  beforeEach(() => {
    clearProfile();
  });

  it('空画像：5 维都是基准分，薄弱点文案提示先去做题', () => {
    const report = buildReport(emptyProfile());

    expect(report.radar.map((point) => point.key)).toEqual(SKILL_DIMENSIONS.map((meta) => meta.key));
    expect(report.radar.every((point) => point.score === BASE_SCORE)).toBe(true);
    expect(report.weakness).toContain('还没有记录到失误');
    expect(report.mistakes).toEqual([]);
  });

  it('故障类型 → 能力维度映射覆盖路由 / VLAN / ACL / OSPF / NAT 与网关', () => {
    expect(dimensionOfFaultKind('add-static-route')).toBe('route');
    expect(dimensionOfFaultKind('add-trunk-vlan')).toBe('vlan');
    expect(dimensionOfFaultKind('reorder-acl')).toBe('acl');
    expect(dimensionOfFaultKind('enable-ospf')).toBe('ospf');
    expect(dimensionOfFaultKind('enable-nat')).toBe('natGateway');
    expect(dimensionOfFaultKind('missing-gateway')).toBe('natGateway');
    expect(dimensionOfFaultKind('未知类型')).toBe('route');
  });

  it('记录一条错题：维度统计 +1、错题本新增并持久化', () => {
    recordMistake({
      source: 'diagnosis',
      faultKind: 'reorder-acl',
      title: '发包诊断丢包：R1（reorder-acl）',
      detail: 'ACL 顺序写反',
      scenarioId: 'trouble-dorm-acl',
    });

    const profile = loadProfile();
    expect(profile.stats.acl).toEqual({ attempts: 1, errors: 1 });
    expect(profile.mistakes).toHaveLength(1);
    expect(profile.mistakes[0].dimension).toBe('acl');
    expect(profile.mistakes[0].scenarioId).toBe('trouble-dorm-acl');
  });

  it('同类失误自动合并计数，不刷屏', () => {
    for (let i = 0; i < 3; i += 1) {
      recordMistake({ source: 'diagnosis', faultKind: 'add-static-route', title: '发包诊断丢包：R2', detail: '漏回程路由' });
    }
    recordMistake({ source: 'diagnosis', faultKind: 'enable-nat', title: '发包诊断丢包：R1', detail: '缺 NAT' });

    const profile = loadProfile();
    expect(profile.mistakes).toHaveLength(2);
    expect(profile.mistakes[0].title).toBe('发包诊断丢包：R1');
    expect(profile.mistakes[1].count).toBe(3);
    expect(profile.stats.route.attempts).toBe(3);
  });

  it('点开无关设备会计数并生成一条错题', () => {
    recordIrrelevantClick({ deviceName: 'SW2', dimension: 'vlan' });
    const report = buildReport(loadProfile());

    expect(report.irrelevantClicks).toBe(1);
    expect(report.mistakes[0].source).toBe('irrelevant-click');
    expect(report.mistakes[0].dimension).toBe('vlan');
  });

  it('成功排障只加尝试次数、不扣分', () => {
    recordSuccess('ospf');
    const profile = loadProfile();

    expect(profile.stats.ospf).toEqual({ attempts: 1, errors: 0 });
    expect(buildReport(profile).radar.find((point) => point.key === 'ospf')?.score).toBe(100);
  });

  it('损坏的存储数据会被清洗成空画像而不是崩溃', () => {
    saveProfile({ version: 1, stats: {}, mistakes: [{ title: 1 }], irrelevantClicks: 'x' } as unknown as LearningProfileData);
    const profile = loadProfile();

    expect(profile.mistakes).toEqual([]);
    expect(profile.irrelevantClicks).toBe(0);
    expect(profile.stats.route).toEqual({ attempts: 0, errors: 0 });
  });
});

describe('学习画像：5 维雷达与薄弱点诊断', () => {
  beforeEach(() => {
    clearProfile();
  });

  it('能力分 = 100 ×（1 - 失误 / 尝试），并限制在 0~100', () => {
    recordMistake({ source: 'diagnosis', faultKind: 'reorder-acl', title: 'ACL 误杀' });
    recordSuccess('acl');
    recordSuccess('acl');

    const report = buildReport(loadProfile());
    const acl = report.radar.find((point) => point.key === 'acl')!;
    expect(acl.attempts).toBe(3);
    expect(acl.errors).toBe(1);
    expect(acl.score).toBe(67);

    const allWrong = emptyProfile();
    allWrong.stats.natGateway = { attempts: 2, errors: 5 };
    expect(buildReport(allWrong).radar.find((point) => point.key === 'natGateway')?.score).toBe(0);
  });

  it('薄弱点文案给出百分比与最弱的两个维度', () => {
    recordMistake({ source: 'diagnosis', faultKind: 'reorder-acl', title: 'ACL 误杀 1' });
    recordMistake({ source: 'hunter', dimension: 'acl', title: 'ACL 误杀 2' });
    recordMistake({ source: 'diagnosis', faultKind: 'add-static-route', title: '漏回程路由' });

    const report = buildReport(loadProfile());
    expect(report.weakest[0]).toBe('acl');
    expect(report.weakness).toMatch(/\d+% 的失误集中在/);
    expect(report.weakness).toContain('ACL 顺序');
    expect(report.weakness).toContain('回程路由');
  });

  it('盲排求助按半权重计分，权重越低扣分越少', () => {
    recordMistake({ source: 'exam-hint', faultKind: 'add-trunk-vlan', title: '盲排求助' });
    const profile = loadProfile();

    expect(profile.stats.vlan).toEqual({ attempts: 1, errors: 0.5 });
    expect(buildReport(profile).radar.find((point) => point.key === 'vlan')?.score).toBe(50);
  });
});

describe('学习画像：评委演示画像', () => {
  beforeEach(() => {
    clearProfile();
  });

  it('演示画像自带完整雷达、薄弱点与错题回放入口', () => {
    const report = buildReport(buildDemoProfile());

    expect(report.radar).toHaveLength(5);
    expect(report.radar.every((point) => point.score >= 0 && point.score <= 100)).toBe(true);
    expect(report.weakest.length).toBeGreaterThan(0);
    expect(report.mistakes.length).toBeGreaterThanOrEqual(5);
    expect(report.mistakes.some((item) => item.challengeId)).toBe(true);
    expect(report.mistakes.some((item) => item.scenarioId)).toBe(true);
  });

  it('加载演示画像 → 切回我的记录：自己的数据原样回来', () => {
    recordMistake({ source: 'diagnosis', faultKind: 'enable-nat', title: '我的错题', detail: '缺 NAT' });
    const mine = loadProfile();

    const demo = useDemoProfile();
    expect(isDemoActive()).toBe(true);
    expect(buildReport(demo).demo).toBe(true);
    expect(loadProfile().mistakes.some((item) => item.title === '我的错题')).toBe(false);

    const restored = restoreUserProfile();
    expect(isDemoActive()).toBe(false);
    expect(restored.mistakes.map((item) => item.title)).toEqual(mine.mistakes.map((item) => item.title));
    expect(buildReport(restored).demo).toBe(false);
  });

  it('清空画像后回到空记录', () => {
    useDemoProfile();
    const cleared = clearProfile();

    expect(cleared.mistakes).toEqual([]);
    expect(isDemoActive()).toBe(false);
    expect(loadProfile().stats.acl).toEqual({ attempts: 0, errors: 0 });
  });
});

describe('第八阶段：模块间联动', () => {
  it('幻觉猎手的维度字段可以直接喂给错题画像', () => {
    clearProfile();
    const dimension = HUNTER_CHALLENGES[0].dimension as SkillDimension;
    recordMistake({
      source: 'hunter',
      dimension,
      title: `AI 幻觉猎手：${HUNTER_CHALLENGES[0].title}（答错）`,
      detail: '答错',
      challengeId: HUNTER_CHALLENGES[0].id,
    });

    const report = buildReport(loadProfile());
    expect(report.radar.find((point) => point.key === dimension)?.attempts).toBe(1);
    expect(report.mistakes[0].challengeId).toBe('hunter-return-route');
  });

  it('盲排考场 + 幻觉猎手覆盖的故障类型都能映射到 5 维能力', () => {
    const kinds = [...listFaultCandidates(kitchenSink()).map((item) => item.fault.kind), ...HUNTER_FAULT_KINDS.map((item) => item.kind)];
    for (const kind of kinds) {
      expect(SKILL_DIMENSIONS.some((meta) => meta.key === dimensionOfFaultKind(kind))).toBe(true);
    }
  });
});
