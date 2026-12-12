import { describe, expect, it } from 'vitest';
import type { Device, Topology } from '../types';
import { reviewTopologyConfig } from '../configReviewer';
import { cliPrompt, completeCliInput, createCliSession, executeCliCommand } from '../cliInterpreter';
import { simulatePing } from '../simulator';
import { exportCiscoCli, exportHuaweiCli } from '../cliExporter';
import { applyFix } from '../fixApplier';
import { SCENARIO_PRESETS } from '../../scenarios/presets';

const preset = (id: string) => SCENARIO_PRESETS.find((item) => item.id === id)!;

const dorm = preset('trouble-dorm-acl');
const trunk = preset('trouble-trunk-vlan');
const returnRoute = preset('trouble-return-route');
const nat = preset('trouble-nat-missing');
const ospf = preset('teach-ospf');
const composite = preset('trouble-composite');
const clean = preset('teach-same-cross');

function deviceOf(topology: Topology, id: string): Device {
  return topology.devices.find((device) => device.id === id)!;
}

/** 依次执行多条命令，返回最终会话、拓扑与全部输出 */
function run(
  topology: Topology,
  deviceId: string,
  vendor: 'huawei' | 'cisco',
  commands: string[],
): { state: ReturnType<typeof createCliSession>; topology: Topology; output: string } {
  let state = createCliSession(vendor, deviceOf(topology, deviceId).name);
  let current = topology;
  const lines: string[] = [];
  for (const command of commands) {
    const result = executeCliCommand(state, command, current, deviceId);
    state = result.state;
    if (result.updatedTopology) current = result.updatedTopology;
    lines.push(...result.output);
  }
  return { state, topology: current, output: lines.join('\n') };
}

function withDevice(topology: Topology, id: string, patch: (device: Device) => Device): Topology {
  return { ...topology, devices: topology.devices.map((device) => (device.id === id ? patch(device) : device)) };
}

// ============================================================
// 配置 Code Review 静态协议审查
// ============================================================

describe('配置 Code Review：ACL 规则遮蔽与兜底', () => {
  it('默认宿舍场景命中 R1 的 ACL_SHADOWED_RULE（deny 遮蔽 permit）', () => {
    const report = reviewTopologyConfig(dorm.topology);
    const issue = report.issues.find((item) => item.ruleCode === 'ACL_SHADOWED_RULE');

    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('critical');
    expect(issue?.deviceId).toBe('r1');
    expect(issue?.deviceName).toBe('R1');
    expect(issue?.title).toContain('遮蔽');
    expect(issue?.detail).toContain('命中即停');
    expect(issue?.cliHint).toContain('acl number 3000');
  });

  it('调整 ACL 顺序后遮蔽问题消除', () => {
    const before = simulatePing(dorm.topology, dorm.srcDeviceId, dorm.dstIp);
    const fixed = applyFix(dorm.topology, before.failure!.fixSuggestion!);

    expect(reviewTopologyConfig(fixed).issues.some((item) => item.ruleCode === 'ACL_SHADOWED_RULE')).toBe(false);
  });

  it('ACL_NO_PERMIT_FALLBACK：全是 deny 时告警隐式 deny any，补 permit 后消除', () => {
    const allDeny: Topology = {
      devices: [
        {
          id: 'r1',
          name: 'R1',
          type: 'router',
          position: { x: 0, y: 0 },
          interfaces: [{ name: 'G0/0/0', ip: '10.0.0.1', mask: '255.255.255.0', inboundAclId: '3000' }],
          acls: [
            { id: '10', aclId: '3000', action: 'deny', srcCidr: '10.0.1.0/24', dstCidr: '0.0.0.0/0', protocol: 'icmp' },
          ],
        },
      ],
      links: [],
    };

    const report = reviewTopologyConfig(allDeny);
    expect(report.counts.warning).toBe(1);
    expect(report.issues[0].ruleCode).toBe('ACL_NO_PERMIT_FALLBACK');
    expect(report.issues[0].detail).toContain('隐式');

    const withPermit = withDevice(allDeny, 'r1', (device) => ({
      ...device,
      acls: [
        ...device.acls!,
        { id: '20', aclId: '3000', action: 'permit', srcCidr: '0.0.0.0/0', dstCidr: '0.0.0.0/0', protocol: 'any' },
      ],
    }));
    expect(reviewTopologyConfig(withPermit).issues.some((item) => item.ruleCode === 'ACL_NO_PERMIT_FALLBACK')).toBe(false);
  });
});

describe('配置 Code Review：终端网关与单臂路由', () => {
  it('场景 ⑧ 财务 PC 缺默认网关触发致命，并给出可直接抄的命令', () => {
    const report = reviewTopologyConfig(composite.topology);
    const issue = report.issues.find(
      (item) => item.ruleCode === 'HOST_GATEWAY_MISSING_OR_MISMATCH' && item.deviceId === 'pc-fin',
    );

    expect(issue?.severity).toBe('critical');
    expect(issue?.interfaceName).toBe('G0/0/1');
    expect(issue?.cliHint).toContain('set ip 192.168.30.10 255.255.255.0 192.168.30.1');
  });

  it('补上默认网关后问题消除', () => {
    const fixed = withDevice(composite.topology, 'pc-fin', (device) => ({
      ...device,
      interfaces: device.interfaces.map((iface) => ({ ...iface, gateway: '192.168.30.1' })),
    }));

    expect(
      reviewTopologyConfig(fixed).issues.some((item) => item.ruleCode === 'HOST_GATEWAY_MISSING_OR_MISMATCH'),
    ).toBe(false);
  });

  it('网关不在同一网段时触发致命', () => {
    const wrong = withDevice(composite.topology, 'pc-fin', (device) => ({
      ...device,
      interfaces: device.interfaces.map((iface) => ({ ...iface, gateway: '10.99.99.1' })),
    }));
    const issue = reviewTopologyConfig(wrong).issues.find(
      (item) => item.ruleCode === 'HOST_GATEWAY_MISSING_OR_MISMATCH',
    );

    expect(issue?.severity).toBe('critical');
    expect(issue?.title).toContain('不在本网段');
  });

  it('拓扑里没有路由器时不报缺网关（二层 VLAN 场景）', () => {
    const report = reviewTopologyConfig(preset('teach-vlan-trunk').topology);
    expect(report.issues.some((item) => item.ruleCode === 'HOST_GATEWAY_MISSING_OR_MISMATCH')).toBe(false);
  });

  it('场景 ⑧ R1 物理口直连 Trunk 且配了 IP：PHYSICAL_IP_ON_TRUNK_LINK', () => {
    const issue = reviewTopologyConfig(composite.topology).issues.find(
      (item) => item.ruleCode === 'PHYSICAL_IP_ON_TRUNK_LINK',
    );

    expect(issue?.severity).toBe('critical');
    expect(issue?.deviceId).toBe('r1');
    expect(issue?.interfaceName).toBe('G0/0/0');
    expect(issue?.cliHint).toContain('dot1q termination vid 10');
  });

  it('补上 dot1q 子接口后物理口 IP 问题消除', () => {
    const fixed = withDevice(composite.topology, 'r1', (device) => ({
      ...device,
      interfaces: [
        { name: 'G0/0/0', mode: 'routed' },
        {
          name: 'G0/0/0.30',
          ip: '192.168.30.1',
          mask: '255.255.255.0',
          mode: 'routed',
          vlanId: 30,
          parentInterface: 'G0/0/0',
        },
        device.interfaces[1],
      ],
    }));

    expect(reviewTopologyConfig(fixed).issues.some((item) => item.ruleCode === 'PHYSICAL_IP_ON_TRUNK_LINK')).toBe(false);
  });
});

describe('配置 Code Review：Trunk / NAT / OSPF / 点对点网段', () => {
  it('场景 ⑥ 命中 TRUNK_VLAN_MISMATCH，并明确指出缺失 VLAN 20', () => {
    const issue = reviewTopologyConfig(trunk.topology).issues.find(
      (item) => item.ruleCode === 'TRUNK_VLAN_MISMATCH',
    );

    expect(issue?.severity).toBe('warning');
    expect(issue?.deviceId).toBe('sw1');
    expect(issue?.detail).toContain('VLAN 20');
    expect(issue?.cliHint).toContain('port trunk allow-pass vlan add 20');
  });

  it('已断线的交换机 Trunk 互连口不参与比对', () => {
    const cut: Topology = {
      ...trunk.topology,
      links: trunk.topology.links.map((link) => ({ ...link, disabled: true })),
    };
    expect(reviewTopologyConfig(cut).issues.some((item) => item.ruleCode === 'TRUNK_VLAN_MISMATCH')).toBe(false);
  });

  it('场景 ⑨ 命中 NAT_MISSING_ON_PUBLIC_EGRESS，开启 NAT 后消除', () => {
    const issue = reviewTopologyConfig(nat.topology).issues.find(
      (item) => item.ruleCode === 'NAT_MISSING_ON_PUBLIC_EGRESS',
    );

    expect(issue?.severity).toBe('critical');
    expect(issue?.deviceId).toBe('r1');
    expect(issue?.interfaceName).toBe('G0/0/1');
    expect(issue?.cliHint).toContain('nat outbound 2000');

    const before = simulatePing(nat.topology, nat.srcDeviceId, nat.dstIp);
    const fixed = applyFix(nat.topology, before.failure!.fixSuggestion!);
    expect(
      reviewTopologyConfig(fixed).issues.some((item) => item.ruleCode === 'NAT_MISSING_ON_PUBLIC_EGRESS'),
    ).toBe(false);
  });

  it('OSPF_ISOLATED_ROUTER：只有 R1 开 OSPF 时告警，邻居也开后消除', () => {
    const onlyR1: Topology = {
      ...ospf.topology,
      devices: ospf.topology.devices.map((device) =>
        device.id === 'r1' ? device : { ...device, ospfEnabled: false },
      ),
    };
    const issue = reviewTopologyConfig(onlyR1).issues.find((item) => item.ruleCode === 'OSPF_ISOLATED_ROUTER');

    expect(issue?.severity).toBe('warning');
    expect(issue?.deviceId).toBe('r1');
    expect(issue?.detail).toContain('R2');
    expect(reviewTopologyConfig(ospf.topology).issues.some((item) => item.ruleCode === 'OSPF_ISOLATED_ROUTER')).toBe(false);
  });

  it('场景 ④ 三条 /24 点对点链路全部命中 P2P_SUBNET_OVERPROVISIONED，/30 不命中', () => {
    const issues = reviewTopologyConfig(ospf.topology).issues.filter(
      (item) => item.ruleCode === 'P2P_SUBNET_OVERPROVISIONED',
    );

    expect(issues).toHaveLength(3);
    expect(issues.every((item) => item.severity === 'info')).toBe(true);
    expect(issues[0].detail).toContain('254');
    expect(issues[0].suggestion).toContain('/30');

    const tight: Topology = {
      devices: [
        {
          id: 'r1',
          name: 'R1',
          type: 'router',
          position: { x: 0, y: 0 },
          interfaces: [{ name: 'G0/0/0', ip: '10.0.12.1', mask: '255.255.255.252', mode: 'routed' }],
        },
        {
          id: 'r2',
          name: 'R2',
          type: 'router',
          position: { x: 200, y: 0 },
          interfaces: [{ name: 'G0/0/0', ip: '10.0.12.2', mask: '255.255.255.252', mode: 'routed' }],
        },
      ],
      links: [{ id: 'L1', source: { deviceId: 'r1', port: 'G0/0/0' }, target: { deviceId: 'r2', port: 'G0/0/0' } }],
    };
    expect(reviewTopologyConfig(tight).issues.some((item) => item.ruleCode === 'P2P_SUBNET_OVERPROVISIONED')).toBe(false);
  });
});

describe('配置 Code Review：评分与纯函数约束', () => {
  it('评分：致命 -20、警告 -10、建议 -3', () => {
    // 场景 ④：3 条建议 → 100 - 9 = 91
    expect(reviewTopologyConfig(ospf.topology).score).toBe(91);
    // 场景 ⑧：缺网关 + 物理口配 IP 共 2 条致命 → 100 - 40 = 60
    const report = reviewTopologyConfig(composite.topology);
    expect(report.counts.critical).toBe(2);
    expect(report.score).toBe(60);
    // 干净拓扑满分
    expect(reviewTopologyConfig(clean.topology).score).toBe(100);
  });

  it('评分最低为 0，不会出现负数', () => {
    const manyHosts: Topology = {
      devices: [
        { id: 'r1', name: 'R1', type: 'router', position: { x: 0, y: 0 }, interfaces: [{ name: 'G0/0/0', ip: '10.0.0.1', mask: '255.255.255.0' }] },
        ...Array.from({ length: 6 }, (_, index) => ({
          id: `pc${index}`,
          name: `PC${index}`,
          type: 'pc' as const,
          position: { x: 0, y: index * 100 },
          interfaces: [{ name: 'G0/0/1', ip: `192.168.${index}.10`, mask: '255.255.255.0' }],
        })),
      ],
      links: [],
    };

    const report = reviewTopologyConfig(manyHosts);
    expect(report.counts.critical).toBe(6);
    expect(report.score).toBe(0);
  });

  it('问题按严重度排序、id 唯一，且不修改入参拓扑', () => {
    const snapshot = JSON.stringify(composite.topology);
    const report = reviewTopologyConfig(composite.topology);

    expect(JSON.stringify(composite.topology)).toBe(snapshot);
    expect(report.issues[0].severity).toBe('critical');
    expect(new Set(report.issues.map((item) => item.id)).size).toBe(report.issues.length);
    expect(report.counts.critical + report.counts.warning + report.counts.info).toBe(report.issues.length);
  });
});

// ============================================================
// 真机感 CLI 默写终端
// ============================================================

describe('CLI 解释器：分层提示符状态机', () => {
  it('createCliSession 默认停在用户视图，提示符与真机一致', () => {
    expect(createCliSession('huawei', 'R1')).toEqual({ vendor: 'huawei', deviceName: 'R1', view: 'user' });
    expect(cliPrompt(createCliSession('huawei', 'R1'))).toBe('<R1>');
    expect(cliPrompt(createCliSession('cisco', 'R1'))).toBe('R1>');
  });

  it('华为：system-view → interface → quit → return 逐级切换', () => {
    let state = createCliSession('huawei', 'R1');
    state = executeCliCommand(state, 'system-view', nat.topology, 'r1').state;
    expect(cliPrompt(state)).toBe('[R1]');

    state = executeCliCommand(state, 'int g0/0/1', nat.topology, 'r1').state;
    expect(cliPrompt(state)).toBe('[R1-GigabitEthernet0/0/1]');

    state = executeCliCommand(state, 'q', nat.topology, 'r1').state;
    expect(cliPrompt(state)).toBe('[R1]');

    state = executeCliCommand(state, 'return', nat.topology, 'r1').state;
    expect(cliPrompt(state)).toBe('<R1>');
  });

  it('华为：acl number / ospf 视图提示符', () => {
    let state = createCliSession('huawei', 'R1');
    state = executeCliCommand(state, 'sys', nat.topology, 'r1').state;
    state = executeCliCommand(state, 'acl number 3000', nat.topology, 'r1').state;
    expect(cliPrompt(state)).toBe('[R1-acl-adv-3000]');

    state = executeCliCommand(state, 'quit', nat.topology, 'r1').state;
    state = executeCliCommand(state, 'ospf 1', nat.topology, 'r1').state;
    expect(cliPrompt(state)).toBe('[R1-ospf-1]');
  });

  it('思科：enable → conf t → interface → exit → end 逐级切换', () => {
    let state = createCliSession('cisco', 'R1');
    state = executeCliCommand(state, 'en', nat.topology, 'r1').state;
    expect(cliPrompt(state)).toBe('R1#');

    state = executeCliCommand(state, 'conf t', nat.topology, 'r1').state;
    expect(cliPrompt(state)).toBe('R1(config)#');

    state = executeCliCommand(state, 'int g0/0/1', nat.topology, 'r1').state;
    expect(cliPrompt(state)).toBe('R1(config-if)#');

    state = executeCliCommand(state, 'exit', nat.topology, 'r1').state;
    expect(cliPrompt(state)).toBe('R1(config)#');

    state = executeCliCommand(state, 'end', nat.topology, 'r1').state;
    expect(cliPrompt(state)).toBe('R1#');
  });
});

describe('CLI 解释器：缩写、帮助、补全与报错', () => {
  it('华为缩写：dis ip rou / dis ip int br / dis cu', () => {
    expect(run(nat.topology, 'r1', 'huawei', ['dis ip rou']).output).toContain('Destination/Mask');
    expect(run(nat.topology, 'r1', 'huawei', ['dis ip rou']).output).toContain('192.168.10.0/24');
    expect(run(nat.topology, 'r1', 'huawei', ['dis ip int br']).output).toContain('GigabitEthernet0/0/1');
    expect(run(nat.topology, 'r1', 'huawei', ['dis cu']).output).toContain('sysname R1');
  });

  it('思科缩写：sh ip rou / sh ip int br / sh run', () => {
    expect(run(nat.topology, 'r1', 'cisco', ['sh ip rou']).output).toContain('Codes: C - connected');
    expect(run(nat.topology, 'r1', 'cisco', ['sh ip rou']).output).toContain('is directly connected');
    expect(run(nat.topology, 'r1', 'cisco', ['sh ip int br']).output).toContain('GigabitEthernet0/0/1');
    expect(run(nat.topology, 'r1', 'cisco', ['sh run']).output).toContain('hostname R1');
  });

  it('? 上下文帮助：用户视图与接口视图给出不同命令', () => {
    const userHelp = executeCliCommand(createCliSession('huawei', 'R1'), 'dis?', nat.topology, 'r1');
    expect(userHelp.output.join('\n')).toContain('display ip routing-table');
    expect(userHelp.output.join('\n')).toContain('display current-configuration');

    const ifHelp = run(nat.topology, 'r1', 'huawei', ['sys', 'int g0/0/1', '?']).output;
    expect(ifHelp).toContain('ip address <ip> <mask>');
    expect(ifHelp).toContain('nat outbound <aclId>');
  });

  it('Tab 补全：唯一候选直接补全，歧义时给出候选列表', () => {
    const session = createCliSession('huawei', 'R1');

    expect(completeCliInput(session, 'dis', nat.topology, 'r1').completed).toBe('display ');

    const ambiguous = completeCliInput(session, 'display ip ', nat.topology, 'r1');
    expect(ambiguous.candidates).toEqual(['interface', 'routing-table']);
    expect(ambiguous.completed).toBe('display ip ');
  });

  it('Tab 补全：接口视图下可补全本机端口名', () => {
    const systemState = executeCliCommand(createCliSession('huawei', 'R1'), 'sys', nat.topology, 'r1').state;
    const completion = completeCliInput(systemState, 'int g0/0/', nat.topology, 'r1');

    expect(completion.candidates).toContain('GigabitEthernet0/0/0');
    expect(completion.candidates).toContain('GigabitEthernet0/0/1');
  });

  it('错误命令返回真实厂商报错', () => {
    const huawei = executeCliCommand(createCliSession('huawei', 'R1'), 'foobar', nat.topology, 'r1');
    expect(huawei.output[0]).toBe("Error: Unrecognized command found at '^' position.");

    const cisco = executeCliCommand(createCliSession('cisco', 'R1'), 'foobar', nat.topology, 'r1');
    expect(cisco.output[0]).toBe("% Invalid input detected at '^' marker.");

    const incomplete = executeCliCommand(createCliSession('huawei', 'R1'), 'dis ip', nat.topology, 'r1');
    expect(incomplete.output[0]).toBe("Error: Incomplete command found at '^' position.");
  });
});

describe('CLI 解释器：只读诊断命令', () => {
  it('display ip interface brief 真实反映模拟断线链路的 down 状态', () => {
    const cut: Topology = {
      ...nat.topology,
      links: nat.topology.links.map((link) =>
        link.target.deviceId === 'srv-pub' ? { ...link, disabled: true } : link,
      ),
    };
    const output = run(cut, 'r1', 'huawei', ['dis ip int br']).output;

    expect(output).toMatch(/GigabitEthernet0\/0\/1\s+202\.100\.1\.1\/24\s+down\s+down/);
    expect(output).toContain('模拟断线');
    expect(run(nat.topology, 'r1', 'huawei', ['dis ip int br']).output).toMatch(/GigabitEthernet0\/0\/1\s+202\.100\.1\.1\/24\s+up\s+up/);
  });

  it('display acl all 输出规则与接口绑定', () => {
    const output = run(dorm.topology, 'r1', 'huawei', ['dis acl all']).output;

    expect(output).toContain('acl number 3000');
    expect(output).toContain('rule 10 deny icmp source 192.168.10.0 0.0.0.255 destination 10.0.1.0 0.0.0.255');
    expect(output).toContain('绑定');
  });

  it('思科 show access-lists 使用合法的扩展 ACL 号段', () => {
    const output = run(dorm.topology, 'r1', 'cisco', ['sh access-lists']).output;

    expect(output).toContain('Extended IP access list 100');
    expect(output).toContain('deny icmp 192.168.10.0 0.0.0.255 10.0.1.0 0.0.0.255');
    expect(output).not.toMatch(/access list 3\d{3}/);
  });

  it('display vlan 输出交换机 VLAN 列表', () => {
    const output = run(trunk.topology, 'sw1', 'huawei', ['dis vlan']).output;

    expect(output).toContain('The total number of vlans is : 2');
    expect(output).toContain('VLAN 0010');
    expect(output).toContain('VLAN 0020');
  });

  it('display current-configuration 与导出器语法对齐', () => {
    const output = run(nat.topology, 'r1', 'huawei', ['dis cu']).output;

    expect(output).toContain('sysname R1');
    expect(output).toContain('ip address 202.100.1.1 255.255.255.0');
  });

  it('ping / tracert 直接读取实时仿真结果', () => {
    const ping = run(nat.topology, 'pc-office', 'huawei', ['ping 202.100.1.100']).output;
    expect(ping).toContain('100.00% packet loss');
    expect(ping).toContain('诊断：');

    const tracert = run(nat.topology, 'pc-office', 'huawei', ['tracert 202.100.1.100']).output;
    expect(tracert).toContain('traceroute to 202.100.1.100');
    expect(tracert).toContain('R1');

    const ciscoPing = run(clean.topology, 'pc1', 'cisco', ['ping 10.0.20.10']).output;
    expect(ciscoPing).toContain('Success rate is 100 percent (5/5)');
  });

  it('只读命令不产生拓扑变更', () => {
    const result = executeCliCommand(createCliSession('huawei', 'R1'), 'dis ip rou', nat.topology, 'r1');

    expect(result.changed).toBe(false);
    expect(result.updatedTopology).toBeUndefined();
  });
});

describe('CLI 解释器：写配置命令端到端闭环', () => {
  it('场景 ⑥：用 CLI 把 VLAN 20 加进 Trunk 后 ping 全绿', () => {
    const before = simulatePing(trunk.topology, trunk.srcDeviceId, trunk.dstIp);
    expect(before.success).toBe(false);

    const fixed = run(trunk.topology, 'sw1', 'huawei', [
      'sys',
      'int g0/0/24',
      'port trunk allow-pass vlan add 20',
      'q',
      'q',
    ]);

    expect(deviceOf(fixed.topology, 'sw1').interfaces.find((iface) => iface.name === 'G0/0/24')?.allowedVlans).toEqual([10, 20]);
    const after = simulatePing(fixed.topology, trunk.srcDeviceId, trunk.dstIp);
    expect(after.success).toBe(true);
    expect(after.steps.every((step) => step.status !== 'drop')).toBe(true);
  });

  it('场景 ⑦：用 CLI 补回程静态路由后 ping 全绿', () => {
    const before = simulatePing(returnRoute.topology, returnRoute.srcDeviceId, returnRoute.dstIp);
    expect(before.success).toBe(false);

    const fixed = run(returnRoute.topology, 'r2', 'huawei', [
      'sys',
      'ip route-static 192.168.1.0 255.255.255.0 10.0.12.1',
      'dis ip rou',
    ]);

    expect(fixed.output).toContain('192.168.1.0/24');
    expect(deviceOf(fixed.topology, 'r2').staticRoutes).toEqual([
      { destination: '192.168.1.0/24', nextHop: '10.0.12.1' },
    ]);
    expect(simulatePing(fixed.topology, returnRoute.srcDeviceId, returnRoute.dstIp).success).toBe(true);
  });

  it('场景 ⑨：用 CLI 开启出口 NAT 后 ping 全绿（含 snat）', () => {
    const fixed = run(nat.topology, 'r1', 'huawei', ['sys', 'int g0/0/1', 'nat outbound 2000']);

    expect(deviceOf(fixed.topology, 'r1').natOutbound).toMatchObject({ egressInterface: 'G0/0/1' });
    const after = simulatePing(fixed.topology, nat.srcDeviceId, nat.dstIp);
    expect(after.success).toBe(true);
    expect(after.steps.every((step) => step.status !== 'drop')).toBe(true);
    expect(after.forward.some((step) => step.packetSnapshot?.natTranslated?.direction === 'snat')).toBe(true);
  });

  it('校园网 Cisco 标准 ACL 限制 NAT 范围，二次导出只保留一条规则', () => {
    const campus = preset('trouble-campus-nat');
    const pat = 'ip nat inside source list 1 interface Gi0/1 overload';
    const rule = 'access-list 1 permit 200.10.10.0 0.0.0.255';
    const runNat = (...commands: string[]) => run(campus.topology, 'r3', 'cisco', ['en', 'conf t', ...commands]);
    expect(deviceOf(runNat(pat).topology, 'r3').natOutbound).toBeUndefined();
    const { topology } = runNat(rule, pat);
    expect(deviceOf(topology, 'r3').natOutbound?.aclId).toBe('1');
    expect(simulatePing(topology, 'pc0', campus.dstIp).success).toBe(true);
    expect(simulatePing(topology, 'pc1', campus.dstIp).success).toBe(false);
    expect(exportCiscoCli(topology).split('\n').filter(line => line.startsWith('access-list 1 '))).toEqual([rule]);
    expect(deviceOf(runNat(rule, 'no ' + rule).topology, 'r3').acls).toEqual([]);
  });

  it('NAT 随 ACL 删除、重建和顺序变化生效，不沿用旧的放行范围', () => {
    const campus = preset('trouble-campus-nat');
    const permit = 'access-list 1 permit 200.10.0.0 0.0.31.255';
    const deny = 'access-list 1 deny 200.10.10.0 0.0.0.255';
    const pat = 'ip nat inside source list 1 interface Gi0/1 overload';
    const configured = run(campus.topology, 'r3', 'cisco', ['en', 'conf t', permit, pat, deny]).topology;
    expect(simulatePing(configured, 'pc0', campus.dstIp).success).toBe(true);
    expect(reviewTopologyConfig(configured).issues.some(i => i.ruleCode === 'NAT_MISSING_ON_PUBLIC_EGRESS')).toBe(false);
    const deleted = run(configured, 'r3', 'cisco', ['en', 'conf t', 'no access-list 1']).topology;
    expect(simulatePing(deleted, 'pc0', campus.dstIp).success).toBe(false);
    expect(reviewTopologyConfig(deleted).counts.critical).toBe(1);
    expect(exportCiscoCli(deleted)).not.toContain('access-list 1 permit');
    const restored = run(deleted, 'r3', 'cisco', ['en', 'conf t', deny, permit]).topology;
    expect(simulatePing(restored, 'pc0', campus.dstIp).success).toBe(false);
    expect(simulatePing(restored, 'pc1', campus.dstIp).success).toBe(true);
    expect(reviewTopologyConfig(restored).counts.critical).toBe(1);
    expect(exportCiscoCli(restored)).toContain(deny + '\n' + permit);
    expect(exportHuaweiCli(restored)).toContain('rule 10 deny source 200.10.10.0 0.0.0.255');
  });

  it('写命令不修改原拓扑（不可变更新）', () => {
    const snapshot = JSON.stringify(nat.topology);
    run(nat.topology, 'r1', 'huawei', ['sys', 'int g0/0/1', 'nat outbound 2000']);

    expect(JSON.stringify(nat.topology)).toBe(snapshot);
  });

  it('华为 ACL 视图：undo rule 删除误杀规则后流量放行', () => {
    const fixed = run(dorm.topology, 'r1', 'huawei', ['sys', 'acl number 3000', 'undo rule 10', 'dis acl all']);

    expect(fixed.output).toContain('rule 20 permit');
    expect(fixed.output).not.toContain('rule 10 deny');
    expect(simulatePing(fixed.topology, dorm.srcDeviceId, dorm.dstIp).success).toBe(true);
  });

  it('华为 ACL 视图：rule 新增规则并绑定到接口后立即生效', () => {
    const fixed = run(clean.topology, 'r1', 'huawei', [
      'sys',
      'acl number 3000',
      'rule 10 deny icmp source 192.168.10.0 0.0.0.255 destination 10.0.20.0 0.0.0.255',
      'q',
      'int g0/0/0',
      'traffic-filter inbound acl 3000',
    ]);

    expect(deviceOf(fixed.topology, 'r1').interfaces[0].inboundAclId).toBe('3000');
    expect(simulatePing(fixed.topology, clean.srcDeviceId, clean.dstIp).success).toBe(false);
  });

  it('思科写命令：hostname / switchport access vlan / do show', () => {
    const fixed = run(trunk.topology, 'sw1', 'cisco', [
      'en',
      'conf t',
      'hostname SW-3F-CLI',
      'int g0/0/1',
      'switchport access vlan 30',
      'do show vlan brief',
      'end',
    ]);

    const sw1 = deviceOf(fixed.topology, 'sw1');
    expect(sw1.name).toBe('SW-3F-CLI');
    expect(fixed.state.deviceName).toBe('SW-3F-CLI');
    expect(sw1.interfaces.find((iface) => iface.name === 'G0/0/1')?.pvid).toBe(30);
    expect(fixed.output).toContain('VLAN0030');
  });

  it('自动创建 dot1q 子接口并配置网关 IP', () => {
    const fixed = run(composite.topology, 'r1', 'huawei', [
      'sys',
      'int g0/0/0.30',
      'ip address 192.168.30.1 255.255.255.0',
      'dot1q termination vid 30',
    ]);

    expect(deviceOf(fixed.topology, 'r1').interfaces.find((iface) => iface.name === 'G0/0/0.30')).toMatchObject({
      ip: '192.168.30.1',
      mask: '255.255.255.0',
      vlanId: 30,
      parentInterface: 'G0/0/0',
    });
  });

  it('undo / no 删除静态路由后路由表实时更新', () => {
    const huawei = run(returnRoute.topology, 'r1', 'huawei', [
      'sys',
      'undo ip route-static 10.0.2.0 255.255.255.0 10.0.12.2',
    ]);
    expect(deviceOf(huawei.topology, 'r1').staticRoutes).toEqual([]);

    const cisco = run(returnRoute.topology, 'r1', 'cisco', [
      'en',
      'conf t',
      'no ip route 10.0.2.0 255.255.255.0 10.0.12.2',
    ]);
    expect(deviceOf(cisco.topology, 'r1').staticRoutes).toEqual([]);
  });

  it('PC 终端辅助命令：ipconfig 查看、set ip 修复缺网关', () => {
    expect(run(composite.topology, 'pc-fin', 'huawei', ['ipconfig']).output).toContain('（未配置）');

    const fixed = run(composite.topology, 'pc-fin', 'huawei', ['set ip 192.168.30.10 255.255.255.0 192.168.30.1']);
    expect(deviceOf(fixed.topology, 'pc-fin').interfaces[0].gateway).toBe('192.168.30.1');
    expect(
      reviewTopologyConfig(fixed.topology).issues.some(
        (item) => item.ruleCode === 'HOST_GATEWAY_MISSING_OR_MISMATCH',
      ),
    ).toBe(false);
  });
});
