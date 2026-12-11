import type {
  AclRule,
  Device,
  DeviceInterface,
  PacketProtocol,
  PingResult,
  StaticRoute,
  Topology,
  TraceStep,
} from './types';
import { interfaceCidr, ipInCidr, isIpv4, maskToPrefix, normalizeCidr, prefixToMask } from './ip';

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

function buildContext(topology: Topology): SimContext {
  const deviceMap = new Map<string, Device>();
  for (const device of topology.devices) deviceMap.set(device.id, device);

  const adjacency = new Map<string, Neighbor[]>();
  for (const device of topology.devices) adjacency.set(device.id, []);

  for (const link of topology.links) {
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

  return { topology, deviceMap, adjacency, routeCache: new Map() };
}

/** 只允许交换机作为中间节点，路由器会终结二层广播域 */
function findPhysicalPath(ctx: SimContext, fromId: string, toId: string): PathEdge[] | null {
  if (fromId === toId) return [];
  const visited = new Set<string>([fromId]);
  const queue: Array<{ deviceId: string; path: PathEdge[] }> = [{ deviceId: fromId, path: [] }];

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const neighbor of ctx.adjacency.get(current.deviceId) ?? []) {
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

      const transit = ctx.deviceMap.get(neighbor.deviceId);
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
      if (!findPhysicalPath(ctx, router.id, other.id)) continue;

      const pair = findSharedSubnetPair(router, other);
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
  local: Device,
  remote: Device,
): { local: DeviceInterface; remote: DeviceInterface } | null {
  const localIfaces = local.interfaces.filter((iface) => iface.ip).sort(sortByName);
  const remoteIfaces = remote.interfaces.filter((iface) => iface.ip).sort(sortByName);

  for (const a of localIfaces) {
    for (const b of remoteIfaces) {
      if (!a.mask || !b.mask) continue;
      if (interfaceCidr(a.ip!, a.mask) === interfaceCidr(b.ip!, b.mask)) {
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
      (candidate.source.deviceId === device.id && candidate.source.port === ingressPort) ||
      (candidate.target.deviceId === device.id && candidate.target.port === ingressPort),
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
  vlanHint: number | undefined,
  direction: 'forward' | 'return',
): L2WalkResult {
  const path = findPhysicalPath(ctx, fromDevice.id, toDeviceId);
  if (!path) {
    const target = findDevice(ctx, toDeviceId);
    const drop = makeStep({
      direction,
      deviceId: fromDevice.id,
      deviceName: fromDevice.name,
      outPort: fromPort,
      layer: 'L1',
      status: 'drop',
      humanSummary: `${fromDevice.name} 和 ${target?.name ?? toDeviceId} 之间没有可用的物理链路，数据帧根本发不出去。`,
      techDetail: `接口 ${fromPort} 的链路状态为 down：二层拓扑搜索找不到通往 ${target?.name ?? toDeviceId} 的路径（可能的中间设备必须为交换机）。`,
      fixSuggestion: {
        kind: 'check-cabling',
        deviceId: fromDevice.id,
        interfaceName: fromPort,
        title: '检查物理连线与端口状态',
        description: `确认 ${fromDevice.name} 的 ${fromPort} 与目标设备之间的网线已连接，且两端端口没有被 shutdown。`,
      },
    });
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
        steps.push(drop);
        return { ok: false, steps, drop };
      }
      if (mode === 'trunk' && !allowsVlan(fromIface, vlan)) {
        const drop = vlanDropStep(fromDev, edge.fromPort, vlan, direction, 'trunk', {
          peerName: toDev.name,
        });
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
        steps.push(drop);
        return { ok: false, steps, drop };
      }
      if (mode === 'trunk' && !allowsVlan(toIface, vlan)) {
        const drop = vlanDropStep(toDev, edge.toPort, vlan, direction, 'trunk', {
          ingressPort: edge.toPort,
          peerName: fromDev.name,
        });
        steps.push(drop);
        return { ok: false, steps, drop };
      }

      const nextEdge = path[i + 1];
      steps.push(
        makeStep({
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
        }),
      );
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
}

function traceDirection(ctx: SimContext, options: TraceOptions): DirectionResult {
  const steps: TraceStep[] = [];
  const packet: Packet = {
    srcIp: options.srcIp,
    dstIp: options.dstIp,
    protocol: options.protocol,
    dstPort: options.dstPort,
  };

  const finish = (delivered: boolean, failure?: TraceStep): DirectionResult => {
    steps.forEach((step, index) => {
      step.hopIndex = index + 1;
    });
    return { steps, delivered, failure };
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
    steps.push(drop);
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
          techDetail: `目的 IP ${options.dstIp} 仍需三层转发，但当前设备 type=${device.type}，缺少路由能力。`,
        });
        steps.push(drop);
        return finish(false, drop);
      }

      const resolution = resolveRouterIngress(device, inPort ?? '', inVlan);
      if (!resolution.iface) {
        const isMissing = resolution.error === 'missing-subinterface';
        const suggestedName = `${inPort ?? 'G0/0/0'}.${inVlan ?? 1}`;
        const gatewayIp = arrivalTargetIp ?? options.dstIp;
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
        steps.push(drop);
        return finish(false, drop);
      }
      ingressIface = resolution.iface;

      const verdict = evaluateAcl(device, ingressIface, true, packet);
      if (verdict && !verdict.allowed) {
        const drop = aclDropStep(device, ingressIface, 'inbound', verdict, packet, options.direction);
        steps.push(drop);
        return finish(false, drop);
      }

      ttl -= 1;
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
        steps.push(drop);
        return finish(false, drop);
      }
    }

    const table = getRoutingTable(ctx, device);
    const route = lookupRoute(table, options.dstIp);

    if (!route) {
      const dstOwner = findOwnerOfIp(ctx, options.dstIp);
      const missingNetwork = interfaceCidr(
        options.dstIp,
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
          ? `${device.name} 不知道该把${options.direction === 'forward' ? '发往' : '回给'} ${options.dstIp} 的包交给谁：它没有配置默认网关，路由表里也没有这个网段。`
          : `${device.name} 的路由表里找不到去往 ${options.dstIp} 的路由，也没有默认路由兜底，只能把包丢掉。`,
        techDetail: `目的地址 ${options.dstIp} 在 ${device.name} 的路由表中无匹配项（connected/static/ospf 全部未命中），且无 0.0.0.0/0 默认路由。`,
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
      steps.push(drop);
      return finish(false, drop);
    }

    const isDirect = route.source === 'connected';
    const nextTargetIp = isDirect ? options.dstIp : route.nextHop;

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
      steps.push(drop);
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
      steps.push(drop);
      return finish(false, drop);
    }

    const outboundVerdict = evaluateAcl(device, egressIface, false, packet);
    if (outboundVerdict && !outboundVerdict.allowed) {
      const drop = aclDropStep(device, egressIface, 'outbound', outboundVerdict, packet, options.direction);
      steps.push(drop);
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
      steps.push(drop);
      return finish(false, drop);
    }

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
    steps.push(sourceStep);

    let vlanHint: number | undefined;
    if (egressIface.vlanId !== undefined) vlanHint = egressIface.vlanId;
    else if (device.type === 'router') vlanHint = 1;

    const walk = walkLayer2(ctx, device, egressIface.name, owner.device.id, vlanHint, options.direction);
    sourceStep.vlan = walk.vlan ?? sourceStep.vlan;
    steps.push(...walk.steps);

    if (!walk.ok || !walk.arrivalPort) {
      return finish(false, walk.drop ?? steps[steps.length - 1]);
    }

    if (isDirect) {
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
            ? `${owner.device.name} 收到了 ${options.srcIp} 发来的 Ping 请求，并原路回送应答。`
            : `${owner.device.name} 收到了回程的 Ping 应答，整条链路双向连通。`,
        techDetail: `${formatPacket(packet)}；目的 IP ${options.dstIp} 命中 ${owner.device.name} 接口 ${owner.iface.name}；ICMP Echo 处理完成。`,
      });
      steps.push(deliver);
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
  steps.push(loopDrop);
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

  if (!isIpv4(dstIp)) {
    const failure = makeStep({
      direction: 'forward',
      deviceId: srcDevice.id,
      deviceName: srcDevice.name,
      layer: 'L3',
      status: 'drop',
      humanSummary: `目标地址 ${dstIp} 不是合法的 IPv4 地址，无法发起 Ping。`,
      techDetail: `dstIp=${dstIp} 未通过 IPv4 格式校验。`,
    });
    return { ...base, success: false, failure, summary: `Ping 不通：目标地址不合法。`, steps: [failure], forward: [failure] };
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
    dstIp: srcIface.ip,
    protocol: liveProtocol,
    dstPort,
    direction: 'return',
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
