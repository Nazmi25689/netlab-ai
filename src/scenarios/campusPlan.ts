export type Table = Record<string, string>;
export const devices = ['S3', 'S4', 'S1', 'R1', 'R2', 'R3', 'R4', 'R5', 'SW0'];
export const hosts = ['PC0', 'PC1', 'PC2', 'PC5', 'PC4', 'PC3'];
export const vlans = [10, 20, 30];
export const links = [
  ...hosts.map((pc, i) => [pc, 'FastEthernet0', i < 3 ? 'S3' : 'S4', 'FastEthernet0/' + ((i % 3) + 1)]),
  ['S3', 'GigabitEthernet0/1', 'S1', 'GigabitEthernet0/1'],
  ['S4', 'GigabitEthernet0/1', 'S1', 'GigabitEthernet0/2'],
  ['S1', 'FastEthernet0/24', 'R1', 'FastEthernet0/0'],
  ['R1', 'Serial1/0', 'R2', 'Serial1/0'],
  ['R2', 'Serial1/1', 'R3', 'Serial1/0'],
  ['R3', 'FastEthernet0/0', 'R4', 'FastEthernet0/0'],
  ['R4', 'Serial1/0', 'R5', 'Serial1/0'],
  ['R5', 'FastEthernet0/0', 'SW0', 'FastEthernet0/1'],
  ['SW0', 'FastEthernet0/2', 'Server0', 'FastEthernet0'],
  ['SW0', 'FastEthernet0/3', 'PC6', 'FastEthernet0'],
];
export const ports = Object.fromEntries(
  links.flatMap(([a, x, b, y]) => [
    [a + '-' + b, x],
    [b + '-' + a, y],
  ]),
);
export function validPlan(prefix: string, map: Table) {
  const parts = prefix.split('.');
  return (
    parts.length === 2 &&
    parts.every((x) => /^(0|[1-9]\d{0,2})$/.test(x) && +x < 256) &&
    +parts[0] > 0 &&
    +parts[0] < 224 &&
    +parts[0] !== 127 &&
    !['209.189', '222.222'].includes(prefix) &&
    Object.keys(ports).every((k) =>
      new RegExp(
        '^' +
          ports[k].split(/\d/)[0].replace(/^(Gigabit|Fast)Ethernet$/, '(?:Gigabit|Fast)Ethernet') +
          '\\d+(?:/\\d+){0,2}$',
        'i',
      ).test(map[k]),
    ) &&
    new Set(Object.keys(ports).map((k) => k.split('-')[0] + map[k].toLowerCase())).size ===
      Object.keys(ports).length
  );
}
const mask = '255.255.255.0';
export function plan(prefix = '200.10', map = ports) {
  if (!validPlan(prefix, map)) throw Error('请检查地址前缀、接口类型和重复端口');
  const configs: Table = {};
  const cable = links.map(
    ([a, , b]) =>
      a +
      ' ' +
      map[a + '-' + b] +
      ' ↔ ' +
      b +
      ' ' +
      map[b + '-' + a] +
      (map[a + '-' + b].toLowerCase().startsWith('serial') ? '  (DCE ' + a + ')' : ''),
  );
  for (const d of devices) {
    const lines = ['hostname ' + d];
    const port = (peer: string) => map[d + '-' + peer];
    const block = (head: string, ...cmd: string[]) => lines.push(head, ...cmd.map((x) => ' ' + x), 'exit');
    const int = (peer: string, ...cmd: string[]) => block('interface ' + port(peer), ...cmd, 'no shutdown');
    const ip = (addr: string) => 'ip address ' + addr + ' ' + mask;
    const addr = (suffix: string) => prefix + '.' + suffix;
    const trunk = (peer: string) =>
      int(peer, 'switchport mode trunk', 'switchport trunk allowed vlan 10,20,30');
    const dce = (peer: string, suffix: string) => int(peer, ip(addr(suffix)), 'clock rate 64000');
    const net = (n: number, area = 0) => 'network ' + addr(n + '.0') + ' 0.0.0.255 area ' + area;
    const ospf = (...nets: string[]) => block('router ospf 1', ...nets);
    const route = (gateway: string) => lines.push('ip route 0.0.0.0 0.0.0.0 ' + gateway);
    if (['S1', 'S3', 'S4'].includes(d)) {
      vlans.forEach((v) => block('vlan ' + v));
      if (d === 'S1') ['S3', 'S4', 'R1'].forEach(trunk);
      else {
        trunk('S1');
        vlans.forEach((v, i) =>
          int(hosts[i + (d === 'S4' ? 3 : 0)], 'switchport mode access', 'switchport access vlan ' + v),
        );
      }
    }
    if (d === 'R1') {
      int('S1');
      for (const v of vlans) {
        const gw = addr(v + '.1');
        block('interface ' + port('S1') + '.' + v, 'encapsulation dot1Q ' + v, ip(gw));
        lines.push('ip dhcp excluded-address ' + gw);
        block('ip dhcp pool VLAN' + v, 'network ' + addr(v + '.0') + ' ' + mask, 'default-router ' + gw);
      }
      dce('R2', '100.1');
      ospf(...vlans.map((v) => net(v, 100)), net(100));
    }
    if (d === 'R2') {
      int('R1', ip(addr('100.2')));
      dce('R3', '200.2');
      ospf(net(100), net(200));
    }
    if (d === 'R3') {
      int('R2', ip(addr('200.1')), 'ip nat inside');
      int('R4', ip(addr('255.1')), 'ip nat outside');
      lines.push(
        'access-list 1 permit ' + addr('0.0') + ' 0.0.255.255',
        'ip nat inside source list 1 interface ' + port('R4') + ' overload',
      );
      route(addr('255.2'));
      ospf(net(200), 'default-information originate');
    }
    if (d === 'R4' || d === 'R5') {
      const left = d === 'R4',
        peer = left ? 'R5' : 'R4';
      lines.push('username ' + peer + ' password LabChap42');
      int(left ? 'R3' : 'SW0', ip(left ? addr('255.2') : '222.222.222.1'));
      int(
        peer,
        ip('209.189.0.' + (left ? 1 : 2)),
        ...(left ? ['clock rate 64000'] : []),
        'encapsulation ppp',
        'ppp authentication chap',
      );
      route(left ? addr('255.1') : '209.189.0.1');
      if (left) lines.push('ip route 222.222.222.0 ' + mask + ' 209.189.0.2');
    }
    if (d === 'SW0') ['R5', 'Server0', 'PC6'].forEach((p) => int(p, 'switchport mode access'));
    configs[d] = lines.join('\n');
  }
  return { configs, cable };
}
export function ios(body: string) {
  return 'enable\nconfigure terminal\n' + body.trim() + '\nend\n';
}
export function handoff(prefix: string, map: Table) {
  const { configs, cable } = plan(prefix, map);
  return [
    '2811 + NM-4A/S · 2960 · 串口先接 DCE 端 · 仅用于空白实验设备，核对后逐台粘贴',
    ...cable,
    'PC0–5: DHCP | Server0: 222.222.222.192/24 | PC6: 222.222.222.10/24 | GW: 222.222.222.1',
    ...devices.map((d) => '\n! ' + d + '\n' + ios(configs[d])),
    'PC0–5: ping 222.222.222.192',
    'R1: show ip dhcp binding',
    'R2: show ip ospf neighbor',
    'R3: show ip nat translations',
    'R4: show interfaces ' + map['R4-R5'],
    'R5: show interfaces ' + map['R5-R4'],
    '验证通过后各设备执行 write memory',
  ].join('\n');
}
