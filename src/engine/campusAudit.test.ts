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
