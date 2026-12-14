import { describe, it, expect } from 'vitest';
import {
  applyFaults,
  assignmentStats,
  cloneTopology,
  countSubmits,
  describeFault,
  faultHints,
  finalScore,
  gradeSubmission,
  initialTopology,
  initialWork,
  listFaultOptions,
  precheck,
  startAttempt,
  publishAssignment,
  regradeAssignment,
  reviewSubmission,
  studentView,
  submitWork,
  toCsv,
  toPublicExperiment,
  validateRoster,
  validateSubmission,
  type Experiment,
} from '../classroom';
import { LAB_TEMPLATES, buildTemplate } from '../labTemplates';

const roster = ['学生 01', '学生 02', '学生 03'];

function fixOspf(experiment: Experiment) {
  const topology = initialTopology(experiment);
  const r2 = topology.devices.find((device) => device.id === 'r2');
  if (r2) r2.ospfEnabled = true;
  return topology;
}

describe('实验模板与预检', () => {
  it('八套模板的参考解满分、初始故障必然失分', () => {
    expect(LAB_TEMPLATES).toHaveLength(8);
    for (const template of LAB_TEMPLATES) {
      const experiment = template.build();
      const report = precheck(experiment);
      expect(report.problems, template.id).toEqual([]);
      expect(report.ok, template.id).toBe(true);
      expect(report.reference.score, template.id).toBe(100);
      expect(report.initial.score, template.id).toBeLessThan(100);
      expect(report.initialTopology.devices.length, template.id).toBe(experiment.base.devices.length);
    }
  });

  it('覆盖题目要求的八种题型', () => {
    expect(LAB_TEMPLATES.map((template) => template.kind).sort()).toEqual(
      ['acl', 'default-route', 'nat', 'ospf', 'router-on-stick', 'static', 'trunk', 'vlan'].sort(),
    );
  });

  it('模板复用现有场景预设拓扑', () => {
    const ospf = buildTemplate('ospf');
    expect(ospf.base.devices.map((device) => device.id)).toEqual(['pc1', 'pc2', 'r1', 'r2', 'r3']);
    expect(LAB_TEMPLATES.filter((template) => template.presetId).length).toBeGreaterThanOrEqual(5);
  });

  it('没有初始故障或故障无效时预检不通过', () => {
    const experiment = buildTemplate('ospf');
    expect(precheck({ ...experiment, faults: [] }).problems.join()).toContain('初始故障');
    // 对 OSPF 模板关掉一台没有 NAT 的路由器，等于「假故障」：必须被预检拦下
    const fake = precheck({ ...experiment, faults: [{ kind: 'nat-disabled', deviceId: 'r1' }] });
    expect(fake.ok).toBe(false);
    expect(fake.problems.join()).toContain('没有造成任何失分');
  });

  it('分值合计不是 100 或评分项冲突时预检不通过', () => {
    const experiment = buildTemplate('ospf');
    const checks = experiment.checks.map((check, index) => (index === 0 ? { ...check, points: 20 } : check));
    expect(precheck({ ...experiment, checks }).problems.join()).toContain('必须等于 100');
    const conflict = [
      { kind: 'reach' as const, label: '放行', points: 50, srcDeviceId: 'pc1', dstIp: '10.0.3.10' },
      {
        kind: 'reach' as const,
        label: '拒绝',
        points: 50,
        srcDeviceId: 'pc1',
        dstIp: '10.0.3.10',
        expectFail: true,
      },
    ];
    expect(precheck({ ...experiment, checks: conflict }).problems.join()).toContain('冲突');
  });

  it('目标地址不在拓扑中时预检不通过', () => {
    const experiment = buildTemplate('ospf');
    const checks = experiment.checks.map((check) =>
      check.kind === 'reach' ? { ...check, dstIp: '10.9.9.9' } : check,
    );
    expect(precheck({ ...experiment, checks }).problems.join()).toContain('不在拓扑中');
  });
});

describe('OSPF 综合实验评分', () => {
  it('三台路由器任选一台注入故障都会失分，R2 故障保留 30 分', () => {
    for (const fault of ['r1', 'r2', 'r3']) {
      const experiment = { ...buildTemplate('ospf'), faults: [{ kind: 'ospf-disabled' as const, deviceId: fault }] };
      const initial = gradeSubmission(experiment, initialTopology(experiment));
      expect(initial.rows[2].ok).toBe(false);
      expect(initial.score).toBe(fault === 'r2' ? 30 : 0);
      expect(gradeSubmission(experiment, fixOspf({ ...experiment, faults: [{ kind: 'ospf-disabled', deviceId: 'r2' }] })).score).toBe(100);
    }
  });

  it('评分项与题目要求一致：正常通信 30 / OSPF 30 / 断链绕行 40', () => {
    const experiment = buildTemplate('ospf');
    expect(experiment.checks.map((check) => [check.label, check.points])).toEqual([
      ['正常通信', 30],
      ['OSPF 协议配置', 30],
      ['主链路断开后备用路径可用', 40],
    ]);
  });

  it('只补静态路由绕过 OSPF 拿不到协议分与绕行分', () => {
    const experiment = buildTemplate('ospf');
    const topology = initialTopology(experiment);
    for (const id of ['r1', 'r2', 'r3']) {
      const router = topology.devices.find((device) => device.id === id);
      router!.staticRoutes = [
        { destination: '10.0.3.0/24', nextHop: id === 'r3' ? '10.0.23.2' : '10.0.13.3' },
        { destination: '10.0.1.0/24', nextHop: id === 'r1' ? '10.0.12.2' : '10.0.13.1' },
      ];
    }
    const result = gradeSubmission(experiment, topology);
    expect(result.rows[0].ok).toBe(true);
    expect(result.rows[1].ok).toBe(false);
    expect(result.rows[2].ok).toBe(false);
    expect(result.score).toBe(30);
  });

  it('等效解同样满分：启用 OSPF 的同时保留静态路由', () => {
    const experiment = buildTemplate('ospf');
    const topology = fixOspf(experiment);
    topology.devices.find((device) => device.id === 'r2')!.staticRoutes = [
      { destination: '10.0.3.0/24', nextHop: '10.0.23.3' },
    ];
    expect(gradeSubmission(experiment, topology).score).toBe(100);
  });

  it('断链绕行必须真的经过 R2，且去程回程都验证', () => {
    const experiment = buildTemplate('ospf');
    const result = gradeSubmission(experiment, experiment.base);
    expect(result.rows[2].evidence).toContain('R2');
    expect(result.rows[2].evidence).toContain('回程');
  });
});

describe('其余题型评分', () => {
  it('VLAN：修正接入口 VLAN 后满分', () => {
    const experiment = buildTemplate('vlan');
    const initial = gradeSubmission(experiment, initialTopology(experiment));
    expect(initial.score).toBeLessThan(100);
    const fixed = initialTopology(experiment);
    fixed.devices.find((device) => device.id === 'sw1')!.interfaces[0].pvid = 10;
    expect(gradeSubmission(experiment, fixed).score).toBe(100);
  });

  it('Trunk：补回放行 VLAN 后满分', () => {
    const experiment = buildTemplate('trunk');
    const fixed = initialTopology(experiment);
    const sw2 = fixed.devices.find((device) => device.id === 'sw2')!;
    sw2.interfaces[0].allowedVlans = [10, 20];
    expect(gradeSubmission(experiment, fixed).score).toBe(100);
  });

  it('单臂路由：补回子接口后满分', () => {
    const experiment = buildTemplate('ros');
    const fixed = initialTopology(experiment);
    const r1 = fixed.devices.find((device) => device.id === 'r1')!;
    r1.interfaces.push({
      name: 'G0/0/0.20',
      ip: '192.168.20.1',
      mask: '255.255.255.0',
      mode: 'routed',
      vlanId: 20,
      parentInterface: 'G0/0/0',
    });
    expect(gradeSubmission(experiment, fixed).score).toBe(100);
  });

  it('静态路由：不同下一跳的等效解同样满分', () => {
    const experiment = buildTemplate('static');
    const fixed = initialTopology(experiment);
    const r2 = fixed.devices.find((device) => device.id === 'r2')!;
    r2.staticRoutes = [{ destination: '192.168.1.0/24', nextHop: '10.0.12.1', metric: 10 }];
    expect(gradeSubmission(experiment, fixed).score).toBe(100);
  });

  it('默认路由：补回 0.0.0.0/0 后满分', () => {
    const experiment = buildTemplate('default');
    const fixed = initialTopology(experiment);
    fixed.devices.find((device) => device.id === 'r1')!.staticRoutes = [
      { destination: '0.0.0.0/0', nextHop: '10.0.12.2' },
    ];
    expect(gradeSubmission(experiment, fixed).score).toBe(100);
  });

  it('ACL：顺序写反时宿舍 PC 被误杀，调整后放行与拒绝同时成立', () => {
    const experiment = buildTemplate('acl');
    const initial = gradeSubmission(experiment, initialTopology(experiment));
    expect(initial.rows[0].ok).toBe(false);
    expect(initial.rows[1].ok).toBe(true);
    expect(gradeSubmission(experiment, experiment.base).score).toBe(100);
  });

  it('NAT：关闭 NAT 时不可达，开启后能观察到源地址转换', () => {
    const experiment = buildTemplate('nat');
    const initial = gradeSubmission(experiment, initialTopology(experiment));
    expect(initial.rows[0].ok).toBe(false);
    const fixed = gradeSubmission(experiment, experiment.base);
    expect(fixed.score).toBe(100);
    expect(fixed.rows[1].evidence).toContain('去程');
  });
});

describe('故障枚举与描述', () => {
  it('能枚举出 OSPF、路由、链路等可选故障', () => {
    const options = listFaultOptions(buildTemplate('ospf').base);
    const kinds = new Set(options.map((option) => option.kind));
    expect(kinds.has('ospf-disabled')).toBe(true);
    expect(kinds.has('link-down')).toBe(true);
    expect(listFaultOptions(buildTemplate('nat').base).some((option) => option.kind === 'nat-disabled')).toBe(true);
    expect(listFaultOptions(buildTemplate('acl').base).some((option) => option.kind === 'acl-order-reversed')).toBe(true);
  });

  it('每个可选故障都会真实改变拓扑', () => {
    for (const template of LAB_TEMPLATES) {
      const experiment = template.build();
      const options = listFaultOptions(experiment.base);
      expect(options.length, template.id).toBeGreaterThan(0);
      for (const fault of options) {
        const faulted = applyFaults(experiment.base, [fault]);
        expect(JSON.stringify(faulted), `${template.id} ${describeFault(fault, experiment.base)}`).not.toBe(
          JSON.stringify(experiment.base),
        );
      }
    }
  });

  it('OSPF 模板上三台路由器的 OSPF 故障都会造成失分', () => {
    const experiment = buildTemplate('ospf');
    for (const id of ['r1', 'r2', 'r3']) {
      const faulted = applyFaults(experiment.base, [{ kind: 'ospf-disabled', deviceId: id }]);
      expect(gradeSubmission(experiment, faulted).score, id).toBeLessThan(100);
    }
  });

  it('故障描述与提示可读', () => {
    const experiment = buildTemplate('ospf');
    expect(describeFault(experiment.faults[0], experiment.base)).toContain('R2');
    expect(faultHints(experiment)[0]).toContain('OSPF');
  });
});

describe('作业流转', () => {
  const experiment = buildTemplate('ospf');

  it('首次进入为每名学生独立计时，刷新及重交不延长，截止时拒收', () => {
    const a = startAttempt(publishAssignment(experiment, roster), roster[0], 1000);
    const end = 1000 + experiment.minutes * 60000;
    expect(startAttempt(a, roster[0], 2000)).toBe(a);
    expect(studentView(a, roster[0]).deadline).toBe(end);
    expect(studentView(a, roster[1]).deadline).toBeUndefined();
    const next = submitWork(a, roster[0], initialWork(experiment), end - 1);
    expect(() => submitWork(next, roster[0], initialWork(experiment), end)).toThrow('时间已到');
    expect(startAttempt(next, roster[1], end).deadlines?.[roster[1]]).toBeGreaterThan(end);
  });

  it('重交保留上次复核分，其他学生不可见', () => {
    let a = submitWork(publishAssignment(experiment, roster), roster[0], initialWork(experiment));
    a = reviewSubmission(a, roster[0], 45, '复核');
    a = submitWork(a, roster[0], initialWork(experiment));
    expect(studentView(a, roster[0]).submission?.previousAttempts).toMatchObject([{ score: 45, revision: 1 }]);
    expect(studentView(a, roster[1]).submission).toBeUndefined();
  });

  it('固定实验不允许重复连线或替换设备类型', () => {
    const a = publishAssignment(experiment, roster);
    const work = initialWork(experiment);
    work.topology.links[0] = work.topology.links[1];
    expect(() => submitWork(a, roster[0], work)).toThrow();
    const other = initialWork(experiment);
    other.topology.devices.find(d => d.type === 'router')!.type = 'switch';
    expect(() => submitWork(a, roster[0], other)).toThrow();
  });

  it('名单校验：空、重复、超长都拒绝', () => {
    expect(validateRoster([])).toBeTruthy();
    expect(validateRoster(['01', '01'])).toContain('重复');
    expect(validateRoster(['x'.repeat(41)])).toBeTruthy();
    expect(validateRoster(['01', '02'])).toBeNull();
  });

  it('发布前必须通过预检', () => {
    expect(() => publishAssignment({ ...experiment, faults: [] }, roster)).toThrow('预检');
    expect(publishAssignment(experiment, roster).submissions).toHaveLength(0);
  });

  it('提交后自动评分，重交会替换旧成绩并撤销旧复核', () => {
    let a = publishAssignment(experiment, roster);
    a = submitWork(a, '学生 01', initialWork(experiment), 1);
    expect(a.submissions[0].auto.score).toBe(30);
    expect(a.submissions[0].revision).toBe(1);
    a = reviewSubmission(a, '学生 01', 45, '继续排查', 2);
    expect(finalScore(a.submissions[0])).toBe(45);
    a = submitWork(a, '学生 01', { ...initialWork(experiment), topology: fixOspf(experiment) }, 3);
    expect(a.submissions).toHaveLength(1);
    expect(a.submissions[0].review).toBeUndefined();
    expect(finalScore(a.submissions[0])).toBe(100);
    expect(countSubmits(a, '学生 01')).toBe(2);
  });

  it('提交次数用尽后拒绝再次提交', () => {
    let a = publishAssignment({ ...experiment, maxSubmits: 1 }, roster);
    a = submitWork(a, '学生 01', initialWork(experiment), 1);
    expect(() => submitWork(a, '学生 01', initialWork(experiment), 2)).toThrow('提交次数');
  });

  it('越班提交与结束后的提交都被拒绝', () => {
    const a = publishAssignment(experiment, roster);
    expect(() => submitWork(a, '学生 99', initialWork(experiment), 1)).toThrow('不在班级名单');
    const closed = { ...a, closed: true };
    expect(() => submitWork(closed, '学生 01', initialWork(experiment), 1)).toThrow('已结束');
  });

  it('提交内容必须与初始拓扑同构，断链状态会被恢复', () => {
    const work = initialWork(experiment);
    work.topology.links[0].disabled = true;
    const checked = validateSubmission(experiment, work.topology);
    expect(checked.ok).toBe(true);
    if (checked.ok) expect(checked.topology.links[0].disabled).toBeFalsy();

    const extra = cloneTopology(work.topology);
    extra.devices.push({ ...extra.devices[0], id: 'pc9', name: 'PC9' });
    expect(validateSubmission(experiment, extra).ok).toBe(false);

    const rewired = cloneTopology(work.topology);
    rewired.links[0].source.port = 'G0/0/9';
    expect(validateSubmission(experiment, rewired).ok).toBe(false);

    expect(validateSubmission(experiment, { devices: 'x', links: [] }).ok).toBe(false);
  });

  it('复核分数与评语必须合法', () => {
    let a = publishAssignment(experiment, roster);
    a = submitWork(a, '学生 01', initialWork(experiment), 1);
    expect(() => reviewSubmission(a, '学生 01', 101, '好')).toThrow('0~100');
    expect(() => reviewSubmission(a, '学生 01', 60, '  ')).toThrow('评语');
    expect(() => reviewSubmission(a, '学生 02', 60, '好')).toThrow('尚未提交');
    expect(reviewSubmission(a, '学生 01', 60, '好', 5).submissions[0].review?.score).toBe(60);
  });

  it('批量验收会重新计算所有提交', () => {
    let a = publishAssignment(experiment, roster);
    a = submitWork(a, '学生 01', initialWork(experiment), 1);
    a = submitWork(a, '学生 02', { ...initialWork(experiment), topology: fixOspf(experiment) }, 2);
    const tampered = {
      ...a,
      submissions: a.submissions.map((submission) => ({ ...submission, auto: { ...submission.auto, score: 100 } })),
    };
    const regraded = regradeAssignment(tampered);
    expect(regraded.submissions.find((s) => s.name === '学生 01')!.auto.score).toBe(30);
    expect(regraded.submissions.find((s) => s.name === '学生 02')!.auto.score).toBe(100);
  });

  it('统计来自真实提交：提交率、平均分、分项通过率与高频错误', () => {
    let a = publishAssignment(experiment, roster);
    a = submitWork(a, '学生 01', initialWork(experiment), 1);
    a = submitWork(a, '学生 02', { ...initialWork(experiment), topology: fixOspf(experiment) }, 2);
    const stats = assignmentStats(a);
    expect(stats.roster).toBe(3);
    expect(stats.submitted).toBe(2);
    expect(stats.rate).toBeCloseTo(2 / 3);
    expect(stats.mean).toBeCloseTo(65);
    expect(stats.pendingReview).toBe(2);
    expect(stats.itemRates[0]).toEqual({ label: '正常通信', passed: 2, total: 2 });
    expect(stats.itemRates[2]).toEqual({ label: '主链路断开后备用路径可用', passed: 1, total: 2 });
    expect(stats.topErrors[0]).toEqual({ label: '主链路断开后备用路径可用', count: 1 });
  });

  it('CSV 导出包含每个评分项并转义危险内容', () => {
    let a = publishAssignment(experiment, ['=cmd', '学生 02']);
    a = submitWork(a, '=cmd', { ...initialWork(experiment), note: '他说"要重做"' }, 1);
    const csv = toCsv(a);
    const lines = csv.split('\r\n');
    expect(lines[0]).toContain('"正常通信"');
    expect(lines[1].startsWith("\"'=cmd\"")).toBe(true);
    expect(lines[1]).toContain('"30/30"');
    expect(lines[2]).toContain('"未提交"');
  });
});

describe('权限与数据脱敏', () => {
  it('学生视图只含本人提交，且默认不含参考答案与故障清单', () => {
    const experiment = buildTemplate('ospf');
    let a = publishAssignment(experiment, roster);
    a = submitWork(a, '学生 01', initialWork(experiment), 1);
    a = submitWork(a, '学生 02', { ...initialWork(experiment), topology: fixOspf(experiment) }, 2);
    const view = studentView(a, '学生 01');
    expect(view.name).toBe('学生 01');
    expect(view.submission?.auto.score).toBe(30);
    expect(JSON.stringify(view)).not.toContain('学生 02');
    expect(view.experiment.reference).toBeUndefined();
    expect(JSON.stringify(view.experiment)).not.toContain('ospf-disabled');
    expect(view.experiment.checks).toEqual([
      { label: '正常通信', points: 30 },
      { label: 'OSPF 协议配置', points: 30 },
      { label: '主链路断开后备用路径可用', points: 40 },
    ]);
  });

  it('教师允许参考答案时才下发参考拓扑', () => {
    const experiment = { ...buildTemplate('ospf'), answer: true };
    const publicExperiment = toPublicExperiment(experiment);
    expect(publicExperiment.reference?.devices).toHaveLength(5);
    expect(toPublicExperiment(buildTemplate('ospf')).reference).toBeUndefined();
  });
});
