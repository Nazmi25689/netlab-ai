import { describe, expect, it } from 'vitest';
import type { Link, Topology, TraceStep } from '../types';
import { simulatePing } from '../simulator';
import { decodeTopologyFromHash, encodeTopologyToHash, parseSharePayload } from '../shareCodec';
import { SCENARIO_PRESETS } from '../../scenarios/presets';

const ospfPreset = SCENARIO_PRESETS.find((preset) => preset.id === 'teach-ospf')!;

const isR1R3 = (link: Link): boolean =>
  (link.source.deviceId === 'r1' && link.target.deviceId === 'r3') ||
  (link.source.deviceId === 'r3' && link.target.deviceId === 'r1');

function withLinkDisabled(
  topology: Topology,
  match: (link: Link) => boolean,
  disabled: boolean,
): Topology {
  return {
    ...topology,
    links: topology.links.map((link) => (match(link) ? { ...link, disabled } : link)),
  };
}

function devicePath(steps: TraceStep[]): string[] {
  return steps.map((step) => step.deviceId);
}

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

describe('链路一键断线与 OSPF 实时重收敛', () => {
  it('剪断 R1 ↔ R3 后自动改走 R1 → R2 → R3，恢复后回到直连最短路', () => {
    const direct = simulatePing(ospfPreset.topology, ospfPreset.srcDeviceId, ospfPreset.dstIp);
    expect(direct.success).toBe(true);
    expect(devicePath(direct.forward)).toEqual(['pc1', 'r1', 'r3', 'pc2']);

    const cut = withLinkDisabled(ospfPreset.topology, isR1R3, true);
    const rerouted = simulatePing(cut, ospfPreset.srcDeviceId, ospfPreset.dstIp);

    expect(rerouted.success).toBe(true);
    expect(devicePath(rerouted.forward)).toEqual(['pc1', 'r1', 'r2', 'r3', 'pc2']);
    expect(devicePath(rerouted.return)).toEqual(['pc2', 'r3', 'r2', 'r1', 'pc1']);
    expect(rerouted.steps.every((step) => step.status !== 'drop')).toBe(true);

    // R1 的 OSPF 路由已实时重收敛到 R2
    const r1Forward = rerouted.forward.find((step) => step.deviceId === 'r1');
    expect(r1Forward?.techDetail).toContain('source=ospf');
    expect(r1Forward?.techDetail).toContain('nextHop=10.0.12.2');

    // 恢复链路后重新走直连最短路
    const restored = simulatePing(
      withLinkDisabled(ospfPreset.topology, isR1R3, false),
      ospfPreset.srcDeviceId,
      ospfPreset.dstIp,
    );
    expect(restored.success).toBe(true);
    expect(devicePath(restored.forward)).toEqual(['pc1', 'r1', 'r3', 'pc2']);
    expect(restored.forward.some((step) => step.deviceId === 'r2')).toBe(false);
  });

  it('剪断无冗余链路时精准丢包、不抛异常，并给出物理断线 / 不可达提示', () => {
    const linear: Topology = {
      devices: [
        {
          id: 'pc1', name: 'PC1', type: 'pc', position: { x: 0, y: 0 },
          interfaces: [{ name: 'G0/0/1', ip: '192.168.1.10', mask: '255.255.255.0', gateway: '192.168.1.1' }],
        },
        {
          id: 'r1', name: 'R1', type: 'router', position: { x: 200, y: 0 },
          interfaces: [
            { name: 'G0/0/0', ip: '192.168.1.1', mask: '255.255.255.0', mode: 'routed' },
            { name: 'G0/0/1', ip: '10.0.2.1', mask: '255.255.255.0', mode: 'routed' },
          ],
        },
        {
          id: 'pc2', name: 'PC2', type: 'pc', position: { x: 400, y: 0 },
          interfaces: [{ name: 'G0/0/1', ip: '10.0.2.10', mask: '255.255.255.0', gateway: '10.0.2.1' }],
        },
      ],
      links: [
        { id: 'L1', source: { deviceId: 'pc1', port: 'G0/0/1' }, target: { deviceId: 'r1', port: 'G0/0/0' } },
        { id: 'L2', source: { deviceId: 'r1', port: 'G0/0/1' }, target: { deviceId: 'pc2', port: 'G0/0/1' } },
      ],
    };

    expect(simulatePing(linear, 'pc1', '10.0.2.10').success).toBe(true);

    const cut = withLinkDisabled(linear, (link) => link.id === 'L2', true);
    let result: ReturnType<typeof simulatePing> | undefined;
    expect(() => {
      result = simulatePing(cut, 'pc1', '10.0.2.10');
    }).not.toThrow();

    expect(result?.success).toBe(false);
    expect(result?.failure?.status).toBe('drop');
    expect(result?.failure?.deviceId).toBe('r1');
    expect(result?.failure?.layer).toBe('L1');
    expect(result?.failure?.humanSummary).toContain('断线');
    expect(result?.failure?.humanSummary).toContain('不可达');
    expect(result?.summary).toContain('Ping 不通');
  });
});

describe('Wireshark 风格逐跳报文头透视', () => {
  const snapshotTopology: Topology = {
    devices: [
      {
        id: 'pc-a', name: 'PC-A', type: 'pc', position: { x: 0, y: 0 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.10.10', mask: '255.255.255.0', gateway: '192.168.10.1' }],
      },
      {
        id: 'sw1', name: 'SW1', type: 'switch', position: { x: 200, y: 0 },
        interfaces: [
          { name: 'G0/0/1', mode: 'access', pvid: 10 },
          { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10] },
        ],
      },
      {
        id: 'r1', name: 'R1', type: 'router', position: { x: 400, y: 0 },
        interfaces: [
          { name: 'G0/0/0', mode: 'routed' },
          { name: 'G0/0/0.10', ip: '192.168.10.1', mask: '255.255.255.0', mode: 'routed', vlanId: 10, parentInterface: 'G0/0/0' },
          { name: 'G0/0/1', ip: '10.0.20.1', mask: '255.255.255.0', mode: 'routed' },
        ],
      },
      {
        id: 'pc-b', name: 'PC-B', type: 'pc', position: { x: 600, y: 0 },
        interfaces: [{ name: 'G0/0/1', ip: '10.0.20.10', mask: '255.255.255.0', gateway: '10.0.20.1' }],
      },
    ],
    links: [
      { id: 'L1', source: { deviceId: 'pc-a', port: 'G0/0/1' }, target: { deviceId: 'sw1', port: 'G0/0/1' } },
      { id: 'L2', source: { deviceId: 'sw1', port: 'G0/0/24' }, target: { deviceId: 'r1', port: 'G0/0/0' } },
      { id: 'L3', source: { deviceId: 'r1', port: 'G0/0/1' }, target: { deviceId: 'pc-b', port: 'G0/0/1' } },
    ],
  };

  it('TTL 逐跳递减：路由器减 1、二层交换机保持不变', () => {
    const result = simulatePing(snapshotTopology, 'pc-a', '10.0.20.10');
    expect(result.success).toBe(true);
    result.steps.forEach((step) => expect(step.packetSnapshot).toBeDefined());

    const origin = result.forward.find((step) => step.deviceId === 'pc-a')!;
    const switchStep = result.forward.find((step) => step.deviceId === 'sw1')!;
    const routerStep = result.forward.find((step) => step.deviceId === 'r1')!;
    const delivered = result.forward.at(-1)!;

    expect(origin.packetSnapshot?.ttl).toBe(64);
    expect(switchStep.packetSnapshot?.ttl).toBe(64);
    expect(routerStep.packetSnapshot?.ttl).toBe(63);
    expect(delivered.packetSnapshot?.ttl).toBe(63);
  });

  it('Trunk / 子接口链路上带 802.1Q VLAN Tag，并给出 untagged / pushed / popped 动作', () => {
    const result = simulatePing(snapshotTopology, 'pc-a', '10.0.20.10');

    const origin = result.forward.find((step) => step.deviceId === 'pc-a')!;
    const switchStep = result.forward.find((step) => step.deviceId === 'sw1')!;
    const routerBack = result.return.find((step) => step.deviceId === 'r1')!;
    const switchBack = result.return.find((step) => step.deviceId === 'sw1')!;

    // 源主机出方向：无标签
    expect(origin.packetSnapshot?.vlanTag).toBeUndefined();
    expect(origin.packetSnapshot?.vlanAction).toBe('untagged');
    expect(origin.packetSnapshot?.etherType).toBe('0x0800 (IPv4)');

    // 交换机从 access 口收、从 trunk 口出：压入 VLAN 10 标签
    expect(switchStep.packetSnapshot?.vlanTag).toBe(10);
    expect(switchStep.packetSnapshot?.vlanAction).toBe('pushed');
    expect(switchStep.packetSnapshot?.etherType).toBe('0x8100 (802.1Q → IPv4)');

    // 回程：路由器子接口出方向重新打标签，交换机再从 access 口剥离
    expect(routerBack.packetSnapshot?.vlanTag).toBe(10);
    expect(routerBack.packetSnapshot?.vlanAction).toBe('pushed');
    expect(switchBack.packetSnapshot?.vlanTag).toBeUndefined();
    expect(switchBack.packetSnapshot?.vlanAction).toBe('popped');
  });

  it('ICMP 去程 Type 8、回程 Type 0，且 MAC 为确定性虚拟地址', () => {
    const result = simulatePing(snapshotTopology, 'pc-a', '10.0.20.10');

    expect(result.forward.every((step) => step.packetSnapshot?.icmpType === 'Type 8 (Echo Request)')).toBe(true);
    expect(result.return.every((step) => step.packetSnapshot?.icmpType === 'Type 0 (Echo Reply)')).toBe(true);
    expect(result.forward.every((step) => step.packetSnapshot?.protocol === 'ICMP (1)')).toBe(true);

    const origin = result.forward.find((step) => step.deviceId === 'pc-a')!;
    const routerStep = result.forward.find((step) => step.deviceId === 'r1')!;
    const macPattern = /^02(:[0-9a-f]{2}){5}$/;
    expect(origin.packetSnapshot?.srcMac).toMatch(macPattern);
    expect(origin.packetSnapshot?.dstMac).toMatch(macPattern);
    expect(routerStep.packetSnapshot?.srcMac).toMatch(macPattern);
    // 路由器重新封装：出端口换了，源 MAC 也跟着换
    expect(routerStep.packetSnapshot?.srcMac).not.toBe(origin.packetSnapshot?.srcMac);
    expect(origin.packetSnapshot?.srcIp).toBe('192.168.10.10');
    expect(origin.packetSnapshot?.dstIp).toBe('10.0.20.10');
  });

  it('TCP 报文带协议号与目的端口，且不带 ICMP 类型', () => {
    const result = simulatePing(snapshotTopology, 'pc-a', '10.0.20.10', 'tcp', 443);

    expect(result.success).toBe(true);
    const origin = result.forward.find((step) => step.deviceId === 'pc-a')!;
    expect(origin.packetSnapshot?.protocol).toBe('TCP (6)');
    expect(origin.packetSnapshot?.dstPort).toBe(443);
    expect(origin.packetSnapshot?.icmpType).toBeUndefined();
  });
});

describe('shareCodec 零后端分享编解码', () => {
  it('在导入前拒绝无法渲染的设备、半截地址和非法掩码', () => {
    const device = ospfPreset.topology.devices[0];
    const parse = (patch: object) => parseSharePayload(JSON.stringify({
      v: 1, topology: { devices: [{ ...device, ...patch }], links: [] },
    }));
    expect(parse({})).not.toBeNull();
    expect(parse({ position: null })).toBeNull();
    expect(parse({ type: 'unknown' })).toBeNull();
    expect(parse({ interfaces: [{ name: 'F0', ip: '200.10.' }] })).toBeNull();
    expect(parse({ interfaces: [{ name: 'F0', mask: '255.255.0.255' }] })).toBeNull();
    expect(parse({ staticRoutes: [{ destination: '0.0.0.0/45', nextHop: '10.0.0.1' }] })).toBeNull();
  });

  it('编码 → 解码往返一致，且保留链路 disabled 断线状态', async () => {
    const topology = withLinkDisabled(ospfPreset.topology, isR1R3, true);
    const hash = await encodeTopologyToHash({
      v: 1,
      name: 'OSPF 断线演练',
      srcDeviceId: 'pc1',
      dstIp: '10.0.3.10',
      topology,
    });

    expect(hash.startsWith('#topo=v1.')).toBe(true);

    const decoded = await decodeTopologyFromHash(hash);
    expect(decoded).not.toBeNull();
    expect(decoded?.v).toBe(1);
    expect(decoded?.name).toBe('OSPF 断线演练');
    expect(decoded?.srcDeviceId).toBe('pc1');
    expect(decoded?.dstIp).toBe('10.0.3.10');
    expect(decoded?.topology).toEqual(topology);
    expect(decoded?.topology.links.filter((link) => link.disabled === true)).toHaveLength(1);

    // 解码出来的拓扑仍能直接仿真：断线链路依旧被剔除
    const result = simulatePing(decoded!.topology, decoded!.srcDeviceId!, decoded!.dstIp!);
    expect(result.success).toBe(true);
    expect(devicePath(result.forward)).toEqual(['pc1', 'r1', 'r2', 'r3', 'pc2']);
  });

  it('非法 / 损坏的 hash 安全返回 null，不抛异常', async () => {
    await expect(decodeTopologyFromHash('')).resolves.toBeNull();
    await expect(decodeTopologyFromHash('garbage')).resolves.toBeNull();
    await expect(decodeTopologyFromHash('#topo=v2.z.AAAA')).resolves.toBeNull();
    await expect(decodeTopologyFromHash('#topo=v1.z.!!!!')).resolves.toBeNull();
    await expect(decodeTopologyFromHash('#topo=v1.z.AAAA')).resolves.toBeNull();
    await expect(
      decodeTopologyFromHash(`#topo=v1.raw.${toBase64Url('不是 JSON')}`),
    ).resolves.toBeNull();
    await expect(
      decodeTopologyFromHash(`#topo=v1.raw.${toBase64Url('{"v":2,"topology":{"devices":[],"links":[]}}')}`),
    ).resolves.toBeNull();
    await expect(
      decodeTopologyFromHash(`#topo=v1.raw.${toBase64Url('{"v":1,"topology":{"devices":"oops","links":[]}}')}`),
    ).resolves.toBeNull();
  });

  it('拒绝重复设备 / 链路 id、悬空链路端点与非数字 VLAN，防止画布与仿真表打架', () => {
    const base = ospfPreset.topology;
    const device = base.devices[0];
    const wrap = (topology: unknown, extra: Record<string, unknown> = {}) =>
      parseSharePayload(JSON.stringify({ v: 1, topology, ...extra }));

    // 重复设备 id：React Flow key 撞车、仿真设备表互相覆盖
    expect(wrap({ devices: [device, { ...device, name: 'clone' }], links: [] })).toBeNull();
    // 重复链路 id
    expect(wrap({ devices: base.devices, links: [base.links[0], { ...base.links[0] }] })).toBeNull();
    // 链路端点引用不存在的设备（悬空连线 / 幽灵跳）
    expect(
      wrap({
        devices: [device],
        links: [{ id: 'L-ghost', source: { deviceId: 'ghost', port: 'G0/0/1' }, target: { deviceId: device.id, port: 'G0/0/1' } }],
      }),
    ).toBeNull();
    // allowedVlans 里混入非数字：会以 NaN 进入二层转发计算
    expect(
      wrap({ devices: [{ ...device, interfaces: [{ name: 'G0/0/1', allowedVlans: [10, 'abc'] }] }], links: [] }),
    ).toBeNull();
  });

  it('悬空源设备与非法目标 IP 拒绝；清空画布的空源目仍可导出往返', async () => {
    const topology = ospfPreset.topology;
    expect(parseSharePayload(JSON.stringify({ v: 1, topology, srcDeviceId: 'ghost' }))).toBeNull();
    expect(parseSharePayload(JSON.stringify({ v: 1, topology, dstIp: '10.0.0.999' }))).toBeNull();
    expect(parseSharePayload(JSON.stringify({ v: 1, topology, dstIp: 'not-an-ip' }))).toBeNull();

    const empty = parseSharePayload(JSON.stringify({ v: 1, topology, srcDeviceId: '', dstIp: '' }));
    expect(empty).not.toBeNull();
    expect(empty?.srcDeviceId).toBe('');
    expect(empty?.dstIp).toBe('');

    const hash = await encodeTopologyToHash({ v: 1, topology, srcDeviceId: '', dstIp: '' });
    const decoded = await decodeTopologyFromHash(hash);
    expect(decoded?.srcDeviceId).toBe('');
    expect(decoded?.dstIp).toBe('');
    expect(decoded?.topology).toEqual(topology);
  });
});
