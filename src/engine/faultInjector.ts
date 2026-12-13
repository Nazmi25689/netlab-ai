/**
 * 盲排故障注入考场 —— 纯 TS、确定性、无副作用。
 *
 * 设计目标：把「排障靠经验」变成可训练的考试。
 * - 基于一份健康拓扑确定性地注入 1~2 处隐蔽故障（同一拓扑 + 同一 seed → 同一套考题）
 * - 每一处故障都由引擎用 simulatePing 实测验证：注入后必断、revertFaults 还原后必通
 * - 考题自带 3 级阶梯提示（方向 → 设备 → 具体故障），每看一条提示扣 10 分
 */
import type { Device, DeviceInterface, Link, StaticRoute, Topology } from './types';
import { simulatePing } from './simulator';
import type { PingResult } from './types';

export type FaultKind =
  | 'missing-gateway'
  | 'acl-order-reversed'
  | 'trunk-vlan-missing'
  | 'return-route-missing'
  | 'link-down'
  | 'nat-disabled';

export const FAULT_KIND_LABEL: Record<FaultKind, string> = {
  'missing-gateway': '删默认网关',
  'acl-order-reversed': '颠倒 ACL 顺序',
  'trunk-vlan-missing': '漏放 Trunk VLAN',
  'return-route-missing': '删回程静态路由',
  'link-down': '模拟物理断线',
  'nat-disabled': '关掉出口 NAT',
};

/** 每查看一条阶梯提示扣 10 分 */
export const HINT_PENALTY = 10;
/** 满分 */
export const EXAM_MAX_SCORE = 100;
/** 未指定 seed 时的默认种子：保证模块行为完全确定 */
export const DEFAULT_EXAM_SEED = 20260101;

/** 注入前保存的原始数据，用于精确还原（保证「可修」） */
export interface FaultOriginal {
  gateway?: string;
  /** 注入前 device.acls 的规则 id 顺序 */
  aclRuleIds?: string[];
  allowedVlans?: number[];
  staticRoute?: StaticRoute;
  linkDisabled?: boolean;
  natOutbound?: Device['natOutbound'];
}

export interface InjectedFault {
  kind: FaultKind;
  deviceId: string;
  deviceName: string;
  interfaceName?: string;
  linkId?: string;
  peerName?: string;
  aclId?: string;
  vlan?: number;
  destination?: string;
  nextHop?: string;
  /** 大白话故障标题（仅在揭晓 / 复盘时展示） */
  title: string;
  /** 修复方向说明 */
  fixHint: string;
  original: FaultOriginal;
}

export interface ExamHint {
  /** 1 = 排查方向，2 = 锁定设备，3 = 点破具体故障 */
  level: 1 | 2 | 3;
  /** 该提示对应第几处故障 */
  faultIndex: number;
  text: string;
}

export interface InjectedExam {
  faultedTopology: Topology;
  faults: InjectedFault[];
  hints: ExamHint[];
  /** 考试使用的源设备与目的 IP：引擎已验证「注入后必断、还原后必通」 */
  srcDeviceId: string;
  dstIp: string;
  seed: number;
}

export function removesExamDevice(exam: InjectedExam, removed: ReadonlySet<string>): boolean {
  return removed.has(exam.srcDeviceId) ||
    exam.faults.some(fault => removed.has(fault.deviceId)) ||
    exam.faultedTopology.devices.some(device =>
      removed.has(device.id) && device.interfaces.some(iface => iface.ip === exam.dstIp));
}

export interface ExamGrade {
  passed: boolean;
  /** 0~100：未过关为 0；过关后每条提示扣 HINT_PENALTY */
  score: number;
  hintCount: number;
  result: PingResult;
  summary: string;
}

// ------------------------------------------------------------------
// 确定性随机数
// ------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: T[], rng: () => number): T[] {
  const list = [...items];
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

// ------------------------------------------------------------------
// 不可变拓扑更新
// ------------------------------------------------------------------

function cloneDevice(device: Device): Device {
  return {
    ...device,
    interfaces: device.interfaces.map((iface) => ({
      ...iface,
      allowedVlans: iface.allowedVlans ? [...iface.allowedVlans] : undefined,
    })),
    staticRoutes: device.staticRoutes?.map((route) => ({ ...route })),
    acls: device.acls?.map((rule) => ({ ...rule })),
    natOutbound: device.natOutbound ? { ...device.natOutbound } : undefined,
  };
}

function withDevice(topology: Topology, deviceId: string, patch: (device: Device) => void): Topology {
  return {
    ...topology,
    devices: topology.devices.map((device) => {
      if (device.id !== deviceId) return device;
      const next = cloneDevice(device);
      patch(next);
      return next;
    }),
  };
}

function withLink(topology: Topology, linkId: string, patch: (link: Link) => void): Topology {
  return {
    ...topology,
    links: topology.links.map((link) => {
      if (link.id !== linkId) return link;
      const next: Link = { ...link, source: { ...link.source }, target: { ...link.target } };
      patch(next);
      return next;
    }),
  };
}

function sortedDevices(topology: Topology): Device[] {
  return [...topology.devices].sort((a, b) => a.id.localeCompare(b.id));
}

function sortedInterfaces(device: Device): DeviceInterface[] {
  return [...device.interfaces].sort((a, b) => a.name.localeCompare(b.name));
}

function aclGroupsOf(device: Device): Array<{ aclId: string; rules: NonNullable<Device['acls']> }> {
  const groups: Array<{ aclId: string; rules: NonNullable<Device['acls']> }> = [];
  for (const rule of device.acls ?? []) {
    const group = groups.find((item) => item.aclId === rule.aclId);
    if (group) group.rules.push(rule);
    else groups.push({ aclId: rule.aclId, rules: [rule] });
  }
  return groups;
}

function peerNameOf(topology: Topology, link: Link, deviceId: string): string {
  const peerId = link.source.deviceId === deviceId ? link.target.deviceId : link.source.deviceId;
  return topology.devices.find((device) => device.id === peerId)?.name ?? peerId;
}

function portOfDevice(link: Link, deviceId: string): string {
  return link.source.deviceId === deviceId ? link.source.port : link.target.port;
}

// ------------------------------------------------------------------
// 候选故障枚举
// ------------------------------------------------------------------

interface Candidate {
  fault: InjectedFault;
  apply: (topology: Topology) => Topology;
}

export type FaultCandidate = Candidate;

/** 列出当前拓扑上所有可注入的候选故障（按确定性顺序），供 UI 与单测使用 */
export function listFaultCandidates(topology: Topology): FaultCandidate[] {
  return collectCandidates(topology);
}

function collectCandidates(topology: Topology): Candidate[] {
  const candidates: Candidate[] = [];

  for (const device of sortedDevices(topology)) {
    // ① 删默认网关
    if (device.type === 'pc' || device.type === 'server') {
      for (const iface of sortedInterfaces(device)) {
        if (!iface.ip || !iface.gateway) continue;
        const gateway = iface.gateway;
        candidates.push({
          fault: {
            kind: 'missing-gateway',
            deviceId: device.id,
            deviceName: device.name,
            interfaceName: iface.name,
            title: `${device.name} 的 ${iface.name} 默认网关被删掉了`,
            fixHint: `给 ${device.name} 的 ${iface.name} 重新配置默认网关 ${gateway}。`,
            original: { gateway },
          },
          apply: (topo) =>
            withDevice(topo, device.id, (next) => {
              const target = next.interfaces.find((item) => item.name === iface.name);
              if (target) delete target.gateway;
            }),
        });
      }
    }

    // ② 颠倒 ACL 顺序
    for (const group of aclGroupsOf(device)) {
      if (group.rules.length < 2) continue;
      const aclRuleIds = (device.acls ?? []).map((rule) => rule.id);
      candidates.push({
        fault: {
          kind: 'acl-order-reversed',
          deviceId: device.id,
          deviceName: device.name,
          aclId: group.aclId,
          title: `${device.name} 的 ACL ${group.aclId} 规则顺序被颠倒`,
          fixHint: `把 ${device.name} 的 ACL ${group.aclId} 规则顺序调回「先精确放行、再范围拒绝」。`,
          original: { aclRuleIds },
        },
        apply: (topo) =>
          withDevice(topo, device.id, (next) => {
            const all = next.acls ?? [];
            const mine = all.filter((rule) => rule.aclId === group.aclId).reverse();
            const merged: NonNullable<Device['acls']> = [];
            let cursor = 0;
            for (const rule of all) {
              if (rule.aclId !== group.aclId) {
                merged.push(rule);
                continue;
              }
              if (cursor < mine.length) merged.push(mine[cursor]);
              cursor += 1;
            }
            next.acls = merged;
          }),
      });
    }

    // ③ 漏放 Trunk VLAN
    if (device.type === 'switch') {
      for (const iface of sortedInterfaces(device)) {
        if (iface.mode !== 'trunk' || !iface.allowedVlans || iface.allowedVlans.length === 0) continue;
        for (const vlan of [...iface.allowedVlans].sort((a, b) => a - b)) {
          const allowedVlans = [...iface.allowedVlans];
          candidates.push({
            fault: {
              kind: 'trunk-vlan-missing',
              deviceId: device.id,
              deviceName: device.name,
              interfaceName: iface.name,
              vlan,
              title: `${device.name} 的干道口 ${iface.name} 漏放行 VLAN ${vlan}`,
              fixHint: `把 VLAN ${vlan} 加回 ${device.name} 的 ${iface.name} 允许列表。`,
              original: { allowedVlans },
            },
            apply: (topo) =>
              withDevice(topo, device.id, (next) => {
                const target = next.interfaces.find((item) => item.name === iface.name);
                if (!target?.allowedVlans) return;
                target.allowedVlans = target.allowedVlans.filter((item) => item !== vlan);
              }),
          });
        }
      }
    }

    // ④ 删静态路由（回程路由缺失的典型成因）
    if (device.type === 'router') {
      for (const route of [...(device.staticRoutes ?? [])].sort((a, b) =>
        `${a.destination}-${a.nextHop}`.localeCompare(`${b.destination}-${b.nextHop}`),
      )) {
        candidates.push({
          fault: {
            kind: 'return-route-missing',
            deviceId: device.id,
            deviceName: device.name,
            destination: route.destination,
            nextHop: route.nextHop,
            title: `${device.name} 上 ${route.destination} 的静态路由被删掉了`,
            fixHint: `在 ${device.name} 上补回静态路由 ${route.destination} via ${route.nextHop}。`,
            original: { staticRoute: { ...route } },
          },
          apply: (topo) =>
            withDevice(topo, device.id, (next) => {
              next.staticRoutes = (next.staticRoutes ?? []).filter(
                (item) => !(item.destination === route.destination && item.nextHop === route.nextHop),
              );
            }),
        });
      }

      // ⑥ 关掉出口 NAT
      if (device.natOutbound) {
        const natOutbound = { ...device.natOutbound };
        candidates.push({
          fault: {
            kind: 'nat-disabled',
            deviceId: device.id,
            deviceName: device.name,
            interfaceName: natOutbound.egressInterface,
            title: `${device.name} 的出口 NAT（Easy IP）被关掉了`,
            fixHint: `在 ${device.name} 的出口 ${natOutbound.egressInterface} 重新开启 NAT（Easy IP / PAT）。`,
            original: { natOutbound },
          },
          apply: (topo) =>
            withDevice(topo, device.id, (next) => {
              next.natOutbound = undefined;
            }),
        });
      }
    }
  }

  // ⑤ 模拟物理断线
  for (const link of [...topology.links].sort((a, b) => a.id.localeCompare(b.id))) {
    if (link.disabled === true) continue;
    const source = topology.devices.find((device) => device.id === link.source.deviceId);
    if (!source) continue;
    candidates.push({
      fault: {
        kind: 'link-down',
        deviceId: source.id,
        deviceName: source.name,
        interfaceName: portOfDevice(link, source.id),
        linkId: link.id,
        peerName: peerNameOf(topology, link, source.id),
        title: `${source.name} ↔ ${peerNameOf(topology, link, source.id)} 之间的链路被物理断线`,
        fixHint: `恢复 ${source.name} ↔ ${peerNameOf(topology, link, source.id)} 之间的连线。`,
        original: { linkDisabled: link.disabled },
      },
      apply: (topo) =>
        withLink(topo, link.id, (next) => {
          next.disabled = true;
        }),
    });
  }

  return candidates;
}

// ------------------------------------------------------------------
// 探测源目对
// ------------------------------------------------------------------

interface ProbePair {
  srcDeviceId: string;
  dstIp: string;
}

function probePairs(topology: Topology): ProbePair[] {
  const hosts = sortedDevices(topology)
    .filter((device) => device.type === 'pc' || device.type === 'server')
    .map((device) => ({
      id: device.id,
      ip: sortedInterfaces(device).find((iface) => iface.ip)?.ip,
    }))
    .filter((host): host is { id: string; ip: string } => Boolean(host.ip));

  const pairs: ProbePair[] = [];
  for (const src of hosts) {
    for (const dst of hosts) {
      if (src.id === dst.id) continue;
      pairs.push({ srcDeviceId: src.id, dstIp: dst.ip });
    }
  }
  return pairs;
}

// ------------------------------------------------------------------
// 阶梯提示
// ------------------------------------------------------------------

function hintsOf(fault: InjectedFault, faultIndex: number): ExamHint[] {
  const device = fault.deviceName;
  switch (fault.kind) {
    case 'missing-gateway':
      return [
        { level: 1, faultIndex, text: '先从「主机出门」这一步查起：发起 Ping 的主机自己知道该把包交给谁吗？' },
        { level: 2, faultIndex, text: `重点检查主机 ${device} 的网卡配置（在 CLI 终端里执行 ipconfig 看 IP / 掩码 / 默认网关）。` },
        { level: 3, faultIndex, text: `${device} 的 ${fault.interfaceName} 默认网关被删掉了（原值 ${fault.original.gateway}），跨网段时它不知道把包交给谁。` },
      ];
    case 'acl-order-reversed':
      return [
        { level: 1, faultIndex, text: '包不是丢在物理层，而是被某台设备的安全策略拦下来了。' },
        { level: 2, faultIndex, text: `重点检查 ${device} 上的 ACL 规则顺序（display acl all / show access-lists）。` },
        { level: 3, faultIndex, text: `${device} 的 ACL ${fault.aclId} 规则顺序被颠倒：deny 排到了 permit 前面，ACL 命中即停，正常流量被误杀。` },
      ];
    case 'trunk-vlan-missing':
      return [
        { level: 1, faultIndex, text: '故障出在二层：数据帧在交换机之间转发时被丢掉了。' },
        { level: 2, faultIndex, text: `重点检查 ${device} 的 ${fault.interfaceName} 干道口允许通过的 VLAN 列表（display vlan / show vlan brief）。` },
        { level: 3, faultIndex, text: `${device} 的 ${fault.interfaceName} 漏放行 VLAN ${fault.vlan}，带该 VLAN 标签的帧在这里被静默丢弃。` },
      ];
    case 'return-route-missing':
      return [
        { level: 1, faultIndex, text: '先确认是「去程就没到」还是「去程到了、回程回不来」。' },
        { level: 2, faultIndex, text: `重点检查 ${device} 的路由表里有没有回源网段的路由（display ip routing-table / show ip route）。` },
        { level: 3, faultIndex, text: `${device} 上 ${fault.destination} via ${fault.nextHop} 这条静态路由被删掉了，去程或回程都会在这里查不到路由而丢包。` },
      ];
    case 'link-down':
      return [
        { level: 1, faultIndex, text: '先从最底层查起：物理链路是不是通的？' },
        { level: 2, faultIndex, text: `重点检查 ${device} 的 ${fault.interfaceName} 所在链路状态（display ip interface brief / show ip interface brief）。` },
        { level: 3, faultIndex, text: `${device} ↔ ${fault.peerName} 之间的链路被物理断线，接口 down，需要把连线恢复。` },
      ];
    case 'nat-disabled':
      return [
        { level: 1, faultIndex, text: '内网私网地址要出公网，中间必须经过一层地址转换。' },
        { level: 2, faultIndex, text: `重点检查 ${device} 的公网出口有没有开启 NAT（display current-configuration / show running-config）。` },
        { level: 3, faultIndex, text: `${device} 的出口 NAT（Easy IP，原绑定 ${fault.interfaceName}）被关掉了，私网源地址直接出公网会被丢弃。` },
      ];
  }
}

/** 按「先方向、再设备、后点破」的顺序生成阶梯提示 */
function buildHints(faults: InjectedFault[]): ExamHint[] {
  const perFault = faults.map((fault, index) => hintsOf(fault, index));
  const hints: ExamHint[] = [];
  for (const level of [1, 2, 3] as const) {
    for (const list of perFault) {
      const hint = list.find((item) => item.level === level);
      if (hint) hints.push(hint);
    }
  }
  return hints;
}

// ------------------------------------------------------------------
// 对外 API
// ------------------------------------------------------------------

/** 精确还原一处注入故障（注入的逆操作） */
export function revertFault(topology: Topology, fault: InjectedFault): Topology {
  switch (fault.kind) {
    case 'missing-gateway':
      return withDevice(topology, fault.deviceId, (device) => {
        const iface = device.interfaces.find((item) => item.name === fault.interfaceName);
        if (iface && fault.original.gateway) iface.gateway = fault.original.gateway;
      });

    case 'acl-order-reversed':
      return withDevice(topology, fault.deviceId, (device) => {
        const order = fault.original.aclRuleIds;
        if (!order || !device.acls) return;
        const sorted = [...device.acls].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
        device.acls = sorted;
      });

    case 'trunk-vlan-missing':
      return withDevice(topology, fault.deviceId, (device) => {
        const iface = device.interfaces.find((item) => item.name === fault.interfaceName);
        if (iface && fault.original.allowedVlans) {
          iface.allowedVlans = [...fault.original.allowedVlans].sort((a, b) => a - b);
        }
      });

    case 'return-route-missing':
      return withDevice(topology, fault.deviceId, (device) => {
        const route = fault.original.staticRoute;
        if (!route) return;
        const routes = device.staticRoutes ?? [];
        if (routes.some((item) => item.destination === route.destination && item.nextHop === route.nextHop)) return;
        device.staticRoutes = [...routes, { ...route }];
      });

    case 'link-down':
      return fault.linkId
        ? withLink(topology, fault.linkId, (link) => {
            link.disabled = fault.original.linkDisabled;
          })
        : topology;

    case 'nat-disabled':
      return withDevice(topology, fault.deviceId, (device) => {
        device.natOutbound = fault.original.natOutbound ? { ...fault.original.natOutbound } : undefined;
      });
  }
}

/** 还原全部注入故障（逆序还原，保证与注入顺序严格互逆） */
export function revertFaults(topology: Topology, faults: InjectedFault[]): Topology {
  return [...faults].reverse().reduce((current, fault) => revertFault(current, fault), topology);
}

/** 取下一条尚未揭晓的阶梯提示 */
export function revealNextHint(exam: InjectedExam, revealed: number): ExamHint | undefined {
  return exam.hints[revealed];
}

/**
 * 基于健康拓扑确定性注入 1~2 处隐蔽故障。
 * 每一处故障都由 simulatePing 实测验证：注入后必断、还原后必通；
 * 找不到可注入的健康通路时返回空故障（faults.length === 0），由 UI 提示换场景。
 */
export function injectRandomFaults(topology: Topology, count: 1 | 2, seed: number = DEFAULT_EXAM_SEED): InjectedExam {
  const rng = mulberry32(seed);
  const candidates = shuffle(collectCandidates(topology), rng);
  const pairs = probePairs(topology);

  let chosenPair: ProbePair | undefined;
  let breaking: Candidate[] = [];

  for (const pair of pairs) {
    if (!simulatePing(topology, pair.srcDeviceId, pair.dstIp).success) continue;
    const broken = candidates.filter(
      (candidate) => !simulatePing(candidate.apply(topology), pair.srcDeviceId, pair.dstIp).success,
    );
    if (broken.length > breaking.length) {
      chosenPair = pair;
      breaking = broken;
    }
    if (breaking.length >= count) break;
  }

  if (!chosenPair || breaking.length === 0) {
    return {
      faultedTopology: topology,
      faults: [],
      hints: [],
      srcDeviceId: pairs[0]?.srcDeviceId ?? topology.devices[0]?.id ?? '',
      dstIp: pairs[0]?.dstIp ?? '',
      seed,
    };
  }

  const picked: Candidate[] = [breaking[0]];
  if (count === 2 && breaking.length > 1) {
    const first = breaking[0];
    const second =
      breaking.find(
        (candidate) =>
          candidate !== first &&
          candidate.fault.deviceId !== first.fault.deviceId &&
          candidate.fault.kind !== first.fault.kind,
      ) ??
      breaking.find((candidate) => candidate !== first && candidate.fault.deviceId !== first.fault.deviceId) ??
      breaking.find((candidate) => candidate !== first);
    if (second) picked.push(second);
  }

  let faultedTopology = topology;
  for (const candidate of picked) faultedTopology = candidate.apply(faultedTopology);

  let faults = picked.map((candidate) => candidate.fault);

  // 兜底校验：组合注入后必须仍然不通，且全部还原后必须恢复全绿
  const stillBroken = !simulatePing(faultedTopology, chosenPair.srcDeviceId, chosenPair.dstIp).success;
  const restorable = simulatePing(
    revertFaults(faultedTopology, faults),
    chosenPair.srcDeviceId,
    chosenPair.dstIp,
  ).success;

  if (!stillBroken || !restorable) {
    const single = picked[0];
    const singleTopology = single.apply(topology);
    const singleOk =
      !simulatePing(singleTopology, chosenPair.srcDeviceId, chosenPair.dstIp).success &&
      simulatePing(revertFaults(singleTopology, [single.fault]), chosenPair.srcDeviceId, chosenPair.dstIp).success;
    if (!singleOk) {
      return {
        faultedTopology: topology,
        faults: [],
        hints: [],
        srcDeviceId: chosenPair.srcDeviceId,
        dstIp: chosenPair.dstIp,
        seed,
      };
    }
    faultedTopology = singleTopology;
    faults = [single.fault];
  }

  return {
    faultedTopology,
    faults,
    hints: buildHints(faults),
    srcDeviceId: chosenPair.srcDeviceId,
    dstIp: chosenPair.dstIp,
    seed,
  };
}

// ------------------------------------------------------------------
// 考场会话（UI 状态与单测共用）
// ------------------------------------------------------------------

export interface ExamSession {
  /** 当前进行中的考题；null = 未开考或已结束 */
  exam: InjectedExam | null;
  /** 已查看的阶梯提示条数（每条扣 HINT_PENALTY 分） */
  hintCount: number;
  /** 已揭晓的阶梯提示 */
  revealed: ExamHint[];
  /** 本场考试是否已写入成功记录（同一场考试只在首次通过时记一次成功） */
  passedRecorded: boolean;
}

/** 空闲考场：没有进行中的考题 */
export function emptyExamSession(): ExamSession {
  return { exam: null, hintCount: 0, revealed: [], passedRecorded: false };
}

/**
 * 标记本场考试已写入成功记录（幂等）：
 * - 已标记或没有进行中的考题 → 原样返回；
 * - 否则返回新的会话对象并把 passedRecorded 置 true。
 * UI 据此保证「同一场考试只在首次通过时记一次成功」，连续重复提交不重复入账。
 */
export function markExamPassRecorded(session: ExamSession): ExamSession {
  if (!session.exam || session.passedRecorded) return session;
  return { ...session, passedRecorded: true };
}

/**
 * 提交验通（考场唯一判分入口）：
 * - 始终使用本场考题保存的源设备与目标 IP 判分，不受「自由选点 Ping」当前选择影响；
 * - 没有进行中的考题（未开考 / 已被整张拓扑替换而结束）时返回 null，不出分。
 */
export function submitExam(topology: Topology, session: ExamSession): ExamGrade | null {
  const exam = session.exam;
  if (!exam || exam.faults.length === 0) return null;
  return gradeExam(topology, exam.srcDeviceId, exam.dstIp, { hintCount: session.hintCount });
}

/**
 * 结束当前考题：只清考场状态，不还原拓扑。
 * 用于「退出考场」以及「整张拓扑被替换」（切场景 / 重置 / JSON 导入 / AI 加载 / 分享链接）时收掉原考题。
 */
export function endExamSession(session: ExamSession): ExamSession {
  if (!session.exam && session.hintCount === 0 && session.revealed.length === 0 && !session.passedRecorded) {
    return session;
  }
  return emptyExamSession();
}

/** 提交验通：用 simulatePing 判定是否双向全绿，并按已用提示数扣分 */
export function gradeExam(
  topology: Topology,
  srcDeviceId: string,
  dstIp: string,
  options: { hintCount?: number } = {},
): ExamGrade {
  const hintCount = Math.max(0, Math.floor(options.hintCount ?? 0));
  const result = simulatePing(topology, srcDeviceId, dstIp);

  if (result.success && result.return.length === 0) {
    return {
      passed: false, score: 0, hintCount, result,
      summary: '验通失败，目标地址属于源设备自身，请检查地址配置。',
    };
  }

  if (!result.success) {
    return {
      passed: false,
      score: 0,
      hintCount,
      result,
      summary: `验通失败：${result.failure?.humanSummary ?? '仍有丢包'}（本题共 ${result.steps.length} 跳明细可查）。`,
    };
  }

  const score = Math.max(0, EXAM_MAX_SCORE - hintCount * HINT_PENALTY);
  return {
    passed: true,
    score,
    hintCount,
    result,
    summary:
      hintCount === 0
        ? `双向全绿，零提示独立排障过关，得分 ${score}！`
        : `双向全绿过关，得分 ${score}（查看 ${hintCount} 条提示，扣 ${hintCount * HINT_PENALTY} 分）。`,
  };
}
