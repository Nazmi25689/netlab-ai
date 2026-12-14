import { describe, expect, it } from 'vitest';
import type { Link, Topology } from '../types';
import { inspectRoutingTable, isPrivateIpv4, simulatePing } from '../simulator';
import { applyFix } from '../fixApplier';
import { exportCiscoCli, exportHuaweiCli } from '../cliExporter';
import { SCENARIO_PRESETS } from '../../scenarios/presets';

const ospfPreset = SCENARIO_PRESETS.find((preset) => preset.id === 'teach-ospf')!;
const natPreset = SCENARIO_PRESETS.find((preset) => preset.id === 'trouble-nat-missing')!;

const isR1R3 = (link: Link): boolean =>
  (link.source.deviceId === 'r1' && link.target.deviceId === 'r3') ||
  (link.source.deviceId === 'r3' && link.target.deviceId === 'r1');

function cutR1R3(topology: Topology): Topology {
  return {
    ...topology,
    links: topology.links.map((link) => (isR1R3(link) ? { ...link, disabled: true } : link)),
  };
}

function fixedNatTopology(): Topology {
  const before = simulatePing(natPreset.topology, natPreset.srcDeviceId, natPreset.dstIp);
  return applyFix(natPreset.topology, before.failure!.fixSuggestion!);
}

describe('实时路由表 (RIB) 透视', () => {
  it('场景 ④ 初始 R1 含 O 10.0.3.0/24 via 10.0.13.3 (metric 1)', () => {
    const rows = inspectRoutingTable(ospfPreset.topology, 'r1');

    const ospfRow = rows.find((row) => row.protocol === 'ospf' && row.destination === '10.0.3.0/24');
    expect(ospfRow).toMatchObject({
      code: 'O',
      destination: '10.0.3.0/24',
      nextHop: '10.0.13.3',
      outInterface: 'G0/0/2',
      metric: 1,
    });

    // 直连网段以 C 徽章展示，没有下一跳
    const connected = rows.find((row) => row.destination === '10.0.1.0/24');
    expect(connected).toMatchObject({ protocol: 'connected', code: 'C', nextHop: undefined, metric: 0 });
  });

  it('剪断 R1 ↔ R3 后实时重收敛为 O 10.0.3.0/24 via 10.0.12.2 (metric 2)', () => {
    const rows = inspectRoutingTable(cutR1R3(ospfPreset.topology), 'r1');

    const ospfRow = rows.find((row) => row.protocol === 'ospf' && row.destination === '10.0.3.0/24');
    expect(ospfRow).toMatchObject({
      code: 'O',
      destination: '10.0.3.0/24',
      nextHop: '10.0.12.2',
      outInterface: 'G0/0/1',
      metric: 2,
    });
  });

  it('链路断开后同一前缀只标记一条生效路由', () => {
    const rows = inspectRoutingTable(cutR1R3(ospfPreset.topology), 'r1')
      .filter(row => row.destination === '10.0.23.0/24');
    expect(rows.filter(row => !row.standby).map(row => row.metric)).toEqual([1]);
    expect(rows.filter(row => row.standby).map(row => row.metric)).toEqual([2]);
  });

  it('关闭 OSPF 后只剩直连与静态路由；未知设备返回空表', () => {
    const noOspf: Topology = {
      ...ospfPreset.topology,
      devices: ospfPreset.topology.devices.map((device) =>
        device.id === 'r1' ? { ...device, ospfEnabled: false } : device,
      ),
    };
    const rows = inspectRoutingTable(noOspf, 'r1');
    expect(rows.some((row) => row.protocol === 'ospf')).toBe(false);
    expect(rows.every((row) => row.code === 'C' || row.code === 'S')).toBe(true);
    expect(inspectRoutingTable(ospfPreset.topology, 'ghost-device')).toEqual([]);
  });
});

describe('出口 NAT（Easy IP / PAT）闭环', () => {
  it('RFC 1918 私网地址判定', () => {
    expect(isPrivateIpv4('10.0.0.1')).toBe(true);
    expect(isPrivateIpv4('172.16.0.1')).toBe(true);
    expect(isPrivateIpv4('172.31.255.254')).toBe(true);
    expect(isPrivateIpv4('172.32.0.1')).toBe(false);
    expect(isPrivateIpv4('192.168.10.10')).toBe(true);
    expect(isPrivateIpv4('202.100.1.1')).toBe(false);
    expect(isPrivateIpv4('不是 IP')).toBe(false);
  });

  it('场景 ⑨ 默认精准卡在 NAT 丢包，并给出 enable-nat 结构化补丁', () => {
    const result = simulatePing(natPreset.topology, natPreset.srcDeviceId, natPreset.dstIp);

    expect(result.success).toBe(false);
    expect(result.failure?.status).toBe('drop');
    expect(result.failure?.deviceId).toBe('r1');
    expect(result.failure?.humanSummary).toContain('NAT');
    expect(result.failure?.fixSuggestion?.kind).toBe('enable-nat');
    expect(result.failure?.fixSuggestion?.deviceId).toBe('r1');
    expect(result.failure?.fixSuggestion?.interfaceName).toBe('G0/0/1');
    expect(result.failure?.fixSuggestion?.patch).toMatchObject({
      egressInterface: 'G0/0/1',
      aclSrcCidr: '192.168.10.0/24',
    });
  });

  it('applyFix 开启 NAT 后双向全绿：去程 snat、回程 dnat', () => {
    const fixed = fixedNatTopology();
    const r1 = fixed.devices.find((device) => device.id === 'r1')!;
    expect(r1.natOutbound).toMatchObject({ egressInterface: 'G0/0/1' });

    const result = simulatePing(fixed, natPreset.srcDeviceId, natPreset.dstIp);
    expect(result.success).toBe(true);
    expect(result.steps.every((step) => step.status !== 'drop')).toBe(true);

    const snat = result.forward.find((step) => step.packetSnapshot?.natTranslated?.direction === 'snat');
    expect(snat?.deviceId).toBe('r1');
    expect(snat?.packetSnapshot?.natTranslated).toMatchObject({
      fromIp: '192.168.10.10',
      toIp: '202.100.1.1',
      direction: 'snat',
    });
    // snat 之后线上帧的源 IP 已是出口公网 IP
    expect(result.forward.at(-1)?.packetSnapshot?.srcIp).toBe('202.100.1.1');

    const dnat = result.return.find((step) => step.packetSnapshot?.natTranslated?.direction === 'dnat');
    expect(dnat?.deviceId).toBe('r1');
    expect(dnat?.packetSnapshot?.natTranslated).toMatchObject({
      fromIp: '202.100.1.1',
      toIp: '192.168.10.10',
      direction: 'dnat',
    });
    // 回程最终送回内网原主机
    expect(result.return.at(-1)?.deviceId).toBe('pc-office');
    expect(result.return.at(-1)?.packetSnapshot?.dstIp).toBe('192.168.10.10');
  });

  it('内网互访（私网 → 私网）不触发 NAT，现有内网场景语义不变', () => {
    const dormPreset = SCENARIO_PRESETS.find((preset) => preset.id === 'trouble-dorm-acl')!;
    const result = simulatePing(dormPreset.topology, dormPreset.srcDeviceId, dormPreset.dstIp);
    expect(result.steps.every((step) => step.packetSnapshot?.natTranslated === undefined)).toBe(true);
  });
});

describe('NAT 命令行导出与思科真机对齐', () => {
  it('华为 VRP：acl number 2000 + rule 5 permit source + 接口下 nat outbound 2000', () => {
    const output = exportHuaweiCli(fixedNatTopology());

    expect(output).toContain('acl number 2000');
    expect(output).toContain('rule 5 permit source 192.168.10.0 0.0.0.255');
    expect(output).toContain('nat outbound 2000');
  });

  it('思科 IOS：ip nat inside / outside + access-list 1 + overload + 物理口 no shutdown', () => {
    const output = exportCiscoCli(fixedNatTopology());

    expect(output).toContain('ip nat inside');
    expect(output).toContain('ip nat outside');
    expect(output).toContain('access-list 1 permit 192.168.10.0 0.0.0.255');
    expect(output).toContain('ip nat inside source list 1 interface GigabitEthernet0/0/1 overload');
    expect(output).toContain('no shutdown');
  });

  it('思科扩展 ACL 号段落在合法的 100-199 区间', () => {
    const dormPreset = SCENARIO_PRESETS.find((preset) => preset.id === 'trouble-dorm-acl')!;
    const output = exportCiscoCli(dormPreset.topology);

    // 华为扩展 ACL 3000 → 思科 100
    expect(output).toContain('access-list 100 deny icmp 192.168.10.0 0.0.0.255 10.0.1.0 0.0.0.255');
    expect(output).toContain('ip access-group 100 in');
    // 不应再出现 4 位数的非法思科 ACL 号
    expect(output).not.toMatch(/access-list \d{4}/);
    expect(output).not.toMatch(/ip access-group \d{4}/);
  });
});
