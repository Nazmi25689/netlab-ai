import type {
  AclRule,
  Device,
  DeviceInterface,
  PacketProtocol,
  PacketSnapshot,
  PingResult,
  RouteTableRow,
  StaticRoute,
  Topology,
  TraceStep,
  VlanAction,
} from './types';
import { interfaceCidr, intToIp, ipInCidr, ipv4Issue, isIpv4, maskToPrefix, normalizeCidr, prefixToMask } from './ip';

const MAX_HOPS = 32;
const DEFAULT_TTL = 64;

type LiveProtocol = 'icmp' | 'tcp' | 'udp';

interface Packet {
  srcIp: string;
  dstIp: string;
  protocol: LiveProtocol;
  dstPort?: number;
}

interface Neighbor {
  deviceId: string;
  localPort: string;
  peerPort: string;
  linkId: string;
}

interface PathEdge {
  fromDeviceId: string;
  fromPort: string;
  toDeviceId: string;
  toPort: string;
  linkId: string;
}

interface OspfNeighbor {
  routerId: string;
  nextHopIp: string;
  localInterface: string;
}

interface RoutingEntry {
  destination: string;
  prefix: number;
  nextHop?: string;
  interfaceName?: string;
  source: 'connected' | 'static' | 'ospf';
  metric: number;
  /** OSPF 路由的跳数开销（Dijkstra 距离），仅用于 RIB 展示 */
  ospfCost?: number;
}

interface SimContext {
  topology: Topology;
  deviceMap: Map<string, Device>;
  adjacency: Map<string, Neighbor[]>;
  routeCache: Map<string, RoutingEntry[]>;
  ospfCache?: Map<string, OspfNeighbor[]>;
}

interface DirectionResult {
  steps: TraceStep[];
  delivered: boolean;
  failure?: TraceStep;
  /** 本方向若发生了出口 NAT（snat），记录会话映射，供回程做 dnat 还原 */
  natMapping?: NatMapping;
}

/** 出口 NAT 会话映射：公网出口 IP ↔ 内网原主机 IP */
interface NatMapping {
  deviceId: string;
  publicIp: string;
  privateIp: string;
}

interface AclVerdict {
  allowed: boolean;
  rule?: AclRule;
  laterPermit?: AclRule;
  implicit: boolean;
  aclId: string;
  checked: number;
}

interface L2WalkResult {
  ok: boolean;
  steps: TraceStep[];
  drop?: TraceStep;
  arrivalPort?: string;
  /** 数据帧在链路中携带的 VLAN（交换机转发用） */
  vlan?: number;
  /** 到达终端/路由器时的实际标签：access 口出来的帧是 untagged（VLAN 1） */
  arrivalVlan?: number;
}

/** 逐跳推进的「线上的那一帧」：每走一跳就更新 MAC 对 / TTL / VLAN 标签状态 */
interface FrameState {
  srcIp: string;
  dstIp: string;
  protocol: LiveProtocol;
  dstPort?: number;
  direction: 'forward' | 'return';
  ttl: number;
  srcMac: string;
  dstMac: string;
  vlanTag?: number;
  vlanAction: VlanAction;
  /** 仅在发生 NAT 转换的那一跳置位 */
  natTranslated?: PacketSnapshot['natTranslated'];
}

const PROTOCOL_LABEL: Record<LiveProtocol, string> = {
  icmp: 'ICMP (1)',
  tcp: 'TCP (6)',
  udp: 'UDP (17)',
};

/** 基于设备 ID + 端口生成确定性虚拟 MAC（02:xx:xx:xx:xx:xx，02 开头表示本地管理单播地址） */
function virtualMac(deviceId: string, port: string): string {
  const key = `${deviceId}:${port}`;
  let primary = 0x811c9dc5;
  let secondary = 0x9e3779b9;
  for (let i = 0; i < key.length; i += 1) {
    const code = key.charCodeAt(i);
    primary = Math.imul(primary ^ code, 0x01000193) >>> 0;
    secondary = Math.imul(secondary ^ code, 0x85ebca6b) >>> 0;
  }
  const octets = [
    (primary >>> 24) & 0xff,
    (primary >>> 16) & 0xff,
    (primary >>> 8) & 0xff,
    primary & 0xff,
    (secondary >>> 24) & 0xff,
  ];
  return ['02', ...octets.map((octet) => octet.toString(16).padStart(2, '0'))].join(':');
}

/** 子接口没有独立 MAC，取其物理父口 */
function macPortOf(iface: DeviceInterface): string {
  return iface.parentInterface ?? iface.name;
}

function frameSnapshot(frame: FrameState): PacketSnapshot {
  return {
    srcMac: frame.srcMac,
    dstMac: frame.dstMac,
    etherType: frame.vlanTag !== undefined ? '0x8100 (802.1Q → IPv4)' : '0x0800 (IPv4)',
    vlanTag: frame.vlanTag,
    vlanAction: frame.vlanAction,
    srcIp: frame.srcIp,
    dstIp: frame.dstIp,
    ttl: frame.ttl,
    protocol: PROTOCOL_LABEL[frame.protocol],
    icmpType:
      frame.protocol === 'icmp'
        ? frame.direction === 'forward'
          ? 'Type 8 (Echo Request)'
          : 'Type 0 (Echo Reply)'
        : undefined,
    dstPort: frame.protocol === 'icmp' ? undefined : frame.dstPort,
    natTranslated: frame.natTranslated,
  };
}

/** RFC 1918 私网地址判定：10.0.0.0/8、172.16.0.0/12、192.168.0.0/16 */
export function isPrivateIpv4(ip: string): boolean {
  if (!isIpv4(ip)) return false;
  const [a, b] = ip.trim().split('.').map(Number);
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

/** 宽松的 CIDR 包含判断：非法 CIDR 一律返回 false，不抛异常 */
function cidrContains(ip: string, cidr: string): boolean {
  try {
    return ipInCidr(ip, cidr);
  } catch {
    return false;
  }
}

/** 由前缀长度推反掩码（通配符掩码），用于生成可直接抄的 ACL 命令 */
function wildcardOf(prefix: number): string {
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return intToIp((~mask) >>> 0);
}

/** 这一跳出方向时，线上帧带不带 802.1Q 标签 */
function emissionTag(
  device: Device,
  iface: DeviceInterface,
  vlan: number | undefined,
  arrivedTagged: boolean,
): { vlanTag?: number; vlanAction: VlanAction } {
  // 单臂路由子接口：出方向重新打上 dot1q 标签
  if (iface.vlanId !== undefined) return { vlanTag: iface.vlanId, vlanAction: 'pushed' };
  if (device.type === 'switch' && portMode(iface) === 'trunk') {
    return { vlanTag: vlan, vlanAction: arrivedTagged ? 'tagged' : 'pushed' };
  }
  return { vlanTag: undefined, vlanAction: arrivedTagged ? 'popped' : 'untagged' };
}

function sortByName(a: { name: string }, b: { name: string }): number {
  return a.name.localeCompare(b.name);
}

function findDevice(ctx: SimContext, id: string): Device | undefined {
  return ctx.deviceMap.get(id);
}

function findInterface(device: Device, name: string): DeviceInterface | undefined {
  return device.interfaces.find((iface) => iface.name === name);
}

function isLiveProtocol(protocol: PacketProtocol): protocol is LiveProtocol {
  return protocol === 'icmp' || protocol === 'tcp' || protocol === 'udp';
}

function portMode(iface: DeviceInterface): 'access' | 'trunk' | 'routed' {
  return iface.mode ?? (iface.ip ? 'routed' : 'access');
}

function allowsVlan(iface: DeviceInterface, vlan: number): boolean {
  if (iface.allowedVlans === undefined) return true;
  return iface.allowedVlans.includes(vlan);
}

function formatPacket(packet: Packet): string {
  const port = packet.dstPort !== undefined ? `:${packet.dstPort}` : '';
  return `${packet.protocol.toUpperCase()} src=${packet.srcIp} dst=${packet.dstIp}${port}`;
}

function buildAdjacency(topology: Topology, includeDisabled: boolean): Map<string, Neighbor[]> {
  const adjacency = new Map<string, Neighbor[]>();
  for (const device of topology.devices) adjacency.set(device.id, []);

  for (const link of topology.links) {
    // 模拟断线的链路不参与物理邻接：物理寻路与 OSPF 邻接计算都会自动剔除它
    if (!includeDisabled && link.disabled === true) continue;
    const a: Neighbor = {
      deviceId: link.target.deviceId,
      localPort: link.source.port,
      peerPort: link.target.port,
      linkId: link.id,
    };
    const b: Neighbor = {
      deviceId: link.source.deviceId,
      localPort: link.target.port,
      peerPort: link.source.port,
      linkId: link.id,
    };
    adjacency.get(link.source.deviceId)?.push(a);
    adjacency.get(link.target.deviceId)?.push(b);
  }

  for (const list of adjacency.values()) {
    list.sort((x, y) => `${x.linkId}:${x.localPort}`.localeCompare(`${y.linkId}:${y.localPort}`));
  }

  return adjacency;
}

function buildContext(topology: Topology): SimContext {
  const deviceMap = new Map<string, Device>();
  for (const device of topology.devices) deviceMap.set(device.id, device);

  return { topology, deviceMap, adjacency: buildAdjacency(topology, false), routeCache: new Map() };
}

/** 只允许交换机作为中间节点，路由器会终结二层广播域；起点/终点必须从指定端口收发帧 */
function findPath(
  adjacency: Map<string, Neighbor[]>,
  deviceMap: Map<string, Device>,
  fromId: string,
  toId: string,
  fromPort: string,
  toPort: string,
): PathEdge[] | null {
  if (fromId === toId) return [];
  const visited = new Set<string>([fromId]);
  const queue: Array<{ deviceId: string; path: PathEdge[] }> = [{ deviceId: fromId, path: [] }];

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const neighbor of adjacency.get(current.deviceId) ?? []) {
      // 只有选定的三层接口（子接口取父口）才能收发本次帧：错接端口 = 没有可用路径
      if (current.deviceId === fromId && neighbor.localPort !== fromPort) continue;
      if (neighbor.deviceId === toId && neighbor.peerPort !== toPort) continue;
      if (visited.has(neighbor.deviceId)) continue;
      const edge: PathEdge = {
        fromDeviceId: current.deviceId,
        fromPort: neighbor.localPort,
        toDeviceId: neighbor.deviceId,
        toPort: neighbor.peerPort,
        linkId: neighbor.linkId,
      };
      const nextPath = [...current.path, edge];
      if (neighbor.deviceId === toId) return nextPath;

      const transit = deviceMap.get(neighbor.deviceId);
      if (!transit || transit.type !== 'switch') continue;

      visited.add(neighbor.deviceId);
      queue.push({ deviceId: neighbor.deviceId, path: nextPath });
    }
  }
  return null;
}

function connectedEntries(device: Device): RoutingEntry[] {
  const entries: RoutingEntry[] = [];
  for (const iface of device.interfaces) {
    if (!iface.ip) continue;
    const prefix = maskToPrefix(iface.mask);
    entries.push({
      destination: interfaceCidr(iface.ip, iface.mask),
      prefix,
      interfaceName: iface.name,
      source: 'connected',
      metric: 0,
    });
  }
  return entries;
}

function staticEntries(device: Device): RoutingEntry[] {
  return (device.staticRoutes ?? []).map((route: StaticRoute) => {
    const destination = normalizeCidr(route.destination);
    return {
      destination,
      prefix: maskToPrefix(destination.split('/')[1]),
      nextHop: route.nextHop,
      interfaceName: route.interfaceName,
      source: 'static' as const,
      metric: route.metric ?? 10,
    };
  });
}

function getOspfNeighbors(ctx: SimContext): Map<string, OspfNeighbor[]> {
  if (ctx.ospfCache) return ctx.ospfCache;

  const result = new Map<string, OspfNeighbor[]>();
  const routers = ctx.topology.devices
    .filter((device) => device.type === 'router' && device.ospfEnabled)
    .sort((a, b) => a.id.localeCompare(b.id));

  for (const router of routers) result.set(router.id, []);

  for (const router of routers) {
    for (const other of routers) {
      if (router.id === other.id) continue;

      const pair = findSharedSubnetPair(ctx, router, other);
      if (!pair) continue;

      result.get(router.id)?.push({
        routerId: other.id,
        nextHopIp: pair.remote.ip!,
        localInterface: pair.local.name,
      });
    }
    result.get(router.id)?.sort((a, b) => a.routerId.localeCompare(b.routerId));
  }

  ctx.ospfCache = result;
  return result;
}

function findSharedSubnetPair(
  ctx: SimContext,
  local: Device,
  remote: Device,
): { local: DeviceInterface; remote: DeviceInterface } | null {
  const localIfaces = local.interfaces.filter((iface) => iface.ip).sort(sortByName);
  const remoteIfaces = remote.interfaces.filter((iface) => iface.ip).sort(sortByName);

  for (const a of localIfaces) {
    for (const b of remoteIfaces) {
      if (!a.mask || !b.mask) continue;
      if (interfaceCidr(a.ip!, a.mask) === interfaceCidr(b.ip!, b.mask)) {
        // 同一网段还不够：这两个接口之间必须真的有可用物理路径（错接端口不算邻居）
        if (!findPath(ctx.adjacency, ctx.deviceMap, local.id, remote.id, macPortOf(a), macPortOf(b))) continue;
        return { local: a, remote: b };
      }
    }
  }
  return null;
}

/** 简化 OSPF：同区域路由器用 Dijkstra 计算最短路径，只注入对端直连网段 */
function ospfEntries(ctx: SimContext, router: Device): RoutingEntry[] {
  const neighbors = getOspfNeighbors(ctx);
  const routerIds = [...neighbors.keys()].sort();
  if (!routerIds.includes(router.id)) return [];

  const dist = new Map<string, number>([[router.id, 0]]);
  const firstHop = new Map<string, OspfNeighbor>();
  const visited = new Set<string>();

  while (true) {
    let currentId: string | undefined;
    let currentDist = Number.POSITIVE_INFINITY;
    for (const id of routerIds) {
      if (visited.has(id)) continue;
      const value = dist.get(id);
      if (value !== undefined && value < currentDist) {
        currentDist = value;
        currentId = id;
      }
    }
    if (currentId === undefined) break;
    visited.add(currentId);

    for (const neighbor of neighbors.get(currentId) ?? []) {
      const candidate = currentDist + 1;
      if (candidate < (dist.get(neighbor.routerId) ?? Number.POSITIVE_INFINITY)) {
        dist.set(neighbor.routerId, candidate);
        if (currentId === router.id) {
          firstHop.set(neighbor.routerId, neighbor);
        } else {
          const inherited = firstHop.get(currentId);
          if (inherited) firstHop.set(neighbor.routerId, inherited);
        }
      }
    }
  }

  const localNetworks = new Set(connectedEntries(router).map((entry) => entry.destination));
  const entries: RoutingEntry[] = [];

  for (const [targetId, distance] of dist) {
    if (targetId === router.id) continue;
    const hop = firstHop.get(targetId);
    const target = ctx.deviceMap.get(targetId);
    if (!hop || !target) continue;

    for (const entry of connectedEntries(target)) {
      if (localNetworks.has(entry.destination)) continue;
      entries.push({
        destination: entry.destination,
        prefix: entry.prefix,
        nextHop: hop.nextHopIp,
        interfaceName: hop.localInterface,
        source: 'ospf',
        metric: 20 + distance * 10,
        ospfCost: distance,
      });
    }
  }

  return entries;
}

function getRoutingTable(ctx: SimContext, device: Device): RoutingEntry[] {
  const cached = ctx.routeCache.get(device.id);
  if (cached) return cached;
  ctx.routeCache.set(device.id, []);

  const entries: RoutingEntry[] = [...connectedEntries(device)];

  if (device.type === 'router') {
    entries.push(...staticEntries(device));
    if (device.ospfEnabled) entries.push(...ospfEntries(ctx, device));
  } else {
    // 终端设备：有网关就走默认路由
    for (const iface of device.interfaces) {
      if (!iface.ip || !iface.gateway) continue;
      entries.push({
        destination: '0.0.0.0/0',
        prefix: 0,
        nextHop: iface.gateway,
        interfaceName: iface.name,
        source: 'static',
        metric: 100,
      });
    }
    entries.push(...staticEntries(device));
  }

  ctx.routeCache.set(device.id, entries);
  return entries;
}

const ROUTE_CODE: Record<RoutingEntry['source'], RouteTableRow['code']> = {
  connected: 'C',
  static: 'S',
  ospf: 'O',
};

const ROUTE_ORDER: Record<RoutingEntry['source'], number> = { connected: 0, static: 1, ospf: 2 };

/**
 * 实时路由表（RIB）透视：返回指定设备当前生效的完整路由表。
 * 纯函数，随链路断线 / OSPF 开关 / 静态路由修改实时重算。
 */
export function inspectRoutingTable(topology: Topology, deviceId: string): RouteTableRow[] {
  const ctx = buildContext(topology);
  const device = ctx.deviceMap.get(deviceId);
  if (!device) return [];

  const entries = getRoutingTable(ctx, device);
  // 同前缀按转发查表使用的内部开销排序，等价时保留第一条。
  const preferred = new Map<string, RoutingEntry>();
  for (const entry of entries) {
    const best = preferred.get(entry.destination);
    if (!best || entry.metric < best.metric) preferred.set(entry.destination, entry);
  }
  return entries
    .map((entry) => ({
      standby: preferred.get(entry.destination) !== entry,
      protocol: entry.source,
      code: ROUTE_CODE[entry.source],
      destination: entry.destination,
      nextHop: entry.nextHop,
      outInterface: entry.interfaceName,
      // OSPF 展示跳数开销，其余取路由自身 metric
      metric: entry.source === 'ospf' ? (entry.ospfCost ?? entry.metric) : entry.metric,
    }))
    .sort(
      (a, b) =>
        ROUTE_ORDER[a.protocol] - ROUTE_ORDER[b.protocol] ||
        Number(b.destination.split('/')[1]) - Number(a.destination.split('/')[1]) ||
        a.destination.localeCompare(b.destination),
    );
}

function lookupRoute(table: RoutingEntry[], dstIp: string): RoutingEntry | undefined {
  const candidates = table.filter((entry) => ipInCidr(dstIp, entry.destination));
  if (candidates.length === 0) return undefined;
  candidates.sort((a, b) => {
    if (b.prefix !== a.prefix) return b.prefix - a.prefix;
    if (a.metric !== b.metric) return a.metric - b.metric;
    return a.destination.localeCompare(b.destination);
  });
  return candidates[0];
}

function pickSourceIp(ctx: SimContext, device: Device, dstIp: string): DeviceInterface | undefined {
  const withIp = device.interfaces.filter((iface) => iface.ip).sort(sortByName);
  if (withIp.length === 0) return undefined;

  const direct = withIp.find((iface) => iface.mask && ipInCidr(dstIp, interfaceCidr(iface.ip!, iface.mask)));
  if (direct) return direct;

  if (device.type === 'router') {
    const route = lookupRoute(getRoutingTable(ctx, device), dstIp);
    if (route?.interfaceName) {
      const egress = findInterface(device, route.interfaceName);
      if (egress?.ip) return egress;
    }
    if (route?.nextHop) {
      const via = withIp.find(
        (iface) => iface.mask && ipInCidr(route.nextHop!, interfaceCidr(iface.ip!, iface.mask)),
      );
      if (via) return via;
    }
  }

  return withIp.find((iface) => iface.gateway) ?? withIp[0];
}

function findOwnerOfIp(ctx: SimContext, ip: string): { device: Device; iface: DeviceInterface } | undefined {
  const devices = [...ctx.topology.devices].sort((a, b) => a.id.localeCompare(b.id));
  for (const device of devices) {
    for (const iface of [...device.interfaces].sort(sortByName)) {
      if (iface.ip === ip) return { device, iface };
    }
  }
  return undefined;
}

function findEgressBySubnet(device: Device, ip: string): DeviceInterface | undefined {
  const candidates = [...device.interfaces]
    .filter((iface) => iface.ip && iface.mask && ipInCidr(ip, interfaceCidr(iface.ip, iface.mask)))
    .sort(sortByName);
  return candidates[0];
}

function resolveRouterIngress(
  device: Device,
  portName: string,
  vlan: number | undefined,
): { iface?: DeviceInterface; error?: 'missing-subinterface' | 'vlan-mismatch' } {
  const exact = findInterface(device, portName);

  if (exact) {
    if (exact.ip) {
      if (exact.vlanId !== undefined && vlan !== undefined && exact.vlanId !== vlan) {
        return { error: 'vlan-mismatch' };
      }
      // 物理三层口只能处理 untagged 帧；带 VLAN 标记的帧必须由 dot1q 子接口处理
      if (exact.vlanId === undefined && vlan !== undefined && vlan !== 1) {
        return { error: 'missing-subinterface' };
      }
      return { iface: exact };
    }
    return resolveSubinterface(device, portName, vlan);
  }

  return resolveSubinterface(device, portName, vlan);
}

function resolveSubinterface(
  device: Device,
  portName: string,
  vlan: number | undefined,
): { iface?: DeviceInterface; error?: 'missing-subinterface' | 'vlan-mismatch' } {
  const subs = device.interfaces
    .filter((iface) => iface.parentInterface === portName && iface.ip)
    .sort(sortByName);
  if (subs.length === 0) return { error: 'missing-subinterface' };

  if (vlan !== undefined) {
    const matched = subs.find((iface) => iface.vlanId === vlan);
    if (matched) return { iface: matched };
    return { error: 'missing-subinterface' };
  }

  return { iface: subs.find((iface) => iface.vlanId === 1) ?? subs[0] };
}

function ruleMatches(rule: AclRule, packet: Packet): boolean {
  if (rule.protocol !== 'any' && rule.protocol !== packet.protocol) return false;
  if (!ipInCidr(packet.srcIp, rule.srcCidr)) return false;
  if (!ipInCidr(packet.dstIp, rule.dstCidr)) return false;
  if (rule.dstPort !== undefined) {
    if (packet.protocol !== 'tcp' && packet.protocol !== 'udp') return false;
    if (packet.dstPort !== rule.dstPort) return false;
  }
  return true;
}

function evaluateAcl(device: Device, iface: DeviceInterface, inbound: boolean, packet: Packet): AclVerdict | null {
  const aclId = inbound ? iface.inboundAclId : iface.outboundAclId;
  if (!aclId) return null;

  const rules = (device.acls ?? []).filter((rule) => rule.aclId === aclId);
  if (rules.length === 0) return null;

  for (let i = 0; i < rules.length; i += 1) {
    const rule = rules[i];
    if (!ruleMatches(rule, packet)) continue;
    if (rule.action === 'permit') {
      return { allowed: true, rule, implicit: false, aclId, checked: i + 1 };
    }
    const laterPermit = rules.slice(i + 1).find((candidate) => {
      if (candidate.action !== 'permit') return false;
      return ruleMatches(candidate, packet);
    });
    return { allowed: false, rule, laterPermit, implicit: false, aclId, checked: i + 1 };
  }

  return { allowed: false, implicit: true, aclId, checked: rules.length };
}

function inferReturnGateway(
  ctx: SimContext,
  device: Device,
  ingressPort: string | undefined,
  ingressIface: DeviceInterface | undefined,
): string | undefined {
  if (!ingressPort) return undefined;
  const link = ctx.topology.links.find(
    (candidate) =>
      candidate.disabled !== true &&
      ((candidate.source.deviceId === device.id && candidate.source.port === ingressPort) ||
        (candidate.target.deviceId === device.id && candidate.target.port === ingressPort)),
  );
  if (!link) return undefined;

  const peerId = link.source.deviceId === device.id ? link.target.deviceId : link.source.deviceId;
  const peerPort = link.source.deviceId === device.id ? link.target.port : link.source.port;
  const peer = findDevice(ctx, peerId);
  if (!peer) return undefined;
  const peerIface = findInterface(peer, peerPort);
  if (peerIface?.ip) return peerIface.ip;

  const fallback = peer.interfaces.filter((iface) => iface.ip).sort(sortByName)[0];
  if (fallback?.ip && ingressIface?.mask) {
    if (interfaceCidr(fallback.ip, ingressIface.mask) === interfaceCidr(ingressIface.ip!, ingressIface.mask)) {
      return fallback.ip;
    }
  }
  return fallback?.ip;
}

function inferTransitNextHop(ctx: SimContext, device: Device, ingressPort: string | undefined): string | undefined {
  const candidates: string[] = [];
  for (const neighbor of ctx.adjacency.get(device.id) ?? []) {
    if (neighbor.localPort === ingressPort) continue;
    const peer = findDevice(ctx, neighbor.deviceId);
    if (!peer || peer.type !== 'router') continue;
    const peerIface = findInterface(peer, neighbor.peerPort);
    if (peerIface?.ip) candidates.push(peerIface.ip);
  }
  candidates.sort();
  return candidates[0];
}

function makeStep(input: Omit<TraceStep, 'hopIndex'>): TraceStep {
  return { hopIndex: 0, ...input };
}

function vlanDropStep(
  device: Device,
  portName: string,
  vlan: number,
  direction: 'forward' | 'return',
  kind: 'trunk' | 'access',
  extra: { ingressPort?: string; peerName?: string },
): TraceStep {
  const iface = findInterface(device, portName);
  const allowed = iface?.allowedVlans;
  if (kind === 'trunk') {
    const nextAllowed = [...(allowed ?? []), vlan].sort((a, b) => a - b);
    return makeStep({
      direction,
      deviceId: device.id,
      deviceName: device.name,
      inPort: extra.ingressPort,
      outPort: portName,
      vlan,
      layer: 'L2',
      status: 'drop',
      humanSummary: `${device.name} 的干道口 ${portName} 没有放行 VLAN ${vlan}，带 VLAN ${vlan} 标记的数据帧到这里被直接丢掉，所以两端 VLAN ${vlan} 的设备互相 ping 不通。`,
      techDetail: `802.1Q 帧 vid=${vlan}；egress 端口 ${portName} mode=trunk allowedVlans=[${(allowed ?? []).join(',')}]；VLAN 过滤丢弃（frame not in allowed list）。${extra.peerName ? `对端设备 ${extra.peerName}。` : ''}`,
      fixSuggestion: {
        kind: 'add-trunk-vlan',
        deviceId: device.id,
        interfaceName: portName,
        title: `把 VLAN ${vlan} 加入 ${portName} 的 Trunk 允许列表`,
        description: `华为：interface ${portName} / port trunk allow-pass vlan ${vlan}\n思科：interface ${portName} / switchport trunk allowed vlan add ${vlan}`,
        patch: { vlan, allowedVlans: nextAllowed },
      },
    });
  }

  const pvid = iface?.pvid ?? 1;
  return makeStep({
    direction,
    deviceId: device.id,
    deviceName: device.name,
    inPort: extra.ingressPort,
    outPort: portName,
    vlan,
    layer: 'L2',
    status: 'drop',
    humanSummary: `${device.name} 的 ${portName} 被划到了 VLAN ${pvid}，但经过的数据帧属于 VLAN ${vlan}，VLAN 对不上，数据帧被丢弃。`,
    techDetail: `802.1Q 帧 vid=${vlan}；端口 ${portName} mode=access pvid=${pvid}；access 口只收发 PVID 对应的 untagged 帧，vid 不匹配直接丢弃。`,
    fixSuggestion: {
      kind: 'change-access-pvid',
      deviceId: device.id,
      interfaceName: portName,
      title: `把 ${portName} 的 PVID 改为 VLAN ${vlan}`,
      description: `华为：interface ${portName} / port default vlan ${vlan}\n思科：interface ${portName} / switchport access vlan ${vlan}`,
      patch: { pvid: vlan },
    },
  });
}

function walkLayer2(
  ctx: SimContext,
  fromDevice: Device,
  fromPort: string,
  toDeviceId: string,
  toPort: string,
  vlanHint: number | undefined,
  direction: 'forward' | 'return',
  frame: FrameState,
  presetPath: PathEdge[] | null,
): L2WalkResult {
  const path = presetPath;
  if (!path) {
    const target = findDevice(ctx, toDeviceId);
    const cutByUser =
      findPath(buildAdjacency(ctx.topology, true), ctx.deviceMap, fromDevice.id, toDeviceId, fromPort, toPort) !== null;
    const targetName = target?.name ?? toDeviceId;
    const drop = makeStep({
      direction,
      deviceId: fromDevice.id,
      deviceName: fromDevice.name,
      outPort: fromPort,
      layer: 'L1',
      status: 'drop',
      humanSummary: cutByUser
        ? `${fromDevice.name} 到 ${targetName} 的链路被模拟断线，而且没有可用的备用路径，目标不可达，数据包在这里被丢掉。`
        : `${fromDevice.name} 的 ${fromPort} 到 ${targetName} 的 ${toPort} 之间没有可用的物理链路，数据帧根本发不出去。`,
      techDetail: cutByUser
        ? `接口 ${fromPort} 的链路状态为 down（模拟断线）：二层拓扑搜索找不到通往 ${targetName} 的路径，OSPF 也无备用路由可绕行。`
        : `接口 ${fromPort} 的链路状态为 down 或未接线：二层拓扑搜索找不到从 ${fromDevice.id} 的 ${fromPort} 到 ${targetName} 的 ${toPort} 的路径（可能的中间设备必须为交换机）。`,
      fixSuggestion: {
        kind: 'check-cabling',
        deviceId: fromDevice.id,
        interfaceName: fromPort,
        title: cutByUser ? '恢复被断开的链路后重测' : '检查物理连线与端口状态',
        description: cutByUser
          ? `在画布上点击对应连线上的「已断线 · 恢复」把链路恢复，或为 ${fromDevice.name} 到 ${targetName} 补一条备用路径。`
          : `确认 ${fromDevice.name} 的 ${fromPort} 与 ${targetName} 的 ${toPort} 之间的网线已连接，且两端端口没有被 shutdown。`,
      },
    });
    drop.packetSnapshot = frameSnapshot(frame);
    return { ok: false, steps: [drop], drop };
  }

  if (path.length === 0) {
    return { ok: true, steps: [], arrivalPort: fromPort, vlan: vlanHint ?? 1, arrivalVlan: 1 };
  }

  let vlan = vlanHint;
  if (vlan === undefined) {
    const firstPeer = findDevice(ctx, path[0].toDeviceId);
    if (firstPeer?.type === 'switch') {
      const peerPort = findInterface(firstPeer, path[0].toPort);
      if (peerPort) vlan = peerPort.pvid ?? 1;
    }
    vlan = vlan ?? 1;
  }

  const steps: TraceStep[] = [];

  for (let i = 0; i < path.length; i += 1) {
    const edge = path[i];
    const fromDev = findDevice(ctx, edge.fromDeviceId);
    const toDev = findDevice(ctx, edge.toDeviceId);
    if (!fromDev || !toDev) continue;

    const fromIface = findInterface(fromDev, edge.fromPort);
    if (fromDev.type === 'switch' && fromIface) {
      const mode = portMode(fromIface);
      if (mode === 'access' && (fromIface.pvid ?? 1) !== vlan) {
        const drop = vlanDropStep(fromDev, edge.fromPort, vlan, direction, 'access', {
          peerName: toDev.name,
        });
        drop.packetSnapshot = frameSnapshot(frame);
        steps.push(drop);
        return { ok: false, steps, drop };
      }
      if (mode === 'trunk' && !allowsVlan(fromIface, vlan)) {
        const drop = vlanDropStep(fromDev, edge.fromPort, vlan, direction, 'trunk', {
          peerName: toDev.name,
        });
        drop.packetSnapshot = frameSnapshot(frame);
        steps.push(drop);
        return { ok: false, steps, drop };
      }
    }

    const toIface = findInterface(toDev, edge.toPort);
    if (toDev.type === 'switch' && toIface) {
      const mode = portMode(toIface);
      if (mode === 'access' && (toIface.pvid ?? 1) !== vlan) {
        const drop = vlanDropStep(toDev, edge.toPort, vlan, direction, 'access', {
          ingressPort: edge.toPort,
          peerName: fromDev.name,
        });
        drop.packetSnapshot = frameSnapshot(frame);
        steps.push(drop);
        return { ok: false, steps, drop };
      }
      if (mode === 'trunk' && !allowsVlan(toIface, vlan)) {
        const drop = vlanDropStep(toDev, edge.toPort, vlan, direction, 'trunk', {
          ingressPort: edge.toPort,
          peerName: fromDev.name,
        });
        drop.packetSnapshot = frameSnapshot(frame);
        steps.push(drop);
        return { ok: false, steps, drop };
      }

      // 二层交换机不改 MAC、不改 TTL，只按出端口决定这一跳的帧带不带 802.1Q 标签
      const nextEdge = path[i + 1];
      const egressIface = nextEdge ? findInterface(toDev, nextEdge.fromPort) : undefined;
      if (egressIface) {
        const tag = emissionTag(toDev, egressIface, vlan, frame.vlanTag !== undefined);
        frame.vlanTag = tag.vlanTag;
        frame.vlanAction = tag.vlanAction;
      }

      const step = makeStep({
        direction,
        deviceId: toDev.id,
        deviceName: toDev.name,
        inPort: edge.toPort,
        outPort: nextEdge?.fromPort,
        vlan,
        layer: 'L2',
        status: 'pass',
        humanSummary: `${toDev.name} 在 VLAN ${vlan} 内把数据帧从 ${edge.toPort} 转发到 ${nextEdge?.fromPort ?? '目标设备'}。`,
        techDetail: `VLAN ${vlan} 二层转发表命中：ingress ${edge.toPort} → egress ${nextEdge?.fromPort ?? 'local'}；帧 untagged/tagged 转换正常。`,
      });
      step.packetSnapshot = frameSnapshot(frame);
      steps.push(step);
    }
  }

  const last = path[path.length - 1];
  let arrivalVlan = 1;
  const lastHopDevice = findDevice(ctx, last.fromDeviceId);
  const lastHopPort = lastHopDevice ? findInterface(lastHopDevice, last.fromPort) : undefined;
  if (lastHopDevice?.type === 'switch' && lastHopPort && portMode(lastHopPort) === 'trunk') {
    arrivalVlan = vlan === (lastHopPort.pvid ?? 1) ? 1 : vlan;
  }
  return { ok: true, steps, arrivalPort: last.toPort, vlan, arrivalVlan };
}

interface TraceOptions {
  startDeviceId: string;
  srcIp: string;
  srcMask?: string;
  dstIp: string;
  protocol: LiveProtocol;
  dstPort?: number;
  direction: 'forward' | 'return';
  /** 回程专用：去程建立的 NAT 会话映射，回到出口路由器时做 dnat 还原 */
  natMapping?: NatMapping;
}

function traceDirection(ctx: SimContext, options: TraceOptions): DirectionResult {
  const steps: TraceStep[] = [];
  /** 目的地址可被 NAT 改写（回程 dnat），因此用可变副本参与后续查表 */
  let dstIp = options.dstIp;
  const packet: Packet = {
    srcIp: options.srcIp,
    dstIp,
    protocol: options.protocol,
    dstPort: options.dstPort,
  };

  // 逐跳推进的线上帧：出方向确定后会用真实出/入端口重算 MAC，TTL 随三层转发递减
  const startIface = [...(ctx.deviceMap.get(options.startDeviceId)?.interfaces ?? [])].sort(sortByName)[0];
  const frame: FrameState = {
    srcIp: options.srcIp,
    dstIp,
    protocol: options.protocol,
    dstPort: options.dstPort,
    direction: options.direction,
    ttl: DEFAULT_TTL,
    srcMac: virtualMac(options.startDeviceId, startIface?.name ?? 'G0/0/1'),
    dstMac: virtualMac('unresolved', dstIp),
    vlanAction: 'untagged',
  };

  /** 本方向去程若发生 snat，记录会话映射供回程 dnat 使用 */
  let natMapping: NatMapping | undefined;
  /** 本跳待记录的 NAT 转换（只属于发生转换的那一跳） */
  let pendingNat: PacketSnapshot['natTranslated'] | undefined;

  /** 压入一跳，并冻结此刻线上帧的报文头快照 */
  const push = (step: TraceStep) => {
    step.packetSnapshot = frameSnapshot(frame);
    steps.push(step);
  };

  const finish = (delivered: boolean, failure?: TraceStep): DirectionResult => {
    steps.forEach((step, index) => {
      step.hopIndex = index + 1;
    });
    return { steps, delivered, failure, natMapping };
  };

  const startDevice = findDevice(ctx, options.startDeviceId);
  if (!startDevice) {
    const drop = makeStep({
      direction: options.direction,
      deviceId: options.startDeviceId,
      deviceName: options.startDeviceId,
      layer: 'L1',
      status: 'drop',
      humanSummary: '发起仿真的源设备不存在，请检查拓扑数据。',
      techDetail: `deviceId=${options.startDeviceId} 未在 topology.devices 中找到。`,
    });
    push(drop);
    return finish(false, drop);
  }

  let currentId = startDevice.id;
  let inPort: string | undefined;
  let inVlan: number | undefined;
  let ttl = DEFAULT_TTL;
  let arrivalTargetIp: string | undefined;
  let arrivalMask: string | undefined;

  for (let hop = 0; hop < MAX_HOPS; hop += 1) {
    const device = findDevice(ctx, currentId);
    if (!device) return finish(false);

    const isOrigin = hop === 0;
    let ingressIface: DeviceInterface | undefined;

    if (!isOrigin) {
      if (device.type !== 'router') {
        const drop = makeStep({
          direction: options.direction,
          deviceId: device.id,
          deviceName: device.name,
          inPort,
          layer: 'L3',
          status: 'drop',
          humanSummary: `${device.name} 不是路由器，无法继续三层转发这个数据包。`,
          techDetail: `目的 IP ${dstIp} 仍需三层转发，但当前设备 type=${device.type}，缺少路由能力。`,
        });
        push(drop);
        return finish(false, drop);
      }

      const resolution = resolveRouterIngress(device, inPort ?? '', inVlan);
      if (!resolution.iface) {
        const isMissing = resolution.error === 'missing-subinterface';
        const suggestedName = `${inPort ?? 'G0/0/0'}.${inVlan ?? 1}`;
        const gatewayIp = arrivalTargetIp ?? dstIp;
        const gatewayMask = arrivalMask ?? '255.255.255.0';
        const drop = makeStep({
          direction: options.direction,
          deviceId: device.id,
          deviceName: device.name,
          inPort,
          vlan: inVlan,
          layer: 'L2',
          status: 'drop',
          humanSummary: isMissing
            ? `${device.name} 的 ${inPort} 口收到了带 VLAN ${inVlan} 标记的数据帧，但它没有对应的子接口，不知道这个 VLAN 归哪个 IP 管，包被丢掉了。`
            : `${device.name} 的 ${inPort} 口收到的 VLAN ${inVlan} 与子接口配置的 VLAN 不一致，帧被丢弃。`,
          techDetail: `ingress ${inPort} 802.1Q vid=${inVlan}；router 接口未匹配到可用的三层子接口（期望 ${suggestedName}，dot1q termination vid ${inVlan}）。`,
          fixSuggestion: {
            kind: 'add-subinterface',
            deviceId: device.id,
            interfaceName: suggestedName,
            title: `在 ${device.name} 上补一条 VLAN ${inVlan} 的单臂路由子接口`,
            description: `华为：interface ${suggestedName} / dot1q termination vid ${inVlan} / ip address ${gatewayIp} ${gatewayMask} / arp broadcast enable\n思科：interface ${suggestedName} / encapsulation dot1Q ${inVlan} / ip address ${gatewayIp} ${gatewayMask}`,
            patch: {
              parentInterface: inPort,
              vlanId: inVlan,
              name: suggestedName,
              ip: gatewayIp,
              mask: gatewayMask,
            },
          },
        });
        push(drop);
        return finish(false, drop);
      }
      ingressIface = resolution.iface;

      const verdict = evaluateAcl(device, ingressIface, true, packet);
      if (verdict && !verdict.allowed) {
        const drop = aclDropStep(device, ingressIface, 'inbound', verdict, packet, options.direction);
        push(drop);
        return finish(false, drop);
      }

      ttl -= 1;
      frame.ttl = ttl;
      if (ttl <= 0) {
        const drop = makeStep({
          direction: options.direction,
          deviceId: device.id,
          deviceName: device.name,
          inPort,
          layer: 'L3',
          status: 'drop',
          humanSummary: `数据包在 ${device.name} 这里 TTL 归零，被丢弃了。通常是路由环路或者网络半径过大。`,
          techDetail: `IPv4 TTL 递减至 0；路径已跨 ${hop} 台路由器，超过 TTL=${DEFAULT_TTL} 的转发上限。`,
          fixSuggestion: {
            kind: 'check-ip-config',
            deviceId: device.id,
            title: '检查是否存在路由环路',
            description: '逐个设备执行 traceroute，确认数据包没有在两台路由器之间来回打转。',
          },
        });
        push(drop);
        return finish(false, drop);
      }
    }

    // 回程 dnat：命中出口路由器上的 NAT 会话表，把公网目的地址还原成内网原主机地址
    if (
      !isOrigin &&
      options.natMapping &&
      device.id === options.natMapping.deviceId &&
      dstIp === options.natMapping.publicIp
    ) {
      const fromIp = dstIp;
      dstIp = options.natMapping.privateIp;
      packet.dstIp = dstIp;
      frame.dstIp = dstIp;
      pendingNat = { fromIp, toIp: dstIp, direction: 'dnat' };
    }

    const table = getRoutingTable(ctx, device);
    const route = lookupRoute(table, dstIp);

    if (!route) {
      const dstOwner = findOwnerOfIp(ctx, dstIp);
      const missingNetwork = interfaceCidr(
        dstIp,
        dstOwner?.iface.mask ?? options.srcMask ?? '255.255.255.0',
      );
      const gateway =
        device.type === 'router'
          ? inferTransitNextHop(ctx, device, inPort)
          : inferReturnGateway(ctx, device, inPort, ingressIface);
      const isHost = device.type !== 'router';
      const drop = makeStep({
        direction: options.direction,
        deviceId: device.id,
        deviceName: device.name,
        inPort,
        vlan: inVlan,
        layer: 'L3',
        status: 'drop',
        humanSummary: isHost
          ? `${device.name} 不知道该把${options.direction === 'forward' ? '发往' : '回给'} ${dstIp} 的包交给谁：它没有配置默认网关，路由表里也没有这个网段。`
          : `${device.name} 的路由表里找不到去往 ${dstIp} 的路由，也没有默认路由兜底，只能把包丢掉。`,
        techDetail: `目的地址 ${dstIp} 在 ${device.name} 的路由表中无匹配项（connected/static/ospf 全部未命中），且无 0.0.0.0/0 默认路由。`,
        fixSuggestion: isHost
          ? {
              kind: 'add-gateway',
              deviceId: device.id,
              title: `给 ${device.name} 配置默认网关`,
              description: gateway
                ? `把 ${device.name} 的默认网关设置为 ${gateway}`
                : `把 ${device.name} 的默认网关设置为所属网段的路由器接口 IP`,
              patch: { gateway },
            }
          : {
              kind: 'add-static-route',
              deviceId: device.id,
              title: `在 ${device.name} 上补一条回程路由`,
              description: gateway
                ? `华为：ip route-static ${missingNetwork} ${prefixToMask(Number(missingNetwork.split('/')[1]))} ${gateway}\n思科：ip route ${missingNetwork.split('/')[0]} ${prefixToMask(Number(missingNetwork.split('/')[1]))} ${gateway}`
                : `华为：ip route-static ${missingNetwork} <上一跳路由器接口IP>`,
              patch: { destination: missingNetwork, nextHop: gateway },
            },
      });
      push(drop);
      return finish(false, drop);
    }

    const isDirect = route.source === 'connected';
    const nextTargetIp = isDirect ? dstIp : route.nextHop;

    if (!nextTargetIp) {
      const drop = makeStep({
        direction: options.direction,
        deviceId: device.id,
        deviceName: device.name,
        inPort,
        layer: 'L3',
        status: 'drop',
        humanSummary: `${device.name} 命中的路由缺少下一跳地址，数据包无法继续转发。`,
        techDetail: `路由 ${route.destination} source=${route.source} 无 nextHop 字段。`,
      });
      push(drop);
      return finish(false, drop);
    }

    let egressIface = route.interfaceName ? findInterface(device, route.interfaceName) : undefined;
    if (!egressIface) egressIface = findEgressBySubnet(device, nextTargetIp);

    if (!egressIface) {
      const drop = makeStep({
        direction: options.direction,
        deviceId: device.id,
        deviceName: device.name,
        inPort,
        layer: 'L3',
        status: 'drop',
        humanSummary: `${device.name} 查到了路由，但下一跳 ${nextTargetIp} 不在任何直连接口对应的网段里，找不到出口。`,
        techDetail: `路由 ${route.destination} via ${nextTargetIp}；设备直连网段：${connectedEntries(device)
          .map((entry) => entry.destination)
          .join(', ') || '无'}。`,
        fixSuggestion: {
          kind: 'check-ip-config',
          deviceId: device.id,
          title: '检查下一跳地址与接口 IP',
          description: `确认 ${nextTargetIp} 与 ${device.name} 的某个三层接口处于同一网段。`,
        },
      });
      push(drop);
      return finish(false, drop);
    }

    // 有明确实验要求时，以源网段和实际出接口判定边界。其余拓扑沿用 RFC1918 推断。
    const egressIp = egressIface.ip;
    const requirement = device.natRequirement;
    const needsNat = requirement
      ? requirement.egressInterface === egressIface.name &&
        cidrContains(packet.srcIp, requirement.aclSrcCidr)
      : isPrivateIpv4(packet.srcIp) && !isPrivateIpv4(dstIp) && egressIp && !isPrivateIpv4(egressIp);
    if (device.type === 'router' && egressIp && needsNat) {
      const nat = device.natOutbound;
      const matchesEgress =
        nat !== undefined &&
        (nat.egressInterface === egressIface.name || nat.egressInterface === macPortOf(egressIface));
      const matchesAcl = nat?.aclId
        ? device.acls?.find((rule) => rule.aclId === nat.aclId && ruleMatches(rule, packet))?.action === 'permit'
        : nat?.aclSrcCidr === undefined || cidrContains(packet.srcIp, nat.aclSrcCidr);

      if (!nat || !matchesEgress || !matchesAcl) {
        const aclSrcCidr = requirement?.aclSrcCidr ?? interfaceCidr(packet.srcIp, options.srcMask);
        const [srcNet, srcPrefix] = aclSrcCidr.split('/');
        const srcWildcard = wildcardOf(Number(srcPrefix));
        const reason = !nat ? '缺少出口 NAT' : !matchesEgress
          ? `NAT 绑在了 ${nat.egressInterface}`
          : nat.aclId ? `NAT 引用的 ACL ${nat.aclId} 未放行该报文`
          : `NAT 的地址范围 ${nat.aclSrcCidr} 未覆盖源地址`;
        const drop = makeStep({
          direction: options.direction,
          deviceId: device.id,
          deviceName: device.name,
          inPort,
          outPort: egressIface.name,
          layer: 'L3',
          status: 'drop',
          humanSummary: requirement
            ? `${device.name} ${reason}。${packet.srcIp} 需要在 ${egressIface.name} 转换为 ${egressIp}，否则外网没有返回校园网的路由。`
            : `${device.name} ${reason}。私网源地址 ${packet.srcIp} 无法直接接收来自公网 ${dstIp} 的应答。`,
          techDetail: `出口 NAT 检查失败。${reason}。源网段 ${aclSrcCidr}，目的 ${dstIp}，预期出口 ${egressIface.name}（${egressIp}）。`,
          fixSuggestion: {
            kind: 'enable-nat',
            deviceId: device.id,
            interfaceName: egressIface.name,
            title: `在 ${device.name} 的出口 ${egressIface.name} 开启 NAT（Easy IP）`,
            description: `华为：acl number 2000 / rule 5 permit source ${srcNet} ${srcWildcard} / interface ${egressIface.name} / nat outbound 2000\n思科：access-list 1 permit ${srcNet} ${srcWildcard} / 内网口 ip nat inside / interface ${egressIface.name} / ip nat outside / ip nat inside source list 1 interface ${egressIface.name} overload`,
            patch: { egressInterface: egressIface.name, aclSrcCidr },
          },
        });
        push(drop);
        return finish(false, drop);
      }

      const fromIp = packet.srcIp;
      packet.srcIp = egressIp;
      frame.srcIp = egressIp;
      pendingNat = { fromIp, toIp: egressIp, direction: 'snat' };
      natMapping = { deviceId: device.id, publicIp: egressIp, privateIp: fromIp };
    }

    const outboundVerdict = evaluateAcl(device, egressIface, false, packet);
    if (outboundVerdict && !outboundVerdict.allowed) {
      const drop = aclDropStep(device, egressIface, 'outbound', outboundVerdict, packet, options.direction);
      push(drop);
      return finish(false, drop);
    }

    const owner = findOwnerOfIp(ctx, nextTargetIp);
    if (!owner) {
      const drop = makeStep({
        direction: options.direction,
        deviceId: device.id,
        deviceName: device.name,
        outPort: egressIface.name,
        vlan: egressIface.vlanId,
        layer: 'L3',
        status: 'drop',
        humanSummary: isDirect
          ? `整个网络里没有任何设备配置了 ${nextTargetIp} 这个 IP，${device.name} 发出 ARP 请求也没人应答，Ping 自然不通。`
          : `${device.name} 要发给下一跳 ${nextTargetIp}，但这个地址在直连网段里没有任何设备应答 ARP 请求。`,
        techDetail: `ARP request for ${nextTargetIp} on ${egressIface.name}: 无 ARP reply；路由 ${route.destination} via ${route.nextHop ?? 'direct'}。`,
        fixSuggestion: {
          kind: 'check-ip-config',
          deviceId: device.id,
          interfaceName: egressIface.name,
          title: '检查目标 IP / 下一跳地址是否配置正确',
          description: `确认 ${nextTargetIp} 已配置在某台对端设备上，并且它与 ${egressIface.name} 处于同一 VLAN / 二层网段。`,
        },
      });
      push(drop);
      return finish(false, drop);
    }

    let vlanHint: number | undefined;
    if (egressIface.vlanId !== undefined) vlanHint = egressIface.vlanId;
    else if (device.type === 'router') vlanHint = 1;

    // 先算出物理路径，才能确定这一跳线上帧的源/目的 MAC（出端口 → 对端入端口）；
    // 子接口收发的帧走其物理父口，错接端口的链路不构成可用路径
    const sourcePort = macPortOf(egressIface);
    const targetPort = macPortOf(owner.iface);
    const path = findPath(ctx.adjacency, ctx.deviceMap, device.id, owner.device.id, sourcePort, targetPort);
    const firstEdge = path && path.length > 0 ? path[0] : undefined;
    const lastEdge = path && path.length > 0 ? path[path.length - 1] : undefined;
    const arrivedTagged = !isOrigin && inVlan !== undefined && inVlan !== 1;
    frame.srcMac = virtualMac(device.id, firstEdge?.fromPort ?? macPortOf(egressIface));
    frame.dstMac = virtualMac(owner.device.id, lastEdge?.toPort ?? macPortOf(owner.iface));
    const tag = emissionTag(device, egressIface, vlanHint, arrivedTagged);
    frame.vlanTag = tag.vlanTag;
    frame.vlanAction = tag.vlanAction;

    const sourceStep = buildForwardingStep({
      direction: options.direction,
      device,
      isOrigin,
      route,
      egressIface,
      ingressIface,
      inPort,
      inVlan,
      packet,
      ttl,
      nextTargetIp,
      ownerName: owner.device.name,
    });
    // NAT 转换只属于发生转换的这一跳
    if (pendingNat) frame.natTranslated = pendingNat;
    push(sourceStep);
    frame.natTranslated = undefined;
    pendingNat = undefined;

    const walk = walkLayer2(
      ctx,
      device,
      sourcePort,
      owner.device.id,
      targetPort,
      vlanHint,
      options.direction,
      frame,
      path,
    );
    sourceStep.vlan = walk.vlan ?? sourceStep.vlan;
    steps.push(...walk.steps);

    if (!walk.ok || !walk.arrivalPort) {
      return finish(false, walk.drop ?? steps[steps.length - 1]);
    }

    // 回程目的地址是出口路由器自己的公网 IP：不能当终点交付，要继续走下一跳做 dnat 还原
    const isNatReturnTarget =
      options.natMapping !== undefined &&
      owner.device.id === options.natMapping.deviceId &&
      dstIp === options.natMapping.publicIp;

    if (isDirect && !isNatReturnTarget) {
      const deliver = makeStep({
        direction: options.direction,
        deviceId: owner.device.id,
        deviceName: owner.device.name,
        inPort: walk.arrivalPort,
        vlan: walk.vlan,
        layer: 'L3',
        status: 'delivered',
        humanSummary:
          options.direction === 'forward'
            ? `${owner.device.name} 收到了 ${packet.srcIp} 发来的 Ping 请求，并原路回送应答。`
            : `${owner.device.name} 收到了回程的 Ping 应答，整条链路双向连通。`,
        techDetail: `${formatPacket(packet)}；目的 IP ${dstIp} 命中 ${owner.device.name} 接口 ${owner.iface.name}；ICMP Echo 处理完成。`,
      });
      push(deliver);
      return finish(true);
    }

    currentId = owner.device.id;
    inPort = walk.arrivalPort;
    inVlan = walk.arrivalVlan;
    arrivalTargetIp = nextTargetIp;
    arrivalMask = egressIface.mask;
  }

  const loopDrop = makeStep({
    direction: options.direction,
    deviceId: currentId,
    deviceName: findDevice(ctx, currentId)?.name ?? currentId,
    layer: 'L3',
    status: 'drop',
    humanSummary: '数据包在网络里绕了太多圈，判断为路由环路，已丢弃。',
    techDetail: `转发跳数超过 ${MAX_HOPS}，疑似路由环路。`,
    fixSuggestion: {
      kind: 'check-ip-config',
      deviceId: currentId,
      title: '检查路由环路',
      description: '检查各路由器的静态路由/OSPF 拓扑是否形成环路。',
    },
  });
  push(loopDrop);
  return finish(false, loopDrop);
}

function buildForwardingStep(input: {
  direction: 'forward' | 'return';
  device: Device;
  isOrigin: boolean;
  route: RoutingEntry;
  egressIface: DeviceInterface;
  ingressIface?: DeviceInterface;
  inPort?: string;
  inVlan?: number;
  packet: Packet;
  ttl: number;
  nextTargetIp: string;
  ownerName: string;
}): TraceStep {
  const { device, route, egressIface, packet } = input;
  const isDefault = route.prefix === 0;
  const routeLabel =
    route.source === 'connected'
      ? '直连网段'
      : route.source === 'ospf'
        ? 'OSPF 路由'
        : isDefault
          ? '默认路由'
          : '静态路由';

  let human: string;
  if (input.isOrigin && device.type !== 'router') {
    if (route.source === 'connected') {
      human = `${device.name} 发现 ${packet.dstIp} 和自己在同一网段，不需要网关，直接把 Ping 请求发过去。`;
    } else {
      human = `${device.name} 发现 ${packet.dstIp} 不在本网段，把 Ping 请求交给网关 ${route.nextHop}（${routeLabel}）。`;
    }
  } else if (route.source === 'connected') {
    human = `${device.name} 收到 Ping 包，发现目标 ${packet.dstIp} 就在 ${egressIface.name} 直连的网段里，直接二层转发给 ${input.ownerName}。`;
  } else {
    human = `${device.name} 收到 Ping 包，路由表命中 ${route.destination} → 下一跳 ${route.nextHop}（${routeLabel}），从 ${egressIface.name} 转发出去。`;
  }

  const ttlText = device.type === 'router' && !input.isOrigin ? ` ttl=${input.ttl}` : '';
  const aclText = [
    input.ingressIface?.inboundAclId ? `inboundAcl=${input.ingressIface.inboundAclId}` : '',
    egressIface.outboundAclId ? `outboundAcl=${egressIface.outboundAclId}` : '',
  ]
    .filter(Boolean)
    .join(' ');

  return makeStep({
    direction: input.direction,
    deviceId: device.id,
    deviceName: device.name,
    inPort: input.inPort,
    outPort: egressIface.name,
    vlan: egressIface.vlanId,
    layer: 'L3',
    status: 'pass',
    humanSummary: human,
    techDetail: `${formatPacket(packet)}${ttlText}；route=${route.destination} source=${route.source} nextHop=${route.nextHop ?? 'direct'} out=${egressIface.name}${
      aclText ? `；${aclText}` : ''
    }；ARP 下一跳 ${input.nextTargetIp} → ${input.ownerName}。`,
  });
}

function aclDropStep(
  device: Device,
  iface: DeviceInterface,
  direction: 'inbound' | 'outbound',
  verdict: AclVerdict,
  packet: Packet,
  packetDirection: 'forward' | 'return',
): TraceStep {
  const rule = verdict.rule;
  const later = verdict.laterPermit;
  const aclRef = `${verdict.aclId} ${direction === 'inbound' ? 'inbound' : 'outbound'} ${iface.name}`;

  if (verdict.implicit) {
    return makeStep({
      direction: packetDirection,
      deviceId: device.id,
      deviceName: device.name,
      inPort: direction === 'inbound' ? iface.name : undefined,
      outPort: direction === 'outbound' ? iface.name : undefined,
      layer: 'L4',
      status: 'drop',
      humanSummary: `${device.name} 的 ACL 最后有一条看不见的“默认拒绝”：这个 Ping 包没有命中任何放行规则，被当成不受欢迎的流量丢掉了。`,
      techDetail: `ACL ${aclRef}；报文 ${formatPacket(packet)}；逐条匹配 ${verdict.checked} 条规则均未命中，命中末尾隐式 deny。`,
      fixSuggestion: {
        kind: 'add-acl-permit',
        deviceId: device.id,
        interfaceName: iface.name,
        title: `在 ACL ${verdict.aclId} 末尾补一条放行规则`,
        description: `华为：acl number ${verdict.aclId} / rule ${(verdict.checked + 1) * 5} permit ${packet.protocol} source ${packet.srcIp} 0.0.0.0 destination ${packet.dstIp} 0.0.0.0\n思科：access-list ${verdict.aclId} permit ${packet.protocol} ${packet.srcIp} 0.0.0.0 ${packet.dstIp} 0.0.0.0`,
        patch: {
          aclId: verdict.aclId,
          action: 'permit',
          srcCidr: `${packet.srcIp}/32`,
          dstCidr: `${packet.dstIp}/32`,
          protocol: packet.protocol,
        },
      },
    });
  }

  const ruleText = rule
    ? `#${rule.id} ${rule.action} ${rule.protocol} ${rule.srcCidr} -> ${rule.dstCidr}${
        rule.dstPort !== undefined ? `:${rule.dstPort}` : ''
      }`
    : 'unknown';

  if (later) {
    return makeStep({
      direction: packetDirection,
      deviceId: device.id,
      deviceName: device.name,
      inPort: direction === 'inbound' ? iface.name : undefined,
      outPort: direction === 'outbound' ? iface.name : undefined,
      layer: 'L4',
      status: 'drop',
      humanSummary: `${device.name} 的 ACL 把正常 Ping 流量误杀了：先出现的 ${rule?.action === 'deny' ? '拒绝' : '规则'} ${rule?.id} 把包拦下，后面 ${later.id} 才是放行这条流量的规则。ACL 是从上往下、命中即停，顺序写反了，正常流量永远走不到放行规则。`,
      techDetail: `ACL ${aclRef}；报文 ${formatPacket(packet)}；第 ${verdict.checked} 条命中 ${ruleText} → DENY，后续规则 ${later.id} permit 本可放行，但不会再被评估。`,
      fixSuggestion: {
        kind: 'reorder-acl',
        deviceId: device.id,
        interfaceName: iface.name,
        title: '调整 ACL 规则顺序：先放行精确流量，再拒绝其余',
        description: `把规则 ${later.id} 移到规则 ${rule?.id} 之前（华为可用 rule ${Number(later.id) || 5} 重新编号并调整顺序）。ACL 匹配原则是“从上到下，命中即停”。`,
        patch: {
          aclId: verdict.aclId,
          moveRuleId: later.id,
          beforeRuleId: rule?.id,
        },
      },
    });
  }

  return makeStep({
    direction: packetDirection,
    deviceId: device.id,
    deviceName: device.name,
    inPort: direction === 'inbound' ? iface.name : undefined,
    outPort: direction === 'outbound' ? iface.name : undefined,
    layer: 'L4',
    status: 'drop',
    humanSummary: `${device.name} 的 ACL 明确拒绝了这条 Ping 流量，包在 ${iface.name} 口被拦下。`,
    techDetail: `ACL ${aclRef}；报文 ${formatPacket(packet)}；第 ${verdict.checked} 条命中 ${ruleText} → DENY。`,
    fixSuggestion: {
      kind: 'add-acl-permit',
      deviceId: device.id,
      interfaceName: iface.name,
      title: '确认这条拒绝规则是否符合预期',
      description: `如果确实需要放行，请把 permit 规则放到这条 deny 规则之前（ACL 命中即停）。`,
      patch: { aclId: verdict.aclId, conflictRuleId: rule?.id },
    },
  });
}

/** 确定性 Ping 仿真：去程 + 回程，返回逐跳明细 */
export function simulatePing(
  topology: Topology,
  srcDeviceId: string,
  dstIp: string,
  protocol: PacketProtocol = 'icmp',
  dstPort?: number,
): PingResult {
  const liveProtocol: LiveProtocol = isLiveProtocol(protocol) ? protocol : 'icmp';
  const ctx = buildContext(topology);
  const srcDevice = findDevice(ctx, srcDeviceId);

  const base = {
    srcDeviceId,
    dstIp,
    protocol: liveProtocol,
    dstPort,
    forward: [] as TraceStep[],
    return: [] as TraceStep[],
    steps: [] as TraceStep[],
  };

  if (!srcDevice) {
    const failure = makeStep({
      direction: 'forward',
      deviceId: srcDeviceId,
      deviceName: srcDeviceId,
      layer: 'L1',
      status: 'drop',
      humanSummary: '发起 Ping 的源设备不存在，请检查拓扑数据。',
      techDetail: `deviceId=${srcDeviceId} 未在 topology.devices 中找到。`,
    });
    return { ...base, success: false, failure, summary: `Ping 不通：源设备 ${srcDeviceId} 不存在。`, steps: [failure], forward: [failure] };
  }

  const dstIssue = ipv4Issue(dstIp);
  if (dstIssue) {
    const humanSummary =
      dstIssue === 'empty'
        ? '还没有填写目标 IP 地址，请先在左侧「自由选点 Ping」里填一个目标 IP 再发包。'
        : dstIssue === 'range'
          ? `目标地址 ${dstIp} 的某一段超出了 0~255，不是合法的 IPv4 地址。`
          : `目标地址 ${dstIp} 不是合法的 IPv4 地址（应为 a.b.c.d 四个 0~255 的数字），无法发起 Ping。`;
    const failure = makeStep({
      direction: 'forward',
      deviceId: srcDevice.id,
      deviceName: srcDevice.name,
      layer: 'L3',
      status: 'drop',
      humanSummary,
      techDetail: `dstIp=${dstIp} 未通过 IPv4 校验（${dstIssue}）。`,
    });
    return {
      ...base,
      success: false,
      invalidInput: true,
      failure,
      summary: `未发包：目标地址不合法（${dstIssue === 'empty' ? '空输入' : dstIssue === 'range' ? '超出 IPv4 范围' : '格式错误'}）。`,
      steps: [failure],
      forward: [failure],
    };
  }

  const srcIface = pickSourceIp(ctx, srcDevice, dstIp);
  if (!srcIface?.ip) {
    const failure = makeStep({
      direction: 'forward',
      deviceId: srcDevice.id,
      deviceName: srcDevice.name,
      layer: 'L3',
      status: 'drop',
      humanSummary: `${srcDevice.name} 没有配置任何 IP 地址，发不出 Ping。`,
      techDetail: `源设备 ${srcDevice.name} 的 interfaces 中不存在带 ip 字段的接口。`,
      fixSuggestion: {
        kind: 'check-ip-config',
        deviceId: srcDevice.id,
        title: '先给源设备配置 IP 地址',
        description: '为源设备的网卡/三层接口配置同网段 IP 与掩码。',
      },
    });
    return { ...base, success: false, failure, summary: `Ping 不通：${srcDevice.name} 没有 IP 地址。`, steps: [failure], forward: [failure] };
  }

  const forward = traceDirection(ctx, {
    startDeviceId: srcDevice.id,
    srcIp: srcIface.ip,
    srcMask: srcIface.mask,
    dstIp,
    protocol: liveProtocol,
    dstPort,
    direction: 'forward',
  });

  if (!forward.delivered) {
    const failure = forward.failure ?? forward.steps[forward.steps.length - 1];
    return {
      ...base,
      srcIp: srcIface.ip,
      success: false,
      forward: forward.steps,
      steps: [...forward.steps],
      failure,
      summary: `Ping 不通：${failure?.humanSummary ?? '去程未知原因丢包。'}`,
    };
  }

  const owner = findOwnerOfIp(ctx, dstIp);
  if (!owner) {
    const failure = forward.steps[forward.steps.length - 1];
    return {
      ...base,
      srcIp: srcIface.ip,
      success: false,
      forward: forward.steps,
      steps: [...forward.steps],
      failure,
      summary: `Ping 不通：目标 IP ${dstIp} 不存在。`,
    };
  }

  if (owner.device.id === srcDevice.id) {
    return {
      ...base,
      srcIp: srcIface.ip,
      success: true,
      forward: forward.steps,
      steps: [...forward.steps],
      summary: `Ping 通：${srcDevice.name} 访问的就是自己的地址 ${dstIp}。`,
    };
  }

  const back = traceDirection(ctx, {
    startDeviceId: owner.device.id,
    srcIp: dstIp,
    srcMask: owner.iface.mask,
    // 去程若做了出口 NAT，回程目的地址是出口路由器的公网 IP，回到出口路由器后再 dnat 还原成内网主机
    dstIp: forward.natMapping?.publicIp ?? srcIface.ip,
    protocol: liveProtocol,
    dstPort,
    direction: 'return',
    natMapping: forward.natMapping,
  });

  const steps = [...forward.steps, ...back.steps];

  if (!back.delivered) {
    const failure = back.failure ?? back.steps[back.steps.length - 1];
    return {
      ...base,
      srcIp: srcIface.ip,
      success: false,
      forward: forward.steps,
      return: back.steps,
      steps,
      failure,
      summary: `Ping 不通：请求到达了 ${dstIp}，但回程失败 —— ${failure?.humanSummary ?? '回程未知原因丢包。'}`,
    };
  }

  return {
    ...base,
    srcIp: srcIface.ip,
    success: true,
    forward: forward.steps,
    return: back.steps,
    steps,
    summary: `Ping 通：${srcDevice.name} → ${dstIp}，去程 ${forward.steps.length} 跳、回程 ${back.steps.length} 跳，双向无丢包。`,
  };
}
