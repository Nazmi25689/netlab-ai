/**
 * V5.1 实验模板库：教师出题的起点。
 *
 * 模板尽量复用现有场景预设（SCENARIO_PRESETS）的拓扑，只补上「健康参考解 + 初始故障 + 评分项」。
 * 每套模板的参考解都必须被引擎实测为 100 分，初始故障必须真实造成失分（由 precheck 保证）。
 */
import { SCENARIO_PRESETS } from '../scenarios/presets';
import { cloneTopology, type CheckSpec, type Experiment, type FaultSpec, type LabKind } from './classroom';
import type { Device, Topology } from './types';

export type LabTemplate = {
  id: string;
  kind: LabKind;
  name: string;
  summary: string;
  /** 复用自哪个现有场景预设（用于界面标注来源） */
  presetId?: string;
  build: () => Experiment;
};

function reid(topology: Topology): Topology {
  topology.links.forEach((link, index) => {
    link.id = `L${index + 1}`;
  });
  return topology;
}

function presetTopology(id: string): Topology {
  const preset = SCENARIO_PRESETS.find((item) => item.id === id);
  if (!preset) throw new Error(`缺少场景模板 ${id}`);
  return reid(cloneTopology(preset.topology));
}

function device(topology: Topology, id: string): Device {
  const found = topology.devices.find((item) => item.id === id);
  if (!found) throw new Error(`模板拓扑缺少设备 ${id}`);
  return found;
}

function linkIdBetween(topology: Topology, a: string, b: string): string {
  const link = topology.links.find(
    (item) =>
      (item.source.deviceId === a && item.target.deviceId === b) ||
      (item.source.deviceId === b && item.target.deviceId === a),
  );
  if (!link) throw new Error(`模板拓扑缺少 ${a} ↔ ${b} 的链路`);
  return link.id;
}

function experiment(
  id: string,
  kind: LabKind,
  title: string,
  brief: string,
  base: Topology,
  faults: FaultSpec[],
  checks: CheckSpec[],
): Experiment {
  return {
    id,
    title,
    course: '计算机网络',
    group: '网络工程 · 1 班',
    kind,
    brief,
    base,
    faults,
    checks,
    hints: true,
    answer: false,
    maxSubmits: 3,
    minutes: 30,
  };
}

// ------------------------------------------------------------------
// ① OSPF 三角拓扑综合实验（重点题型）
// ------------------------------------------------------------------
function ospfTemplate(): Experiment {
  const base = presetTopology('teach-ospf');
  const mainLink = linkIdBetween(base, 'r1', 'r3');
  return experiment(
    'tpl-ospf',
    'ospf',
    'OSPF 路由恢复与链路切换',
    'PC1 需要与 PC2 双向互通。确认三台路由器都参与 OSPF 动态路由，并保证 R1 与 R3 之间的主链路断开后，流量能经 R2 绕行。只补静态路由不能拿到协议分与绕行分。',
    base,
    [{ kind: 'ospf-disabled', deviceId: 'r2' }],
    [
      { kind: 'reach', label: '正常通信', points: 30, srcDeviceId: 'pc1', dstIp: '10.0.3.10' },
      { kind: 'ospf', label: 'OSPF 协议配置', points: 30, deviceIds: ['r1', 'r2', 'r3'] },
      {
        kind: 'reach',
        label: '主链路断开后备用路径可用',
        points: 40,
        srcDeviceId: 'pc1',
        dstIp: '10.0.3.10',
        cutLinkIds: [mainLink],
        viaDeviceIds: ['r2'],
        stripStaticOn: ['r1', 'r2', 'r3'],
      },
    ],
  );
}

// ------------------------------------------------------------------
// ② VLAN 配置
// ------------------------------------------------------------------
function vlanTemplate(): Experiment {
  const base = presetTopology('teach-vlan-trunk');
  return experiment(
    'tpl-vlan',
    'vlan',
    'VLAN 接入划分',
    'PC-A 与 PC-C 属于 VLAN 10，PC-B 与 PC-D 属于 VLAN 20。修正交换机接入口的 VLAN 划分，使同 VLAN 的主机跨交换机互通。',
    base,
    [{ kind: 'access-pvid-wrong', deviceId: 'sw1', interfaceName: 'G0/0/1', pvid: 20 }],
    [
      { kind: 'reach', label: 'VLAN 10 跨交换机互通', points: 40, srcDeviceId: 'pc-a10', dstIp: '192.168.10.30' },
      { kind: 'reach', label: 'VLAN 20 跨交换机互通', points: 30, srcDeviceId: 'pc-b20', dstIp: '192.168.20.40' },
      {
        kind: 'access-vlan',
        label: 'SW1 接入口 VLAN 正确',
        points: 30,
        deviceId: 'sw1',
        interfaceName: 'G0/0/1',
        pvid: 10,
      },
    ],
  );
}

// ------------------------------------------------------------------
// ③ Trunk 配置
// ------------------------------------------------------------------
function trunkTemplate(): Experiment {
  const base = presetTopology('teach-vlan-trunk');
  return experiment(
    'tpl-trunk',
    'trunk',
    'Trunk 干道透传',
    'SW1 与 SW2 之间使用干道口透传 VLAN 10 与 VLAN 20。补齐干道口放行列表，使两台交换机之间的同 VLAN 流量恢复。',
    base,
    [{ kind: 'trunk-vlan-missing', deviceId: 'sw2', interfaceName: 'G0/0/24', vlan: 10 }],
    [
      { kind: 'reach', label: '跨交换机同 VLAN 互通', points: 40, srcDeviceId: 'pc-a10', dstIp: '192.168.10.30' },
      {
        kind: 'trunk-vlan',
        label: 'SW1 干道口放行 VLAN 10/20',
        points: 30,
        deviceId: 'sw1',
        interfaceName: 'G0/0/24',
        vlans: [10, 20],
      },
      {
        kind: 'trunk-vlan',
        label: 'SW2 干道口放行 VLAN 10/20',
        points: 30,
        deviceId: 'sw2',
        interfaceName: 'G0/0/24',
        vlans: [10, 20],
      },
    ],
  );
}

// ------------------------------------------------------------------
// ④ 单臂路由
// ------------------------------------------------------------------
function routerOnStickTemplate(): Experiment {
  const base = presetTopology('teach-rs');
  return experiment(
    'tpl-ros',
    'router-on-stick',
    '单臂路由跨 VLAN 互访',
    'R1 用一个物理口加 dot1q 子接口充当 VLAN 10 与 VLAN 20 的网关。补齐缺失的子接口，使两个 VLAN 的主机互相可达。',
    base,
    [{ kind: 'subinterface-missing', deviceId: 'r1', interfaceName: 'G0/0/0.20' }],
    [
      { kind: 'reach', label: '跨 VLAN 互访', points: 50, srcDeviceId: 'pc10', dstIp: '192.168.20.20' },
      { kind: 'subinterface', label: 'R1 存在 VLAN 10 子接口', points: 25, deviceId: 'r1', vlanId: 10 },
      { kind: 'subinterface', label: 'R1 存在 VLAN 20 子接口', points: 25, deviceId: 'r1', vlanId: 20 },
    ],
  );
}

// ------------------------------------------------------------------
// ⑤ 静态路由
// ------------------------------------------------------------------
function staticTemplate(): Experiment {
  const base = presetTopology('trouble-return-route');
  device(base, 'r2').staticRoutes = [{ destination: '192.168.1.0/24', nextHop: '10.0.12.1' }];
  return experiment(
    'tpl-static',
    'static',
    '静态路由双向可达',
    'PC1 与 PC2 分属两个网段，中间经 R1、R2 转发。补齐缺失的静态路由，保证去程与回程都能到达。',
    base,
    [{ kind: 'static-route-missing', deviceId: 'r2', destination: '192.168.1.0/24' }],
    [
      { kind: 'reach', label: '正常通信', points: 40, srcDeviceId: 'pc1', dstIp: '10.0.2.10' },
      {
        kind: 'static-route',
        label: 'R2 回程路由',
        points: 30,
        deviceId: 'r2',
        destination: '192.168.1.0/24',
      },
      { kind: 'static-route', label: 'R1 去程路由', points: 30, deviceId: 'r1', destination: '10.0.2.0/24' },
    ],
  );
}

// ------------------------------------------------------------------
// ⑥ 默认路由
// ------------------------------------------------------------------
function defaultRouteTemplate(): Experiment {
  const base: Topology = {
    devices: [
      {
        id: 'pc1',
        name: 'PC1',
        type: 'pc',
        position: { x: 40, y: 240 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.1.10', mask: '255.255.255.0', gateway: '192.168.1.1' }],
      },
      {
        id: 'r1',
        name: 'R1',
        type: 'router',
        position: { x: 340, y: 240 },
        interfaces: [
          { name: 'G0/0/0', ip: '192.168.1.1', mask: '255.255.255.0', mode: 'routed' },
          { name: 'G0/0/1', ip: '10.0.12.1', mask: '255.255.255.0', mode: 'routed' },
        ],
        staticRoutes: [{ destination: '0.0.0.0/0', nextHop: '10.0.12.2' }],
      },
      {
        id: 'r2',
        name: 'R2',
        type: 'router',
        position: { x: 640, y: 240 },
        interfaces: [
          { name: 'G0/0/0', ip: '10.0.12.2', mask: '255.255.255.0', mode: 'routed' },
          { name: 'G0/0/1', ip: '10.0.2.1', mask: '255.255.255.0', mode: 'routed' },
        ],
        staticRoutes: [{ destination: '192.168.1.0/24', nextHop: '10.0.12.1' }],
      },
      {
        id: 'srv',
        name: '服务器',
        type: 'server',
        position: { x: 920, y: 240 },
        interfaces: [{ name: 'G0/0/1', ip: '10.0.2.10', mask: '255.255.255.0', gateway: '10.0.2.1' }],
      },
    ],
    links: [
      { id: 'L1', source: { deviceId: 'pc1', port: 'G0/0/1' }, target: { deviceId: 'r1', port: 'G0/0/0' } },
      { id: 'L2', source: { deviceId: 'r1', port: 'G0/0/1' }, target: { deviceId: 'r2', port: 'G0/0/0' } },
      { id: 'L3', source: { deviceId: 'r2', port: 'G0/0/1' }, target: { deviceId: 'srv', port: 'G0/0/1' } },
    ],
  };
  return experiment(
    'tpl-default',
    'default-route',
    '默认路由出网',
    'PC1 访问远端服务器时，R1 需要一条默认路由把未知网段交给 R2。补齐默认路由并确认回程路由存在。',
    base,
    [{ kind: 'static-route-missing', deviceId: 'r1', destination: '0.0.0.0/0' }],
    [
      { kind: 'reach', label: '正常通信', points: 50, srcDeviceId: 'pc1', dstIp: '10.0.2.10' },
      { kind: 'default-route', label: 'R1 默认路由', points: 30, deviceId: 'r1' },
      { kind: 'static-route', label: 'R2 回程路由', points: 20, deviceId: 'r2', destination: '192.168.1.0/24' },
    ],
  );
}

// ------------------------------------------------------------------
// ⑦ ACL 访问控制
// ------------------------------------------------------------------
function aclTemplate(): Experiment {
  const base: Topology = {
    devices: [
      {
        id: 'pc-dorm',
        name: '宿舍 PC',
        type: 'pc',
        position: { x: 40, y: 140 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.10.10', mask: '255.255.255.0', gateway: '192.168.10.1' }],
      },
      {
        id: 'pc-guest',
        name: '访客 PC',
        type: 'pc',
        position: { x: 40, y: 340 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.10.20', mask: '255.255.255.0', gateway: '192.168.10.1' }],
      },
      {
        id: 'sw1',
        name: 'SW1',
        type: 'switch',
        position: { x: 320, y: 240 },
        interfaces: [
          { name: 'G0/0/1', mode: 'access', pvid: 10 },
          { name: 'G0/0/2', mode: 'access', pvid: 10 },
          { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10] },
        ],
      },
      {
        id: 'r1',
        name: 'R1',
        type: 'router',
        position: { x: 600, y: 240 },
        interfaces: [
          { name: 'G0/0/0', mode: 'routed' },
          {
            name: 'G0/0/0.10',
            ip: '192.168.10.1',
            mask: '255.255.255.0',
            mode: 'routed',
            vlanId: 10,
            parentInterface: 'G0/0/0',
            inboundAclId: '3000',
          },
          { name: 'G0/0/1', ip: '10.0.1.1', mask: '255.255.255.0', mode: 'routed' },
        ],
        acls: [
          {
            id: '5',
            aclId: '3000',
            action: 'permit',
            srcCidr: '192.168.10.10/32',
            dstCidr: '10.0.1.0/24',
            protocol: 'icmp',
          },
          {
            id: '10',
            aclId: '3000',
            action: 'deny',
            srcCidr: '192.168.10.0/24',
            dstCidr: '10.0.1.0/24',
            protocol: 'icmp',
          },
        ],
      },
      {
        id: 'srv-edu',
        name: '教务服务器',
        type: 'server',
        position: { x: 880, y: 240 },
        interfaces: [{ name: 'G0/0/1', ip: '10.0.1.100', mask: '255.255.255.0', gateway: '10.0.1.1' }],
      },
    ],
    links: [
      { id: 'L1', source: { deviceId: 'pc-dorm', port: 'G0/0/1' }, target: { deviceId: 'sw1', port: 'G0/0/1' } },
      { id: 'L2', source: { deviceId: 'pc-guest', port: 'G0/0/1' }, target: { deviceId: 'sw1', port: 'G0/0/2' } },
      { id: 'L3', source: { deviceId: 'sw1', port: 'G0/0/24' }, target: { deviceId: 'r1', port: 'G0/0/0' } },
      { id: 'L4', source: { deviceId: 'r1', port: 'G0/0/1' }, target: { deviceId: 'srv-edu', port: 'G0/0/1' } },
    ],
  };
  return experiment(
    'tpl-acl',
    'acl',
    'ACL 放行与拒绝',
    '只有宿舍 PC 允许访问教务系统，访客 PC 必须被拒绝。ACL 从上到下命中即停，请把规则顺序调整正确。',
    base,
    [{ kind: 'acl-order-reversed', deviceId: 'r1', aclId: '3000' }],
    [
      { kind: 'reach', label: '宿舍 PC 可访问教务系统', points: 40, srcDeviceId: 'pc-dorm', dstIp: '10.0.1.100' },
      {
        kind: 'reach',
        label: '访客 PC 被 ACL 拒绝',
        points: 30,
        srcDeviceId: 'pc-guest',
        dstIp: '10.0.1.100',
        expectFail: true,
      },
      {
        kind: 'acl-bound',
        label: 'R1 子接口已绑定 ACL 3000',
        points: 30,
        deviceId: 'r1',
        interfaceName: 'G0/0/0.10',
        aclId: '3000',
      },
    ],
  );
}

// ------------------------------------------------------------------
// ⑧ NAT 地址转换
// ------------------------------------------------------------------
function natTemplate(): Experiment {
  const base = presetTopology('trouble-nat-missing');
  device(base, 'r1').natOutbound = { egressInterface: 'G0/0/1', aclSrcCidr: '192.168.10.0/24' };
  return experiment(
    'tpl-nat',
    'nat',
    '出口 NAT 地址转换',
    '内网 PC 要访问公网服务器，出口路由器必须把私网源地址转换成公网出口地址。在 R1 的外口开启出口 NAT。',
    base,
    [{ kind: 'nat-disabled', deviceId: 'r1' }],
    [
      { kind: 'reach', label: '正常通信', points: 40, srcDeviceId: 'pc-office', dstIp: '202.100.1.100' },
      {
        kind: 'reach',
        label: '出口源地址转换生效',
        points: 30,
        srcDeviceId: 'pc-office',
        dstIp: '202.100.1.100',
        natOn: ['r1'],
      },
      { kind: 'nat', label: 'R1 出口 NAT 配置', points: 30, deviceId: 'r1', egressInterface: 'G0/0/1' },
    ],
  );
}

export const LAB_TEMPLATES: LabTemplate[] = [
  {
    id: 'ospf',
    kind: 'ospf',
    name: 'OSPF 三角拓扑综合实验',
    summary: '主链路断开后备用路径失效，需要恢复动态路由。',
    presetId: 'teach-ospf',
    build: ospfTemplate,
  },
  {
    id: 'vlan',
    kind: 'vlan',
    name: 'VLAN 接入划分',
    summary: '接入口 VLAN 划错，同 VLAN 主机跨交换机不通。',
    presetId: 'teach-vlan-trunk',
    build: vlanTemplate,
  },
  {
    id: 'trunk',
    kind: 'trunk',
    name: 'Trunk 干道透传',
    summary: '干道口漏放行 VLAN，跨交换机流量被丢弃。',
    presetId: 'teach-vlan-trunk',
    build: trunkTemplate,
  },
  {
    id: 'ros',
    kind: 'router-on-stick',
    name: '单臂路由跨 VLAN 互访',
    summary: '缺少 dot1q 子接口，VLAN 间无法互通。',
    presetId: 'teach-rs',
    build: routerOnStickTemplate,
  },
  {
    id: 'static',
    kind: 'static',
    name: '静态路由双向可达',
    summary: '回程静态路由缺失，数据包有去无回。',
    presetId: 'trouble-return-route',
    build: staticTemplate,
  },
  {
    id: 'default',
    kind: 'default-route',
    name: '默认路由出网',
    summary: '出口路由器缺默认路由，内网出不去。',
    build: defaultRouteTemplate,
  },
  {
    id: 'acl',
    kind: 'acl',
    name: 'ACL 放行与拒绝',
    summary: 'ACL 顺序写反，正常流量被误杀。',
    build: aclTemplate,
  },
  {
    id: 'nat',
    kind: 'nat',
    name: '出口 NAT 地址转换',
    summary: '出口 NAT 被关闭，私网源地址无法出公网。',
    presetId: 'trouble-nat-missing',
    build: natTemplate,
  },
];

export function buildTemplate(id: string): Experiment {
  const template = LAB_TEMPLATES.find((item) => item.id === id);
  if (!template) throw new Error(`未知实验模板 ${id}`);
  return template.build();
}
