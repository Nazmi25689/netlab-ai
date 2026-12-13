import { campusNat } from '../scenarios/campusNat';
import { simulatePing } from './simulator';
import { ports } from '../scenarios/campusPlan';
import { devices, hosts, vlans, type Table } from '../scenarios/campusPlan';
type Section = { head: string; cmd: string };
export type Finding = Section & { device: string; reason: string; fix: string; verify: string };
const clean = (s: string) =>
  s
    .trim()
    .replace(/\s+/g, ' ')
    .replace(
      /\b(Fa|Gi|Se)(?=\d)/gi,
      (m) => ({ fa: 'FastEthernet', gi: 'GigabitEthernet', se: 'Serial' })[m.toLowerCase()]!,
    )
    .toLowerCase();
export function redact(raw: string) {
  return raw.replace(/^.*\b(?:password|secret|community|key-string|pre-shared-key)\b.*$/gim, (line) => {
    const user = line.match(/^\s*username\s+\S+\s+(?:password|secret)\b/i);
    return user ? user[0] + ' [已隐藏]' : '! [已隐藏]';
  });
}
function sections(raw: string) {
  const rows: Section[] = [];
  let head = '';
  for (const original of raw.split(/\r?\n/)) {
    const line = original.trim().replace(/\s+/g, ' ');
    if (!line) continue;
    if (/^(?:!|exit$|end$)/i.test(line)) {
      head = '';
      continue;
    }
    if (/^(interface |ip dhcp pool |router ospf |vlan \d)/i.test(line)) {
      head = line;
      rows.push({ head, cmd: '' });
      continue;
    }
    if (
      /^(hostname |username |ip route |ip nat inside source |ip dhcp excluded-address |access-list )/i.test(
        line,
      )
    )
      head = '';
    rows.push({ head, cmd: line });
  }
  return rows;
}
export function audit(device: string, expected: string, raw: string, live = false) {
  const actual = sections(raw);
  const issues: Finding[] = [];
  const identified = actual.find((x) => /^hostname /i.test(x.cmd))?.cmd.split(' ')[1];
  const trusted = !live || identified?.toUpperCase() === device;
  const seen = new Set<string>();
  for (const { head, cmd } of sections(expected)) {
    const h = clean(head),
      c = clean(cmd);
    const group = actual.filter((x) => clean(x.head) === h);
    const lines = group.map((x) => clean(x.cmd));
    const check = (p: string) => lines.some((x) => x.startsWith(p));
    let reason = '',
      fix = cmd;
    let verify = h.startsWith('interface') ? 'show interfaces ' + head.slice(10) : 'show running-config';
    if (h.startsWith('router')) verify = 'show ip ospf neighbor';
    if (h.startsWith('ip dhcp') || c.includes('dhcp')) verify = 'show ip dhcp binding';
    if (c.includes('nat') || c.includes('access-list'))
      verify = 'ping 222.222.222.192  (PC0)\nshow ip nat translations  (R3)';
    if (c.startsWith('ip route')) verify = 'show ip route';
    if (c.startsWith('switchport'))
      verify = c.includes('trunk') ? 'show interfaces trunk' : 'show vlan brief';
    if (c.startsWith('username ')) {
      const user = actual.find((x) => clean(x.cmd).startsWith(c.split(' ').slice(0, 2).join(' ') + ' '));
      if (user && (live || /^username \S+ password \S+$/.test(user.cmd))) continue;
      reason = '请核对对端主机名和两端 CHAP 共享口令';
      fix = '';
    } else if (!cmd) {
      if (group.length) continue;
      if (live && h.startsWith('vlan ')) continue; // VLAN database may not appear in running-config
      reason = '未找到配置段，请核对设备和接口映射';
      fix = '';
    } else if (c === 'no shutdown') {
      if (!lines.includes('shutdown') && (live || lines.includes(c))) continue;
      reason = '检查接口是否已启用';
    } else if (lines.includes(c) && !(c === 'ip nat outside' && lines.includes('ip nat inside'))) continue;
    else if (c === 'ip nat outside' && !lines.includes('ip nat inside'))
      reason = 'R3 外口缺少 NAT 标记，内网源地址可能无法转换';
    else if (c === 'ip nat inside' && !lines.includes('ip nat outside')) reason = 'R3 内口缺少 NAT 标记';
    else {
      reason = h.startsWith('router')
        ? '检查区域、网段和默认路由发布'
        : h.startsWith('ip dhcp')
          ? '地址池与网关规划不符'
          : c.includes('ppp')
            ? '核对两端 PPP 封装和 CHAP 认证'
            : c.includes('vlan')
              ? '检查 VLAN 归属与 Trunk 放行列表'
              : '与参考配置不同，请核对等效写法';
      if (live || check(c.split(' ').slice(0, 2).join(' '))) fix = '';
    }
    if (head && !group.length && cmd) continue;
    if (seen.has(h + c)) continue;
    seen.add(h + c);
    if (c.startsWith('username')) fix = '';
    issues.push({
      device,
      head,
      cmd: c.startsWith('username') ? 'username ' + cmd.split(' ')[1] + ' password …' : cmd,
      reason,
      verify,
      fix: fix && trusted ? ['configure terminal', head, fix, 'end'].filter(Boolean).join('\n') : '',
    });
  }
  return issues;
}
export function runtime(output: string, port: string) {
  const results: string[] = [];
  for (const line of output.split('\n')) {
    const m = line
      .trim()
      .match(/^(\S+)\s+(?:unassigned|[\d.]+)\s+YES\s+\S+\s+(administratively down|down|up)\s+(down|up)$/i);
    if (m && clean(m[1]) === clean(port)) results.push(m[2] + '/' + m[3]);
    const detail = line.match(/^(\S+) is (up|administratively down|down), line protocol is (up|down)/i);
    if (detail && clean(detail[1]) === clean(port)) results.push(detail[2] + '/' + detail[3]);
  }
  return results.at(-1)?.toLowerCase() ?? '';
}
// Compile the fixed campus exercise to the existing bidirectional packet engine.
// Only install IA/default routes after the two area-0 peer pairs agree.
export function simulate(reference: Table, current: Table, prefix: string, map = ports) {
  const issues = devices.flatMap((d) => audit(d, reference[d], current[d]));
  const topo = structuredClone(campusNat.topology);
  const device = (id: string) => topo.devices.find((d) => d.id === id)!;
  const rows = Object.fromEntries(devices.map((d) => [d, sections(current[d])]));
  const has = (d: string, head: string, cmd: string) =>
    rows[d].some((x) => clean(x.head) === clean(head) && clean(x.cmd) === clean(cmd));
  const area = (d: string, n: number, id: number) =>
    has(d, 'router ospf 1', 'network ' + prefix + '.' + n + '.0 0.0.0.255 area ' + id);
  const backbone = area('R1', 100, 0) && area('R2', 100, 0) && area('R2', 200, 0) && area('R3', 200, 0);
  const advertised =
    backbone &&
    has('R3', 'router ospf 1', 'default-information originate') &&
    has('R3', '', 'ip route 0.0.0.0 0.0.0.0 ' + prefix + '.255.2');
  const peerKey = (d: string, p: string) =>
    rows[d]
      .find((x) => x.cmd.startsWith('username ' + p + ' password '))
      ?.cmd.split(' ')
      .at(-1);
  const key = peerKey('R4', 'R5');
  const ppp =
    !!key &&
    key === peerKey('R5', 'R4') &&
    ['R4', 'R5'].every((d) => {
      const h = 'interface ' + map[d === 'R4' ? 'R4-R5' : 'R5-R4'];
      return has(d, h, 'encapsulation ppp') && has(d, h, 'ppp authentication chap') && !has(d, h, 'shutdown');
    });
  if (!ppp && !issues.some((f) => f.device === 'R4' || f.device === 'R5')) {
    issues.push({
      device: 'R4',
      head: 'PPP / CHAP',
      cmd: '',
      reason: 'R4 和 R5 的共享口令不一致',
      fix: '',
      verify: 'show interfaces ' + map['R4-R5'],
    });
  }
  // The old canvas has different port labels. Resolve each endpoint by its peer.
  const name = (id: string) => (id === 'switch0' ? 'SW0' : id.toUpperCase());
  for (const link of topo.links) {
    for (const [a, b] of [
      [link.source, link.target],
      [link.target, link.source],
    ]) {
      const d = name(a.deviceId),
        port = map[d + '-' + name(b.deviceId)];
      if (!d.startsWith('R')) continue;
      const iface = device(a.deviceId).interfaces.find((f) => f.name === a.port)!;
      iface.ip = rows[d]
        .find((x) => clean(x.head) === clean('interface ' + port) && /^ip address /i.test(x.cmd))
        ?.cmd.split(' ')[2];
    }
  }
  for (const id of ['r1', 'r2', 'r3', 'r4', 'r5']) {
    const r = device(id);
    r.ospfEnabled = false;
    r.staticRoutes = rows[name(id)].flatMap(({ cmd }) => {
      const m = cmd.match(/^ip route ([\d.]+) (0\.0\.0\.0|255\.255\.255\.0) ([\d.]+)$/i);
      return m ? [{ destination: m[1] + (m[2] === '0.0.0.0' ? '/0' : '/24'), nextHop: m[3] }] : [];
    });
  }
  const add = (id: string, destination: string, hop: string) =>
    device(id).staticRoutes!.push({ destination, nextHop: prefix + '.' + hop });
  if (advertised) {
    add('r1', '0.0.0.0/0', '100.2');
    add('r2', '0.0.0.0/0', '200.1');
  }
  for (const v of vlans) {
    const network = prefix + '.' + v;
    device('r1').interfaces.find((f) => f.vlanId === v)!.ip = network + '.1';
    if (backbone && area('R1', v, 100)) {
      add('r2', network + '.0/24', '100.1');
      add('r3', network + '.0/24', '200.2');
    }
  }
  const edge = device('r3');
  edge.natRequirement = { egressInterface: 'G0/1', aclSrcCidr: prefix + '.0.0/16' };
  if (!issues.some((x) => x.device === 'R3' && /nat|access-list/i.test(x.cmd)))
    edge.natOutbound = { ...edge.natRequirement };
  const assigned = new Set<string>();
  const tests = hosts.map((host, i) => {
    const vlan = vlans[i % 3],
      sw = i < 3 ? 'S3' : 'S4';
    const path = [host, sw, 'S1', 'R1', 'R2', 'R3', 'R4', 'R5', 'SW0', 'Server0'];
    const local = issues.filter((x) => {
      if (!path.includes(x.device)) return false;
      const v = x.head.match(/^(?:ip dhcp pool VLAN|vlan |interface \S+\.)(10|20|30)$/i);
      if (v && +v[1] !== vlan) return false;
      if (
        /^(network |ip dhcp excluded)/i.test(x.cmd) &&
        vlans.some((n) => n !== vlan && x.cmd.includes(' ' + prefix + '.' + n + '.'))
      )
        return false;
      if (x.device.startsWith('S') && x.head.startsWith('interface ')) {
        return path.some((n) => map[x.device + '-' + n] === x.head.slice(10));
      }
      return true;
    });
    const dhcp = local.every(
      (x) => !['S1', sw].includes(x.device) && !(x.device === 'R1' && /dhcp|ethernet/i.test(x.head + x.cmd)),
    );
    const network = prefix + '.' + vlan + '.';
    let lease = '';
    if (dhcp) {
      for (let n = 2; n < 255; n++) {
        const addr = network + n;
        if (!assigned.has(addr) && !has('R1', '', 'ip dhcp excluded-address ' + addr)) {
          assigned.add(addr);
          lease = addr;
          break;
        }
      }
    }
    Object.assign(device(host.toLowerCase()).interfaces[0], { ip: lease, gateway: network + '1' });
    const stop = path.find((d) => local.some((x) => x.device === d));
    const ping =
      !stop && lease && ppp ? simulatePing(topo, host.toLowerCase(), '222.222.222.192') : undefined;
    return { host, vlan, path, stop, lease: lease || '待核对', ping };
  });
  return { issues, tests, backbone, ppp, advertised };
}

// Positive evidence only. Missing rows may simply mean no output was collected.
export function observations(device: string, raw: string, prefix: string) {
  const notes: string[] = [];
  const lines = raw.split(/\r?\n/).map((s) => s.trim());
  if (device === 'R1') {
    const leases = lines.filter(
      (l) => l.startsWith(prefix + '.') && /^\S+\s+[\da-f.]+\s+.*Automatic$/i.test(l),
    );
    if (leases.length) notes.push('采集到 ' + leases.length + ' 条自动租约，请与六台终端逐一核对。');
  }
  if (device === 'R2') {
    const neighbors = lines.filter((l) => /^([\d.]+)\s+\d+\s+FULL\//i.test(l));
    if (neighbors.length) notes.push('采集到 ' + neighbors.length + ' 条 FULL 邻居记录，预期连接 R1 和 R3。');
  }
  if (device === 'R3') {
    const records = lines.filter(
      (l) =>
        /^icmp\s+/i.test(l) &&
        l.includes('222.222.222.192') &&
        l.split(/\s+/)[1]?.split(':')[0] === prefix + '.255.1',
    );
    if (records.length) notes.push('发现访问 Server0 的 ICMP 转换记录，出口地址为 ' + prefix + '.255.1。');
    const routes = lines.filter((l) => /^O\s+IA\s+/.test(l));
    if (routes.length) notes.push('采集到 ' + routes.length + ' 条 OSPF 区域间路由。');
  }
  if (['R4', 'R5'].includes(device) && lines.some((l) => /^Encapsulation PPP\b/i.test(l)))
    notes.push('输出中检测到 PPP 封装，仍需确认对端和认证状态。');
  return notes;
}
