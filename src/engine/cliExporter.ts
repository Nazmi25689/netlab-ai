import type { AclRule, Device, DeviceInterface, Topology } from './types';
import { intToIp, ipToInt, maskToPrefix, normalizeCidr, prefixToMask } from './ip';

export type CliVendor = 'huawei' | 'cisco';

const TYPE_LABEL: Record<Device['type'], string> = {
  router: '路由器',
  switch: '交换机',
  pc: 'PC',
  server: '服务器',
};

function expandPortName(name: string): string {
  return name
    .replace(/^GE(\d.*)$/i, 'GigabitEthernet$1')
    .replace(/^G(\d.*)$/i, 'GigabitEthernet$1')
    .replace(/^F(\d.*)$/i, 'FastEthernet$1')
    .replace(/^E(\d.*)$/i, 'Ethernet$1');
}

function wildcard(mask?: string): string {
  const prefix = maskToPrefix(mask);
  return intToIp(~(prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0) >>> 0);
}

function sortDevices(topology: Topology): Device[] {
  const order: Record<Device['type'], number> = { router: 0, switch: 1, server: 2, pc: 3 };
  return [...topology.devices].sort(
    (a, b) => order[a.type] - order[b.type] || a.id.localeCompare(b.id),
  );
}

function collectSwitchVlans(device: Device): number[] {
  const vlans = new Set<number>();
  for (const iface of device.interfaces) {
    const mode = iface.mode ?? 'access';
    if (mode === 'access') vlans.add(iface.pvid ?? 1);
    if (mode === 'trunk' && iface.allowedVlans) {
      for (const vlan of iface.allowedVlans) vlans.add(vlan);
    }
  }
  return [...vlans].sort((a, b) => a - b);
}

function aclGroups(device: Device): Array<{ aclId: string; rules: AclRule[] }> {
  const groups: Array<{ aclId: string; rules: AclRule[] }> = [];
  for (const rule of device.acls ?? []) {
    let group = groups.find((item) => item.aclId === rule.aclId);
    if (!group) {
      group = { aclId: rule.aclId, rules: [] };
      groups.push(group);
    }
    group.rules.push(rule);
  }
  return groups;
}

function numericAclId(aclId: string, fallback: number): number {
  const parsed = Number(aclId.replace(/\D/g, ''));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function ruleNumber(rule: AclRule, index: number): number {
  const parsed = Number(rule.id.replace(/\D/g, ''));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : (index + 1) * 5;
}

function cidrParts(cidr: string): { ip: string; wildcard: string } {
  const normalized = normalizeCidr(cidr);
  const [ip, prefix] = normalized.split('/');
  return { ip, wildcard: wildcard(prefix) };
}

function interfaceAclRefs(iface: DeviceInterface): string[] {
  const refs: string[] = [];
  if (iface.inboundAclId) refs.push(`inbound:${iface.inboundAclId}`);
  if (iface.outboundAclId) refs.push(`outbound:${iface.outboundAclId}`);
  return refs;
}

/** 出口 NAT（Easy IP / PAT）使用的 ACL 号：华为基础 ACL 2000、思科标准 ACL 1 */
const HUAWEI_NAT_ACL = 2000;
const CISCO_NAT_ACL = 1;

/** 该接口是否为出口 NAT 的出接口（子接口按物理父口匹配） */
function isNatEgress(device: Device, iface: DeviceInterface): boolean {
  const nat = device.natOutbound;
  if (!nat) return false;
  return nat.egressInterface === iface.name || nat.egressInterface === (iface.parentInterface ?? iface.name);
}

/** NAT 允许转换的内网源网段；缺省表示 any */
function natAclSource(device: Device): { ip: string; wildcard: string } | null {
  const cidr = device.natOutbound?.aclSrcCidr;
  if (!cidr) return null;
  return cidrParts(cidr);
}

/**
 * 思科 ACL 号映射：华为扩展 ACL 号段（>= 2000，如 3000）映射到思科合法扩展号段 100-199。
 * 1-99 视为思科标准 ACL，原样保留。
 */
function ciscoAclNumber(aclId: string, fallback: number): number {
  const parsed = Number(aclId.replace(/\D/g, ''));
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  if (parsed >= 2000) return 100 + ((parsed - 2000) % 100);
  if (parsed >= 1 && parsed <= 199) return parsed;
  return fallback;
}

/** 同一台设备上 aclId → 思科 ACL 号，保证定义与接口引用一致 */
function ciscoAclNumberMap(device: Device): Map<string, number> {
  const map = new Map<string, number>();
  aclGroups(device).forEach((group, index) => {
    map.set(group.aclId, ciscoAclNumber(group.aclId, 100 + (index % 100)));
  });
  return map;
}

function huaweiDevice(device: Device): string[] {
  const lines: string[] = [];
  lines.push(`# --- ${device.name} · ${TYPE_LABEL[device.type]} (${device.id}) ---`);

  if (device.type === 'pc' || device.type === 'server') {
    for (const iface of device.interfaces) {
      if (!iface.ip) continue;
      lines.push(`# ${device.name} ${iface.name}: ip ${iface.ip} ${prefixToMask(maskToPrefix(iface.mask))}${
        iface.gateway ? ` gateway ${iface.gateway}` : ''
      }`);
    }
    lines.push('');
    return lines;
  }

  lines.push(`sysname ${device.name}`);

  const boundAcl = device.natOutbound?.aclId;
  const aclNumbers = new Set((device.acls ?? []).map((rule) => numericAclId(rule.aclId, 3000)));
  let natNumber = HUAWEI_NAT_ACL;
  if (boundAcl && Number(boundAcl) >= 2000) natNumber = Number(boundAcl);
  else while (aclNumbers.has(natNumber)) natNumber += 1;
  const aclNumberOf = (id: string, fallback: number) => id === boundAcl ? natNumber : numericAclId(id, fallback);

  if (device.type === 'switch') {
    const vlans = collectSwitchVlans(device);
    if (vlans.length > 0) lines.push(`vlan batch ${vlans.join(' ')}`);
  }

  for (const iface of [...device.interfaces].sort((a, b) => a.name.localeCompare(b.name))) {
    const port = expandPortName(iface.name);

    if (iface.parentInterface && iface.vlanId !== undefined) {
      lines.push(`interface ${port}`);
      lines.push(` dot1q termination vid ${iface.vlanId}`);
      if (iface.ip) {
        lines.push(` ip address ${iface.ip} ${prefixToMask(maskToPrefix(iface.mask))}`);
      }
      lines.push(' arp broadcast enable');
      for (const ref of interfaceAclRefs(iface)) {
        const [direction, aclId] = ref.split(':');
        lines.push(` traffic-filter ${direction} acl ${aclNumberOf(aclId, 3000)}`);
      }
      if (isNatEgress(device, iface)) lines.push(` nat outbound ${natNumber}`);
      lines.push('#');
      continue;
    }

    if (device.type === 'switch') {
      const mode = iface.mode ?? 'access';
      lines.push(`interface ${port}`);
      if (mode === 'trunk') {
        lines.push(' port link-type trunk');
        lines.push(
          ` port trunk allow-pass vlan ${iface.allowedVlans && iface.allowedVlans.length > 0 ? iface.allowedVlans.join(' ') : 'all'}`,
        );
      } else {
        lines.push(' port link-type access');
        lines.push(` port default vlan ${iface.pvid ?? 1}`);
      }
      for (const ref of interfaceAclRefs(iface)) {
        const [direction, aclId] = ref.split(':');
        lines.push(` traffic-filter ${direction} acl ${aclNumberOf(aclId, 3000)}`);
      }
      lines.push('#');
      continue;
    }

    if (!iface.ip) continue;
    lines.push(`interface ${port}`);
    lines.push(` ip address ${iface.ip} ${prefixToMask(maskToPrefix(iface.mask))}`);
    for (const ref of interfaceAclRefs(iface)) {
      const [direction, aclId] = ref.split(':');
      lines.push(` traffic-filter ${direction} acl ${aclNumberOf(aclId, 3000)}`);
    }
    if (isNatEgress(device, iface)) lines.push(` nat outbound ${natNumber}`);
    lines.push('#');
  }

  for (const [groupIndex, group] of aclGroups(device).entries()) {
    const aclNumber = aclNumberOf(group.aclId, 3000 + groupIndex);
    lines.push(`acl number ${aclNumber}`);
    group.rules.forEach((rule, index) => {
      const src = cidrParts(rule.srcCidr);
      if (aclNumber >= 2000 && aclNumber < 3000 && rule.protocol === 'any' && rule.dstCidr === '0.0.0.0/0') {
        lines.push(` rule ${ruleNumber(rule, index)} ${rule.action} source ${src.ip} ${src.wildcard}`);
        return;
      }
      const dst = cidrParts(rule.dstCidr);
      const protocol = rule.protocol === 'any' ? 'ip' : rule.protocol;
      const port = rule.dstPort !== undefined ? ` destination-port eq ${rule.dstPort}` : '';
      lines.push(
        ` rule ${ruleNumber(rule, index)} ${rule.action} ${protocol} source ${src.ip} ${src.wildcard} destination ${dst.ip} ${dst.wildcard}${port}`,
      );
    });
    lines.push('#');
  }

  // 出口 NAT（Easy IP）：基础 ACL 2000 定义可转换的内网源网段，配合接口下的 nat outbound
  if (device.natOutbound && !boundAcl) {
    const natSrc = natAclSource(device);
    lines.push(`acl number ${natNumber}`);
    lines.push(natSrc ? ` rule 5 permit source ${natSrc.ip} ${natSrc.wildcard}` : ' rule 5 permit source any');
    lines.push('#');
  }

  for (const route of device.staticRoutes ?? []) {
    const [network, prefix] = normalizeCidr(route.destination).split('/');
    lines.push(`ip route-static ${network} ${prefixToMask(Number(prefix))} ${route.nextHop}`);
  }
  if ((device.staticRoutes ?? []).length > 0) lines.push('#');

  if (device.ospfEnabled) {
    lines.push('ospf 1');
    lines.push(' area 0.0.0.0');
    for (const iface of device.interfaces) {
      if (!iface.ip) continue;
      const [network, prefix] = normalizeCidr(
        `${iface.ip}/${maskToPrefix(iface.mask)}`,
      ).split('/');
      lines.push(`  network ${network} ${wildcard(prefix)}`);
    }
    lines.push('#');
  }

  lines.push('');
  return lines;
}

function ciscoDevice(device: Device): string[] {
  const lines: string[] = [];
  lines.push(`! --- ${device.name} · ${TYPE_LABEL[device.type]} (${device.id}) ---`);

  if (device.type === 'pc' || device.type === 'server') {
    for (const iface of device.interfaces) {
      if (!iface.ip) continue;
      lines.push(`! ${device.name} ${iface.name}: ip ${iface.ip} ${prefixToMask(maskToPrefix(iface.mask))}${
        iface.gateway ? ` gateway ${iface.gateway}` : ''
      }`);
    }
    lines.push('!');
    return lines;
  }

  lines.push(`hostname ${device.name}`);

  if (device.type === 'switch') {
    for (const vlan of collectSwitchVlans(device)) lines.push(`vlan ${vlan}`);
    if (collectSwitchVlans(device).length > 0) lines.push('!');
  }

  const aclNumbers = ciscoAclNumberMap(device);
  const aclNumberOf = (aclId: string, fallback: number) => aclNumbers.get(aclId) ?? ciscoAclNumber(aclId, fallback);
  const boundAcl = device.natOutbound?.aclId;
  let existingNatAcl = boundAcl ? aclNumberOf(boundAcl, CISCO_NAT_ACL) : undefined;

  for (const iface of [...device.interfaces].sort((a, b) => a.name.localeCompare(b.name))) {
    const port = expandPortName(iface.name);

    if (iface.parentInterface && iface.vlanId !== undefined) {
      lines.push(`interface ${port}`);
      lines.push(` encapsulation dot1Q ${iface.vlanId}`);
      if (iface.ip) {
        lines.push(` ip address ${iface.ip} ${prefixToMask(maskToPrefix(iface.mask))}`);
      }
      for (const ref of interfaceAclRefs(iface)) {
        const [direction, aclId] = ref.split(':');
        lines.push(
          ` ip access-group ${aclNumberOf(aclId, 100)} ${direction === 'inbound' ? 'in' : 'out'}`,
        );
      }
      if (device.natOutbound && iface.ip) {
        lines.push(` ip nat ${isNatEgress(device, iface) ? 'outside' : 'inside'}`);
      }
      lines.push('!');
      continue;
    }

    if (device.type === 'switch') {
      const mode = iface.mode ?? 'access';
      lines.push(`interface ${port}`);
      if (mode === 'trunk') {
        lines.push(' switchport mode trunk');
        lines.push(
          ` switchport trunk allowed vlan ${
            iface.allowedVlans && iface.allowedVlans.length > 0 ? iface.allowedVlans.join(',') : 'all'
          }`,
        );
      } else {
        lines.push(' switchport mode access');
        lines.push(` switchport access vlan ${iface.pvid ?? 1}`);
      }
      for (const ref of interfaceAclRefs(iface)) {
        const [direction, aclId] = ref.split(':');
        lines.push(
          ` ip access-group ${aclNumberOf(aclId, 100)} ${direction === 'inbound' ? 'in' : 'out'}`,
        );
      }
      lines.push('!');
      continue;
    }

    // 路由器物理口：即使没配 IP（如单臂路由的物理父口）也要显式 no shutdown
    lines.push(`interface ${port}`);
    if (iface.ip) {
      lines.push(` ip address ${iface.ip} ${prefixToMask(maskToPrefix(iface.mask))}`);
      for (const ref of interfaceAclRefs(iface)) {
        const [direction, aclId] = ref.split(':');
        lines.push(
          ` ip access-group ${aclNumberOf(aclId, 100)} ${direction === 'inbound' ? 'in' : 'out'}`,
        );
      }
      if (device.natOutbound) {
        lines.push(` ip nat ${isNatEgress(device, iface) ? 'outside' : 'inside'}`);
      }
    }
    lines.push(' no shutdown');
    lines.push('!');
  }

  for (const [groupIndex, group] of aclGroups(device).entries()) {
    const aclNumber = aclNumbers.get(group.aclId) ?? ciscoAclNumber(group.aclId, 100 + groupIndex);
    for (const rule of group.rules) {
      const src = cidrParts(rule.srcCidr);
      if (aclNumber <= 99 && rule.protocol === 'any' && rule.dstCidr === '0.0.0.0/0' && !rule.dstPort) {
        const source = rule.srcCidr === '0.0.0.0/0' ? 'any' : `${src.ip} ${src.wildcard}`;
        lines.push(`access-list ${aclNumber} ${rule.action} ${source}`);
        if (!boundAcl && group.rules.length === 1 && rule.action === 'permit' && rule.srcCidr === device.natOutbound?.aclSrcCidr) {
          existingNatAcl = aclNumber;
        }
        continue;
      }
      const dst = cidrParts(rule.dstCidr);
      const protocol = rule.protocol === 'any' ? 'ip' : rule.protocol;
      const port = rule.dstPort !== undefined ? ` eq ${rule.dstPort}` : '';
      lines.push(
        `access-list ${aclNumber} ${rule.action} ${protocol} ${src.ip} ${src.wildcard} ${dst.ip} ${dst.wildcard}${port}`,
      );
    }
    lines.push('!');
  }

  for (const route of device.staticRoutes ?? []) {
    const [network, prefix] = normalizeCidr(route.destination).split('/');
    lines.push(`ip route ${network} ${prefixToMask(Number(prefix))} ${route.nextHop}`);
  }
  if ((device.staticRoutes ?? []).length > 0) lines.push('!');

  if (device.ospfEnabled) {
    lines.push('router ospf 1');
    for (const iface of device.interfaces) {
      if (!iface.ip) continue;
      const [network, prefix] = normalizeCidr(
        `${iface.ip}/${maskToPrefix(iface.mask)}`,
      ).split('/');
      lines.push(` network ${network} ${wildcard(prefix)} area 0`);
    }
    lines.push('!');
  }

  // CLI 已配置匹配的标准 ACL 时复用，否则为 NAT 选择空闲编号。
  if (device.natOutbound) {
    let natNumber = existingNatAcl ?? CISCO_NAT_ACL;
    if (!existingNatAcl) {
      const used = new Set(aclNumbers.values());
      while (used.has(natNumber)) natNumber = natNumber === 99 ? 1300 : natNumber + 1;
      const natSrc = natAclSource(device);
      lines.push(natSrc
        ? `access-list ${natNumber} permit ${natSrc.ip} ${natSrc.wildcard}`
        : `access-list ${natNumber} permit any`);
    }
    lines.push(
      `ip nat inside source list ${natNumber} interface ${expandPortName(device.natOutbound.egressInterface)} overload`,
    );
    lines.push('!');
  }

  lines.push('');
  return lines;
}

export function exportHuaweiCli(topology: Topology): string {
  const lines: string[] = ['# ===== NetLab AI · 华为 VRP 配置（eNSP） =====', '#'];
  for (const device of sortDevices(topology)) lines.push(...huaweiDevice(device));
  return `${lines.join('\n').trimEnd()}\n`;
}

export function exportCiscoCli(topology: Topology): string {
  const lines: string[] = ['! ===== NetLab AI · Cisco IOS 配置 =====', '!'];
  for (const device of sortDevices(topology)) lines.push(...ciscoDevice(device));
  return `${lines.join('\n').trimEnd()}\n`;
}

export function exportCli(topology: Topology, vendor: CliVendor): string {
  return vendor === 'cisco' ? exportCiscoCli(topology) : exportHuaweiCli(topology);
}

/** 导出前的基础校验，返回面向用户的提示 */
export function validateTopology(topology: Topology): string[] {
  const warnings: string[] = [];
  const deviceIds = new Set(topology.devices.map((device) => device.id));

  for (const link of topology.links) {
    if (!deviceIds.has(link.source.deviceId) || !deviceIds.has(link.target.deviceId)) {
      warnings.push(`链路 ${link.id} 引用了不存在的设备`);
    }
  }

  for (const device of topology.devices) {
    for (const iface of device.interfaces) {
      if (iface.ip && !iface.mask) {
        warnings.push(`${device.name} 的 ${iface.name} 配置了 IP 但缺少掩码`);
      }
      if (iface.ip && iface.mask && ipToInt(iface.ip) === 0) {
        warnings.push(`${device.name} 的 ${iface.name} 使用了 0.0.0.0`);
      }
    }
  }

  return warnings;
}
