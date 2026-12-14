/**
 * NetLab AI V5.1 智慧教学版 —— 实验定义、初始故障、自动批改与作业流转。
 *
 * 设计约束：
 * - 纯函数、无副作用：浏览器离线演示与 Node 服务端共用同一套评分逻辑。
 * - 评分只认「引擎实测行为 + 最少必要配置事实」，绝不比较标准答案字符串，
 *   因此任何等效配置（不同下一跳、不同接口写法）都能得分。
 * - 反绕过：需要动态路由的验收项会在「剥离静态路由」的副本上重新仿真，
 *   学生只靠静态路由补通拿不到协议分与绕行分。
 */
import { simulatePing } from './simulator';
import { isTopology } from './shareCodec';
import { isIpv4, normalizeCidr, parseCidr } from './ip';
import type { Device, DeviceInterface, PacketProtocol, PingResult, Topology } from './types';

// ------------------------------------------------------------------
// 实验模型
// ------------------------------------------------------------------

export type LabKind =
  | 'ospf'
  | 'vlan'
  | 'trunk'
  | 'router-on-stick'
  | 'static'
  | 'default-route'
  | 'acl'
  | 'nat';

/** 实验难度（教师出题元信息，不参与引擎评分） */
export type LabDifficulty = 'easy' | 'medium' | 'hard';

export const LAB_DIFFICULTY_LABEL: Record<LabDifficulty, string> = {
  easy: '入门',
  medium: '进阶',
  hard: '挑战',
};

export const LAB_KIND_LABEL: Record<LabKind, string> = {
  ospf: 'OSPF 动态路由',
  vlan: 'VLAN 配置',
  trunk: 'Trunk 配置',
  'router-on-stick': '单臂路由',
  static: '静态路由',
  'default-route': '默认路由',
  acl: 'ACL 访问控制',
  nat: 'NAT 地址转换',
};

/** 教师可勾选的初始故障。全部基于健康拓扑做确定性「减法」，参考解即健康拓扑本身。 */
export type FaultSpec =
  | { kind: 'ospf-disabled'; deviceId: string }
  | { kind: 'gateway-missing'; deviceId: string; interfaceName: string }
  | { kind: 'static-route-missing'; deviceId: string; destination: string }
  | { kind: 'trunk-vlan-missing'; deviceId: string; interfaceName: string; vlan: number }
  | { kind: 'access-pvid-wrong'; deviceId: string; interfaceName: string; pvid: number }
  | { kind: 'subinterface-missing'; deviceId: string; interfaceName: string }
  | { kind: 'acl-order-reversed'; deviceId: string; aclId: string }
  | { kind: 'acl-unbound'; deviceId: string; interfaceName: string }
  | { kind: 'nat-disabled'; deviceId: string }
  | { kind: 'link-down'; linkId: string };

export type ReachCheck = {
  kind: 'reach';
  label: string;
  points: number;
  srcDeviceId: string;
  dstIp: string;
  protocol?: PacketProtocol;
  dstPort?: number;
  /** 验收前先模拟断开的链路（备用路径类题目） */
  cutLinkIds?: string[];
  /** 去程与回程都必须经过的设备 */
  viaDeviceIds?: string[];
  /** 剥离这些设备上的静态路由后再仿真（防静态路由绕过） */
  stripStaticOn?: string[];
  /** 必须观察到这些设备发生出口 NAT 转换 */
  natOn?: string[];
  /** true = 期望不通（ACL 拒绝策略验证） */
  expectFail?: boolean;
};

export type FactCheck =
  | { kind: 'ospf'; label: string; points: number; deviceIds: string[] }
  | { kind: 'access-vlan'; label: string; points: number; deviceId: string; interfaceName: string; pvid: number }
  | { kind: 'trunk-vlan'; label: string; points: number; deviceId: string; interfaceName: string; vlans: number[] }
  | { kind: 'subinterface'; label: string; points: number; deviceId: string; vlanId: number }
  | { kind: 'static-route'; label: string; points: number; deviceId: string; destination: string }
  | { kind: 'default-route'; label: string; points: number; deviceId: string }
  | { kind: 'acl-bound'; label: string; points: number; deviceId: string; interfaceName: string; aclId?: string }
  | { kind: 'nat'; label: string; points: number; deviceId: string; egressInterface?: string };

export type CheckSpec = ReachCheck | FactCheck;

export type Experiment = {
  id: string;
  title: string;
  course: string;
  group: string;
  kind: LabKind;
  /** 任务说明 */
  brief: string;
  /** 健康参考拓扑（参考解） */
  base: Topology;
  /** 初始故障 */
  faults: FaultSpec[];
  /** 评分项，分值合计必须为 100 */
  checks: CheckSpec[];
  hints: boolean;
  /** 是否允许学生查看参考答案 */
  answer: boolean;
  maxSubmits: number;
  minutes: number;
  /** 难度（easy / medium / hard），仅展示与 AI 出题用 */
  difficulty?: LabDifficulty;
  /** 演示数据标记：与正式教学数据隔离 */
  demo?: boolean;
};

export type GradeRow = {
  label: string;
  ok: boolean;
  earned: number;
  max: number;
  /** 得分 / 失分原因 */
  detail: string;
  /** 验证证据（逐跳路径、命中配置） */
  evidence: string;
};

export type GradeResult = {
  rows: GradeRow[];
  score: number;
  total: number;
};

// ------------------------------------------------------------------
// 拓扑小工具
// ------------------------------------------------------------------

function cloneDevice(device: Device): Device {
  return {
    ...device,
    position: { ...device.position },
    interfaces: device.interfaces.map((iface) => ({
      ...iface,
      allowedVlans: iface.allowedVlans ? [...iface.allowedVlans] : undefined,
    })),
    staticRoutes: device.staticRoutes?.map((route) => ({ ...route })),
    acls: device.acls?.map((rule) => ({ ...rule })),
    natOutbound: device.natOutbound ? { ...device.natOutbound } : undefined,
    natRequirement: device.natRequirement ? { ...device.natRequirement } : undefined,
  };
}

export function cloneTopology(topology: Topology): Topology {
  return {
    devices: topology.devices.map(cloneDevice),
    links: topology.links.map((link) => ({
      ...link,
      source: { ...link.source },
      target: { ...link.target },
    })),
  };
}

function withDevice(topology: Topology, deviceId: string, patch: (device: Device) => void): Topology {
  const next = cloneTopology(topology);
  const device = next.devices.find((item) => item.id === deviceId);
  if (device) patch(device);
  return next;
}

export function deviceOf(topology: Topology, deviceId: string): Device | undefined {
  return topology.devices.find((device) => device.id === deviceId);
}

function ifaceOf(device: Device | undefined, name: string): DeviceInterface | undefined {
  return device?.interfaces.find((iface) => iface.name === name);
}

/** 路由 a 是否覆盖网段 b（完全相同，或 b 整体落在 a 的地址范围内） */
function routeCovers(a: string, b: string): boolean {
  try {
    const outer = parseCidr(normalizeCidr(a));
    const inner = parseCidr(normalizeCidr(b));
    return inner.network >= outer.network && inner.broadcast <= outer.broadcast;
  } catch {
    return false;
  }
}

function isDefaultRoute(destination: string): boolean {
  try {
    return parseCidr(normalizeCidr(destination)).prefix === 0;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------
// 初始故障：应用与枚举
// ------------------------------------------------------------------

export function applyFaults(base: Topology, faults: FaultSpec[]): Topology {
  return faults.reduce(applyFault, base);
}

function applyFault(topology: Topology, fault: FaultSpec): Topology {
  switch (fault.kind) {
    case 'ospf-disabled':
      return withDevice(topology, fault.deviceId, (device) => {
        device.ospfEnabled = false;
      });
    case 'gateway-missing':
      return withDevice(topology, fault.deviceId, (device) => {
        const iface = ifaceOf(device, fault.interfaceName);
        if (iface) delete iface.gateway;
      });
    case 'static-route-missing':
      return withDevice(topology, fault.deviceId, (device) => {
        device.staticRoutes = (device.staticRoutes ?? []).filter(
          (route) => !routeCovers(route.destination, fault.destination),
        );
      });
    case 'trunk-vlan-missing':
      return withDevice(topology, fault.deviceId, (device) => {
        const iface = ifaceOf(device, fault.interfaceName);
        if (iface?.allowedVlans) iface.allowedVlans = iface.allowedVlans.filter((vlan) => vlan !== fault.vlan);
      });
    case 'access-pvid-wrong':
      return withDevice(topology, fault.deviceId, (device) => {
        const iface = ifaceOf(device, fault.interfaceName);
        if (iface) iface.pvid = fault.pvid;
      });
    case 'subinterface-missing':
      return withDevice(topology, fault.deviceId, (device) => {
        device.interfaces = device.interfaces.filter((iface) => iface.name !== fault.interfaceName);
      });
    case 'acl-order-reversed':
      return withDevice(topology, fault.deviceId, (device) => {
        const rules = device.acls ?? [];
        const mine = rules.filter((rule) => rule.aclId === fault.aclId).reverse();
        let cursor = 0;
        device.acls = rules.map((rule) => {
          if (rule.aclId !== fault.aclId) return rule;
          const next = mine[cursor];
          cursor += 1;
          return next ?? rule;
        });
      });
    case 'acl-unbound':
      return withDevice(topology, fault.deviceId, (device) => {
        const iface = ifaceOf(device, fault.interfaceName);
        if (!iface) return;
        delete iface.inboundAclId;
        delete iface.outboundAclId;
      });
    case 'nat-disabled':
      return withDevice(topology, fault.deviceId, (device) => {
        device.natOutbound = undefined;
      });
    case 'link-down':
      return {
        ...topology,
        links: topology.links.map((link) => (link.id === fault.linkId ? { ...link, disabled: true } : link)),
      };
  }
}

export function describeFault(fault: FaultSpec, base: Topology): string {
  const name = (id: string) => deviceOf(base, id)?.name ?? id;
  switch (fault.kind) {
    case 'ospf-disabled':
      return `${name(fault.deviceId)} 未启用 OSPF`;
    case 'gateway-missing':
      return `${name(fault.deviceId)} 的 ${fault.interfaceName} 缺默认网关`;
    case 'static-route-missing':
      return `${name(fault.deviceId)} 缺少 ${fault.destination} 的静态路由`;
    case 'trunk-vlan-missing':
      return `${name(fault.deviceId)} 的 ${fault.interfaceName} 干道口漏放行 VLAN ${fault.vlan}`;
    case 'access-pvid-wrong':
      return `${name(fault.deviceId)} 的 ${fault.interfaceName} 接入口 VLAN 被改成 ${fault.pvid}`;
    case 'subinterface-missing':
      return `${name(fault.deviceId)} 缺少子接口 ${fault.interfaceName}`;
    case 'acl-order-reversed':
      return `${name(fault.deviceId)} 的 ACL ${fault.aclId} 规则顺序被颠倒`;
    case 'acl-unbound':
      return `${name(fault.deviceId)} 的 ${fault.interfaceName} 未绑定 ACL`;
    case 'nat-disabled':
      return `${name(fault.deviceId)} 未开启出口 NAT`;
    case 'link-down': {
      const link = base.links.find((item) => item.id === fault.linkId);
      if (!link) return `链路 ${fault.linkId} 断开`;
      return `${name(link.source.deviceId)} ↔ ${name(link.target.deviceId)} 链路断开`;
    }
  }
}

/** 枚举当前拓扑上所有可选的初始故障，供教师出题时勾选 */
export function listFaultOptions(base: Topology): FaultSpec[] {
  const options: FaultSpec[] = [];
  const pvids = new Set<number>();
  for (const device of base.devices)
    for (const iface of device.interfaces) if (iface.pvid !== undefined) pvids.add(iface.pvid);

  for (const device of base.devices) {
    if (device.type === 'router' && device.ospfEnabled) options.push({ kind: 'ospf-disabled', deviceId: device.id });
    for (const iface of device.interfaces) {
      if ((device.type === 'pc' || device.type === 'server') && iface.ip && iface.gateway)
        options.push({ kind: 'gateway-missing', deviceId: device.id, interfaceName: iface.name });
      if (device.type === 'switch' && iface.mode === 'trunk')
        for (const vlan of iface.allowedVlans ?? [])
          options.push({ kind: 'trunk-vlan-missing', deviceId: device.id, interfaceName: iface.name, vlan });
      if (device.type === 'switch' && iface.mode !== 'trunk' && iface.pvid !== undefined)
        for (const pvid of pvids)
          if (pvid !== iface.pvid)
            options.push({ kind: 'access-pvid-wrong', deviceId: device.id, interfaceName: iface.name, pvid });
      if (iface.parentInterface)
        options.push({ kind: 'subinterface-missing', deviceId: device.id, interfaceName: iface.name });
      if (iface.inboundAclId || iface.outboundAclId)
        options.push({ kind: 'acl-unbound', deviceId: device.id, interfaceName: iface.name });
    }
    for (const route of device.staticRoutes ?? [])
      options.push({ kind: 'static-route-missing', deviceId: device.id, destination: route.destination });
    const groups = new Map<string, number>();
    for (const rule of device.acls ?? []) groups.set(rule.aclId, (groups.get(rule.aclId) ?? 0) + 1);
    for (const [aclId, count] of groups)
      if (count >= 2) options.push({ kind: 'acl-order-reversed', deviceId: device.id, aclId });
    if (device.natOutbound) options.push({ kind: 'nat-disabled', deviceId: device.id });
  }
  for (const link of base.links) options.push({ kind: 'link-down', linkId: link.id });
  return options;
}

export function faultKey(fault: FaultSpec): string {
  return JSON.stringify(fault);
}

// ------------------------------------------------------------------
// 自动批改
// ------------------------------------------------------------------

function probeTopology(topology: Topology, check: ReachCheck): Topology {
  const cut = new Set(check.cutLinkIds ?? []);
  const strip = new Set(check.stripStaticOn ?? []);
  return {
    devices: topology.devices.map((device) =>
      strip.has(device.id) && device.staticRoutes?.length ? { ...device, staticRoutes: [] } : device,
    ),
    links: topology.links.map((link) => (cut.has(link.id) ? { ...link, disabled: true } : link)),
  };
}

function pathText(steps: PingResult['forward']): string {
  return steps.map((step) => step.deviceName).join(' → ');
}

function reachEvidence(result: PingResult, check: ReachCheck): string {
  const cut = (check.cutLinkIds ?? []).length > 0;
  const head = cut ? '断链后 ' : '';
  if (result.invalidInput) return `${head}目标地址不合法：${result.summary}`;
  const forward = pathText(result.forward) || '（未发出）';
  const back = result.return.length ? pathText(result.return) : '（无回程）';
  const tail = result.success ? '双向可达' : `失败 · ${result.failure?.humanSummary ?? result.summary}`;
  return `${head}去程 ${forward}；回程 ${back}；${tail}`;
}

function gradeReach(check: ReachCheck, topology: Topology): GradeRow {
  const result = simulatePing(
    probeTopology(topology, check),
    check.srcDeviceId,
    check.dstIp,
    check.protocol ?? 'icmp',
    check.dstPort,
  );
  const problems: string[] = [];
  const reached = result.success && !result.invalidInput;
  if (check.expectFail ? reached : !reached)
    problems.push(
      check.expectFail
        ? '该流量应当被策略拒绝，但实际被放行'
        : result.invalidInput
          ? '目标地址不合法'
          : result.failure?.humanSummary ?? result.summary,
    );
  const visited = new Set([...result.forward, ...result.return].map((step) => step.deviceId));
  for (const id of check.viaDeviceIds ?? [])
    if (!visited.has(id)) problems.push(`路径没有经过 ${deviceOf(topology, id)?.name ?? id}`);
  for (const id of check.natOn ?? []) {
    const translated = result.forward.some(
      (step) => step.deviceId === id && step.packetSnapshot?.natTranslated?.direction === 'snat',
    );
    if (!translated) problems.push(`${deviceOf(topology, id)?.name ?? id} 上没有观察到源地址转换`);
  }
  const ok = problems.length === 0;
  return {
    label: check.label,
    ok,
    earned: ok ? check.points : 0,
    max: check.points,
    detail: ok
      ? check.expectFail
        ? '策略生效：流量按要求被拒绝'
        : '引擎实测通过'
      : `失分原因：${problems.join('；')}`,
    evidence: reachEvidence(result, check),
  };
}

function gradeFact(check: FactCheck, topology: Topology): GradeRow {
  const targetId = check.kind === 'ospf' ? '' : check.deviceId;
  const device = targetId ? deviceOf(topology, targetId) : undefined;
  const name = device?.name ?? targetId;
  const row = (ok: boolean, detail: string, evidence: string): GradeRow => ({
    label: check.label,
    ok,
    earned: ok ? check.points : 0,
    max: check.points,
    detail,
    evidence,
  });

  switch (check.kind) {
    case 'ospf': {
      const off = check.deviceIds.filter((id) => deviceOf(topology, id)?.ospfEnabled !== true);
      const enabled = check.deviceIds.length - off.length;
      return row(
        off.length === 0,
        off.length === 0 ? '全部路由器已启用 OSPF' : `失分原因：${off.map((id) => deviceOf(topology, id)?.name ?? id).join('、')} 未启用 OSPF`,
        `${enabled} / ${check.deviceIds.length} 台路由器已启用 OSPF`,
      );
    }
    case 'access-vlan': {
      const iface = ifaceOf(device, check.interfaceName);
      const mode = iface?.mode ?? 'access';
      const pvid = iface?.pvid ?? 1;
      const ok = !!iface && mode === 'access' && pvid === check.pvid;
      return row(
        ok,
        ok ? '接入口 VLAN 正确' : `失分原因：${name} 的 ${check.interfaceName} 应为 access VLAN ${check.pvid}`,
        iface ? `${name} ${check.interfaceName}：${mode} · VLAN ${pvid}` : `${name} 上找不到 ${check.interfaceName}`,
      );
    }
    case 'trunk-vlan': {
      const iface = ifaceOf(device, check.interfaceName);
      const allowed = iface?.allowedVlans;
      const missing = check.vlans.filter((vlan) => allowed !== undefined && !allowed.includes(vlan));
      const ok = !!iface && iface.mode === 'trunk' && missing.length === 0;
      return row(
        ok,
        ok ? '干道口已放行所需 VLAN' : `失分原因：${name} 的 ${check.interfaceName} 需为 trunk 并放行 VLAN ${check.vlans.join('、')}`,
        iface
          ? `${name} ${check.interfaceName}：${iface.mode ?? 'access'} · 允许 VLAN ${allowed ? allowed.join('、') : '全部'}`
          : `${name} 上找不到 ${check.interfaceName}`,
      );
    }
    case 'subinterface': {
      const iface = device?.interfaces.find((item) => item.vlanId === check.vlanId && item.parentInterface);
      return row(
        !!iface,
        iface ? '子接口已配置' : `失分原因：${name} 缺少 VLAN ${check.vlanId} 的 dot1q 子接口`,
        iface ? `${name} ${iface.name}：VLAN ${iface.vlanId} · ${iface.ip ?? '未配 IP'}` : `${name} 没有 VLAN ${check.vlanId} 子接口`,
      );
    }
    case 'static-route': {
      const routes = device?.staticRoutes ?? [];
      const hit = routes.find((route) => routeCovers(route.destination, check.destination));
      return row(
        !!hit,
        hit ? '静态路由已配置' : `失分原因：${name} 缺少到 ${check.destination} 的静态路由`,
        hit ? `${name}：${hit.destination} → ${hit.nextHop || hit.interfaceName || '直连'}` : `${name} 现有路由：${routes.map((r) => r.destination).join('、') || '无'}`,
      );
    }
    case 'default-route': {
      const hit = (device?.staticRoutes ?? []).find((route) => isDefaultRoute(route.destination));
      return row(
        !!hit,
        hit ? '默认路由已配置' : `失分原因：${name} 缺少默认路由 0.0.0.0/0`,
        hit ? `${name}：${hit.destination} → ${hit.nextHop || hit.interfaceName || '直连'}` : `${name} 现有路由：${(device?.staticRoutes ?? []).map((r) => r.destination).join('、') || '无'}`,
      );
    }
    case 'acl-bound': {
      const iface = ifaceOf(device, check.interfaceName);
      const bound = iface?.inboundAclId ?? iface?.outboundAclId;
      const ok = !!bound && (check.aclId === undefined || bound === check.aclId);
      return row(
        ok,
        ok ? 'ACL 已绑定到接口' : `失分原因：${name} 的 ${check.interfaceName} 未绑定 ACL${check.aclId ? ' ' + check.aclId : ''}`,
        iface ? `${name} ${check.interfaceName}：入向 ${iface.inboundAclId ?? '无'} / 出向 ${iface.outboundAclId ?? '无'}` : `${name} 上找不到 ${check.interfaceName}`,
      );
    }
    case 'nat': {
      const nat = device?.natOutbound;
      const ok = !!nat && (check.egressInterface === undefined || nat.egressInterface === check.egressInterface);
      return row(
        ok,
        ok ? '出口 NAT 已配置' : `失分原因：${name} 未开启出口 NAT${check.egressInterface ? '（出口 ' + check.egressInterface + '）' : ''}`,
        nat ? `${name}：出口 ${nat.egressInterface} · 源 ${nat.aclSrcCidr ?? nat.aclId ?? '全部私网'}` : `${name} 没有 natOutbound 配置`,
      );
    }
  }
}

/** 用确定性仿真引擎给一份拓扑打分。不接受任何外部传入的分数。 */
export function gradeSubmission(experiment: Experiment, topology: Topology): GradeResult {
  const rows = experiment.checks.map((check) =>
    check.kind === 'reach' ? gradeReach(check, topology) : gradeFact(check, topology),
  );
  return {
    rows,
    score: rows.reduce((sum, row) => sum + row.earned, 0),
    total: rows.reduce((sum, row) => sum + row.max, 0),
  };
}

// ------------------------------------------------------------------
// 发布前预检
// ------------------------------------------------------------------

export type PrecheckReport = {
  ok: boolean;
  problems: string[];
  reference: GradeResult;
  initial: GradeResult;
  initialTopology: Topology;
};

export function initialTopology(experiment: Experiment): Topology {
  return applyFaults(experiment.base, experiment.faults);
}

/** 发布前自动预检：初始故障必须真实存在、参考方案必须满分、评分规则不得冲突 */
export function precheck(experiment: Experiment): PrecheckReport {
  const problems: string[] = [];
  const { checks, base } = experiment;

  if (!experiment.title.trim() || !experiment.course.trim() || !experiment.group.trim())
    problems.push('请填写课程、班级和实验名称');
  if (checks.length === 0) problems.push('至少需要一个评分项');
  const labels = new Set<string>();
  for (const check of checks) {
    if (!Number.isInteger(check.points) || check.points <= 0)
      problems.push(`评分项「${check.label}」的分值必须是正整数`);
    if (labels.has(check.label)) problems.push(`评分项「${check.label}」重复`);
    labels.add(check.label);
    if (!check.label.trim()) problems.push('评分项名称不能为空');
  }
  const total = checks.reduce((sum, check) => sum + check.points, 0);
  if (total !== 100) problems.push(`评分项分值合计为 ${total}，必须等于 100`);

  const ids = new Set(base.devices.map((device) => device.id));
  const ips = new Set<string>();
  const ipOwners = new Map<string, string>();
  for (const device of base.devices)
    for (const iface of device.interfaces) {
      if (iface.ip) {
        if (!isIpv4(iface.ip)) problems.push(`${device.name} 的 ${iface.name} IP「${iface.ip}」不是合法 IPv4`);
        else {
          const owner = ipOwners.get(iface.ip);
          if (owner) problems.push(`IP ${iface.ip} 重复（${owner} 与 ${device.name} ${iface.name}）`);
          else ipOwners.set(iface.ip, `${device.name} ${iface.name}`);
          ips.add(iface.ip);
        }
      }
    }

  const probes = new Map<string, { success: boolean; label: string }>();
  for (const check of checks) {
    if (check.kind !== 'reach') {
      const referenced = check.kind === 'ospf' ? check.deviceIds : [check.deviceId];
      for (const id of referenced)
        if (!ids.has(id)) problems.push(`评分项「${check.label}」引用了不存在的设备 ${id}`);
      continue;
    }
    if (!ids.has(check.srcDeviceId)) problems.push(`评分项「${check.label}」的源设备不存在`);
    if (!isIpv4(check.dstIp)) problems.push(`评分项「${check.label}」的目标地址不是合法 IPv4`);
    else if (!ips.has(check.dstIp)) problems.push(`评分项「${check.label}」的目标地址 ${check.dstIp} 不在拓扑中`);
    for (const id of check.viaDeviceIds ?? [])
      if (!ids.has(id)) problems.push(`评分项「${check.label}」要求经过不存在的设备 ${id}`);
    for (const id of check.cutLinkIds ?? [])
      if (!base.links.some((link) => link.id === id))
        problems.push(`评分项「${check.label}」要断开的链路 ${id} 不存在`);
    const key = [check.srcDeviceId, check.dstIp, [...(check.cutLinkIds ?? [])].sort().join('+')].join('|');
    const previous = probes.get(key);
    const success = !check.expectFail;
    if (previous && previous.success !== success)
      problems.push(`评分项「${check.label}」与「${previous.label}」对同一流量的期望互相冲突`);
    probes.set(key, { success, label: check.label });
  }

  const initialTopo = initialTopology(experiment);
  let reference: GradeResult;
  let initial: GradeResult;
  try {
    reference = gradeSubmission(experiment, base);
    initial = gradeSubmission(experiment, initialTopo);
  } catch (error) {
    // 拓扑含非法地址时引擎无法评分：报出问题但不能让预检崩溃
    reference = { rows: [], score: 0, total: 100 };
    initial = { rows: [], score: 0, total: 100 };
    problems.push(`拓扑含非法地址导致引擎无法评分：${error instanceof Error ? error.message : String(error)}`);
  }

  if (reference.total !== 100 || reference.score !== 100)
    problems.push(`参考方案只能得 ${reference.score} 分，题目本身有误（${reference.rows.filter((r) => !r.ok).map((r) => r.label).join('、')}）`);
  if (experiment.faults.length === 0) problems.push('还没有设置初始故障');
  else if (initial.score === 100) problems.push('初始故障没有造成任何失分，学生无需修复即可满分');
  if (!Number.isInteger(experiment.maxSubmits) || experiment.maxSubmits < 1 || experiment.maxSubmits > 20)
    problems.push('提交次数需为 1~20 的整数');
  if (!Number.isInteger(experiment.minutes) || experiment.minutes < 5 || experiment.minutes > 240)
    problems.push('实验时长需为 5~240 分钟的整数');

  return { ok: problems.length === 0, problems, reference, initial, initialTopology: initialTopo };
}

/** 学生侧可见的实验内容：不含故障清单与评分细节，参考答案按教师开关决定 */
export type PublicExperiment = {
  id: string;
  title: string;
  course: string;
  group: string;
  kind: LabKind;
  brief: string;
  initial: Topology;
  checks: { label: string; points: number }[];
  hints: boolean;
  /** 排查提示文本：仅在教师允许提示时下发 */
  hintTexts: string[];
  answer: boolean;
  maxSubmits: number;
  minutes: number;
  demo?: boolean;
  /** 仅当教师允许查看参考答案时下发 */
  reference?: Topology;
};

export function toPublicExperiment(experiment: Experiment): PublicExperiment {
  return {
    id: experiment.id,
    title: experiment.title,
    course: experiment.course,
    group: experiment.group,
    kind: experiment.kind,
    brief: experiment.brief,
    initial: initialTopology(experiment),
    checks: experiment.checks.map(({ label, points }) => ({ label, points })),
    hints: experiment.hints,
    hintTexts: experiment.hints ? faultHints(experiment) : [],
    answer: experiment.answer,
    maxSubmits: experiment.maxSubmits,
    minutes: experiment.minutes,
    demo: experiment.demo,
    reference: experiment.answer ? cloneTopology(experiment.base) : undefined,
  };
}

/** 分级排查提示（仅在教师允许提示时展示给学生） */
export function faultHints(experiment: Experiment): string[] {
  return experiment.faults.map((fault) => {
    const where = describeFault(fault, experiment.base);
    switch (fault.kind) {
      case 'ospf-disabled':
        return `检查参与动态路由的每一台路由器：${where}。`;
      case 'link-down':
        return `检查链路状态：${where}。`;
      default:
        return `检查配置：${where}。`;
    }
  });
}

// ------------------------------------------------------------------
// 作业流转
// ------------------------------------------------------------------

export type Work = { topology: Topology; note: string; log: string[] };
export type Review = { score: number; comment: string; time: string };
export type Submission = Work & {
  name: string;
  time: string;
  revision: number;
  /** 引擎自动评分（服务端或本地引擎重算，不信任学生端分数） */
  auto: GradeResult;
  review?: Review;
  previousAttempts?: { time: string; score: number; revision: number }[];
};

export type Assignment = {
  id: string;
  experiment: Experiment;
  roster: string[];
  submissions: Submission[];
  drafts: Record<string, Work>;
  deadlines?: Record<string, number>;
  createdAt: number;
  closed?: boolean;
  /** 所属班级 id（由仓库层写入，引擎本身不关心） */
  classId?: string;
};

export const MAX_ROSTER = 60;
export const MAX_NAME = 40;

export function validateRoster(roster: string[]): string | null {
  if (!roster.length) return '班级名单不能为空';
  if (roster.length > MAX_ROSTER) return `班级人数不能超过 ${MAX_ROSTER} 人`;
  if (roster.some((name) => !name.trim() || name.length > MAX_NAME)) return `学生编号需为 1~${MAX_NAME} 个字符`;
  if (new Set(roster).size !== roster.length) return '学生编号不能重复';
  return null;
}

export function publishAssignment(experiment: Experiment, roster: string[], now: number = Date.now()): Assignment {
  const rosterProblem = validateRoster(roster);
  if (rosterProblem) throw new Error(rosterProblem);
  const report = precheck(experiment);
  if (!report.ok) throw new Error(`题目预检未通过：${report.problems.join('；')}`);
  return {
    id: `A${now.toString(36)}`,
    experiment,
    roster: [...roster],
    submissions: [],
    drafts: {},
    createdAt: now,
  };
}

/** 首次进入时为本人计时，已发布的旧作业也可沿用。 */
export function startAttempt(a: Assignment, name: string, now = Date.now()): Assignment {
  if (!a.roster.includes(name)) throw new Error('该学生不在班级名单中');
  if (a.closed || typeof a.deadlines?.[name] === 'number') return a;
  return { ...a, deadlines: { ...a.deadlines, [name]: now + a.experiment.minutes * 60000 } };
}

export function initialWork(experiment: Experiment): Work {
  return { topology: initialTopology(experiment), note: '', log: [] };
}

/**
 * 校验学生提交的拓扑：必须与初始拓扑同构（同样的设备与连线），
 * 只允许改配置；「模拟断链」属于验收动作，提交时一律恢复。
 */
export function validateSubmission(
  experiment: Experiment,
  submitted: unknown,
): { ok: true; topology: Topology } | { ok: false; reason: string } {
  if (!isTopology(submitted)) return { ok: false, reason: '提交的拓扑数据不合法' };
  const initial = initialTopology(experiment);
  const deviceIds = new Set(initial.devices.map((device) => device.id));
  const submittedIds = new Set(submitted.devices.map((device) => device.id));
  if (submitted.devices.length !== initial.devices.length || deviceIds.size !== submittedIds.size || [...deviceIds].some((id) => !submittedIds.has(id)))
    return { ok: false, reason: '不能增删设备，实验只允许修改配置' };
  if (submitted.devices.some(d => initial.devices.find(t => t.id === d.id)?.type !== d.type))
    return { ok: false, reason: '不能更换设备类型' };
  if (new Set(submitted.links.map(l => l.id)).size !== initial.links.length || submitted.links.length !== initial.links.length)
    return { ok: false, reason: '不能增删连线，实验只允许修改配置' };
  const topology = cloneTopology(submitted);
  for (const link of topology.links) {
    const original = initial.links.find((item) => item.id === link.id);
    if (
      !original ||
      original.source.deviceId !== link.source.deviceId ||
      original.source.port !== link.source.port ||
      original.target.deviceId !== link.target.deviceId ||
      original.target.port !== link.target.port
    )
      return { ok: false, reason: '不能改动连线关系，实验只允许修改配置' };
    link.disabled = original.disabled;
  }
  return { ok: true, topology };
}

export function submitWork(a: Assignment, name: string, work: Work, now: number = Date.now()): Assignment {
  if (!a.roster.includes(name)) throw new Error('该学生不在班级名单中');
  if (a.closed) throw new Error('本次作业已结束');
  const deadline = a.deadlines?.[name];
  if (typeof deadline === 'number' && now >= deadline) throw new Error('实验时间已到，无法继续提交');
  const checked = validateSubmission(a.experiment, work.topology);
  if (!checked.ok) throw new Error(checked.reason);
  const previous = a.submissions.find((item) => item.name === name);
  if (previous && countSubmits(a, name) >= a.experiment.maxSubmits)
    throw new Error(`已达到提交次数上限（${a.experiment.maxSubmits} 次）`);
  const note = String(work.note ?? '').slice(0, 1500);
  const log = (work.log ?? []).map((line) => String(line).slice(0, 120)).slice(0, 60);
  const submission: Submission = {
    name,
    topology: checked.topology,
    note,
    log,
    time: new Date(now).toLocaleString('zh-CN'),
    revision: (previous?.revision ?? 0) + 1,
    previousAttempts: previous
      ? [{ time: previous.time, revision: previous.revision, score: finalScore(previous) }, ...(previous.previousAttempts ?? [])]
      : [],
    auto: gradeSubmission(a.experiment, checked.topology),
  };
  return {
    ...a,
    submissions: [submission, ...a.submissions.filter((item) => item.name !== name)],
    drafts: { ...a.drafts, [name]: { topology: checked.topology, note, log } },
  };
}

/** 某学生已提交次数（每次重交会替换旧成绩，这里按 revision 统计） */
export function countSubmits(a: Assignment, name: string): number {
  return a.submissions.find((item) => item.name === name)?.revision ?? 0;
}

export function finalScore(submission: Submission): number {
  return submission.review?.score ?? submission.auto.score;
}

export function submissionStatus(submission: Submission): '已复核' | '待复核' {
  return submission.review ? '已复核' : '待复核';
}

/** 批量验收：重新用引擎计算所有提交（教师端一键重算） */
export function regradeAssignment(a: Assignment): Assignment {
  return {
    ...a,
    submissions: a.submissions.map((submission) => ({
      ...submission,
      auto: gradeSubmission(a.experiment, submission.topology),
    })),
  };
}

export function reviewSubmission(
  a: Assignment,
  name: string,
  score: number,
  comment: string,
  now: number = Date.now(),
): Assignment {
  if (!Number.isInteger(score) || score < 0 || score > 100) throw new Error('最终成绩必须是 0~100 的整数');
  if (!comment.trim() || comment.length > 500) throw new Error('教师评语需为 1~500 个字符');
  const target = a.submissions.find((item) => item.name === name);
  if (!target) throw new Error('该学生尚未提交');
  return {
    ...a,
    submissions: a.submissions.map((item) =>
      item === target
        ? { ...item, review: { score, comment: comment.trim(), time: new Date(now).toLocaleString('zh-CN') } }
        : item,
    ),
  };
}

export function closeAssignment(a: Assignment): Assignment {
  return { ...a, closed: true };
}

export type AssignmentStats = {
  roster: number;
  submitted: number;
  /** 0~1 */
  rate: number;
  mean: number | null;
  pendingReview: number;
  reviewed: number;
  itemRates: { label: string; passed: number; total: number }[];
  /** 高频失分项，按出现次数降序 */
  topErrors: { label: string; count: number }[];
};

export function assignmentStats(a: Assignment): AssignmentStats {
  const submitted = a.submissions.length;
  const scores = a.submissions.map(finalScore);
  const itemRates = a.experiment.checks.map((check, index) => ({
    label: check.label,
    passed: a.submissions.filter((submission) => submission.auto.rows[index]?.ok).length,
    total: submitted,
  }));
  const errors = new Map<string, number>();
  for (const submission of a.submissions)
    for (const row of submission.auto.rows) if (!row.ok) errors.set(row.label, (errors.get(row.label) ?? 0) + 1);
  return {
    roster: a.roster.length,
    submitted,
    rate: a.roster.length ? submitted / a.roster.length : 0,
    mean: submitted ? scores.reduce((sum, value) => sum + value, 0) / submitted : null,
    pendingReview: a.submissions.filter((submission) => !submission.review).length,
    reviewed: a.submissions.filter((submission) => submission.review).length,
    itemRates,
    topErrors: [...errors.entries()]
      .map(([label, count]) => ({ label, count }))
      .sort((x, y) => y.count - x.count || x.label.localeCompare(y.label, 'zh-CN')),
  };
}

function csvCell(value: string | number): string {
  const text = String(value).replace(/^([\s]*[=+@-])/, "'$1").replaceAll('"', '""');
  return `"${text}"`;
}

/** 导出成绩 CSV（含每个评分项的得分） */
export function toCsv(a: Assignment): string {
  const checks = a.experiment.checks;
  const header = ['学生', '状态', '自动分', '最终分', '提交时间', '复核时间', '教师评语', ...checks.map((c) => c.label)];
  const rows = a.roster.map((name) => {
    const submission = a.submissions.find((item) => item.name === name);
    if (!submission) return [name, '未提交', '', '', '', '', '', ...checks.map(() => '')];
    return [
      name,
      submissionStatus(submission),
      submission.auto.score,
      finalScore(submission),
      submission.time,
      submission.review?.time ?? '',
      submission.review?.comment ?? '',
      ...submission.auto.rows.map((row) => `${row.earned}/${row.max}`),
    ];
  });
  return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
}

/** 学生视图：只返回本人提交，实验内容按教师开关脱敏 */
export function studentView(a: Assignment, name: string) {
  const submission = a.submissions.find((item) => item.name === name);
  return {
    name,
    experiment: toPublicExperiment(a.experiment),
    closed: a.closed === true,
    deadline: a.deadlines?.[name],
    serverTime: Date.now(),
    submits: submission?.revision ?? 0,
    submission: submission
      ? {
          topology: submission.topology,
          note: submission.note,
          log: submission.log,
          time: submission.time,
          revision: submission.revision,
          auto: submission.auto,
          review: submission.review,
          previousAttempts: submission.previousAttempts,
        }
      : undefined,
  };
}
