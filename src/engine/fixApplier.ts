import type { AclRule, Device, FixSuggestion, Topology } from './types';
import { interfaceCidr, ipToInt, intToIp, maskToPrefix } from './ip';

/**
 * 一键修复执行器：把 TraceStep.fixSuggestion.patch 里的结构化补丁真实应用到拓扑。
 * 纯函数：不修改原拓扑，返回新拓扑；无法识别的补丁原样返回原拓扑。
 */

function cloneTopology(topology: Topology): Topology {
  return {
    devices: topology.devices.map((device) => ({
      ...device,
      interfaces: device.interfaces.map((iface) => ({ ...iface })),
      staticRoutes: device.staticRoutes ? device.staticRoutes.map((route) => ({ ...route })) : undefined,
      acls: device.acls ? device.acls.map((rule) => ({ ...rule })) : undefined,
      natOutbound: device.natOutbound ? { ...device.natOutbound } : undefined,
    })),
    links: topology.links.map((link) => ({
      ...link,
      source: { ...link.source },
      target: { ...link.target },
    })),
  };
}

function findDevice(topology: Topology, deviceId: string): Device | undefined {
  return topology.devices.find((device) => device.id === deviceId);
}

/** 为指定 VLAN 推断一个可用的网关 IP：找同一 vlan 的终端设备同网段，取网段第一个可用地址 */
function inferGatewayForVlan(topology: Topology, vlanId: number): { ip: string; mask: string } | undefined {
  // 通过交换机 access 口 pvid 反查该 vlan 下挂的终端
  const terminalIps: Array<{ ip: string; mask: string }> = [];
  for (const device of topology.devices) {
    if (device.type === 'switch') continue;
    // 终端设备通过链路连到某交换机，交换机对应端口 pvid=vlanId 才算同 vlan
    for (const link of topology.links) {
      const peerDeviceId = link.source.deviceId === device.id ? link.target.deviceId : link.source.deviceId;
      const peerPortName = link.source.deviceId === device.id ? link.target.port : link.source.port;
      const peer = topology.devices.find((d) => d.id === peerDeviceId);
      if (!peer || peer.type !== 'switch') continue;
      const peerIface = peer.interfaces.find((i) => i.name === peerPortName);
      if (!peerIface || (peerIface.pvid ?? 1) !== vlanId) continue;
      for (const iface of device.interfaces) {
        if (iface.ip && iface.mask) terminalIps.push({ ip: iface.ip, mask: iface.mask });
      }
    }
  }
  if (terminalIps.length === 0) return undefined;
  const sample = terminalIps[0];
  const prefix = maskToPrefix(sample.mask);
  const network = ipToInt(sample.ip) & ~((0xffffffff >>> prefix) >>> 0);
  // 取网段第一个可用地址（通常网关是 .1）
  const gatewayIp = intToIp((network + 1) >>> 0);
  return { ip: gatewayIp, mask: sample.mask };
}

function findInterface(device: Device, interfaceName?: string) {
  if (!interfaceName) return undefined;
  return device.interfaces.find((iface) => iface.name === interfaceName);
}

/** 新增/更新一条 ACL 规则；同 id 覆盖，否则追加 */
function upsertAclRule(device: Device, rule: AclRule): void {
  const acls = device.acls ?? [];
  const idx = acls.findIndex((item) => item.id === rule.id);
  if (idx >= 0) acls[idx] = rule;
  else acls.push(rule);
  device.acls = acls;
}

/** 调整 ACL 顺序：把 moveRuleId 移到 beforeRuleId 之前 */
function reorderAclRules(device: Device, moveRuleId: string, beforeRuleId: string): void {
  const acls = device.acls ?? [];
  const moveIdx = acls.findIndex((rule) => rule.id === moveRuleId);
  const beforeIdx = acls.findIndex((rule) => rule.id === beforeRuleId);
  if (moveIdx < 0 || beforeIdx < 0 || moveIdx === beforeIdx) return;
  const [moved] = acls.splice(moveIdx, 1);
  const targetIdx = acls.findIndex((rule) => rule.id === beforeRuleId);
  acls.splice(targetIdx >= 0 ? targetIdx : acls.length, 0, moved);
}

/** 新增一条静态路由，同目标网段去重 */
function upsertStaticRoute(device: Device, destination: string, nextHop: string): void {
  const staticRoutes = device.staticRoutes ?? [];
  const idx = staticRoutes.findIndex((route) => route.destination === destination);
  if (idx >= 0) staticRoutes[idx] = { ...staticRoutes[idx], nextHop };
  else staticRoutes.push({ destination, nextHop });
  device.staticRoutes = staticRoutes;
}

/** 给终端设备所有带 IP 的网卡写默认网关 */
function setDefaultGateway(device: Device, gateway: string | undefined): void {
  for (const iface of device.interfaces) {
    if (!iface.ip) continue;
    if (gateway) iface.gateway = gateway;
    else delete iface.gateway;
  }
}

/**
 * 为终端设备推断网关：直连对端若无 IP（常为交换机），则沿二层链路穿透交换机，
 * 找到同网段的路由器接口 IP 作为网关。
 */
function inferGatewayThroughSwitches(topo: Topology, host: Device): string | undefined {
  const hostIface = host.interfaces.find((i) => i.ip && i.mask);
  if (!hostIface?.ip || !hostIface.mask) return undefined;
  const hostCidr = interfaceCidr(hostIface.ip, hostIface.mask);

  // BFS：从主机出发，跳过交换机，寻找同网段的三层接口
  const visited = new Set<string>([host.id]);
  const queue: string[] = [host.id];
  while (queue.length > 0) {
    const curId = queue.shift()!;
    for (const link of topo.links) {
      const isSource = link.source.deviceId === curId;
      const isTarget = link.target.deviceId === curId;
      if (!isSource && !isTarget) continue;
      const peerId = isSource ? link.target.deviceId : link.source.deviceId;
      if (visited.has(peerId)) continue;
      visited.add(peerId);
      const peer = topo.devices.find((d) => d.id === peerId);
      if (!peer) continue;
      // 对端若有同网段带 IP 的接口，直接用其 IP 作为网关
      const match = peer.interfaces.find(
        (i) => i.ip && i.mask && interfaceCidr(i.ip, i.mask) === hostCidr,
      );
      if (match?.ip) return match.ip;
      // 对端是交换机则继续穿透
      if (peer.type === 'switch') queue.push(peerId);
    }
  }
  return undefined;
}

export function applyFix(topology: Topology, suggestion: FixSuggestion): Topology {
  const next = cloneTopology(topology);
  const device = findDevice(next, suggestion.deviceId);
  if (!device) return next;

  const patch = (suggestion.patch ?? {}) as Record<string, unknown>;

  switch (suggestion.kind) {
    case 'add-trunk-vlan': {
      const iface = findInterface(device, suggestion.interfaceName);
      if (!iface) return next;
      const vlan = Number(patch.vlan);
      const allowed = Array.isArray(patch.allowedVlans)
        ? (patch.allowedVlans as number[])
        : (iface.allowedVlans ?? []);
      if (!allowed.includes(vlan)) allowed.push(vlan);
      allowed.sort((a, b) => a - b);
      iface.allowedVlans = allowed;
      if (iface.mode !== 'trunk') iface.mode = 'trunk';
      break;
    }

    case 'change-access-pvid': {
      const iface = findInterface(device, suggestion.interfaceName);
      if (!iface) return next;
      iface.pvid = Number(patch.pvid);
      iface.mode = 'access';
      break;
    }

    case 'add-subinterface': {
      const name = String(patch.name ?? suggestion.interfaceName ?? 'G0/0/0.1');
      const vlanId = patch.vlanId !== undefined ? Number(patch.vlanId) : undefined;
      const parentName = patch.parentInterface ? String(patch.parentInterface) : undefined;
      // 推断网关 IP：优先用 patch.ip，否则从同 vlan 终端设备的同网段推断
      let ip = patch.ip ? String(patch.ip) : undefined;
      let mask = patch.mask ? String(patch.mask) : '255.255.255.0';
      if (vlanId !== undefined) {
        const inferred = inferGatewayForVlan(next, vlanId);
        if (inferred) {
          ip = inferred.ip;
          mask = inferred.mask;
        }
      }
      // 单臂路由：物理口不能再配 IP，否则 simulator 会优先把它当三层口处理
      if (parentName) {
        const parent = device.interfaces.find((iface) => iface.name === parentName);
        if (parent) {
          delete parent.ip;
          delete parent.mask;
        }
      }
      const exists = device.interfaces.some((iface) => iface.name === name);
      if (!exists) {
        device.interfaces.push({
          name,
          ip,
          mask,
          mode: 'routed',
          vlanId,
          parentInterface: parentName,
        });
      } else {
        const iface = device.interfaces.find((item) => item.name === name)!;
        if (ip) iface.ip = ip;
        if (mask) iface.mask = mask;
        if (vlanId !== undefined) iface.vlanId = vlanId;
        if (parentName) iface.parentInterface = parentName;
        iface.mode = 'routed';
      }
      break;
    }

    case 'add-static-route':
    case 'add-default-route': {
      const destination = String(patch.destination ?? '0.0.0.0/0');
      const nextHop = String(patch.nextHop ?? '');
      if (!nextHop) return next;
      upsertStaticRoute(device, destination, nextHop);
      break;
    }

    case 'add-gateway': {
      // patch.gateway 可能为空（simulator 推断不出来），此时从同网段对端接口兜底
      let gateway = patch.gateway ? String(patch.gateway) : undefined;
      if (!gateway) {
        gateway = inferGatewayThroughSwitches(next, device);
      }
      setDefaultGateway(device, gateway);
      break;
    }

    case 'reorder-acl': {
      reorderAclRules(device, String(patch.moveRuleId ?? ''), String(patch.beforeRuleId ?? ''));
      // 换序后顺手按 10, 20, 30... 重新编号规则 id，保持与 CLI 序号一致
      if (device.acls) {
        device.acls = device.acls.map((rule, i) => ({ ...rule, id: `${(i + 1) * 10}` }));
      }
      break;
    }

    case 'add-acl-permit': {
      const aclId = String(patch.aclId ?? '3000');
      const existing = (device.acls ?? []).filter((rule) => rule.aclId === aclId);
      const maxSeq = existing.reduce((acc, rule) => {
        const num = Number(rule.id.replace(/\D/g, ''));
        return Number.isFinite(num) ? Math.max(acc, num) : acc;
      }, 0);
      const nextId = `${maxSeq + 10}`;
      upsertAclRule(device, {
        id: nextId,
        aclId,
        action: 'permit',
        srcCidr: String(patch.srcCidr ?? '0.0.0.0/0'),
        dstCidr: String(patch.dstCidr ?? '0.0.0.0/0'),
        protocol: (patch.protocol as AclRule['protocol']) ?? 'icmp',
        dstPort: patch.dstPort !== undefined ? Number(patch.dstPort) : undefined,
      });
      break;
    }

    case 'enable-ospf': {
      device.ospfEnabled = true;
      break;
    }

    case 'enable-nat': {
      const egressInterface = String(patch.egressInterface ?? suggestion.interfaceName ?? '');
      if (!egressInterface) return next;
      device.natOutbound = {
        egressInterface,
        aclSrcCidr: patch.aclSrcCidr ? String(patch.aclSrcCidr) : undefined,
      };
      break;
    }

    default:
      // check-cabling / check-ip-config 是纯提示，不产生结构化补丁
      break;
  }

  return next;
}
