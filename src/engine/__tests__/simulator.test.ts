import { describe, expect, it } from 'vitest';
import type { AclRule, Device, DeviceInterface, Link, Topology } from '../types';
import { simulatePing } from '../simulator';
import { exportCiscoCli, exportHuaweiCli } from '../cliExporter';

let linkSeq = 0;

function link(a: [string, string], b: [string, string]): Link {
  linkSeq += 1;
  return {
    id: `L${linkSeq}`,
    source: { deviceId: a[0], port: a[1] },
    target: { deviceId: b[0], port: b[1] },
  };
}

function port(
  name: string,
  ip?: string,
  mask?: string,
  extra: Partial<DeviceInterface> = {},
): DeviceInterface {
  return { name, ip, mask, ...extra };
}

function host(id: string, name: string, ip: string, gateway?: string, type: 'pc' | 'server' = 'pc'): Device {
  return {
    id,
    name,
    type,
    position: { x: 0, y: 0 },
    interfaces: [port('G0/0/1', ip, '255.255.255.0', gateway ? { gateway } : {})],
  };
}

function switchDevice(
  id: string,
  name: string,
  ports: Array<{ name: string; mode: 'access' | 'trunk'; pvid?: number; allowedVlans?: number[] }>,
): Device {
  return {
    id,
    name,
    type: 'switch',
    position: { x: 0, y: 0 },
    interfaces: ports.map((item) => ({
      name: item.name,
      mode: item.mode,
      pvid: item.pvid,
      allowedVlans: item.allowedVlans,
    })),
  };
}

function routerDevice(
  id: string,
  name: string,
  interfaces: DeviceInterface[],
  extra: Partial<Device> = {},
): Device {
  return { id, name, type: 'router', position: { x: 0, y: 0 }, interfaces, ...extra };
}

function acl(id: string, aclId: string, overrides: Partial<AclRule> = {}): AclRule {
  return {
    id,
    aclId,
    action: 'permit',
    srcCidr: '0.0.0.0/0',
    dstCidr: '0.0.0.0/0',
    protocol: 'any',
    ...overrides,
  };
}

describe('同网段与本征 VLAN 转发', () => {
  it('同一交换机、同一 VLAN 的两台 PC 可以直接 Ping 通', () => {
    const topology: Topology = {
      devices: [
        host('pc1', 'PC1', '10.0.10.10'),
        host('pc2', 'PC2', '10.0.10.20'),
        switchDevice('sw1', 'SW1', [
          { name: 'G0/0/1', mode: 'access', pvid: 10 },
          { name: 'G0/0/2', mode: 'access', pvid: 10 },
        ]),
      ],
      links: [
        link(['pc1', 'G0/0/1'], ['sw1', 'G0/0/1']),
        link(['pc2', 'G0/0/1'], ['sw1', 'G0/0/2']),
      ],
    };

    const result = simulatePing(topology, 'pc1', '10.0.10.20');

    expect(result.success).toBe(true);
    expect(result.forward.at(-1)?.status).toBe('delivered');
    expect(result.forward.some((step) => step.deviceId === 'sw1')).toBe(true);
    expect(result.summary).toContain('Ping 通');
  });

  it('跨两台交换机、Trunk 正确放行 VLAN 10 时 Ping 通', () => {
    const topology: Topology = {
      devices: [
        host('pc1', 'PC1', '10.0.10.10'),
        host('pc2', 'PC2', '10.0.10.20'),
        switchDevice('sw1', 'SW1', [
          { name: 'G0/0/1', mode: 'access', pvid: 10 },
          { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10] },
        ]),
        switchDevice('sw2', 'SW2', [
          { name: 'G0/0/1', mode: 'access', pvid: 10 },
          { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10] },
        ]),
      ],
      links: [
        link(['pc1', 'G0/0/1'], ['sw1', 'G0/0/1']),
        link(['sw1', 'G0/0/24'], ['sw2', 'G0/0/24']),
        link(['pc2', 'G0/0/1'], ['sw2', 'G0/0/1']),
      ],
    };

    const result = simulatePing(topology, 'pc1', '10.0.10.20');

    expect(result.success).toBe(true);
    expect(result.forward.filter((step) => step.deviceId === 'sw1' || step.deviceId === 'sw2').length).toBeGreaterThanOrEqual(2);
  });

  it('Trunk 漏放 VLAN 10 时丢包，并给出补齐 allow-pass 的修复建议', () => {
    const topology: Topology = {
      devices: [
        host('pc1', 'PC1', '10.0.10.10'),
        host('pc2', 'PC2', '10.0.10.20'),
        switchDevice('sw1', 'SW1', [
          { name: 'G0/0/1', mode: 'access', pvid: 10 },
          { name: 'G0/0/24', mode: 'trunk', allowedVlans: [20] },
        ]),
        switchDevice('sw2', 'SW2', [
          { name: 'G0/0/1', mode: 'access', pvid: 10 },
          { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10] },
        ]),
      ],
      links: [
        link(['pc1', 'G0/0/1'], ['sw1', 'G0/0/1']),
        link(['sw1', 'G0/0/24'], ['sw2', 'G0/0/24']),
        link(['pc2', 'G0/0/1'], ['sw2', 'G0/0/1']),
      ],
    };

    const result = simulatePing(topology, 'pc1', '10.0.10.20');

    expect(result.success).toBe(false);
    expect(result.failure?.status).toBe('drop');
    expect(result.failure?.deviceId).toBe('sw1');
    expect(result.failure?.humanSummary).toContain('VLAN 10');
    expect(result.failure?.techDetail).toContain('allowedVlans');
    expect(result.failure?.fixSuggestion?.kind).toBe('add-trunk-vlan');
    expect(result.failure?.fixSuggestion?.patch).toMatchObject({ vlan: 10 });
  });

  it('按 PVID 自动划分 VLAN 的接入口能正常互通', () => {
    const topology: Topology = {
      devices: [
        host('pc1', 'PC1', '192.168.1.10'),
        host('pc2', 'PC2', '192.168.1.20'),
        switchDevice('sw1', 'SW1', [
          { name: 'G0/0/1', mode: 'access', pvid: 30 },
          { name: 'G0/0/2', mode: 'access', pvid: 30 },
        ]),
      ],
      links: [
        link(['pc1', 'G0/0/1'], ['sw1', 'G0/0/1']),
        link(['pc2', 'G0/0/1'], ['sw1', 'G0/0/2']),
      ],
    };

    const result = simulatePing(topology, 'pc1', '192.168.1.20');
    expect(result.success).toBe(true);
    expect(result.forward.every((step) => step.status !== 'drop')).toBe(true);
  });
});

describe('单臂路由', () => {
  function oneArmTopology(withSubinterfaces: boolean): Topology {
    const routerInterfaces: DeviceInterface[] = withSubinterfaces
      ? [
          port('G0/0/0', undefined, undefined, { mode: 'routed' }),
          port('G0/0/0.10', '10.0.10.1', '255.255.255.0', {
            vlanId: 10,
            parentInterface: 'G0/0/0',
          }),
          port('G0/0/0.20', '10.0.20.1', '255.255.255.0', {
            vlanId: 20,
            parentInterface: 'G0/0/0',
          }),
        ]
      : [port('G0/0/0', '10.0.10.1', '255.255.255.0', { mode: 'routed' })];

    return {
      devices: [
        host('pc1', 'PC1', '10.0.10.10', '10.0.10.1'),
        host('pc2', 'PC2', '10.0.20.20', '10.0.20.1'),
        switchDevice('sw1', 'SW1', [
          { name: 'G0/0/1', mode: 'access', pvid: 10 },
          { name: 'G0/0/2', mode: 'access', pvid: 20 },
          { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10, 20] },
        ]),
        routerDevice('r1', 'R1', routerInterfaces),
      ],
      links: [
        link(['pc1', 'G0/0/1'], ['sw1', 'G0/0/1']),
        link(['pc2', 'G0/0/1'], ['sw1', 'G0/0/2']),
        link(['sw1', 'G0/0/24'], ['r1', 'G0/0/0']),
      ],
    };
  }

  it('单臂路由子接口让两个 VLAN 互通', () => {
    const result = simulatePing(oneArmTopology(true), 'pc1', '10.0.20.20');

    expect(result.success).toBe(true);
    const routerSteps = result.forward.filter((step) => step.deviceId === 'r1');
    expect(routerSteps.length).toBeGreaterThan(0);
    // 路由器在两个 VLAN 之间转发时会重新封装：出方向打上 VLAN 20 标签
    expect(routerSteps[0].vlan).toBe(20);
    expect(routerSteps[0].outPort).toBe('G0/0/0.20');
    expect(result.summary).toContain('Ping 通');
  });

  it('缺少 dot1q 子接口时丢包，并建议补子接口', () => {
    const result = simulatePing(oneArmTopology(false), 'pc1', '10.0.20.20');

    expect(result.success).toBe(false);
    expect(result.failure?.deviceId).toBe('r1');
    expect(result.failure?.humanSummary).toContain('子接口');
    expect(result.failure?.fixSuggestion?.kind).toBe('add-subinterface');
    expect(result.failure?.fixSuggestion?.patch).toMatchObject({ vlanId: 10, parentInterface: 'G0/0/0' });
  });
});

describe('静态路由与 OSPF', () => {
  function staticTopology(withReturnRoute: boolean): Topology {
    return {
      devices: [
        host('pc1', 'PC1', '10.0.10.10', '10.0.10.1'),
        host('pc2', 'PC2', '10.0.20.20', '10.0.20.1'),
        routerDevice(
          'r1',
          'R1',
          [
            port('G0/0/0', '10.0.10.1', '255.255.255.0'),
            port('G0/0/1', '10.0.12.1', '255.255.255.252'),
          ],
          { staticRoutes: [{ destination: '10.0.20.0/24', nextHop: '10.0.12.2' }] },
        ),
        routerDevice(
          'r2',
          'R2',
          [
            port('G0/0/0', '10.0.12.2', '255.255.255.252'),
            port('G0/0/1', '10.0.20.1', '255.255.255.0'),
          ],
          withReturnRoute
            ? { staticRoutes: [{ destination: '10.0.10.0/24', nextHop: '10.0.12.1' }] }
            : {},
        ),
      ],
      links: [
        link(['pc1', 'G0/0/1'], ['r1', 'G0/0/0']),
        link(['r1', 'G0/0/1'], ['r2', 'G0/0/0']),
        link(['pc2', 'G0/0/1'], ['r2', 'G0/0/1']),
      ],
    };
  }

  it('双向静态路由配置正确时 Ping 通', () => {
    const result = simulatePing(staticTopology(true), 'pc1', '10.0.20.20');

    expect(result.success).toBe(true);
    const r1Forward = result.forward.find((step) => step.deviceId === 'r1');
    expect(r1Forward?.techDetail).toContain('source=static');
    expect(r1Forward?.techDetail).toContain('nextHop=10.0.12.2');
  });

  it('漏配回程静态路由时，去程到达但回程丢包，并建议补回程路由', () => {
    const result = simulatePing(staticTopology(false), 'pc1', '10.0.20.20');

    expect(result.success).toBe(false);
    expect(result.forward.at(-1)?.status).toBe('delivered');
    expect(result.return.length).toBeGreaterThan(0);
    expect(result.failure?.direction).toBe('return');
    expect(result.failure?.deviceId).toBe('r2');
    expect(result.failure?.humanSummary).toContain('路由表');
    expect(result.failure?.fixSuggestion?.kind).toBe('add-static-route');
    expect(result.failure?.fixSuggestion?.patch).toMatchObject({
      destination: '10.0.10.0/24',
      nextHop: '10.0.12.1',
    });
    expect(result.summary).toContain('回程');
  });

  function ospfTopology(enableR1 = true): Topology {
    return {
      devices: [
        host('pc1', 'PC1', '10.0.10.10', '10.0.10.1'),
        host('pc3', 'PC3', '10.0.30.10', '10.0.30.1', 'server'),
        routerDevice(
          'r1',
          'R1',
          [
            port('G0/0/0', '10.0.10.1', '255.255.255.0'),
            port('G0/0/1', '10.1.12.1', '255.255.255.252'),
            port('G0/0/2', '10.1.13.1', '255.255.255.252'),
          ],
          { ospfEnabled: enableR1 },
        ),
        routerDevice(
          'r2',
          'R2',
          [
            port('G0/0/0', '10.1.12.2', '255.255.255.252'),
            port('G0/0/1', '10.1.23.2', '255.255.255.252'),
          ],
          { ospfEnabled: true },
        ),
        routerDevice(
          'r3',
          'R3',
          [
            port('G0/0/0', '10.1.13.3', '255.255.255.252'),
            port('G0/0/1', '10.1.23.3', '255.255.255.252'),
            port('G0/0/2', '10.0.30.1', '255.255.255.0'),
          ],
          { ospfEnabled: true },
        ),
      ],
      links: [
        link(['pc1', 'G0/0/1'], ['r1', 'G0/0/0']),
        link(['r1', 'G0/0/1'], ['r2', 'G0/0/0']),
        link(['r2', 'G0/0/1'], ['r3', 'G0/0/1']),
        link(['r1', 'G0/0/2'], ['r3', 'G0/0/0']),
        link(['pc3', 'G0/0/1'], ['r3', 'G0/0/2']),
      ],
    };
  }

  it('直连线错接空白口时，OSPF 必须绕行实际可达的邻居', () => {
    const topology = ospfTopology();
    const r1 = topology.devices.find((device) => device.id === 'r1')!;
    r1.interfaces.push(port('G0/0/3'));
    const direct = topology.links.find((edge) => edge.source.deviceId === 'r1' && edge.target.deviceId === 'r3')!;
    direct.source.port = 'G0/0/3';

    const result = simulatePing(topology, 'pc1', '10.0.30.10');
    expect(result.success).toBe(true);
    expect(result.forward.map((step) => step.deviceId)).toEqual(['pc1', 'r1', 'r2', 'r3', 'pc3']);
  });

  it('三台路由器开启 OSPF 后自动收敛，并优先选择直连的最短路径', () => {
    const result = simulatePing(ospfTopology(), 'pc1', '10.0.30.10');

    expect(result.success).toBe(true);
    const r1Forward = result.forward.find((step) => step.deviceId === 'r1');
    expect(r1Forward?.techDetail).toContain('source=ospf');
    expect(r1Forward?.techDetail).toContain('nextHop=10.1.13.3');
    expect(result.forward.some((step) => step.deviceId === 'r3')).toBe(true);
  });

  it('未开启 OSPF 且没有静态路由时，R1 无路由丢包', () => {
    const result = simulatePing(ospfTopology(false), 'pc1', '10.0.30.10');

    expect(result.success).toBe(false);
    expect(result.failure?.deviceId).toBe('r1');
    expect(result.failure?.fixSuggestion?.kind).toBe('add-static-route');
  });
});

describe('ACL 匹配', () => {
  function aclTopology(rules: AclRule[]): Topology {
    return {
      devices: [
        host('pc1', 'PC1', '10.0.10.10', '10.0.10.1'),
        host('pc2', 'PC2', '10.0.20.20', '10.0.20.1'),
        routerDevice(
          'r1',
          'R1',
          [
            port('G0/0/0', '10.0.10.1', '255.255.255.0', { inboundAclId: '3000' }),
            port('G0/0/1', '10.0.20.1', '255.255.255.0'),
          ],
          { acls: rules },
        ),
      ],
      links: [
        link(['pc1', 'G0/0/1'], ['r1', 'G0/0/0']),
        link(['pc2', 'G0/0/1'], ['r1', 'G0/0/1']),
      ],
    };
  }

  it('ACL 顺序写反（先 deny all 再 permit）会误杀正常流量，并建议调整顺序', () => {
    const result = simulatePing(
      aclTopology([
        acl('10', '3000', { action: 'deny', protocol: 'icmp' }),
        acl('20', '3000', {
          action: 'permit',
          protocol: 'icmp',
          srcCidr: '10.0.10.10/32',
          dstCidr: '10.0.20.20/32',
        }),
      ]),
      'pc1',
      '10.0.20.20',
    );

    expect(result.success).toBe(false);
    expect(result.failure?.layer).toBe('L4');
    expect(result.failure?.fixSuggestion?.kind).toBe('reorder-acl');
    expect(result.failure?.fixSuggestion?.patch).toMatchObject({
      moveRuleId: '20',
      beforeRuleId: '10',
    });
    expect(result.failure?.humanSummary).toContain('顺序');
  });

  it('ACL 顺序正确（先 permit 精确流量再 deny）时 Ping 通', () => {
    const result = simulatePing(
      aclTopology([
        acl('10', '3000', {
          action: 'permit',
          protocol: 'icmp',
          srcCidr: '10.0.10.10/32',
          dstCidr: '10.0.20.20/32',
        }),
        acl('20', '3000', { action: 'deny', protocol: 'icmp' }),
      ]),
      'pc1',
      '10.0.20.20',
    );

    expect(result.success).toBe(true);
  });

  it('ACL 末尾隐式拒绝会丢掉未命中放行规则的流量', () => {
    const result = simulatePing(
      aclTopology([acl('10', '3000', { action: 'deny', protocol: 'tcp', dstPort: 80 })]),
      'pc1',
      '10.0.20.20',
    );

    expect(result.success).toBe(false);
    expect(result.failure?.humanSummary).toContain('默认拒绝');
    expect(result.failure?.fixSuggestion?.kind).toBe('add-acl-permit');
    expect(result.failure?.techDetail).toContain('隐式 deny');
  });
});

describe('终端与目标异常', () => {
  it('PC 缺少默认网关时跨网段丢包，建议配置网关', () => {
    const topology: Topology = {
      devices: [
        { id: 'pc1', name: 'PC1', type: 'pc', position: { x: 0, y: 0 }, interfaces: [port('G0/0/1', '10.0.10.10', '255.255.255.0')] },
        host('pc2', 'PC2', '10.0.20.20', '10.0.20.1'),
        routerDevice('r1', 'R1', [
          port('G0/0/0', '10.0.10.1', '255.255.255.0'),
          port('G0/0/1', '10.0.20.1', '255.255.255.0'),
        ]),
      ],
      links: [
        link(['pc1', 'G0/0/1'], ['r1', 'G0/0/0']),
        link(['pc2', 'G0/0/1'], ['r1', 'G0/0/1']),
      ],
    };

    const result = simulatePing(topology, 'pc1', '10.0.20.20');

    expect(result.success).toBe(false);
    expect(result.failure?.deviceId).toBe('pc1');
    expect(result.failure?.fixSuggestion?.kind).toBe('add-gateway');
  });

  it('目标 IP 不存在时在 ARP 阶段丢包', () => {
    const topology: Topology = {
      devices: [
        host('pc1', 'PC1', '10.0.10.10'),
        host('pc2', 'PC2', '10.0.10.20'),
        switchDevice('sw1', 'SW1', [
          { name: 'G0/0/1', mode: 'access', pvid: 1 },
          { name: 'G0/0/2', mode: 'access', pvid: 1 },
        ]),
      ],
      links: [
        link(['pc1', 'G0/0/1'], ['sw1', 'G0/0/1']),
        link(['pc2', 'G0/0/1'], ['sw1', 'G0/0/2']),
      ],
    };

    const result = simulatePing(topology, 'pc1', '10.0.10.99');

    expect(result.success).toBe(false);
    expect(result.failure?.humanSummary).toContain('10.0.10.99');
    expect(result.failure?.fixSuggestion?.kind).toBe('check-ip-config');
  });

  it('每个 TraceStep 都包含连续 hopIndex、大白话原因与专业证据', () => {
    const topology: Topology = {
      devices: [
        host('pc1', 'PC1', '10.0.10.10'),
        host('pc2', 'PC2', '10.0.10.20'),
        switchDevice('sw1', 'SW1', [
          { name: 'G0/0/1', mode: 'access', pvid: 10 },
          { name: 'G0/0/2', mode: 'access', pvid: 10 },
        ]),
      ],
      links: [
        link(['pc1', 'G0/0/1'], ['sw1', 'G0/0/1']),
        link(['pc2', 'G0/0/1'], ['sw1', 'G0/0/2']),
      ],
    };

    const result = simulatePing(topology, 'pc1', '10.0.10.20');

    expect(result.success).toBe(true);
    expect(result.steps.length).toBe(result.forward.length + result.return.length);
    result.steps.forEach((step, index) => {
      expect(step.hopIndex).toBeGreaterThan(0);
      expect(step.humanSummary.length).toBeGreaterThan(0);
      expect(step.techDetail.length).toBeGreaterThan(0);
      if (index < result.forward.length) {
        expect(step.hopIndex).toBe(index + 1);
        expect(step.direction).toBe('forward');
      }
    });
    expect(result.steps.some((step) => step.status === 'delivered')).toBe(true);
  });
});

describe('CLI 导出', () => {
  function exportTopology(): Topology {
    return {
      devices: [
        host('pc1', 'PC1', '10.0.10.10', '10.0.10.1'),
        switchDevice('sw1', 'SW1', [
          { name: 'G0/0/1', mode: 'access', pvid: 10 },
          { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10, 20] },
        ]),
        routerDevice(
          'r1',
          'R1',
          [
            port('G0/0/0.10', '10.0.10.1', '255.255.255.0', { vlanId: 10, parentInterface: 'G0/0/0' }),
            port('G0/0/1', '10.0.20.1', '255.255.255.0', { inboundAclId: '3000' }),
          ],
          {
            staticRoutes: [{ destination: '10.0.30.0/24', nextHop: '10.0.20.2' }],
            acls: [
              acl('10', '3000', {
                action: 'permit',
                protocol: 'icmp',
                srcCidr: '10.0.10.0/24',
                dstCidr: '10.0.30.0/24',
              }),
              acl('20', '3000', { action: 'deny', protocol: 'any' }),
            ],
          },
        ),
      ],
      links: [
        link(['pc1', 'G0/0/1'], ['sw1', 'G0/0/1']),
        link(['sw1', 'G0/0/24'], ['r1', 'G0/0/0']),
      ],
    };
  }

  it('导出华为 VRP 配置包含 VLAN、Trunk、子接口、ACL 与静态路由', () => {
    const output = exportHuaweiCli(exportTopology());

    expect(output).toContain('sysname R1');
    expect(output).toContain('vlan batch 10 20');
    expect(output).toContain('port link-type trunk');
    expect(output).toContain('port trunk allow-pass vlan 10 20');
    expect(output).toContain('dot1q termination vid 10');
    expect(output).toContain('acl number 3000');
    expect(output).toContain('rule 10 permit icmp source 10.0.10.0 0.0.0.255');
    expect(output).toContain('traffic-filter inbound acl 3000');
    expect(output).toContain('ip route-static 10.0.30.0 255.255.255.0 10.0.20.2');
  });

  it('导出 Cisco IOS 配置包含 switchport、dot1Q、ACL 与静态路由', () => {
    const output = exportCiscoCli(exportTopology());

    expect(output).toContain('hostname R1');
    expect(output).toContain('vlan 10');
    expect(output).toContain('switchport mode trunk');
    expect(output).toContain('switchport trunk allowed vlan 10,20');
    expect(output).toContain('encapsulation dot1Q 10');
    // 华为扩展 ACL 3000 映射为思科合法扩展号段 100-199
    expect(output).toContain('access-list 100 permit icmp 10.0.10.0 0.0.0.255 10.0.30.0 0.0.0.255');
    expect(output).toContain('ip access-group 100 in');
    expect(output).toContain('ip route 10.0.30.0 255.255.255.0 10.0.20.2');
  });
});

describe('多网卡终端的物理路径', () => {
  it.each([
    ['G0/0/1', 'G0/0/2'],
    ['G0/0/2', 'G0/0/1'],
    ['G0/0/2', 'G0/0/2'],
  ])('配置 IP 在一号口时错接 %s → %s 会丢包，接回一号口后恢复', (source, target) => {
    const a = host('a', 'PC-A', '192.168.50.10');
    const b = host('b', 'PC-B', '192.168.50.20');
    a.interfaces.push(port('G0/0/2'));
    b.interfaces.push(port('G0/0/2'));
    const topology = { devices: [a, b], links: [link(['a', source], ['b', target])] };
    const failed = simulatePing(topology, 'a', '192.168.50.20');
    expect(failed.success).toBe(false);
    expect(failed.failure?.layer).toBe('L1');
    topology.links = [link(['a', 'G0/0/1'], ['b', 'G0/0/1'])];
    expect(simulatePing(topology, 'a', '192.168.50.20').success).toBe(true);
  });
});
