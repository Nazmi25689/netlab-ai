/**
 * 真机感 CLI 默写终端的命令解释器（纯 TS、无副作用）。
 *
 * - 只读命令直接读实时拓扑：inspectRoutingTable / simulatePing / exportCli
 * - 写配置命令返回不可变的新拓扑（updatedTopology），由 UI 同步画布与诊断
 * - 语法与 src/engine/cliExporter.ts 对齐：华为 VRP + 思科 IOS 双语法
 */
import type { AclRule, Device, DeviceInterface, PacketProtocol, Topology } from './types';
import { inspectRoutingTable, isPrivateIpv4, simulatePing } from './simulator';
import { exportCli, type CliVendor } from './cliExporter';
import { interfaceCidr, intToIp, ipToInt, isIpv4, isValidMask, maskToPrefix, prefixToMask } from './ip';

export type CliView =
  /** 华为 <Name> / 思科 Name> */
  | 'user'
  /** 华为 [Name] */
  | 'system'
  /** 思科 Name# */
  | 'privileged'
  /** 思科 Name(config)# */
  | 'config'
  /** 华为 [Name-GigabitEthernet0/0/1] / 思科 Name(config-if)# */
  | 'interface'
  /** 华为 [Name-acl-adv-3000] */
  | 'acl'
  /** 华为 [Name-ospf-1] / 思科 Name(config-router)# */
  | 'ospf';

export interface CliSessionState {
  vendor: CliVendor;
  deviceName: string;
  view: CliView;
  /** 当前接口视图对应的拓扑端口名（如 G0/0/0.10） */
  interfaceName?: string;
  /** 当前 ACL 视图的 ACL 组 ID */
  aclId?: string;
  /** 当前 OSPF 进程号 */
  ospfProcess?: number;
}

export interface CliExecutionResult {
  state: CliSessionState;
  /** 终端输出行（不含提示符与命令回显） */
  output: string[];
  /** 执行完之后的提示符 */
  prompt: string;
  /** 写配置命令产生的新拓扑；只读 / 导航命令为 undefined */
  updatedTopology?: Topology;
  /** 本条命令是否改动了配置 */
  changed: boolean;
}

export interface CliCompletion {
  completed: string;
  candidates: string[];
}

// ------------------------------------------------------------------
// 基础工具
// ------------------------------------------------------------------

function pad(value: string, width: number): string {
  return value.length >= width ? value : value + ' '.repeat(width - value.length);
}

function isPrefixOf(token: string, word: string): boolean {
  return word.toLowerCase().startsWith(token.toLowerCase());
}

function expandPortName(name: string): string {
  return name
    .replace(/^GE(\d.*)$/i, 'GigabitEthernet$1')
    .replace(/^G(\d.*)$/i, 'GigabitEthernet$1')
    .replace(/^F(\d.*)$/i, 'FastEthernet$1')
    .replace(/^E(\d.*)$/i, 'Ethernet$1');
}

function shortPortName(name: string): string {
  return expandPortName(name)
    .replace(/^GigabitEthernet/, 'Gi')
    .replace(/^FastEthernet/, 'Fa')
    .replace(/^Ethernet/, 'Et');
}

/** 端口名的可接受写法：GigabitEthernet0/0/1 / G0/0/1 / GE0/0/1 / Gi0/0/1 指向同一个端口 */
function portAliases(name: string): string[] {
  const expanded = expandPortName(name);
  return [
    expanded,
    expanded.replace(/^GigabitEthernet/, 'G'),
    expanded.replace(/^GigabitEthernet/, 'GE'),
    expanded.replace(/^GigabitEthernet/, 'Gi'),
    expanded.replace(/^FastEthernet/, 'F'),
    expanded.replace(/^FastEthernet/, 'Fa'),
    expanded.replace(/^Ethernet/, 'E'),
    expanded.replace(/^Ethernet/, 'Et'),
  ];
}

function matchesPort(candidate: string, token: string): boolean {
  const lower = token.toLowerCase();
  return portAliases(candidate).some((alias) => alias.toLowerCase().startsWith(lower));
}

/** 把用户输入的端口名归一化成拓扑里的端口名（优先匹配已有接口） */
function canonicalPortName(device: Device, raw: string): string {
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  const existing = device.interfaces.find(
    (iface) => iface.name.toLowerCase() === lower || expandPortName(iface.name).toLowerCase() === lower ||
      shortPortName(iface.name).toLowerCase() === lower,
  );
  if (existing) return existing.name;

  const matched = /^(gigabitethernet|ge|g|fastethernet|fa|f|ethernet|eth|e)(\d[\d/.:]*)$/i.exec(trimmed);
  if (!matched) return trimmed;
  const [, prefix, rest] = matched;
  const head = prefix.toLowerCase();
  if (head === 'gigabitethernet' || head === 'ge' || head === 'g') return `G${rest}`;
  if (head === 'fastethernet' || head === 'fa' || head === 'f') return `F${rest}`;
  return `E${rest}`;
}

function parentOf(port: string): string | undefined {
  const dot = /^([^.]+)\.(\d+)$/.exec(port);
  return dot ? dot[1] : undefined;
}

function safePrefix(mask?: string): string {
  try {
    return String(maskToPrefix(mask));
  } catch {
    return '?';
  }
}

function numericId(id: string): number {
  const parsed = Number(id.replace(/\D/g, ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

function aclGroups(device: Device): Array<{ aclId: string; rules: AclRule[] }> {
  const groups: Array<{ aclId: string; rules: AclRule[] }> = [];
  for (const rule of device.acls ?? []) {
    const group = groups.find((item) => item.aclId === rule.aclId);
    if (group) group.rules.push(rule);
    else groups.push({ aclId: rule.aclId, rules: [rule] });
  }
  return groups;
}

function numericAclId(aclId: string, fallback: number): number {
  const parsed = Number(aclId.replace(/\D/g, ''));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** 与 cliExporter 一致：华为扩展 ACL 号（>=2000）映射到思科合法的 100-199 */
function ciscoAclNumber(aclId: string, fallback: number): number {
  const parsed = Number(aclId.replace(/\D/g, ''));
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  if (parsed >= 2000) return 100 + ((parsed - 2000) % 100);
  if (parsed >= 1 && parsed <= 199) return parsed;
  return fallback;
}

function wildcardOf(prefix: number): string {
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return intToIp((~mask) >>> 0);
}

function cidrParts(cidr: string): { ip: string; wildcard: string } {
  try {
    const [ip, prefixRaw] = cidr.split('/');
    return { ip, wildcard: wildcardOf(maskToPrefix(prefixRaw)) };
  } catch {
    return { ip: cidr.split('/')[0], wildcard: '0.0.0.0' };
  }
}

function ruleSeq(rule: AclRule, index: number): number {
  const parsed = Number(rule.id.replace(/\D/g, ''));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : (index + 1) * 5;
}

function deviceIp(device: Device, port?: string): string {
  if (port) {
    const exact = device.interfaces.find((iface) => iface.name === port);
    if (exact?.ip) return exact.ip;
  }
  return device.interfaces.find((iface) => iface.ip)?.ip ?? '-';
}

function findLink(topology: Topology, deviceId: string, port: string) {
  return topology.links.find(
    (link) =>
      (link.source.deviceId === deviceId && link.source.port === port) ||
      (link.target.deviceId === deviceId && link.target.port === port),
  );
}

// ------------------------------------------------------------------
// 只读显示命令
// ------------------------------------------------------------------

function huaweiRoutingTable(topology: Topology, device: Device): string[] {
  const rows = inspectRoutingTable(topology, device.id).filter(row => !row.standby);
  const lines = [
    'Routing Tables: Public',
    `        Destinations : ${rows.length}        Routes : ${rows.length}`,
    '',
    `${pad('Destination/Mask', 20)}${pad('Proto', 9)}${pad('Pre', 5)}${pad('Cost', 9)}${pad('NextHop', 17)}Interface`,
  ];
  for (const row of rows) {
    const proto = row.protocol === 'connected' ? 'Direct' : row.protocol === 'static' ? 'Static' : 'OSPF';
    const pre = row.protocol === 'connected' ? '0' : row.protocol === 'static' ? '60' : '10';
    const iface = device.interfaces.find((item) => item.name === row.outInterface);
    const nextHop = row.nextHop ?? iface?.ip ?? '-';
    lines.push(
      `${pad(row.destination, 20)}${pad(proto, 9)}${pad(pre, 5)}${pad(String(row.metric), 9)}${pad(nextHop, 17)}${expandPortName(row.outInterface ?? '-')}`,
    );
  }
  if (rows.length === 0) lines.push('  (路由表为空)');
  return lines;
}

function ciscoRoutingTable(topology: Topology, device: Device): string[] {
  const rows = inspectRoutingTable(topology, device.id).filter(row => !row.standby);
  const defaultRoute = rows.find((row) => row.destination === '0.0.0.0/0');
  const lines = ['Codes: C - connected, S - static, O - OSPF'];
  lines.push(
    defaultRoute?.nextHop
      ? `Gateway of last resort is ${defaultRoute.nextHop} to network 0.0.0.0`
      : 'Gateway of last resort is not set',
  );
  lines.push('');
  for (const row of rows) {
    const port = expandPortName(row.outInterface ?? '');
    if (row.protocol === 'connected') {
      lines.push(`C    ${row.destination} is directly connected, ${port}`);
    } else if (row.protocol === 'static') {
      lines.push(`S    ${row.destination} [${row.metric}/0] via ${row.nextHop ?? '-'}${port ? `, ${port}` : ''}`);
    } else {
      lines.push(`O    ${row.destination} [110/${row.metric}] via ${row.nextHop ?? '-'}${port ? `, ${port}` : ''}`);
    }
  }
  if (rows.length === 0) lines.push('  (no routes)');
  return lines;
}

interface PortStatus {
  name: string;
  ip: string;
  up: boolean;
  /** 该端口所在链路被「模拟断线」 */
  cut: boolean;
}

function portStatuses(topology: Topology, device: Device): PortStatus[] {
  return [...device.interfaces]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((iface) => {
      const parent = iface.parentInterface;
      const link = findLink(topology, device.id, iface.name) ?? (parent ? findLink(topology, device.id, parent) : undefined);
      const cut = link?.disabled === true;
      return {
        name: iface.name,
        ip: iface.ip ? `${iface.ip}/${safePrefix(iface.mask)}` : '-',
        up: link !== undefined && !cut,
        cut,
      };
    });
}

function huaweiInterfaceBrief(topology: Topology, device: Device): string[] {
  const rows = portStatuses(topology, device);
  const lines = [
    `${pad('Interface', 26)}${pad('IP-Address/Mask', 21)}${pad('Physical', 11)}Protocol`,
  ];
  for (const row of rows) {
    const state = row.up ? 'up' : 'down';
    lines.push(`${pad(expandPortName(row.name), 26)}${pad(row.ip, 21)}${pad(state, 11)}${state}`);
  }
  for (const row of rows.filter((item) => item.cut)) {
    lines.push(`Note: ${expandPortName(row.name)} 所在链路处于「模拟断线」状态，Physical / Protocol 均为 down。`);
  }
  return lines;
}

function ciscoInterfaceBrief(topology: Topology, device: Device): string[] {
  const rows = portStatuses(topology, device);
  const lines = [
    `${pad('Interface', 24)}${pad('IP-Address', 16)}${pad('OK?', 5)}${pad('Method', 8)}${pad('Status', 22)}Protocol`,
  ];
  for (const row of rows) {
    const state = row.up ? 'up' : 'down';
    lines.push(
      `${pad(expandPortName(row.name), 24)}${pad(row.ip.split('/')[0], 16)}${pad('YES', 5)}${pad('manual', 8)}${pad(state, 22)}${state}`,
    );
  }
  for (const row of rows.filter((item) => item.cut)) {
    lines.push(`Note: ${expandPortName(row.name)} link is administratively simulated down.`);
  }
  return lines;
}

function aclBindings(device: Device, aclId: string): string[] {
  const bindings: string[] = [];
  for (const iface of device.interfaces) {
    if (iface.inboundAclId === aclId) bindings.push(`${expandPortName(iface.name)} inbound`);
    if (iface.outboundAclId === aclId) bindings.push(`${expandPortName(iface.name)} outbound`);
  }
  return bindings;
}

function huaweiAclLines(device: Device): string[] {
  const groups = aclGroups(device);
  if (groups.length === 0) return ['Total quantity of ACLs = 0'];
  const lines = [`Total quantity of ACLs = ${groups.length}`];
  for (const group of groups) {
    lines.push(`acl number ${numericAclId(group.aclId, 3000)}`);
    group.rules.forEach((rule, index) => {
      const src = cidrParts(rule.srcCidr);
      const dst = cidrParts(rule.dstCidr);
      const protocol = rule.protocol === 'any' ? 'ip' : rule.protocol;
      const port = rule.dstPort !== undefined ? ` destination-port eq ${rule.dstPort}` : '';
      lines.push(
        ` rule ${ruleSeq(rule, index)} ${rule.action} ${protocol} source ${src.ip} ${src.wildcard} destination ${dst.ip} ${dst.wildcard}${port}`,
      );
    });
    for (const binding of aclBindings(device, group.aclId)) lines.push(`  # 绑定：${binding}`);
  }
  return lines;
}

function ciscoAclLines(device: Device): string[] {
  const groups = aclGroups(device);
  if (groups.length === 0) return ['No IP access lists configured'];
  const lines: string[] = [];
  groups.forEach((group, index) => {
    const number = ciscoAclNumber(group.aclId, 100 + (index % 100));
    lines.push(`${number >= 100 ? 'Extended' : 'Standard'} IP access list ${number}`);
    group.rules.forEach((rule, ruleIndex) => {
      const src = cidrParts(rule.srcCidr);
      const dst = cidrParts(rule.dstCidr);
      const protocol = rule.protocol === 'any' ? 'ip' : rule.protocol;
      const port = rule.dstPort !== undefined ? ` eq ${rule.dstPort}` : '';
      lines.push(
        `    ${ruleSeq(rule, ruleIndex)} ${rule.action} ${protocol} ${src.ip} ${src.wildcard} ${dst.ip} ${dst.wildcard}${port}`,
      );
    });
    for (const binding of aclBindings(device, group.aclId)) lines.push(`    # bound: ${binding}`);
  });
  return lines;
}

function vlanInfo(device: Device): Array<{ vlan: number; ports: string[] }> {
  const map = new Map<number, string[]>();
  const push = (vlan: number, port: string) => {
    const list = map.get(vlan);
    if (list) list.push(port);
    else map.set(vlan, [port]);
  };
  for (const iface of device.interfaces) {
    const mode = iface.mode ?? 'access';
    if (mode === 'access') push(iface.pvid ?? 1, iface.name);
    else if (mode === 'trunk') for (const vlan of iface.allowedVlans ?? []) push(vlan, iface.name);
  }
  return [...map.entries()]
    .map(([vlan, ports]) => ({ vlan, ports: ports.sort((a, b) => a.localeCompare(b)) }))
    .sort((a, b) => a.vlan - b.vlan);
}

function huaweiVlanLines(device: Device): string[] {
  if (device.type !== 'switch') return ['Info: 当前设备不是交换机，没有 VLAN 信息。'];
  const rows = vlanInfo(device);
  const lines = [
    `The total number of vlans is : ${rows.length}`,
    `${pad('VLAN ID', 10)}${pad('Type', 8)}${pad('Status', 9)}${pad('Property', 10)}${pad('MAC-LRN', 9)}${pad('Statistics', 12)}Description`,
  ];
  for (const row of rows) {
    lines.push(
      `${pad(String(row.vlan), 10)}${pad('common', 8)}${pad('enable', 9)}${pad('default', 10)}${pad('enable', 9)}${pad('disable', 12)}VLAN ${String(row.vlan).padStart(4, '0')}`,
    );
  }
  return lines;
}

function ciscoVlanLines(device: Device): string[] {
  if (device.type !== 'switch') return ['Info: this device is not a switch, no VLAN database.'];
  const rows = vlanInfo(device);
  const lines = [
    `${pad('VLAN', 5)}${pad('Name', 33)}${pad('Status', 10)}Ports`,
    `${pad('----', 5)}${pad('-'.repeat(32), 33)}${pad('---------', 10)}${'-'.repeat(31)}`,
  ];
  for (const row of rows) {
    lines.push(
      `${pad(String(row.vlan), 5)}${pad(`VLAN${String(row.vlan).padStart(4, '0')}`, 33)}${pad('active', 10)}${row.ports.map(shortPortName).join(', ')}`,
    );
  }
  return lines;
}

function configLines(device: Device, vendor: CliVendor): string[] {
  const text = exportCli({ devices: [device], links: [] }, vendor);
  const lines = text.split('\n').slice(2);
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
  return lines;
}

function pingLines(topology: Topology, device: Device, target: string, vendor: CliVendor): string[] {
  const result = simulatePing(topology, device.id, target);
  const ttl = result.forward.at(-1)?.packetSnapshot?.ttl ?? 64;
  const lines: string[] = [];

  if (vendor === 'huawei') {
    lines.push(`PING ${target}: 56  data bytes, press CTRL_C to break`);
    for (let i = 1; i <= 5; i += 1) {
      lines.push(
        result.success
          ? `    Reply from ${target}: bytes=56 Sequence=${i} ttl=${ttl} time=${i}ms`
          : '    Request time out',
      );
    }
    lines.push(`--- ${target} ping statistics ---`);
    lines.push('    5 packet(s) transmitted');
    lines.push(result.success ? '    5 packet(s) received' : '    0 packet(s) received');
    lines.push(result.success ? '    0.00% packet loss' : '    100.00% packet loss');
    if (result.success) lines.push('    round-trip min/avg/max = 1/2/3 ms');
  } else {
    lines.push('Type escape sequence to abort.');
    lines.push(`Sending 5, 100-byte ICMP Echos to ${target}, timeout is 2 seconds:`);
    lines.push(result.success ? '!!!!!' : '.....');
    lines.push(
      result.success
        ? 'Success rate is 100 percent (5/5), round-trip min/avg/max = 1/2/3 ms'
        : 'Success rate is 0 percent (0/5)',
    );
  }

  if (!result.success && result.failure) lines.push(`诊断：${result.failure.humanSummary}`);
  return lines;
}

function tracertLines(topology: Topology, device: Device, target: string, vendor: CliVendor): string[] {
  const result = simulatePing(topology, device.id, target);
  const steps = result.forward.filter((step, index) => !(index === 0 && step.deviceId === device.id));
  const lines: string[] = [];

  if (vendor === 'huawei') {
    lines.push(`traceroute to ${target}(${target}), max hops: 30 ,packet length: 40, press CTRL_C to break`);
  } else {
    lines.push('Type escape sequence to abort.');
    lines.push(`Tracing the route to ${target}`);
  }

  if (steps.length === 0) {
    lines.push(` 1  ${pad(target, 16)}${device.name}  1 ms`);
    return lines;
  }

  steps.forEach((step, index) => {
    const hop = index + 1;
    const hopDevice = topology.devices.find((item) => item.id === step.deviceId);
    const ip = hopDevice ? deviceIp(hopDevice, step.outPort ?? step.inPort) : '-';
    const name = hopDevice?.name ?? step.deviceName;

    if (step.status === 'drop') {
      lines.push(
        vendor === 'huawei'
          ? ` ${pad(String(hop), 2)} *  (${name} 丢包：${step.humanSummary})`
          : ` ${pad(String(hop), 2)}  *  *  *  (${name} 丢包：${step.humanSummary})`,
      );
      return;
    }
    lines.push(
      vendor === 'huawei'
        ? ` ${pad(String(hop), 2)} ${pad(ip, 16)}${name}  ${hop} ms`
        : ` ${pad(String(hop), 2)}  ${pad(ip, 16)}${name}  1 msec  1 msec  1 msec`,
    );
  });

  return lines;
}

function ipconfigLines(device: Device): string[] {
  const lines = [`${device.name} IP 配置`];
  for (const iface of device.interfaces) {
    lines.push(`   网卡 ${iface.name}:`);
    if (!iface.ip) {
      lines.push('      （未配置 IP 地址）');
      continue;
    }
    lines.push(`      IPv4 地址 . . . . . . . . . . . : ${iface.ip}`);
    lines.push(`      子网掩码 . . . . . . . . . . . : ${iface.mask ?? '-'}`);
    lines.push(`      默认网关 . . . . . . . . . . . : ${iface.gateway ?? '（未配置）'}`);
  }
  return lines;
}

// ------------------------------------------------------------------
// 拓扑写入工具（不可变更新）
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

function updateDevice(topology: Topology, deviceId: string, patch: (device: Device) => void): Topology {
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

/** 端口不存在时自动创建；形如 G0/0/0.10 的名字自动创建 dot1q 子接口 */
function ensureInterface(device: Device, name: string): DeviceInterface {
  const existing = device.interfaces.find((iface) => iface.name === name);
  if (existing) return existing;

  const parent = parentOf(name);
  const dot = parent ? /^[^.]+\.(\d+)$/.exec(name) : null;
  if (parent && dot) {
    if (!device.interfaces.some((iface) => iface.name === parent)) {
      device.interfaces.push({ name: parent, mode: device.type === 'switch' ? 'access' : 'routed' });
    }
    const sub: DeviceInterface = {
      name,
      mode: 'routed',
      parentInterface: parent,
      vlanId: Number(dot[1]),
    };
    device.interfaces.push(sub);
    return sub;
  }

  const created: DeviceInterface =
    device.type === 'switch' ? { name, mode: 'access', pvid: 1 } : { name, mode: 'routed' };
  device.interfaces.push(created);
  return created;
}

function upsertAclRule(device: Device, rule: AclRule): void {
  const all = device.acls ?? [];
  const others = all.filter((item) => item.aclId !== rule.aclId);
  const mine = all.filter((item) => item.aclId === rule.aclId);
  const index = mine.findIndex((item) => item.id === rule.id);
  if (index >= 0) mine[index] = rule;
  else mine.push(rule);
  mine.sort((x, y) => numericId(x.id) - numericId(y.id));
  device.acls = [...others, ...mine];
}

function removeAclRule(device: Device, aclId: string, ruleId: string): boolean {
  const all = device.acls ?? [];
  const next = all.filter((rule) => !(rule.aclId === aclId && rule.id === ruleId));
  if (next.length === all.length) return false;
  device.acls = next;
  return true;
}

function upsertStaticRoute(device: Device, destination: string, nextHop: string): void {
  const routes = device.staticRoutes ?? [];
  const index = routes.findIndex((route) => route.destination === destination);
  if (index >= 0) routes[index] = { ...routes[index], nextHop };
  else routes.push({ destination, nextHop });
  device.staticRoutes = routes;
}

function removeStaticRouteFrom(device: Device, destination: string, nextHop?: string): boolean {
  const routes = device.staticRoutes ?? [];
  const next = routes.filter(
    (route) => route.destination !== destination || (nextHop !== undefined && route.nextHop !== nextHop),
  );
  if (next.length === routes.length) return false;
  device.staticRoutes = next;
  return true;
}

/** 保留旧版无 ACL 的 Easy IP 简写。存在 ACL 时引用整组实时规则。 */
function easyIp(device: Device, egressInterface: string, aclId: string): Device['natOutbound'] {
  return device.acls?.some((rule) => rule.aclId === aclId)
    ? { egressInterface, aclId }
    : { egressInterface };
}

function wildcardToPrefix(wildcard: string): number | undefined {
  try {
    const mask = (~ipToInt(wildcard)) >>> 0;
    return maskToPrefix(intToIp(mask));
  } catch {
    return undefined;
  }
}

interface AclTail {
  protocol: PacketProtocol;
  srcCidr: string;
  dstCidr: string;
  dstPort?: number;
}

function parseAddressBlock(tokens: string[], index: number): { cidr: string; next: number } | string {
  const token = tokens[index];
  if (token === undefined) return '缺少地址参数';
  if (token.toLowerCase() === 'any') return { cidr: '0.0.0.0/0', next: index + 1 };
  if (!isIpv4(token)) return `非法地址 ${token}`;

  const wildcard = tokens[index + 1];
  if (wildcard === undefined || wildcard.toLowerCase() === 'any') {
    return { cidr: `${token}/32`, next: index + 1 };
  }
  if (!isIpv4(wildcard)) return `非法反掩码 ${wildcard}`;
  const prefix = wildcardToPrefix(wildcard);
  if (prefix === undefined) return `非法反掩码 ${wildcard}`;
  return { cidr: interfaceCidr(token, prefixToMask(prefix)), next: index + 2 };
}

/** 解析 ACL 规则尾部：<协议> source <ip> <反掩码> destination <ip> <反掩码> [destination-port eq <端口>] */
function parseAclTail(tokens: string[]): AclTail | string {
  let index = 0;
  let protocol: PacketProtocol = 'any';
  const head = tokens[0]?.toLowerCase();
  if (head && ['icmp', 'tcp', 'udp', 'ip', 'any'].includes(head)) {
    protocol = head === 'ip' || head === 'any' ? 'any' : (head as PacketProtocol);
    index = 1;
  }

  let srcCidr = '0.0.0.0/0';
  let dstCidr = '0.0.0.0/0';
  let dstPort: number | undefined;

  if (tokens[index]?.toLowerCase() === 'source') {
    const parsed = parseAddressBlock(tokens, index + 1);
    if (typeof parsed === 'string') return parsed;
    srcCidr = parsed.cidr;
    index = parsed.next;
  }
  if (tokens[index]?.toLowerCase() === 'destination') {
    const parsed = parseAddressBlock(tokens, index + 1);
    if (typeof parsed === 'string') return parsed;
    dstCidr = parsed.cidr;
    index = parsed.next;
  }

  if (tokens[index]?.toLowerCase() === 'destination-port') {
    if (tokens[index + 1]?.toLowerCase() !== 'eq') return 'destination-port 后面需要 eq <端口>';
    const port = Number(tokens[index + 2]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return '非法目的端口';
    dstPort = port;
    index += 3;
  } else if (tokens[index]?.toLowerCase() === 'eq') {
    const port = Number(tokens[index + 1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return '非法目的端口';
    dstPort = port;
    index += 2;
  }

  if (index < tokens.length) return `多余的参数 ${tokens[index]}`;
  return { protocol, srcCidr, dstCidr, dstPort };
}

function parseVlanList(tokens: string[]): { all: boolean; vlans: number[] } | null {
  const vlans = new Set<number>();
  for (const token of tokens) {
    if (token.toLowerCase() === 'all') return { all: true, vlans: [] };
    for (const part of token.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const range = /^(\d+)-(\d+)$/.exec(trimmed);
      if (range) {
        const start = Number(range[1]);
        const end = Number(range[2]);
        if (start < 1 || end > 4094 || start > end) return null;
        for (let vlan = start; vlan <= end; vlan += 1) vlans.add(vlan);
        continue;
      }
      if (!/^\d+$/.test(trimmed)) return null;
      const vlan = Number(trimmed);
      if (vlan < 1 || vlan > 4094) return null;
      vlans.add(vlan);
    }
  }
  if (vlans.size === 0) return null;
  return { all: false, vlans: [...vlans] };
}

// ------------------------------------------------------------------
// 命令表
// ------------------------------------------------------------------

type ArgKind =
  | 'word'
  | 'number'
  | 'ip'
  | 'mask'
  | 'wildcard'
  | 'vlan'
  | 'vlanList'
  | 'interface'
  | 'literal';

interface ArgSpec {
  name: string;
  kind: ArgKind;
  /** kind = 'literal' 时的关键字（同样支持前缀缩写） */
  value?: string;
  optional?: boolean;
  /** 吃掉剩余全部 token，只能放在最后一位 */
  variadic?: boolean;
}

const ARG_DESC: Record<ArgKind, string> = {
  word: '参数',
  number: '数字',
  ip: 'IPv4 地址',
  mask: '子网掩码或前缀长度',
  wildcard: '反掩码（通配符掩码）',
  vlan: 'VLAN ID（1-4094）',
  vlanList: 'VLAN 列表，如 10 20 或 10-20',
  interface: '端口名，如 G0/0/1',
  literal: '关键字',
};

interface RunContext {
  state: CliSessionState;
  args: string[];
  topology: Topology;
  device: Device;
  deviceId: string;
  vendor: CliVendor;
}

interface RunOutcome {
  output?: string[];
  view?: CliView;
  interfaceName?: string;
  aclId?: string;
  ospfProcess?: number;
  topology?: Topology;
}

interface CmdSpec {
  words: string[];
  args?: ArgSpec[];
  desc: string;
  run: (ctx: RunContext) => RunOutcome;
}

function err(vendor: CliVendor, message: string): string[] {
  return vendor === 'huawei' ? [`Error: ${message}`] : [`% ${message}`];
}

function argAccepts(arg: ArgSpec, token: string): boolean {
  switch (arg.kind) {
    case 'word':
    case 'interface':
      return true;
    case 'literal':
      return arg.value !== undefined && isPrefixOf(token, arg.value);
    case 'number':
      return /^\d+$/.test(token);
    case 'ip':
    case 'wildcard':
      return isIpv4(token);
    case 'mask':
      return isValidMask(token);
    case 'vlan':
      return /^\d+$/.test(token) && Number(token) >= 1 && Number(token) <= 4094;
    case 'vlanList':
      return /^(all|\d+(-\d+)?(,\d+(-\d+)?)*)$/i.test(token);
    default:
      return false;
  }
}

/** 匹配成功时返回参数值（literal 参数返回完整关键字） */
function matchSpec(spec: CmdSpec, tokens: string[]): string[] | null {
  const { words } = spec;
  if (tokens.length < words.length) return null;
  for (let i = 0; i < words.length; i += 1) {
    if (!isPrefixOf(tokens[i], words[i])) return null;
  }

  const rest = tokens.slice(words.length);
  const args = spec.args ?? [];
  const values: string[] = [];
  let index = 0;

  for (const arg of args) {
    if (arg.variadic) {
      const remaining = rest.slice(index);
      if (remaining.length === 0) {
        if (!arg.optional) return null;
        break;
      }
      for (const token of remaining) {
        if (!argAccepts(arg, token)) return null;
        values.push(arg.kind === 'literal' && arg.value ? arg.value : token);
      }
      index = rest.length;
      break;
    }

    const token = rest[index];
    if (token === undefined) {
      if (arg.optional) break;
      return null;
    }
    if (!argAccepts(arg, token)) return null;
    values.push(arg.kind === 'literal' && arg.value ? arg.value : token);
    index += 1;
  }

  if (index < rest.length) return null;
  return values;
}

type FailureKind = 'unrecognized' | 'incomplete' | 'too-many' | 'ambiguous';

function errorLines(vendor: CliVendor, kind: FailureKind): string[] {
  if (vendor === 'huawei') {
    if (kind === 'incomplete') return ["Error: Incomplete command found at '^' position."];
    if (kind === 'too-many') return ["Error: Too many parameters found at '^' position."];
    if (kind === 'ambiguous') return ["Error: Ambiguous command found at '^' position."];
    return ["Error: Unrecognized command found at '^' position.", '  提示：输入 ? 查看当前视图可用命令，Tab 自动补全。'];
  }
  if (kind === 'incomplete') return ['% Incomplete command.'];
  if (kind === 'ambiguous') return ['% Ambiguous command.'];
  return ["% Invalid input detected at '^' marker.", '  Tip: type ? to list available commands, Tab to complete.'];
}

function diagnoseFailure(specs: CmdSpec[], tokens: string[]): FailureKind {
  const wordMatched = specs.filter(
    (spec) => tokens.length >= spec.words.length && spec.words.every((word, i) => isPrefixOf(tokens[i], word)),
  );

  if (wordMatched.length > 0) {
    let incomplete = false;
    let tooMany = false;
    for (const spec of wordMatched) {
      const restLen = tokens.length - spec.words.length;
      const args = spec.args ?? [];
      const required = args.filter((arg) => !arg.optional).length;
      const max = args.some((arg) => arg.variadic) ? Number.POSITIVE_INFINITY : args.length;
      if (restLen < required) incomplete = true;
      else if (restLen > max) tooMany = true;
      else return 'unrecognized';
    }
    if (incomplete) return 'incomplete';
    if (tooMany) return 'too-many';
    return 'unrecognized';
  }

  // 只匹配到命令的前半段关键字（如 dis ip）→ 真机会提示命令不完整
  const partial = specs.some(
    (spec) =>
      tokens.length < spec.words.length &&
      spec.words.slice(0, tokens.length).every((word, i) => isPrefixOf(tokens[i], word)),
  );
  return partial ? 'incomplete' : 'unrecognized';
}

interface CandidateSet {
  keywords: string[];
  values: string[];
}

/** Tab 补全用的候选词：下一个关键字，或端口参数的可选值 */
function collectCandidates(specs: CmdSpec[], completed: string[], device: Device): CandidateSet {
  const keywords = new Set<string>();
  const values = new Set<string>();

  for (const spec of specs) {
    const { words } = spec;
    if (completed.length < words.length) {
      let matched = true;
      for (let i = 0; i < completed.length; i += 1) {
        if (!isPrefixOf(completed[i], words[i])) {
          matched = false;
          break;
        }
      }
      if (matched) keywords.add(words[completed.length]);
      continue;
    }

    const args = spec.args ?? [];
    const index = completed.length - words.length;
    if (index >= args.length) continue;
    const arg = args[index];
    if (arg.kind === 'literal' && arg.value) {
      keywords.add(arg.value);
      continue;
    }
    if (arg.kind === 'interface') {
      for (const iface of device.interfaces) values.add(expandPortName(iface.name));
    }
  }

  return { keywords: [...keywords], values: [...values] };
}

/** 完整命令模板，用于 ? 帮助：interface <port>、ip address <ip> <mask> */
function commandTemplate(spec: CmdSpec): string {
  const parts = [...spec.words];
  for (const arg of spec.args ?? []) {
    parts.push(arg.kind === 'literal' && arg.value ? arg.value : `<${arg.name}>`);
  }
  return parts.join(' ');
}

function helpLines(specs: CmdSpec[], completed: string[], last: string, device: Device): string[] {
  const lower = last.toLowerCase();
  const lines: string[] = [];

  for (const spec of specs) {
    const { words } = spec;

    if (completed.length < words.length) {
      let matched = true;
      for (let i = 0; i < completed.length; i += 1) {
        if (!isPrefixOf(completed[i], words[i])) {
          matched = false;
          break;
        }
      }
      if (!matched) continue;
      if (!words[completed.length].toLowerCase().startsWith(lower)) continue;
      lines.push(`  ${pad(commandTemplate(spec), 42)}${spec.desc}`);
      continue;
    }

    // 已经进入参数位置：给出占位符说明，端口参数额外列出本机可选端口
    const args = spec.args ?? [];
    const index = completed.length - words.length;
    if (index >= args.length) continue;
    const arg = args[index];
    if (arg.kind === 'literal' && arg.value) {
      if (!arg.value.toLowerCase().startsWith(lower)) continue;
      lines.push(`  ${pad(commandTemplate(spec), 42)}${spec.desc}`);
      continue;
    }
    lines.push(`  ${pad(`<${arg.name}>`, 42)}${ARG_DESC[arg.kind]}`);
    if (arg.kind === 'interface') {
      for (const iface of device.interfaces) {
        const port = expandPortName(iface.name);
        if (matchesPort(port, last)) {
          lines.push(`  ${pad(port, 42)}端口${iface.ip ? ` · ${iface.ip}` : ''}`);
        }
      }
    }
  }

  if (lines.length === 0) lines.push('  （当前视图没有更多可用命令）');
  return lines;
}

function commonPrefix(items: string[]): string {
  if (items.length === 0) return '';
  let prefix = items[0];
  for (const item of items.slice(1)) {
    let index = 0;
    while (index < prefix.length && index < item.length && prefix[index].toLowerCase() === item[index].toLowerCase()) {
      index += 1;
    }
    prefix = prefix.slice(0, index);
    if (prefix.length === 0) break;
  }
  return prefix;
}

// ---- 共享写命令处理器 ----

function patchInterface(ctx: RunContext, patch: (iface: DeviceInterface, device: Device) => void): RunOutcome {
  const name = ctx.state.interfaceName;
  if (!name) return { output: err(ctx.vendor, '当前不在接口视图，请先执行 interface <端口>。') };
  if (!ctx.device.interfaces.some((iface) => iface.name === name)) {
    return { output: err(ctx.vendor, `接口 ${name} 不存在。`) };
  }
  const next = updateDevice(ctx.topology, ctx.deviceId, (device) => {
    const iface = device.interfaces.find((item) => item.name === name);
    if (iface) patch(iface, device);
  });
  return { topology: next };
}

function requireSwitch(ctx: RunContext): string[] | undefined {
  if (ctx.device.type !== 'switch') return err(ctx.vendor, '当前设备不是交换机，不支持二层端口命令。');
  return undefined;
}

function requireRouter(ctx: RunContext): string[] | undefined {
  if (ctx.device.type !== 'router') return err(ctx.vendor, '当前设备不是路由器，不支持三层路由命令。');
  return undefined;
}

const enterInterface = (ctx: RunContext): RunOutcome => {
  const canonical = canonicalPortName(ctx.device, ctx.args[0]);
  const exists = ctx.device.interfaces.some((iface) => iface.name === canonical);
  if (!exists) {
    const dot = /^[^.]+\.(\d+)$/.exec(canonical);
    if (dot && (Number(dot[1]) < 1 || Number(dot[1]) > 4094)) {
      return { output: err(ctx.vendor, `子接口 VLAN 号 ${dot[1]} 超出 1-4094 范围。`) };
    }
    const next = updateDevice(ctx.topology, ctx.deviceId, (device) => {
      ensureInterface(device, canonical);
    });
    return { view: 'interface', interfaceName: canonical, topology: next };
  }
  return { view: 'interface', interfaceName: canonical };
};

const renameDevice = (ctx: RunContext): RunOutcome => ({
  topology: updateDevice(ctx.topology, ctx.deviceId, (device) => {
    device.name = ctx.args[0];
  }),
});

const setIpAddress = (ctx: RunContext): RunOutcome => {
  const [ip, mask] = ctx.args;
  const prefix = maskToPrefix(mask);
  return patchInterface(ctx, (iface) => {
    iface.ip = ip;
    iface.mask = prefixToMask(prefix);
  });
};

const clearIpAddress = (ctx: RunContext): RunOutcome =>
  patchInterface(ctx, (iface) => {
    delete iface.ip;
    delete iface.mask;
  });

const setDot1q = (ctx: RunContext): RunOutcome => {
  const vid = Number(ctx.args[0]);
  return patchInterface(ctx, (iface) => {
    iface.vlanId = vid;
    iface.mode = 'routed';
    const parent = parentOf(iface.name);
    if (parent && !iface.parentInterface) iface.parentInterface = parent;
  });
};

const setPortMode = (mode: 'access' | 'trunk') => (ctx: RunContext): RunOutcome => {
  const blocked = requireSwitch(ctx);
  if (blocked) return { output: blocked };
  return patchInterface(ctx, (iface) => {
    iface.mode = mode;
    if (mode === 'access' && iface.pvid === undefined) iface.pvid = 1;
  });
};

const setAccessVlan = (ctx: RunContext): RunOutcome => {
  const blocked = requireSwitch(ctx);
  if (blocked) return { output: blocked };
  const vid = Number(ctx.args[0]);
  return patchInterface(ctx, (iface) => {
    iface.mode = 'access';
    iface.pvid = vid;
  });
};

const setTrunkVlans = (add: boolean) => (ctx: RunContext): RunOutcome => {
  const blocked = requireSwitch(ctx);
  if (blocked) return { output: blocked };
  const parsed = parseVlanList(ctx.args);
  if (!parsed) return { output: err(ctx.vendor, 'VLAN 列表为空或超出 1-4094 范围。') };
  return patchInterface(ctx, (iface) => {
    iface.mode = 'trunk';
    if (parsed.all) {
      if (!add) iface.allowedVlans = undefined;
      return;
    }
    const merged = add ? [...new Set([...(iface.allowedVlans ?? []), ...parsed.vlans])] : [...new Set(parsed.vlans)];
    iface.allowedVlans = merged.sort((x, y) => x - y);
  });
};

const bindAcl = (direction: 'inbound' | 'outbound') => (ctx: RunContext): RunOutcome => {
  const aclId = ctx.args[0];
  return patchInterface(ctx, (iface) => {
    if (direction === 'inbound') iface.inboundAclId = aclId;
    else iface.outboundAclId = aclId;
  });
};

const unbindAcl = (direction: 'inbound' | 'outbound') => (ctx: RunContext): RunOutcome =>
  patchInterface(ctx, (iface) => {
    if (direction === 'inbound') delete iface.inboundAclId;
    else delete iface.outboundAclId;
  });

const natOutboundInterface = (ctx: RunContext): RunOutcome => {
  const blocked = requireRouter(ctx);
  if (blocked) return { output: blocked };
  const name = ctx.state.view === 'interface' ? ctx.state.interfaceName : undefined;
  if (!name) return { output: err(ctx.vendor, '当前不在接口视图，请先执行 interface <端口>。') };
  const aclId = ctx.args[0];
  const next = updateDevice(ctx.topology, ctx.deviceId, (device) => {
    device.natOutbound = easyIp(device, name, aclId);
  });
  return { topology: next };
};

const natOutboundSystem = (ctx: RunContext): RunOutcome => {
  const blocked = requireRouter(ctx);
  if (blocked) return { output: blocked };
  const egress =
    ctx.device.interfaces.find((iface) => iface.ip && iface.name === ctx.device.natRequirement?.egressInterface) ??
    ctx.device.interfaces.find((iface) => iface.ip && !isPrivateIpv4(iface.ip)) ??
    ctx.device.interfaces.find((iface) => iface.ip);
  if (!egress) return { output: err(ctx.vendor, '设备上没有任何带 IP 的接口，无法开启出口 NAT。') };
  const aclId = ctx.args[0];
  const next = updateDevice(ctx.topology, ctx.deviceId, (device) => {
    device.natOutbound = easyIp(device, egress.name, aclId);
  });
  return { topology: next, output: [`Info: 已在出口 ${expandPortName(egress.name)} 开启 nat outbound ${aclId}。`] };
};

const disableNat = (ctx: RunContext): RunOutcome => {
  const blocked = requireRouter(ctx);
  if (blocked) return { output: blocked };
  if (!ctx.device.natOutbound) return { output: ['Info: 当前设备没有配置出口 NAT。'] };
  const name = ctx.state.view === 'interface' ? ctx.state.interfaceName : undefined;
  const current = ctx.device.natOutbound.egressInterface;
  if (name && current !== name && current !== parentOf(name)) {
    return { output: err(ctx.vendor, `出口 NAT 绑定在 ${current}，不是当前接口。`) };
  }
  const next = updateDevice(ctx.topology, ctx.deviceId, (device) => {
    device.natOutbound = undefined;
  });
  return { topology: next };
};

const enableOspf = (ctx: RunContext): RunOutcome => {
  const blocked = requireRouter(ctx);
  if (blocked) return { output: blocked };
  const process = ctx.args[0] ? Number(ctx.args[0]) : 1;
  const next = updateDevice(ctx.topology, ctx.deviceId, (device) => {
    device.ospfEnabled = true;
  });
  return { view: 'ospf', ospfProcess: process, topology: next };
};

const disableOspf = (ctx: RunContext): RunOutcome => {
  const blocked = requireRouter(ctx);
  if (blocked) return { output: blocked };
  const next = updateDevice(ctx.topology, ctx.deviceId, (device) => {
    device.ospfEnabled = false;
  });
  return { view: ctx.vendor === 'huawei' ? 'system' : 'config', topology: next };
};

const addStaticRoute = (ctx: RunContext): RunOutcome => {
  const blocked = requireRouter(ctx);
  if (blocked) return { output: blocked };
  const [network, mask, nextHop] = ctx.args;
  const destination = interfaceCidr(network, mask);
  const next = updateDevice(ctx.topology, ctx.deviceId, (device) => {
    upsertStaticRoute(device, destination, nextHop);
  });
  return { topology: next };
};

const deleteStaticRoute = (ctx: RunContext): RunOutcome => {
  const blocked = requireRouter(ctx);
  if (blocked) return { output: blocked };
  const [network, mask, nextHop] = ctx.args;
  const destination = interfaceCidr(network, mask);
  let removed = false;
  const next = updateDevice(ctx.topology, ctx.deviceId, (device) => {
    removed = removeStaticRouteFrom(device, destination, nextHop);
  });
  if (!removed) return { output: err(ctx.vendor, `路由表里没有 ${destination} 这条静态路由。`) };
  return { topology: next };
};

const huaweiAclRule = (ctx: RunContext): RunOutcome => {
  const aclId = ctx.state.aclId;
  if (!aclId) return { output: err(ctx.vendor, '当前不在 ACL 视图，请先执行 acl number <号>。') };
  const [seq, action, ...rest] = ctx.args;
  if (action !== 'permit' && action !== 'deny') {
    return { output: err(ctx.vendor, `动作 ${action} 非法，只能是 permit 或 deny。`) };
  }
  const tail = parseAclTail(rest);
  if (typeof tail === 'string') return { output: err(ctx.vendor, tail) };
  const next = updateDevice(ctx.topology, ctx.deviceId, (device) => {
    upsertAclRule(device, { id: seq, aclId, action, ...tail });
  });
  return { topology: next };
};

const huaweiUndoRule = (ctx: RunContext): RunOutcome => {
  const aclId = ctx.state.aclId;
  if (!aclId) return { output: err(ctx.vendor, '当前不在 ACL 视图，请先执行 acl number <号>。') };
  const seq = ctx.args[0];
  let removed = false;
  const next = updateDevice(ctx.topology, ctx.deviceId, (device) => {
    removed = removeAclRule(device, aclId, seq);
  });
  if (!removed) return { output: err(ctx.vendor, `ACL ${aclId} 中不存在规则 ${seq}。`) };
  return { topology: next };
};

/** Cisco 标准 ACL 直接写源地址，无华为 source 关键字。 */
function parseCiscoAclTail(tokens: string[]): AclTail | string {
  if (tokens.length && isIpv4(tokens[0])) return parseAclTail(['source', ...tokens]);
  return parseAclTail(tokens);
}

const ciscoAclRule = (ctx: RunContext): RunOutcome => {
  const [aclId, action, ...rest] = ctx.args;
  if (action !== 'permit' && action !== 'deny') {
    return { output: err(ctx.vendor, `动作 ${action} 非法，只能是 permit 或 deny。`) };
  }
  const tail = parseCiscoAclTail(rest);
  if (typeof tail === 'string') return { output: err(ctx.vendor, tail) };
  const next = updateDevice(ctx.topology, ctx.deviceId, (device) => {
    const existing = (device.acls ?? []).filter((rule) => rule.aclId === aclId);
    const maxSeq = existing.reduce((acc, rule) => Math.max(acc, numericId(rule.id)), 0);
    upsertAclRule(device, { id: String(maxSeq + 10), aclId, action, ...tail });
  });
  return { topology: next };
};

const ciscoRemoveAcl = (ctx: RunContext): RunOutcome => {
  const aclId = ctx.args[0];
  let removed = false;
  const next = updateDevice(ctx.topology, ctx.deviceId, (device) => {
    const all = device.acls ?? [];
    const filtered = all.filter((rule) => rule.aclId !== aclId);
    removed = filtered.length !== all.length;
    device.acls = filtered;
  });
  if (!removed) return { output: err(ctx.vendor, `ACL ${aclId} 不存在。`) };
  return { topology: next };
};

const ciscoRemoveAclRule = (ctx: RunContext): RunOutcome => {
  const [aclId, action, ...rest] = ctx.args;
  const tail = parseCiscoAclTail(rest);
  if (typeof tail === 'string') return { output: err(ctx.vendor, tail) };
  let removed = false;
  const next = updateDevice(ctx.topology, ctx.deviceId, (device) => {
    const all = device.acls ?? [];
    const filtered = all.filter(
      (rule) =>
        !(
          rule.aclId === aclId &&
          rule.action === action &&
          rule.srcCidr === tail.srcCidr &&
          rule.dstCidr === tail.dstCidr &&
          rule.protocol === tail.protocol &&
          rule.dstPort === tail.dstPort
        ),
    );
    removed = filtered.length !== all.length;
    device.acls = filtered;
  });
  if (!removed) return { output: err(ctx.vendor, `ACL ${aclId} 中没有匹配的规则。`) };
  return { topology: next };
};

const ciscoNat = (ctx: RunContext): RunOutcome => {
  const blocked = requireRouter(ctx);
  if (blocked) return { output: blocked };
  const [aclId, , rawPort] = ctx.args;
  const egress = canonicalPortName(ctx.device, rawPort);
  if (!ctx.device.interfaces.some((iface) => iface.name === egress)) {
    return { output: err(ctx.vendor, `接口 ${rawPort} 不存在。`) };
  }
  if (!ctx.device.acls?.some((rule) => rule.aclId === aclId && rule.action === 'permit')) {
    return { output: err(ctx.vendor, `ACL ${aclId} 缺少 permit 规则，请先配置 NAT 源网段。`) };
  }
  const next = updateDevice(ctx.topology, ctx.deviceId, (device) => {
    device.natOutbound = { egressInterface: egress, aclId };
  });
  return { topology: next };
};

const ciscoNoNat = (ctx: RunContext): RunOutcome => {
  const blocked = requireRouter(ctx);
  if (blocked) return { output: blocked };
  const [aclId, , rawPort] = ctx.args;
  const egress = canonicalPortName(ctx.device, rawPort);
  const nat = ctx.device.natOutbound;
  if (nat?.egressInterface !== egress || (nat.aclId && nat.aclId !== aclId)) {
    return { output: err(ctx.vendor, `出口 NAT 没有绑定在 ${rawPort} 上。`) };
  }
  const next = updateDevice(ctx.topology, ctx.deviceId, (device) => {
    device.natOutbound = undefined;
  });
  return { topology: next };
};

const hostSetIp = (ctx: RunContext): RunOutcome => {
  const [ip, mask, gateway] = ctx.args;
  const prefix = maskToPrefix(mask);
  const target = ctx.device.interfaces.find((iface) => iface.ip) ?? ctx.device.interfaces[0];
  if (!target) return { output: err(ctx.vendor, '本机没有任何网卡。') };
  const next = updateDevice(ctx.topology, ctx.deviceId, (device) => {
    const iface = device.interfaces.find((item) => item.name === target.name);
    if (!iface) return;
    iface.ip = ip;
    iface.mask = prefixToMask(prefix);
    iface.gateway = gateway;
  });
  return { topology: next };
};

// ---- 华为 VRP ----

/** 只读诊断命令：VRP 在任意视图下都能执行 display / ping / tracert */
const HUAWEI_SHOW: CmdSpec[] = [
  {
    words: ['display', 'ip', 'routing-table'],
    desc: '查看路由表',
    run: ({ topology, device }) => ({ output: huaweiRoutingTable(topology, device) }),
  },
  {
    words: ['display', 'ip', 'interface', 'brief'],
    desc: '查看接口 IP 与链路状态',
    run: ({ topology, device }) => ({ output: huaweiInterfaceBrief(topology, device) }),
  },
  { words: ['display', 'acl', 'all'], desc: '查看全部 ACL 规则与绑定', run: ({ device }) => ({ output: huaweiAclLines(device) }) },
  { words: ['display', 'vlan'], desc: '查看 VLAN 信息', run: ({ device }) => ({ output: huaweiVlanLines(device) }) },
  {
    words: ['display', 'current-configuration'],
    desc: '查看当前生效配置',
    run: ({ device }) => ({ output: configLines(device, 'huawei') }),
  },
  {
    words: ['ping'],
    args: [{ name: 'ip', kind: 'ip' }],
    desc: 'Ping 目标地址',
    run: ({ topology, device, args }) => ({ output: pingLines(topology, device, args[0], 'huawei') }),
  },
  {
    words: ['tracert'],
    args: [{ name: 'ip', kind: 'ip' }],
    desc: '跟踪到目标的路径',
    run: ({ topology, device, args }) => ({ output: tracertLines(topology, device, args[0], 'huawei') }),
  },
];

const HUAWEI_USER: CmdSpec[] = [
  { words: ['system-view'], desc: '进入系统视图', run: () => ({ view: 'system' }) },
  ...HUAWEI_SHOW,
  { words: ['quit'], desc: '返回上一级视图（已在用户视图）', run: () => ({}) },
  { words: ['return'], desc: '回到用户视图', run: () => ({ view: 'user' }) },
];

const HUAWEI_SYSTEM: CmdSpec[] = [
  { words: ['quit'], desc: '返回用户视图', run: () => ({ view: 'user' }) },
  { words: ['return'], desc: '回到用户视图', run: () => ({ view: 'user' }) },
  ...HUAWEI_SHOW,
  { words: ['sysname'], args: [{ name: 'name', kind: 'word' }], desc: '修改设备名', run: renameDevice },
  {
    words: ['interface'],
    args: [{ name: 'port', kind: 'interface' }],
    desc: '进入接口视图（端口不存在时自动创建）',
    run: enterInterface,
  },
  {
    words: ['acl', 'number'],
    args: [{ name: 'aclId', kind: 'number' }],
    desc: '进入 ACL 视图',
    run: ({ args }) => ({ view: 'acl', aclId: args[0] }),
  },
  {
    words: ['ospf'],
    args: [{ name: 'process', kind: 'number', optional: true }],
    desc: '开启 OSPF 并进入 OSPF 视图',
    run: enableOspf,
  },
  { words: ['undo', 'ospf'], desc: '关闭 OSPF', run: disableOspf },
  {
    words: ['ip', 'route-static'],
    args: [
      { name: 'network', kind: 'ip' },
      { name: 'mask', kind: 'mask' },
      { name: 'nextHop', kind: 'ip' },
    ],
    desc: '配置静态路由',
    run: addStaticRoute,
  },
  {
    words: ['undo', 'ip', 'route-static'],
    args: [
      { name: 'network', kind: 'ip' },
      { name: 'mask', kind: 'mask' },
      { name: 'nextHop', kind: 'ip', optional: true },
    ],
    desc: '删除静态路由',
    run: deleteStaticRoute,
  },
  {
    words: ['nat', 'outbound'],
    args: [{ name: 'aclId', kind: 'number' }],
    desc: '在公网出口开启 Easy IP',
    run: natOutboundSystem,
  },
  { words: ['undo', 'nat', 'outbound'], desc: '关闭出口 NAT', run: disableNat },
];

const HUAWEI_INTERFACE: CmdSpec[] = [
  { words: ['quit'], desc: '返回系统视图', run: () => ({ view: 'system' }) },
  { words: ['return'], desc: '回到用户视图', run: () => ({ view: 'user' }) },
  ...HUAWEI_SHOW,
  {
    words: ['ip', 'address'],
    args: [
      { name: 'ip', kind: 'ip' },
      { name: 'mask', kind: 'mask' },
    ],
    desc: '配置接口 IP 与掩码',
    run: setIpAddress,
  },
  { words: ['undo', 'ip', 'address'], desc: '删除接口 IP', run: clearIpAddress },
  {
    words: ['dot1q', 'termination', 'vid'],
    args: [{ name: 'vid', kind: 'vlan' }],
    desc: '子接口绑定 VLAN（单臂路由）',
    run: setDot1q,
  },
  { words: ['port', 'link-type', 'access'], desc: '端口模式设为 access', run: setPortMode('access') },
  { words: ['port', 'link-type', 'trunk'], desc: '端口模式设为 trunk', run: setPortMode('trunk') },
  {
    words: ['port', 'default', 'vlan'],
    args: [{ name: 'vid', kind: 'vlan' }],
    desc: 'access 口划入指定 VLAN',
    run: setAccessVlan,
  },
  {
    words: ['port', 'trunk', 'allow-pass', 'vlan'],
    args: [{ name: 'vlans', kind: 'vlanList', variadic: true }],
    desc: '覆盖设置 trunk 允许的 VLAN',
    run: setTrunkVlans(false),
  },
  {
    words: ['port', 'trunk', 'allow-pass', 'vlan', 'add'],
    args: [{ name: 'vlans', kind: 'vlanList', variadic: true }],
    desc: '追加 trunk 允许的 VLAN',
    run: setTrunkVlans(true),
  },
  {
    words: ['nat', 'outbound'],
    args: [{ name: 'aclId', kind: 'number' }],
    desc: '在本接口开启 Easy IP',
    run: natOutboundInterface,
  },
  { words: ['undo', 'nat', 'outbound'], desc: '关闭本接口的出口 NAT', run: disableNat },
  {
    words: ['traffic-filter', 'inbound', 'acl'],
    args: [{ name: 'aclId', kind: 'number' }],
    desc: '入方向绑定 ACL',
    run: bindAcl('inbound'),
  },
  {
    words: ['traffic-filter', 'outbound', 'acl'],
    args: [{ name: 'aclId', kind: 'number' }],
    desc: '出方向绑定 ACL',
    run: bindAcl('outbound'),
  },
  { words: ['undo', 'traffic-filter', 'inbound'], desc: '解除入方向 ACL 绑定', run: unbindAcl('inbound') },
  { words: ['undo', 'traffic-filter', 'outbound'], desc: '解除出方向 ACL 绑定', run: unbindAcl('outbound') },
];

const HUAWEI_ACL: CmdSpec[] = [
  { words: ['quit'], desc: '返回系统视图', run: () => ({ view: 'system' }) },
  { words: ['return'], desc: '回到用户视图', run: () => ({ view: 'user' }) },
  ...HUAWEI_SHOW,
  {
    words: ['rule'],
    args: [
      { name: 'seq', kind: 'number' },
      { name: 'action', kind: 'word' },
      { name: 'condition', kind: 'word', variadic: true, optional: true },
    ],
    desc: '新增 / 覆盖一条规则',
    run: huaweiAclRule,
  },
  { words: ['undo', 'rule'], args: [{ name: 'seq', kind: 'number' }], desc: '删除一条规则', run: huaweiUndoRule },
];

const HUAWEI_OSPF: CmdSpec[] = [
  { words: ['quit'], desc: '返回系统视图', run: () => ({ view: 'system' }) },
  { words: ['return'], desc: '回到用户视图', run: () => ({ view: 'user' }) },
  ...HUAWEI_SHOW,
  {
    words: ['area'],
    args: [{ name: 'areaId', kind: 'word' }],
    desc: '进入区域（NetLab AI 固定 area 0）',
    run: () => ({ output: ['Info: NetLab AI 简化 OSPF 固定使用 area 0.0.0.0，已忽略区域切换。'] }),
  },
  {
    words: ['network'],
    args: [
      { name: 'network', kind: 'ip' },
      { name: 'wildcard', kind: 'wildcard' },
    ],
    desc: '宣告网段',
    run: ({ args }) => {
      const prefix = wildcardToPrefix(args[1]);
      return {
        output: [
          `Info: 已宣告 ${interfaceCidr(args[0], prefix === undefined ? '255.255.255.0' : prefixToMask(prefix))}（简化 OSPF 自动宣告所有带 IP 的接口）。`,
        ],
      };
    },
  },
  { words: ['undo', 'ospf'], desc: '关闭 OSPF', run: disableOspf },
];

// ---- 思科 IOS ----

const CISCO_SHOW: CmdSpec[] = [
  {
    words: ['show', 'ip', 'route'],
    desc: '查看路由表',
    run: ({ topology, device }) => ({ output: ciscoRoutingTable(topology, device) }),
  },
  {
    words: ['show', 'ip', 'interface', 'brief'],
    desc: '查看接口 IP 与链路状态',
    run: ({ topology, device }) => ({ output: ciscoInterfaceBrief(topology, device) }),
  },
  { words: ['show', 'access-lists'], desc: '查看全部 ACL 规则与绑定', run: ({ device }) => ({ output: ciscoAclLines(device) }) },
  { words: ['show', 'vlan', 'brief'], desc: '查看 VLAN 信息', run: ({ device }) => ({ output: ciscoVlanLines(device) }) },
  {
    words: ['show', 'running-config'],
    desc: '查看当前生效配置',
    run: ({ device }) => ({ output: configLines(device, 'cisco') }),
  },
  {
    words: ['ping'],
    args: [{ name: 'ip', kind: 'ip' }],
    desc: 'Ping 目标地址',
    run: ({ topology, device, args }) => ({ output: pingLines(topology, device, args[0], 'cisco') }),
  },
  {
    words: ['traceroute'],
    args: [{ name: 'ip', kind: 'ip' }],
    desc: '跟踪到目标的路径',
    run: ({ topology, device, args }) => ({ output: tracertLines(topology, device, args[0], 'cisco') }),
  },
  {
    words: ['tracert'],
    args: [{ name: 'ip', kind: 'ip' }],
    desc: '跟踪到目标的路径',
    run: ({ topology, device, args }) => ({ output: tracertLines(topology, device, args[0], 'cisco') }),
  },
];

const CISCO_USER: CmdSpec[] = [
  { words: ['enable'], desc: '进入特权模式', run: () => ({ view: 'privileged' }) },
  ...CISCO_SHOW,
  { words: ['exit'], desc: '退出（已是最外层）', run: () => ({}) },
];

const CISCO_PRIVILEGED: CmdSpec[] = [
  { words: ['configure', 'terminal'], desc: '进入全局配置模式', run: () => ({ view: 'config' }) },
  { words: ['disable'], desc: '回到用户模式', run: () => ({ view: 'user' }) },
  { words: ['exit'], desc: '回到用户模式', run: () => ({ view: 'user' }) },
  { words: ['end'], desc: '回到特权模式', run: () => ({ view: 'privileged' }) },
  ...CISCO_SHOW,
];

const CISCO_CONFIG: CmdSpec[] = [
  { words: ['exit'], desc: '回到特权模式', run: () => ({ view: 'privileged' }) },
  { words: ['end'], desc: '回到特权模式', run: () => ({ view: 'privileged' }) },
  { words: ['hostname'], args: [{ name: 'name', kind: 'word' }], desc: '修改设备名', run: renameDevice },
  {
    words: ['interface'],
    args: [{ name: 'port', kind: 'interface' }],
    desc: '进入接口配置模式（端口不存在时自动创建）',
    run: enterInterface,
  },
  {
    words: ['router', 'ospf'],
    args: [{ name: 'process', kind: 'number', optional: true }],
    desc: '开启 OSPF 并进入路由配置模式',
    run: enableOspf,
  },
  {
    words: ['no', 'router', 'ospf'],
    args: [{ name: 'process', kind: 'number', optional: true }],
    desc: '关闭 OSPF',
    run: disableOspf,
  },
  {
    words: ['ip', 'route'],
    args: [
      { name: 'network', kind: 'ip' },
      { name: 'mask', kind: 'mask' },
      { name: 'nextHop', kind: 'ip' },
    ],
    desc: '配置静态路由',
    run: addStaticRoute,
  },
  {
    words: ['no', 'ip', 'route'],
    args: [
      { name: 'network', kind: 'ip' },
      { name: 'mask', kind: 'mask' },
      { name: 'nextHop', kind: 'ip', optional: true },
    ],
    desc: '删除静态路由',
    run: deleteStaticRoute,
  },
  {
    words: ['access-list'],
    args: [
      { name: 'aclId', kind: 'number' },
      { name: 'action', kind: 'word' },
      { name: 'condition', kind: 'word', variadic: true, optional: true },
    ],
    desc: '新增一条 ACL 规则',
    run: ciscoAclRule,
  },
  { words: ['no', 'access-list'], args: [{ name: 'aclId', kind: 'number' }], desc: '删除整个 ACL', run: ciscoRemoveAcl },
  {
    words: ['no', 'access-list'],
    args: [
      { name: 'aclId', kind: 'number' },
      { name: 'action', kind: 'word' },
      { name: 'condition', kind: 'word', variadic: true, optional: true },
    ],
    desc: '删除一条匹配的 ACL 规则',
    run: ciscoRemoveAclRule,
  },
  {
    words: ['ip', 'nat', 'inside', 'source', 'list'],
    args: [
      { name: 'aclId', kind: 'number' },
      { name: 'interface', kind: 'literal', value: 'interface' },
      { name: 'port', kind: 'interface' },
      { name: 'overload', kind: 'literal', value: 'overload' },
    ],
    desc: '开启出口 NAT（PAT / overload）',
    run: ciscoNat,
  },
  {
    words: ['no', 'ip', 'nat', 'inside', 'source', 'list'],
    args: [
      { name: 'aclId', kind: 'number' },
      { name: 'interface', kind: 'literal', value: 'interface' },
      { name: 'port', kind: 'interface' },
      { name: 'overload', kind: 'literal', value: 'overload' },
    ],
    desc: '关闭出口 NAT',
    run: ciscoNoNat,
  },
];

const CISCO_INTERFACE: CmdSpec[] = [
  { words: ['exit'], desc: '回到全局配置模式', run: () => ({ view: 'config' }) },
  { words: ['end'], desc: '回到特权模式', run: () => ({ view: 'privileged' }) },
  {
    words: ['ip', 'address'],
    args: [
      { name: 'ip', kind: 'ip' },
      { name: 'mask', kind: 'mask' },
    ],
    desc: '配置接口 IP 与掩码',
    run: setIpAddress,
  },
  { words: ['no', 'ip', 'address'], desc: '删除接口 IP', run: clearIpAddress },
  {
    words: ['encapsulation', 'dot1q'],
    args: [{ name: 'vid', kind: 'vlan' }],
    desc: '子接口绑定 VLAN（单臂路由）',
    run: setDot1q,
  },
  { words: ['switchport', 'mode', 'access'], desc: '端口模式设为 access', run: setPortMode('access') },
  { words: ['switchport', 'mode', 'trunk'], desc: '端口模式设为 trunk', run: setPortMode('trunk') },
  {
    words: ['switchport', 'access', 'vlan'],
    args: [{ name: 'vid', kind: 'vlan' }],
    desc: 'access 口划入指定 VLAN',
    run: setAccessVlan,
  },
  {
    words: ['switchport', 'trunk', 'allowed', 'vlan'],
    args: [{ name: 'vlans', kind: 'vlanList', variadic: true }],
    desc: '覆盖设置 trunk 允许的 VLAN',
    run: setTrunkVlans(false),
  },
  {
    words: ['switchport', 'trunk', 'allowed', 'vlan', 'add'],
    args: [{ name: 'vlans', kind: 'vlanList', variadic: true }],
    desc: '追加 trunk 允许的 VLAN',
    run: setTrunkVlans(true),
  },
  {
    words: ['ip', 'access-group'],
    args: [
      { name: 'aclId', kind: 'number' },
      { name: 'direction', kind: 'literal', value: 'in' },
    ],
    desc: '入方向绑定 ACL',
    run: bindAcl('inbound'),
  },
  {
    words: ['ip', 'access-group'],
    args: [
      { name: 'aclId', kind: 'number' },
      { name: 'direction', kind: 'literal', value: 'out' },
    ],
    desc: '出方向绑定 ACL',
    run: bindAcl('outbound'),
  },
  {
    words: ['no', 'ip', 'access-group'],
    args: [
      { name: 'aclId', kind: 'number' },
      { name: 'direction', kind: 'literal', value: 'in' },
    ],
    desc: '解除入方向 ACL 绑定',
    run: unbindAcl('inbound'),
  },
  {
    words: ['no', 'ip', 'access-group'],
    args: [
      { name: 'aclId', kind: 'number' },
      { name: 'direction', kind: 'literal', value: 'out' },
    ],
    desc: '解除出方向 ACL 绑定',
    run: unbindAcl('outbound'),
  },
];

const CISCO_ROUTER: CmdSpec[] = [
  { words: ['exit'], desc: '回到全局配置模式', run: () => ({ view: 'config' }) },
  { words: ['end'], desc: '回到特权模式', run: () => ({ view: 'privileged' }) },
  {
    words: ['network'],
    args: [
      { name: 'network', kind: 'ip' },
      { name: 'wildcard', kind: 'wildcard' },
      { name: 'area', kind: 'literal', value: 'area' },
      { name: 'areaId', kind: 'word' },
    ],
    desc: '宣告网段',
    run: ({ args }) => {
      const prefix = wildcardToPrefix(args[1]);
      return {
        output: [
          `Info: 已宣告 ${interfaceCidr(args[0], prefix === undefined ? '255.255.255.0' : prefixToMask(prefix))}（简化 OSPF 自动宣告所有带 IP 的接口）。`,
        ],
      };
    },
  },
];

// ---- PC / Server 终端 ----

const HOST_COMMANDS: CmdSpec[] = [
  { words: ['ipconfig'], desc: '查看本机 IP / 掩码 / 网关', run: ({ device }) => ({ output: ipconfigLines(device) }) },
  {
    words: ['ping'],
    args: [{ name: 'ip', kind: 'ip' }],
    desc: 'Ping 目标地址',
    run: ({ topology, device, args, vendor }) => ({ output: pingLines(topology, device, args[0], vendor) }),
  },
  {
    words: ['tracert'],
    args: [{ name: 'ip', kind: 'ip' }],
    desc: '跟踪到目标的路径',
    run: ({ topology, device, args, vendor }) => ({ output: tracertLines(topology, device, args[0], vendor) }),
  },
  {
    words: ['traceroute'],
    args: [{ name: 'ip', kind: 'ip' }],
    desc: '跟踪到目标的路径',
    run: ({ topology, device, args, vendor }) => ({ output: tracertLines(topology, device, args[0], vendor) }),
  },
  {
    words: ['set', 'ip'],
    args: [
      { name: 'ip', kind: 'ip' },
      { name: 'mask', kind: 'mask' },
      { name: 'gateway', kind: 'ip' },
    ],
    desc: '设置本机 IP / 掩码 / 默认网关',
    run: hostSetIp,
  },
  {
    words: ['help'],
    desc: '查看可用命令',
    run: () => ({
      output: [
        '  ipconfig                              查看本机 IP 配置',
        '  ping <ip>                             Ping 目标地址',
        '  tracert <ip>                          跟踪到目标的路径',
        '  set ip <ip> <mask> <gateway>          设置本机 IP / 掩码 / 网关',
        '  help                                  查看可用命令',
      ],
    }),
  },
];

function tableFor(state: CliSessionState, device: Device): CmdSpec[] {
  if (device.type === 'pc' || device.type === 'server') return HOST_COMMANDS;
  if (state.vendor === 'huawei') {
    switch (state.view) {
      case 'system':
        return HUAWEI_SYSTEM;
      case 'interface':
        return HUAWEI_INTERFACE;
      case 'acl':
        return HUAWEI_ACL;
      case 'ospf':
        return HUAWEI_OSPF;
      default:
        return HUAWEI_USER;
    }
  }
  switch (state.view) {
    case 'privileged':
      return CISCO_PRIVILEGED;
    case 'config':
      return CISCO_CONFIG;
    case 'interface':
      return CISCO_INTERFACE;
    case 'ospf':
      return CISCO_ROUTER;
    default:
      return CISCO_USER;
  }
}

/**
 * 解析输入对应的命令表。
 * 思科配置模式下支持真机的 `do <EXEC 命令>` 前缀（如 do show ip route）。
 */
function specsForInput(
  state: CliSessionState,
  device: Device,
  tokens: string[],
): { specs: CmdSpec[]; tokens: string[]; prefix: string } {
  const isCiscoConfig =
    state.vendor === 'cisco' && (state.view === 'config' || state.view === 'interface' || state.view === 'ospf');
  if (isCiscoConfig && tokens[0]?.toLowerCase() === 'do') {
    return { specs: tableFor({ ...state, view: 'privileged' }, device), tokens: tokens.slice(1), prefix: 'do ' };
  }
  return { specs: tableFor(state, device), tokens, prefix: '' };
}

// ------------------------------------------------------------------
// 对外 API
// ------------------------------------------------------------------

/** 新建一个 CLI 会话：默认停在用户视图 / 用户模式 */
export function createCliSession(vendor: CliVendor, deviceName: string): CliSessionState {
  return { vendor, deviceName, view: 'user' };
}

/** 当前状态对应的真机提示符 */
export function cliPrompt(state: CliSessionState): string {
  const name = state.deviceName;
  if (state.vendor === 'huawei') {
    switch (state.view) {
      case 'system':
        return `[${name}]`;
      case 'interface':
        return `[${name}-${expandPortName(state.interfaceName ?? '')}]`;
      case 'acl': {
        const number = numericAclId(state.aclId ?? '', 3000);
        return `[${name}-acl-${number >= 3000 ? 'adv' : 'basic'}-${state.aclId ?? number}]`;
      }
      case 'ospf':
        return `[${name}-ospf-${state.ospfProcess ?? 1}]`;
      default:
        return `<${name}>`;
    }
  }
  switch (state.view) {
    case 'privileged':
      return `${name}#`;
    case 'config':
      return `${name}(config)#`;
    case 'interface':
      return `${name}(config-if)#`;
    case 'ospf':
      return `${name}(config-router)#`;
    default:
      return `${name}>`;
  }
}

/**
 * 执行一条 CLI 命令。
 * 只读命令返回实时拓扑的诊断输出；写配置命令额外返回不可变的新拓扑。
 */
export function executeCliCommand(
  state: CliSessionState,
  input: string,
  topology: Topology,
  deviceId: string,
): CliExecutionResult {
  const device = topology.devices.find((item) => item.id === deviceId);
  const base: CliSessionState = { ...state, deviceName: device?.name ?? state.deviceName };

  const done = (
    output: string[],
    patch: Partial<CliSessionState> = {},
    updatedTopology?: Topology,
  ): CliExecutionResult => {
    const nextState: CliSessionState = { ...base, ...patch };
    if (updatedTopology) {
      const updated = updatedTopology.devices.find((item) => item.id === deviceId);
      if (updated) nextState.deviceName = updated.name;
    }
    return {
      state: nextState,
      output,
      prompt: cliPrompt(nextState),
      updatedTopology,
      changed: updatedTopology !== undefined,
    };
  };

  if (!device) return done(err(base.vendor, `设备 ${deviceId} 不存在。`));

  const trimmed = input.trim();
  if (!trimmed) return done([]);

  // ? 上下文帮助：无论在哪个视图都立即可用
  if (trimmed.includes('?')) {
    const raw = trimmed.replace(/\?+$/, '');
    const endsWithSpace = raw.length === 0 || /\s$/.test(raw);
    const rawTokens = raw.trim().length === 0 ? [] : raw.trim().split(/\s+/);
    const resolved = specsForInput(base, device, rawTokens);
    const tokens = resolved.tokens;
    const completed = endsWithSpace ? tokens : tokens.slice(0, -1);
    const last = endsWithSpace ? '' : (tokens[tokens.length - 1] ?? '');
    return done(helpLines(resolved.specs, completed, last, device));
  }

  const { specs, tokens } = specsForInput(base, device, trimmed.split(/\s+/));
  const matches = specs
    .map((spec) => ({ spec, args: matchSpec(spec, tokens) }))
    .filter((item): item is { spec: CmdSpec; args: string[] } => item.args !== null);

  if (matches.length === 0) return done(errorLines(base.vendor, diagnoseFailure(specs, tokens)));
  if (matches.length > 1) return done(errorLines(base.vendor, 'ambiguous'));

  let outcome: RunOutcome;
  try {
    outcome = matches[0].spec.run({
      state: base,
      args: matches[0].args,
      topology,
      device,
      deviceId,
      vendor: base.vendor,
    });
  } catch {
    return done(errorLines(base.vendor, 'unrecognized'));
  }

  const patch: Partial<CliSessionState> = {};
  if (outcome.view !== undefined) patch.view = outcome.view;
  if (outcome.interfaceName !== undefined) patch.interfaceName = outcome.interfaceName;
  if (outcome.aclId !== undefined) patch.aclId = outcome.aclId;
  if (outcome.ospfProcess !== undefined) patch.ospfProcess = outcome.ospfProcess;

  return done(outcome.output ?? [], patch, outcome.topology);
}

/** Tab 自动补全：返回补全后的输入与候选词列表 */
export function completeCliInput(
  state: CliSessionState,
  partial: string,
  topology: Topology,
  deviceId: string,
): CliCompletion {
  const device = topology.devices.find((item) => item.id === deviceId);
  if (!device) return { completed: partial, candidates: [] };

  const endsWithSpace = /\s$/.test(partial);
  const rawTokens = partial.trim().length === 0 ? [] : partial.trim().split(/\s+/);
  const { specs, tokens, prefix } = specsForInput(state, device, rawTokens);
  const completed = endsWithSpace ? tokens : tokens.slice(0, -1);
  const last = endsWithSpace ? '' : (tokens[tokens.length - 1] ?? '');

  const { keywords, values } = collectCandidates(specs, completed, device);
  const lower = last.toLowerCase();
  const candidates = [
    ...keywords.filter((word) => word.toLowerCase().startsWith(lower)),
    ...values.filter((value) => matchesPort(value, last)),
  ].sort((a, b) => a.localeCompare(b));

  if (candidates.length === 0) return { completed: partial, candidates: [] };

  const head = `${prefix}${completed.join(' ')}`;
  if (candidates.length === 1) {
    return { completed: `${head ? `${head} ` : ''}${candidates[0]} `, candidates };
  }

  const shared = commonPrefix(candidates);
  if (shared.length > last.length) {
    return { completed: `${head ? `${head} ` : ''}${shared}`, candidates };
  }
  return { completed: partial, candidates };
}
