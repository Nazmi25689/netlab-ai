import { describe, expect, it } from 'vitest';
import type { AclRule, Device, DeviceInterface, Link, Topology } from '../types';
import { simulatePing } from '../simulator';
import { applyFix } from '../fixApplier';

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

describe('一键修复执行器', () => {
  it('add-trunk-vlan：把漏放的 VLAN 加入 trunk，重跑后 Ping 通', () => {
    const topology: Topology = {
      devices: [
        host('pc1', 'PC1', '10.0.10.10'),
        host('pc2', 'PC2', '10.0.10.20'),
        {
          id: 'sw1', name: 'SW1', type: 'switch', position: { x: 0, y: 0 },
          interfaces: [
            port('G0/0/1', undefined, undefined, { mode: 'access', pvid: 10 }),
            port('G0/0/24', undefined, undefined, { mode: 'trunk', allowedVlans: [20] }),
          ],
        },
        {
          id: 'sw2', name: 'SW2', type: 'switch', position: { x: 0, y: 0 },
          interfaces: [
            port('G0/0/1', undefined, undefined, { mode: 'access', pvid: 10 }),
            port('G0/0/24', undefined, undefined, { mode: 'trunk', allowedVlans: [10] }),
          ],
        },
      ],
      links: [
        link(['pc1', 'G0/0/1'], ['sw1', 'G0/0/1']),
        link(['sw1', 'G0/0/24'], ['sw2', 'G0/0/24']),
        link(['pc2', 'G0/0/1'], ['sw2', 'G0/0/1']),
      ],
    };

    const before = simulatePing(topology, 'pc1', '10.0.10.20');
    expect(before.success).toBe(false);
    expect(before.failure?.fixSuggestion?.kind).toBe('add-trunk-vlan');

    const after = applyFix(topology, before.failure!.fixSuggestion!);
    const result = simulatePing(after, 'pc1', '10.0.10.20');
    expect(result.success).toBe(true);
    expect((after.devices.find((d) => d.id === 'sw1')!.interfaces[1].allowedVlans ?? []).includes(10)).toBe(true);
  });

  it('add-subinterface：补上 dot1q 子接口，使带 VLAN 标签的帧能被路由器接收', () => {
    const topology: Topology = {
      devices: [
        host('pc1', 'PC1', '10.0.10.10', '10.0.10.1'),
        host('pc2', 'PC2', '10.0.20.20', '10.0.20.1'),
        {
          id: 'sw1', name: 'SW1', type: 'switch', position: { x: 0, y: 0 },
          interfaces: [
            port('G0/0/1', undefined, undefined, { mode: 'access', pvid: 10 }),
            port('G0/0/2', undefined, undefined, { mode: 'access', pvid: 20 }),
            port('G0/0/24', undefined, undefined, { mode: 'trunk', allowedVlans: [10, 20] }),
          ],
        },
        routerDevice('r1', 'R1', [
          port('G0/0/0', '10.0.10.1', '255.255.255.0', { mode: 'routed' }),
          port('G0/0/0.20', '10.0.20.1', '255.255.255.0', { vlanId: 20, parentInterface: 'G0/0/0' }),
        ]),
      ],
      links: [
        link(['pc1', 'G0/0/1'], ['sw1', 'G0/0/1']),
        link(['pc2', 'G0/0/1'], ['sw1', 'G0/0/2']),
        link(['sw1', 'G0/0/24'], ['r1', 'G0/0/0']),
      ],
    };

    // 故意缺 G0/0/0.10 子接口：pc1 → R1 时 vlan 10 帧找不到三层入口
    const before = simulatePing(topology, 'pc1', '10.0.20.20');
    expect(before.success).toBe(false);
    expect(before.failure?.fixSuggestion?.kind).toBe('add-subinterface');

    const after = applyFix(topology, before.failure!.fixSuggestion!);
    const r1 = after.devices.find((d) => d.id === 'r1')!;
    expect(r1.interfaces.some((iface) => iface.name === 'G0/0/0.10' && iface.vlanId === 10)).toBe(true);

    // 现在两个 VLAN 的子接口都齐了，应当 Ping 通
    const result = simulatePing(after, 'pc1', '10.0.20.20');
    expect(result.success).toBe(true);
  });

  it('add-static-route：补上回程路由后 Ping 通', () => {
    const topology: Topology = {
      devices: [
        host('pc1', 'PC1', '10.0.10.10', '10.0.10.1'),
        host('pc2', 'PC2', '10.0.20.20', '10.0.20.1'),
        routerDevice('r1', 'R1', [
          port('G0/0/0', '10.0.10.1', '255.255.255.0'),
          port('G0/0/1', '10.0.12.1', '255.255.255.252'),
        ], { staticRoutes: [{ destination: '10.0.20.0/24', nextHop: '10.0.12.2' }] }),
        routerDevice('r2', 'R2', [
          port('G0/0/0', '10.0.12.2', '255.255.255.252'),
          port('G0/0/1', '10.0.20.1', '255.255.255.0'),
        ]),
      ],
      links: [
        link(['pc1', 'G0/0/1'], ['r1', 'G0/0/0']),
        link(['r1', 'G0/0/1'], ['r2', 'G0/0/0']),
        link(['pc2', 'G0/0/1'], ['r2', 'G0/0/1']),
      ],
    };

    const before = simulatePing(topology, 'pc1', '10.0.20.20');
    expect(before.success).toBe(false);
    expect(before.failure?.direction).toBe('return');
    expect(before.failure?.fixSuggestion?.kind).toBe('add-static-route');

    const after = applyFix(topology, before.failure!.fixSuggestion!);
    const result = simulatePing(after, 'pc1', '10.0.20.20');
    expect(result.success).toBe(true);
  });

  it('add-gateway：给缺网关的 PC 配置默认网关后跨网段 Ping 通', () => {
    const topology: Topology = {
      devices: [
        host('pc1', 'PC1', '10.0.10.10'),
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

    const before = simulatePing(topology, 'pc1', '10.0.20.20');
    expect(before.success).toBe(false);
    expect(before.failure?.fixSuggestion?.kind).toBe('add-gateway');

    const after = applyFix(topology, before.failure!.fixSuggestion!);
    const result = simulatePing(after, 'pc1', '10.0.20.20');
    expect(result.success).toBe(true);
    expect(after.devices.find((d) => d.id === 'pc1')!.interfaces[0].gateway).toBe('10.0.10.1');
  });

  it('reorder-acl：把被误杀的 permit 规则挪到 deny 之前后 Ping 通', () => {
    const topology: Topology = {
      devices: [
        host('pc1', 'PC1', '10.0.10.10', '10.0.10.1'),
        host('pc2', 'PC2', '10.0.20.20', '10.0.20.1'),
        routerDevice('r1', 'R1', [
          port('G0/0/0', '10.0.10.1', '255.255.255.0', { inboundAclId: '3000' }),
          port('G0/0/1', '10.0.20.1', '255.255.255.0'),
        ], {
          acls: [
            acl('10', '3000', { action: 'deny', protocol: 'icmp' }),
            acl('20', '3000', {
              action: 'permit', protocol: 'icmp',
              srcCidr: '10.0.10.10/32', dstCidr: '10.0.20.20/32',
            }),
          ],
        }),
      ],
      links: [
        link(['pc1', 'G0/0/1'], ['r1', 'G0/0/0']),
        link(['pc2', 'G0/0/1'], ['r1', 'G0/0/1']),
      ],
    };

    const before = simulatePing(topology, 'pc1', '10.0.20.20');
    expect(before.success).toBe(false);
    expect(before.failure?.fixSuggestion?.kind).toBe('reorder-acl');

    const after = applyFix(topology, before.failure!.fixSuggestion!);
    const result = simulatePing(after, 'pc1', '10.0.20.20');
    expect(result.success).toBe(true);
    const r1Acls = after.devices.find((d) => d.id === 'r1')!.acls!;
    // 换序后 permit 排到 deny 之前；id 按 10/20 自动重排
    expect(r1Acls[0].action).toBe('permit');
    expect(r1Acls[1].action).toBe('deny');
    expect(r1Acls[0].id).toBe('10');
    expect(r1Acls[1].id).toBe('20');
  });

  it('add-acl-permit：在隐式 deny 末尾补一条 permit 后 Ping 通', () => {
    const topology: Topology = {
      devices: [
        host('pc1', 'PC1', '10.0.10.10', '10.0.10.1'),
        host('pc2', 'PC2', '10.0.20.20', '10.0.20.1'),
        routerDevice('r1', 'R1', [
          port('G0/0/0', '10.0.10.1', '255.255.255.0', { inboundAclId: '3000' }),
          port('G0/0/1', '10.0.20.1', '255.255.255.0'),
        ], {
          acls: [acl('10', '3000', { action: 'deny', protocol: 'tcp', dstPort: 80 })],
        }),
      ],
      links: [
        link(['pc1', 'G0/0/1'], ['r1', 'G0/0/0']),
        link(['pc2', 'G0/0/1'], ['r1', 'G0/0/1']),
      ],
    };

    const before = simulatePing(topology, 'pc1', '10.0.20.20');
    expect(before.success).toBe(false);
    expect(before.failure?.fixSuggestion?.kind).toBe('add-acl-permit');

    const after = applyFix(topology, before.failure!.fixSuggestion!);
    const result = simulatePing(after, 'pc1', '10.0.20.20');
    expect(result.success).toBe(true);
  });

  it('不会修改原拓扑（纯函数）', () => {
    const topology: Topology = {
      devices: [host('pc1', 'PC1', '10.0.10.10')],
      links: [],
    };
    const snapshot = JSON.stringify(topology);
    applyFix(topology, {
      kind: 'add-gateway',
      deviceId: 'pc1',
      title: 't',
      description: 'd',
      patch: { gateway: '10.0.10.1' },
    });
    expect(JSON.stringify(topology)).toBe(snapshot);
  });
});
