import { exclusions, staticRoute } from './campusIos';
import { parseCidr, prefixToMask, intToIp, ipToInt } from './ip';
import { describe, it, expect } from 'vitest';
import { audit, redact, runtime, simulate, observations } from './campusAudit';
import { plan, ports, validPlan, handoff } from '../scenarios/campusPlan';
const { configs } = plan();
const run = (patch: Record<string, string> = {}) => simulate(configs, { ...configs, ...patch }, '200.10');
describe('campus IOS lab', () => {
  it('checks both directions for all six DHCP leases', () => {
    const { tests } = run();
    expect(new Set(tests.map((t) => t.lease)).size).toBe(6);
    for (const t of tests) {
      expect(t.ping?.success, t.ping?.summary).toBe(true);
      expect(
        t.ping?.steps.flatMap((s) =>
          s.packetSnapshot?.natTranslated ? [s.packetSnapshot?.natTranslated.direction] : [],
        ),
      ).toEqual(['snat', 'dnat']);
    }
  });
  it('isolates one missing pool', () => {
    const { tests } = run({ R1: configs.R1.replace('pool VLAN20', 'pool OTHER') });
    expect(tests.filter((t) => !t.ping).map((t) => t.host)).toEqual(['PC1', 'PC4']);
  });
  it('isolates a missing access port', () => {
    const { tests } = run({ S3: configs.S3.replace('access vlan 10', 'access vlan 11') });
    expect(tests.filter((t) => !t.ping).map((t) => t.host)).toEqual(['PC0']);
  });
  it('requires backbone and inter-area advertisements', () => {
    expect(run({ R2: configs.R2.replace('area 0', 'area 1') }).advertised).toBe(false);
    expect(run({ R1: configs.R1.replace('area 100', 'area 0') }).tests[0].stop).toBe('R1');
  });
  it('checks CHAP pair and PPP encapsulation', () => {
    expect(run({ R5: configs.R5.replace('LabChap42', 'changed') }).ppp).toBe(false);
    expect(run({ R4: configs.R4.replace('encapsulation ppp', 'encapsulation hdlc') }).ppp).toBe(false);
  });
  it('handles imported IOS sections without explicit exits or no shutdown', () => {
    const raw = configs.R3.replaceAll('exit', '!')
      .replaceAll(' no shutdown', '')
      .replace('FastEthernet', 'Fa');
    expect(audit('R3', configs.R3, raw, true)).toEqual([]);
    const findings = audit('R3', configs.R3, raw.replace(' ip nat outside', ''), true);
    expect(findings).toHaveLength(1);
    expect(findings[0].fix).toContain('interface FastEthernet0/0\nip nat outside');
  });
  it('redacts secrets and parses state without inferring cause', () => {
    expect(redact('enable secret XYZ\nusername R5 password XYZ\n password XYZ')).not.toContain('XYZ');
    expect(runtime('Se1/0 209.189.0.1 YES manual up down', 'Serial1/0')).toBe('up/down');
    expect(runtime('Serial1/0 is administratively down, line protocol is down', 'Serial1/0')).toBe(
      'administratively down/down',
    );
  });
  it('rewrites all dependent interfaces and routes', () => {
    const map = { ...ports, 'R3-R4': 'GigabitEthernet0/2', 'R1-S1': 'GigabitEthernet0/1' };
    const text = handoff('202.22', map);
    expect(text).toContain('interface GigabitEthernet0/1.30');
    expect(text).toContain('interface GigabitEthernet0/2 overload');
    expect(text).not.toContain('200.10.');
    const ref = plan('202.22', map).configs;
    expect(simulate(ref, ref, '202.22', map).tests.every((t) => t.ping?.success)).toBe(true);
  });
  it('rejects collisions and injected input', () => {
    expect(validPlan('209.189', ports)).toBe(false);
    expect(validPlan('200.10', { ...ports, 'R2-R3': ports['R2-R1'] })).toBe(false);
    expect(validPlan('200.10', { ...ports, 'R2-R3': 'Serial1/0\nend' })).toBe(false);
  });
  it('keeps the NAT boundary at R3 for private prefixes', () => {
    for (const prefix of ['10.1', '172.16', '192.168']) {
      const ref = plan(prefix, ports).configs;
      const { tests } = simulate(ref, ref, prefix);
      expect(tests.every((t) => t.ping?.success), prefix).toBe(true);
      const broken = { ...ref, R3: ref.R3.replace(' ip nat outside\n', '') };
      expect(simulate(ref, broken, prefix).tests.every((t) => !t.ping), prefix).toBe(true);
    }
    const map = { ...ports, 'R3-R4': 'GigabitEthernet0/2' };
    const ref = plan('10.1', map).configs;
    expect(simulate(ref, ref, '10.1', map).tests.every((t) => t.ping?.success)).toBe(true);
  });
});

it('reports observed translations separately from configuration checks', () => {
  expect(
    observations('R3', 'icmp 200.10.255.1:1 200.10.10.2:1 222.222.222.192:1 222.222.222.192:1', '200.10'),
  ).toHaveLength(1);
  expect(observations('R3', configs.R3, '200.10')).toEqual([]);
});
it('withholds a patch when the pasted device is different', () => {
  const raw = configs.R3.replace('hostname R3', 'hostname R2').replace('ip nat outside', '');
  expect(audit('R3', configs.R3, raw, true).every((f) => !f.fix)).toBe(true);
});
it('accepts lowercase and privilege username forms for CHAP', () => {
  const R4 = configs.R4.replace('username R5 password LabChap42', 'username r5 privilege 15 password LabChap42');
  const R5 = configs.R5.replace('username R4 password LabChap42', 'username r4 privilege 15 password LabChap42');
  const { tests } = run({ R4, R5 });
  expect(tests.every((t) => t.ping?.success)).toBe(true);
  const bad = R5.replace('LabChap42', 'changed');
  expect(run({ R4, R5: bad }).tests.every((t) => !t.ping)).toBe(true);
});
it('keeps the username skeleton when redacting privilege secrets', () => {
  const raw = redact(configs.R4.replace('username R5 password LabChap42', 'username R5 privilege 15 password 7 030752180500'));
  expect(raw).toContain('username R5 privilege 15 password [已隐藏]');
  expect(audit('R4', configs.R4, raw, true)).toEqual([]);
});

describe('IOS 采集与路径回归', () => {
  const exclude = 'ip dhcp excluded-address 200.10.10.1';
  const pool = (end: string) => configs.R1.replace(exclude, exclude + ' ' + end);
  const external = 'ip route 222.222.222.0 255.255.255.0 209.189.0.2';
  const back = 'ip route 0.0.0.0 0.0.0.0 209.189.0.1';
  it('reads either column order and ignores manual, malformed and out-of-prefix rows', () => {
    const data = [
      '200.10.10.2 0011.2233.4455 Automatic  Dec 13 2026 10:00 AM',
      '200.10.20.2 00:11:22:33:44:55 Dec 13 2026 10:00 AM Automatic',
      '200.10.30.3 0100.1122.3344.55 Automatic',
      '200.10.10.4 0011.2233.4455 Manual',
      '200.10.10.5 0011.2233.4455 NotAutomatic',
      '200.10.300.2 0011.2233.4455 Automatic',
      '200.100.10.2 0011.2233.4455 Automatic',
    ].join('\r\n');
    expect(observations('R1', data, '200.10')[0]).toContain('3 条');
  });
  it('shares inclusive exclusion ranges between audit and allocator', () => {
    const R1 = pool('200.10.10.100') + '\nip dhcp excluded-address 200.10.10.99 200.10.10.102';
    expect(audit('R1', configs.R1, R1, true)).toEqual([]);
    const { tests } = run({ R1 });
    expect([tests[0].lease, tests[3].lease]).toEqual(['200.10.10.103', '200.10.10.104']);
    expect(tests.every((t) => t.ping?.success)).toBe(true);
  });
  it('isolates pool exhaustion to just the host without a lease', () => {
    const { tests, issues } = run({ R1: pool('200.10.10.253') });
    expect(tests[0].lease).toBe('200.10.10.254');
    expect(tests[0].ping?.success).toBe(true);
    expect(tests[3].stop).toBe('R1');
    expect(issues.some((x) => x.reason.includes('耗尽'))).toBe(true);
    expect(tests.filter((t) => t.ping?.success)).toHaveLength(5);
  });
  it('never enumerates a cross-subnet exclusion range', () => {
    const result = run({ R1: configs.R1 + '\nip dhcp excluded-address 0.0.0.0 255.255.255.255' });
    expect(result.tests.every((t) => t.stop === 'R1' && !t.ping)).toBe(true);
  });
  it.each(['200.10.10.0', '200.10.10.256', 'invalid', '200.10.10.100 extra'])(
    'rejects invalid exclusion end %s',
    (end) => {
      expect(run({ R1: pool(end) }).tests[0].stop).toBe('R1');
    },
  );
  it.each(['222.222.0.0 255.255.0.0', '222.222.192.0 255.255.224.0'])(
    'accepts covering routes %s',
    (dest) => {
      const R4 = configs.R4.replace(external, 'ip route ' + dest + ' 209.189.0.2');
      expect(audit('R4', configs.R4, R4, true)).toEqual([]);
      expect(run({ R4 }).tests.every((t) => t.ping?.success)).toBe(true);
    },
  );
  it('accepts a scoped return route to the translated address on R5', () => {
    const R5 = configs.R5.replace(back, 'ip route 200.10.224.0 255.255.224.0 209.189.0.1');
    expect(run({ R5 }).tests.every((t) => t.ping?.success)).toBe(true);
    expect(run({ R5: R5.replace('200.10.224', '200.10.192') }).tests[0].stop).toBe('R5');
  });
  it.each([
    '222.222.0.0 255.0.255.0',
    '222.222.222.0 255.255.224.0',
    '222.222.0.0 255.255.999.0',
    '222.223.0.0 255.255.0.0',
  ])('rejects invalid or unrelated route %s', (dest) => {
    const R4 = configs.R4.replace(external, 'ip route ' + dest + ' 209.189.0.2');
    expect(run({ R4 }).tests[0].stop).toBe('R4');
  });
  it('honors a more specific wrong next hop even with a valid summary', () => {
    const R4 = configs.R4 + '\nip route 222.222.222.192 255.255.255.255 209.189.0.99';
    expect(run({ R4 }).tests[0].ping?.success).not.toBe(true);
  });
  it.each([
    'Fa0/0 200.10.255.1 YES manual [up/up]',
    ' FastEthernet0/0 [UP / UP]',
    'Fa0/0 200.10.255.1 [up/up]',
  ])('reads bracketed status %s', (line) => {
    expect(runtime(line + '\r\nFa0/0.10 [down/down]', 'FastEthernet0/0')).toBe('up/up');
  });
  it('matches the last observation on the exact interface', () => {
    expect(
      runtime('Se1/0 is up, line protocol is up\nSe1/0 unassigned [administratively down/down]', 'Serial1/0'),
    ).toBe('administratively down/down');
  });
});

describe('configuration import boundaries', () => {
  it('does not count a repeated observation twice', () => {
    const line = '200.10.10.2 0011.2233.4455 Automatic  Dec 13 2026 10:00 AM';
    expect(observations('R1', line + '\n' + line, '200.10')[0]).toContain('1 条');
    expect(observations('R1', line.replace('Automatic', 'NotAutomatic'), '200.10')).toEqual([]);
  });
  it('rejects mixed-device snapshots even if all reference lines are present', () => {
    const findings = audit('R3', configs.R3, configs.R3 + '\n' + configs.R4, true);
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.every((x) => !x.fix)).toBe(true);
  });
  it('does not accept an extra invalid address before the reference IP', () => {
    const R3 = configs.R3.replace(
      'ip address 200.10.255.1',
      'ip address 999.999.999.999 255.255.255.0\n ip address 200.10.255.1',
    );
    expect(run({ R3 }).tests[0].stop).toBe('R3');
  });
  it('applies small exclusions consistently across VLANs', () => {
    const R1 =
      configs.R1 + '\nip dhcp excluded-address 200.10.10.2\nip dhcp excluded-address 200.10.10.4 200.10.10.4';
    expect(run({ R1 }).tests.map((t) => t.lease)).toEqual([
      '200.10.10.3',
      '200.10.20.2',
      '200.10.30.2',
      '200.10.10.5',
      '200.10.20.3',
      '200.10.30.3',
    ]);
  });
  it('ignores an invalid next-hop override without crashing', () => {
    const R4 = configs.R4 + '\nip route 222.222.222.192 255.255.255.255 256.0.0.1';
    expect(run({ R4 }).tests[0].ping?.success).toBe(true);
  });
  it('distinguishes a default for OSPF from a summary', () => {
    const R3 = configs.R3.replace('ip route 0.0.0.0 0.0.0.0', 'ip route 222.222.0.0 255.255.0.0');
    expect(run({ R3 }).advertised).toBe(false);
  });
  it('keeps hostnames and secrets out of suggested commands', () => {
    const raw = redact(
      'hostname R3\nusername R4 password abc\nusername R5 secret xyz\nsnmp-server community xyz RO\ninterface FastEthernet0/0\n description text',
    );
    expect(raw).not.toMatch(/abc|xyz/);
    expect(
      audit('R3', configs.R3, raw, true)
        .map((x) => x.fix)
        .join(''),
    ).not.toContain('description');
  });
});

describe('IPv4 range and mask invariants', () => {
  it('converts every contiguous IOS mask including point-to-point and host masks', () => {
    for (let p = 0; p <= 32; p++) {
      const net = parseCidr('222.222.222.192/' + p);
      const result = staticRoute('ip route ' + intToIp(net.network) + ' ' + prefixToMask(p) + ' 209.189.0.2');
      expect(result).toEqual({ destination: net.cidr, nextHop: '209.189.0.2' });
    }
  });
  it('matches a reference set across gaps, reversed order and the /24 boundary', () => {
    const first = ipToInt('200.10.10.0');
    const set = new Set<number>();
    const commands = Array.from({ length: 75 }, (_, i) => {
      const start = first + ((i * 137) % 500),
        end = start + (i % 9);
      for (let j = start; j <= end; j++) set.add(j);
      return 'ip dhcp excluded-address ' + intToIp(start) + ' ' + intToIp(end);
    });
    const contains = exclusions(commands.reverse());
    for (let k = first - 1; k < first + 512; k++) expect(contains(intToIp(k))).toBe(set.has(k));
  });
  it('parses a timestamped row alone without relying on other matching records', () => {
    expect(
      observations('R1', '200.10.10.2 0011.2233.4455 Automatic  Dec 13 2026 10:00 AM', '200.10'),
    ).toHaveLength(1);
  });
  it('compares the effective Server0 route for live output too', () => {
    const R4 = configs.R4 + '\nip route 222.222.222.192 255.255.255.255 209.189.0.99';
    expect(audit('R4', configs.R4, R4, true).some((f) => f.verify === 'show ip route')).toBe(true);
  });
  it('accepts a custom-prefix return summary only when it covers the translated IP', () => {
    const ref = plan('202.22').configs;
    const R5 = ref.R5.replace('ip route 0.0.0.0 0.0.0.0', 'ip route 202.22.0.0 255.255.0.0');
    expect(audit('R5', ref.R5, R5, true, '202.22')).toEqual([]);
    expect(audit('R5', ref.R5, R5, true, '200.10')).toHaveLength(1);
  });
});
