/**
 * 配置 Code Review 静态协议审查引擎。
 *
 * 纯函数：只读拓扑，不改动任何转发语义；与 simulator 的逐跳诊断互补——
 * 逐跳诊断回答「这次 ping 为什么不通」，这里回答「这套配置本身有哪些坑」。
 */
import type { AclRule, Device, DeviceInterface, Link, Topology } from './types';
import { intToIp, maskToPrefix, parseCidr, prefixToMask } from './ip';
import { isPrivateIpv4 } from './simulator';

export type ConfigIssueSeverity = 'critical' | 'warning' | 'info';

export type ConfigRuleCode =
  | 'PHYSICAL_IP_ON_TRUNK_LINK'
  | 'ACL_SHADOWED_RULE'
  | 'ACL_NO_PERMIT_FALLBACK'
  | 'HOST_GATEWAY_MISSING_OR_MISMATCH'
  | 'TRUNK_VLAN_MISMATCH'
  | 'NAT_MISSING_ON_PUBLIC_EGRESS'
  | 'OSPF_ISOLATED_ROUTER'
  | 'P2P_SUBNET_OVERPROVISIONED';

export interface ConfigReviewIssue {
  /** 稳定唯一 ID：同一份配置重复审查时不会漂移 */
  id: string;
  severity: ConfigIssueSeverity;
  deviceId: string;
  deviceName: string;
  interfaceName?: string;
  ruleCode: ConfigRuleCode;
  title: string;
  /** 大白话解释 */
  detail: string;
  /** 修改建议 */
  suggestion: string;
  /** 可直接抄进设备的命令（等宽展示） */
  cliHint?: string;
}

export interface ConfigReviewReport {
  issues: ConfigReviewIssue[];
  counts: { critical: number; warning: number; info: number };
  /** 满分 100：致命 -20、警告 -10、建议 -3，最低 0 */
  score: number;
}

const SEVERITY_ORDER: Record<ConfigIssueSeverity, number> = { critical: 0, warning: 1, info: 2 };

interface LinkEnd {
  device: Device;
  port: string;
  iface?: DeviceInterface;
}

function endsOf(topology: Topology, link: Link): [LinkEnd, LinkEnd] | undefined {
  const a = topology.devices.find((device) => device.id === link.source.deviceId);
  const b = topology.devices.find((device) => device.id === link.target.deviceId);
  if (!a || !b) return undefined;
  return [
    { device: a, port: link.source.port, iface: a.interfaces.find((i) => i.name === link.source.port) },
    { device: b, port: link.target.port, iface: b.interfaces.find((i) => i.name === link.target.port) },
  ];
}

function portModeOf(iface?: DeviceInterface): 'access' | 'trunk' | 'routed' {
  return iface?.mode ?? (iface?.ip ? 'routed' : 'access');
}

function safePrefix(mask?: string): number | undefined {
  try {
    return maskToPrefix(mask);
  } catch {
    return undefined;
  }
}

/** 由前缀长度推反掩码（通配符掩码） */
function wildcardOf(prefix: number): string {
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return intToIp((~mask) >>> 0);
}

function cidrParts(cidr: string): { ip: string; wildcard: string } | undefined {
  try {
    const [ip, prefixRaw] = cidr.split('/');
    const prefix = maskToPrefix(prefixRaw);
    return { ip, wildcard: wildcardOf(prefix) };
  } catch {
    return undefined;
  }
}

/** outer 网段是否完整包含 inner 网段 */
function cidrCovers(outer: string, inner: string): boolean {
  try {
    const o = parseCidr(outer);
    const i = parseCidr(inner);
    return o.prefix <= i.prefix && o.network <= i.network && o.broadcast >= i.broadcast;
  } catch {
    return false;
  }
}

/** deny 规则的匹配范围是否完整覆盖 permit 规则（即 permit 永远不会被评估到） */
function ruleCovers(deny: AclRule, permit: AclRule): boolean {
  if (deny.protocol !== 'any' && deny.protocol !== permit.protocol) return false;
  if (!cidrCovers(deny.srcCidr, permit.srcCidr)) return false;
  if (!cidrCovers(deny.dstCidr, permit.dstCidr)) return false;
  if (deny.dstPort !== undefined && deny.dstPort !== permit.dstPort) return false;
  return true;
}

function numericRuleId(id: string, fallback: number): number {
  const parsed = Number(id.replace(/\D/g, ''));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function huaweiRuleLine(rule: AclRule, seq: number): string | undefined {
  const src = cidrParts(rule.srcCidr);
  const dst = cidrParts(rule.dstCidr);
  if (!src || !dst) return undefined;
  const protocol = rule.protocol === 'any' ? 'ip' : rule.protocol;
  const port = rule.dstPort !== undefined ? ` destination-port eq ${rule.dstPort}` : '';
  return `rule ${seq} ${rule.action} ${protocol} source ${src.ip} ${src.wildcard} destination ${dst.ip} ${dst.wildcard}${port}`;
}

function sameSubnet(a: string, b: string, mask?: string): boolean | undefined {
  try {
    const prefix = maskToPrefix(mask);
    return parseCidr(`${a}/${prefix}`).network === parseCidr(`${b}/${prefix}`).network;
  } catch {
    return undefined;
  }
}

// ------------------------------------------------------------------
// 规则 1：路由器物理口直连交换机 Trunk 却直接配了 IP 且缺少 dot1q 子接口
// ------------------------------------------------------------------
function reviewPhysicalIpOnTrunkLink(topology: Topology, issues: ConfigReviewIssue[]): void {
  for (const link of topology.links) {
    const ends = endsOf(topology, link);
    if (!ends) continue;

    for (const [local, remote] of [
      [ends[0], ends[1]],
      [ends[1], ends[0]],
    ] as Array<[LinkEnd, LinkEnd]>) {
      if (local.device.type !== 'router' || remote.device.type !== 'switch') continue;
      const iface = local.iface;
      if (!iface?.ip) continue;
      // 已经是子接口（有 VLAN 归属）说明单臂路由配对了
      if (iface.vlanId !== undefined || iface.parentInterface) continue;
      if (portModeOf(remote.iface) !== 'trunk') continue;
      if (local.device.interfaces.some((item) => item.parentInterface === local.port)) continue;

      const allowed = remote.iface?.allowedVlans?.join('、') ?? '全部';
      issues.push({
        id: `PHYSICAL_IP_ON_TRUNK_LINK:${local.device.id}:${local.port}`,
        severity: 'critical',
        deviceId: local.device.id,
        deviceName: local.device.name,
        interfaceName: local.port,
        ruleCode: 'PHYSICAL_IP_ON_TRUNK_LINK',
        title: `${local.device.name} 的物理口 ${local.port} 直连 Trunk 却直接配了 IP`,
        detail: `${local.device.name} 的物理口 ${local.port} 上直接配了 ${iface.ip}，但对端 ${remote.device.name} 的 ${remote.port} 是 Trunk 口（放行 VLAN ${allowed}）。物理三层口只能处理不带标签的帧，带 VLAN 标记的帧到了这里找不到对应的 dot1q 子接口，会被直接丢掉，只有 VLAN 1 的主机可能通。`,
        suggestion: `改成单臂路由：${local.port} 物理口不要配 IP，为每个 VLAN 建子接口 ${local.port}.<vid>，在子接口上配 dot1q termination vid <vid> 与该 VLAN 的网关 IP。`,
        cliHint: `interface ${local.port}.10\n dot1q termination vid 10\n ip address <该 VLAN 网关 IP> 255.255.255.0\n arp broadcast enable`,
      });
    }
  }
}

// ------------------------------------------------------------------
// 规则 2 / 3：ACL 规则遮蔽与隐式 deny any
// ------------------------------------------------------------------
function reviewAcls(device: Device, issues: ConfigReviewIssue[]): void {
  const groups = new Map<string, AclRule[]>();
  for (const rule of device.acls ?? []) {
    const list = groups.get(rule.aclId);
    if (list) list.push(rule);
    else groups.set(rule.aclId, [rule]);
  }

  for (const [aclId, rules] of groups) {
    // 2) 前面的 deny 遮蔽后面的 permit
    rules.forEach((permit, index) => {
      if (permit.action !== 'permit') return;
      const deny = rules.slice(0, index).find((candidate) => candidate.action === 'deny' && ruleCovers(candidate, permit));
      if (!deny) return;

      const newSeq = Math.max(1, numericRuleId(deny.id, 10) - 1);
      const rewritten = huaweiRuleLine(permit, newSeq);
      issues.push({
        id: `ACL_SHADOWED_RULE:${device.id}:${aclId}:${deny.id}->${permit.id}`,
        severity: 'critical',
        deviceId: device.id,
        deviceName: device.name,
        ruleCode: 'ACL_SHADOWED_RULE',
        title: `ACL ${aclId} 的放行规则 ${permit.id} 被前面的拒绝规则 ${deny.id} 完全遮蔽`,
        detail: `ACL 是从上往下、命中即停的：规则 ${deny.id}（deny）的匹配范围已经完整覆盖了规则 ${permit.id}（permit），所以 ${permit.id} 永远不会被执行到，等于白写。正常业务流量会在这里被误杀。`,
        suggestion: `把放行规则 ${permit.id} 挪到拒绝规则 ${deny.id} 之前；写 ACL 时遵循「先精确放行、再范围拒绝」的顺序。`,
        cliHint: rewritten
          ? `acl number ${aclId}\n undo rule ${permit.id}\n ${rewritten}`
          : `acl number ${aclId}\n undo rule ${permit.id}\n rule ${newSeq} permit ip source any destination any`,
      });
    });

    // 3) 全是 deny、缺少兜底 permit
    if (rules.length > 0 && rules.every((rule) => rule.action === 'deny')) {
      const nextSeq = rules.reduce((acc, rule) => Math.max(acc, numericRuleId(rule.id, 0)), 0) + 10;
      issues.push({
        id: `ACL_NO_PERMIT_FALLBACK:${device.id}:${aclId}`,
        severity: 'warning',
        deviceId: device.id,
        deviceName: device.name,
        ruleCode: 'ACL_NO_PERMIT_FALLBACK',
        title: `ACL ${aclId} 全是拒绝规则，缺少兜底放行`,
        detail: `ACL ${aclId} 里 ${rules.length} 条规则全是 deny，而 ACL 末尾还有一条看不见的隐式 deny any：任何没被这些规则命中的流量（包括你没想到的协议、网段、方向）都会被静默丢弃，排查起来非常痛苦。`,
        suggestion: `确认这是有意为之；若不是，请在末尾补一条明确的放行规则（或把需要放行的业务网段显式 permit 出来），让「到底拒绝什么」变得可见。`,
        cliHint: `acl number ${aclId}\n rule ${nextSeq} permit ip source any destination any`,
      });
    }
  }
}

// ------------------------------------------------------------------
// 规则 4：终端设备缺默认网关 / 网关不在同一网段
// ------------------------------------------------------------------
function reviewHostGateways(topology: Topology, issues: ConfigReviewIssue[]): void {
  const hasRouter = topology.devices.some((device) => device.type === 'router');

  for (const device of topology.devices) {
    if (device.type !== 'pc' && device.type !== 'server') continue;

    for (const iface of device.interfaces) {
      if (!iface.ip) continue;
      const prefix = safePrefix(iface.mask);
      const maskText = prefix === undefined ? '255.255.255.0' : prefixToMask(prefix);

      if (!iface.gateway) {
        // 拓扑里根本没有路由器时，终端不配网关是合理的（二层互通）
        if (!hasRouter) continue;
        let guess = '';
        try {
          guess = intToIp(parseCidr(`${iface.ip}/${prefix ?? 24}`).network + 1);
        } catch {
          guess = '';
        }
        issues.push({
          id: `HOST_GATEWAY_MISSING_OR_MISMATCH:${device.id}:${iface.name}:missing`,
          severity: 'critical',
          deviceId: device.id,
          deviceName: device.name,
          interfaceName: iface.name,
          ruleCode: 'HOST_GATEWAY_MISSING_OR_MISMATCH',
          title: `${device.name} 配了 IP 却没配默认网关`,
          detail: `${device.name} 的 ${iface.name}（${iface.ip}/${prefix ?? '?'}）没有默认网关：访问本网段没问题，一旦要跨网段，它不知道该把包交给谁，数据包在第一跳就被丢掉。`,
          suggestion: `把默认网关配成同网段的路由器接口 IP（通常是网段的 .1）。`,
          cliHint: `set ip ${iface.ip} ${maskText}${guess ? ` ${guess}` : ' <网关 IP>'}`,
        });
        continue;
      }

      const inSameSubnet = sameSubnet(iface.ip, iface.gateway, iface.mask);
      if (inSameSubnet !== false) continue;

      let expected = '';
      try {
        expected = intToIp(parseCidr(`${iface.ip}/${prefix ?? 24}`).network + 1);
      } catch {
        expected = '';
      }
      issues.push({
        id: `HOST_GATEWAY_MISSING_OR_MISMATCH:${device.id}:${iface.name}:mismatch`,
        severity: 'critical',
        deviceId: device.id,
        deviceName: device.name,
        interfaceName: iface.name,
        ruleCode: 'HOST_GATEWAY_MISSING_OR_MISMATCH',
        title: `${device.name} 的默认网关 ${iface.gateway} 不在本网段`,
        detail: `${device.name} 的 ${iface.name} 是 ${iface.ip}/${prefix ?? '?'}，但网关写成了 ${iface.gateway}，两者不在同一个网段：ARP 永远找不到这个网关，跨网段流量 100% 丢包。`,
        suggestion: `把网关改成与 ${iface.ip} 同网段的路由器接口 IP${expected ? `（大概率是 ${expected}）` : ''}。`,
        cliHint: `set ip ${iface.ip} ${maskText} ${expected || '<网关 IP>'}`,
      });
    }
  }
}

// ------------------------------------------------------------------
// 规则 5：两台交换机互联 Trunk 的 allowedVlans 不一致
// ------------------------------------------------------------------
function reviewTrunkVlanMismatch(topology: Topology, issues: ConfigReviewIssue[]): void {
  for (const link of topology.links) {
    if (link.disabled === true) continue;
    const ends = endsOf(topology, link);
    if (!ends) continue;
    const [a, b] = ends;
    if (a.device.type !== 'switch' || b.device.type !== 'switch') continue;
    if (portModeOf(a.iface) !== 'trunk' || portModeOf(b.iface) !== 'trunk') continue;

    const aList = a.iface?.allowedVlans;
    const bList = b.iface?.allowedVlans;
    // 缺省表示「全部放行」，只有两侧都显式限制时才有明确的缺失 VLAN 可报
    if (aList === undefined || bList === undefined) continue;

    const missingOnA = bList.filter((vlan) => !aList.includes(vlan)).sort((x, y) => x - y);
    const missingOnB = aList.filter((vlan) => !bList.includes(vlan)).sort((x, y) => x - y);

    for (const [local, remote, missing, localList, remoteList] of [
      [a, b, missingOnA, aList, bList],
      [b, a, missingOnB, bList, aList],
    ] as Array<[LinkEnd, LinkEnd, number[], number[], number[]]>) {
      if (missing.length === 0) continue;
      issues.push({
        id: `TRUNK_VLAN_MISMATCH:${local.device.id}:${local.port}:${remote.device.id}`,
        severity: 'warning',
        deviceId: local.device.id,
        deviceName: local.device.name,
        interfaceName: local.port,
        ruleCode: 'TRUNK_VLAN_MISMATCH',
        title: `${local.device.name} ↔ ${remote.device.name} 的 Trunk 放行列表不一致（缺 VLAN ${missing.join('、')}）`,
        detail: `两台交换机互联的 Trunk 口放行范围不一样：${local.device.name} 的 ${local.port} 只放行 [${localList.join(',')}]，而 ${remote.device.name} 的 ${remote.port} 放行 [${remoteList.join(',')}]。${local.device.name} 侧缺少 VLAN ${missing.join('、')}，带这些 VLAN 标签的帧会在 ${local.port} 被直接丢掉。`,
        suggestion: `把缺失的 VLAN ${missing.join('、')} 补进 ${local.device.name} 的 ${local.port} 允许列表（注意用 add 追加，不要整表覆盖）。`,
        cliHint: `interface ${local.port}\n port trunk allow-pass vlan add ${missing.join(' ')}`,
      });
    }
  }
}

/** 按 ACL 顺序检查源地址覆盖范围，仅保留尚未匹配的区间。 */
function natCoversSources(device: Device, cidr: string): boolean {
  const nat = device.natOutbound;
  if (!nat) return false;
  if (!nat.aclId) return !nat.aclSrcCidr || cidrCovers(nat.aclSrcCidr, cidr);
  const target = parseCidr(cidr);
  let pending = [{ start: target.network, end: target.broadcast }];
  for (const rule of device.acls ?? []) {
    if (rule.aclId !== nat.aclId) continue;
    const { network, broadcast } = parseCidr(rule.srcCidr);
    const remaining = [];
    for (const range of pending) {
      if (range.end < network || range.start > broadcast) {
        remaining.push(range);
        continue;
      }
      if (rule.action === 'deny') return false;
      if (rule.protocol !== 'any' || rule.dstCidr !== '0.0.0.0/0' || rule.dstPort !== undefined) {
        remaining.push(range);
        continue;
      }
      if (range.start < network) remaining.push({ start: range.start, end: network - 1 });
      if (range.end > broadcast) remaining.push({ start: broadcast + 1, end: range.end });
    }
    if (!remaining.length) return true;
    pending = remaining;
  }
  return false;
}

// 规则 6：出口 NAT 缺失或未覆盖指定实验网段
function reviewNatOnPublicEgress(topology: Topology, issues: ConfigReviewIssue[]): void {
  for (const device of topology.devices) {
    if (device.type !== 'router') continue;
    if (device.natRequirement) {
      const { egressInterface, aclSrcCidr } = device.natRequirement;
      const nat = device.natOutbound;
      try {
        const required = parseCidr(aclSrcCidr);
        if (nat?.egressInterface === egressInterface && natCoversSources(device, aclSrcCidr)) continue;
        const source = nat?.aclId ? `ACL ${nat.aclId}` : nat?.aclSrcCidr ?? '全部';
        issues.push({
          id: `NAT_MISSING_ON_PUBLIC_EGRESS:${device.id}:${egressInterface}`,
          severity: 'critical',
          deviceId: device.id,
          deviceName: device.name,
          interfaceName: egressInterface,
          ruleCode: 'NAT_MISSING_ON_PUBLIC_EGRESS',
          title: `${device.name} 的出口 NAT 未满足实验要求`,
          detail: `从 ${egressInterface} 发出的流量需要转换源网段 ${aclSrcCidr}。` +
            (nat ? `当前出口为 ${nat.egressInterface}，源范围为 ${source}。` : '当前未配置 NAT。'),
          suggestion: `在 ${egressInterface} 上启用 PAT，并覆盖整个实验网段。`,
          cliHint: `acl number 2000\n rule 5 permit source ${intToIp(required.network)} ${wildcardOf(required.prefix)}\ninterface ${egressInterface}\n nat outbound 2000`,
        });
      } catch {
        // 跳过导入拓扑中无法解析的网段。
      }
      continue;
    }
    const privateIface = device.interfaces.find((iface) => iface.ip && isPrivateIpv4(iface.ip));
    const publicIface = device.interfaces.find((iface) => iface.ip && !isPrivateIpv4(iface.ip));
    if (!privateIface || !publicIface) continue;
    if (device.natOutbound) continue;

    let aclLine = ' rule 5 permit source any';
    try {
      const prefix = maskToPrefix(privateIface.mask);
      const range = parseCidr(`${privateIface.ip}/${prefix}`);
      aclLine = ` rule 5 permit source ${intToIp(range.network)} ${wildcardOf(prefix)}`;
    } catch {
      // 掩码非法时退化成 any，不影响审查结论
    }

    issues.push({
      id: `NAT_MISSING_ON_PUBLIC_EGRESS:${device.id}:${publicIface.name}`,
      severity: 'critical',
      deviceId: device.id,
      deviceName: device.name,
      interfaceName: publicIface.name,
      ruleCode: 'NAT_MISSING_ON_PUBLIC_EGRESS',
      title: `${device.name} 同时接了内网和外网，却没配出口 NAT`,
      detail: `${device.name} 内口 ${privateIface.name} 是私网 ${privateIface.ip}，外口 ${publicIface.name} 是公网 ${publicIface.ip}。内网主机带着私网源地址直接出公网时，公网上没有任何设备认识私网 IP，回包永远回不来，表现为「有去无回」。`,
      suggestion: `在出口 ${publicIface.name} 上开启 Easy IP（PAT），把内网私网源地址转换成外口公网 IP ${publicIface.ip}。`,
      cliHint: `acl number 2000\n${aclLine}\ninterface ${publicIface.name}\n nat outbound 2000`,
    });
  }
}

// ------------------------------------------------------------------
// 规则 7：开启 OSPF 却没有直连 OSPF 邻居
// ------------------------------------------------------------------
function reviewOspfIsolation(topology: Topology, issues: ConfigReviewIssue[]): void {
  for (const router of topology.devices) {
    if (router.type !== 'router' || !router.ospfEnabled) continue;

    const neighborRouters: Device[] = [];
    const ospfNeighbors: Device[] = [];
    for (const link of topology.links) {
      const peerId =
        link.source.deviceId === router.id
          ? link.target.deviceId
          : link.target.deviceId === router.id
            ? link.source.deviceId
            : undefined;
      if (!peerId) continue;
      const peer = topology.devices.find((device) => device.id === peerId);
      if (!peer || peer.type !== 'router') continue;
      if (!neighborRouters.some((item) => item.id === peer.id)) neighborRouters.push(peer);
      if (peer.ospfEnabled && !ospfNeighbors.some((item) => item.id === peer.id)) ospfNeighbors.push(peer);
    }

    if (ospfNeighbors.length > 0) continue;

    const idleNames = neighborRouters.map((item) => item.name).join('、');
    issues.push({
      id: `OSPF_ISOLATED_ROUTER:${router.id}`,
      severity: 'warning',
      deviceId: router.id,
      deviceName: router.name,
      ruleCode: 'OSPF_ISOLATED_ROUTER',
      title: `${router.name} 开启了 OSPF 却没有 OSPF 邻居`,
      detail:
        neighborRouters.length === 0
          ? `${router.name} 单独开了 OSPF，但拓扑里没有任何直连的路由器：OSPF 邻接建不起来，它学不到任何 OSPF 路由，等于白开。`
          : `${router.name} 开了 OSPF，但直连的路由器 ${idleNames} 都没开：OSPF 邻接建不起来，它学不到任何 OSPF 路由，等于白开。`,
      suggestion:
        neighborRouters.length === 0
          ? `如果这台设备本来就只需要静态路由，直接关掉 OSPF 更干净。`
          : `把直连的 ${idleNames} 也开启 OSPF（同一区域 area 0），或关掉 ${router.name} 的 OSPF 改用静态路由。`,
      cliHint: `ospf 1\n area 0.0.0.0\n network <网段> <反掩码>   # 在直连对端路由器上执行`,
    });
  }
}

// ------------------------------------------------------------------
// 规则 8：路由器点对点链路用了 /24 或更宽的掩码
// ------------------------------------------------------------------
function reviewP2pSubnet(topology: Topology, issues: ConfigReviewIssue[]): void {
  for (const link of topology.links) {
    const ends = endsOf(topology, link);
    if (!ends) continue;
    const [a, b] = ends;
    if (a.device.type !== 'router' || b.device.type !== 'router') continue;
    if (!a.iface?.ip || !a.iface.mask || !b.iface?.ip || !b.iface.mask) continue;

    const prefixA = safePrefix(a.iface.mask);
    const prefixB = safePrefix(b.iface.mask);
    if (prefixA === undefined || prefixB === undefined) continue;
    const widest = Math.min(prefixA, prefixB);
    if (widest > 24) continue;

    const usable = 2 ** (32 - widest) - 2;
    const wasted = usable - 2;
    issues.push({
      id: `P2P_SUBNET_OVERPROVISIONED:${link.id}:${a.device.id}:${a.port}`,
      severity: 'info',
      deviceId: a.device.id,
      deviceName: a.device.name,
      interfaceName: a.port,
      ruleCode: 'P2P_SUBNET_OVERPROVISIONED',
      title: `点对点链路 ${a.device.name} ↔ ${b.device.name} 用了 /${widest} 大网段`,
      detail: `这条路由器直连链路两端各只需要 1 个地址，却划了 /${widest}（${usable} 个可用地址），白白浪费 ${wasted}+ 个地址；大网段还会扩大广播域、让路由汇总变难。`,
      suggestion: `把两端掩码改成 /30（255.255.255.252），只留 2 个可用地址。`,
      cliHint: `interface ${a.port}\n ip address ${a.iface.ip} 255.255.255.252`,
    });
  }
}

/**
 * 对整张拓扑做静态协议审查。
 * 不修改入参拓扑；返回的问题按「致命 → 警告 → 建议」排序，便于 UI 直接展示。
 */
export function reviewTopologyConfig(topology: Topology): ConfigReviewReport {
  const issues: ConfigReviewIssue[] = [];

  reviewPhysicalIpOnTrunkLink(topology, issues);
  for (const device of topology.devices) reviewAcls(device, issues);
  reviewHostGateways(topology, issues);
  reviewTrunkVlanMismatch(topology, issues);
  reviewNatOnPublicEgress(topology, issues);
  reviewOspfIsolation(topology, issues);
  reviewP2pSubnet(topology, issues);

  issues.sort(
    (x, y) =>
      SEVERITY_ORDER[x.severity] - SEVERITY_ORDER[y.severity] ||
      x.deviceId.localeCompare(y.deviceId) ||
      x.id.localeCompare(y.id),
  );

  const counts = { critical: 0, warning: 0, info: 0 };
  for (const issue of issues) counts[issue.severity] += 1;

  const score = Math.max(0, 100 - counts.critical * 20 - counts.warning * 10 - counts.info * 3);

  return { issues, counts, score };
}
