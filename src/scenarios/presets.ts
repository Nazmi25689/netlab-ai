import type { Topology } from '../engine/types';
import { campusNat } from './campusNat';

/**
 * 网工教学 / 排障场景预设。
 * 教学场景默认全通；闯关场景默认精准命中预期丢包，调用 applyFix 后全通。
 */

export interface ScenarioPreset {
  id: string;
  name: string;
  category: 'teaching' | 'troubleshoot';
  brief: string[];
  srcDeviceId: string;
  dstIp: string;
  /** 需要一起验收的主机及指定 NAT 路由器。 */
  natCheck?: { sourceIds: string[]; routerId: string };
  topology: Topology;
}

// ---------- 通用构造小工具 ----------
let seq = 0;
function lid(): string {
  seq += 1;
  return `L${seq}`;
}

// ============================================================
// 教学 ① 同网段与跨网段网关通信
// ============================================================
const sameVsCross: ScenarioPreset = {
  id: 'teach-same-cross',
  name: '① 同网段 vs 跨网段：网关的作用',
  category: 'teaching',
  brief: ['PC1(192.168.10.10) 与 PC2(192.168.10.20) 同网段直连互通；PC3(10.0.20.10) 跨网段需经 R1 网关转发。'],
  srcDeviceId: 'pc1',
  dstIp: '10.0.20.10',
  topology: {
    devices: [
      {
        id: 'pc1', name: 'PC1', type: 'pc', position: { x: 40, y: 120 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.10.10', mask: '255.255.255.0', gateway: '192.168.10.1' }],
      },
      {
        id: 'pc2', name: 'PC2', type: 'pc', position: { x: 40, y: 300 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.10.20', mask: '255.255.255.0', gateway: '192.168.10.1' }],
      },
      {
        id: 'sw1', name: 'SW1', type: 'switch', position: { x: 300, y: 200 },
        interfaces: [
          { name: 'G0/0/1', mode: 'access', pvid: 1 },
          { name: 'G0/0/2', mode: 'access', pvid: 1 },
          { name: 'G0/0/24', mode: 'access', pvid: 1 },
        ],
      },
      {
        id: 'r1', name: 'R1', type: 'router', position: { x: 580, y: 200 },
        interfaces: [
          { name: 'G0/0/0', ip: '192.168.10.1', mask: '255.255.255.0', mode: 'routed' },
          { name: 'G0/0/1', ip: '10.0.20.1', mask: '255.255.255.0', mode: 'routed' },
        ],
      },
      {
        id: 'pc3', name: 'PC3', type: 'pc', position: { x: 860, y: 200 },
        interfaces: [{ name: 'G0/0/1', ip: '10.0.20.10', mask: '255.255.255.0', gateway: '10.0.20.1' }],
      },
    ],
    links: [
      { id: lid(), source: { deviceId: 'pc1', port: 'G0/0/1' }, target: { deviceId: 'sw1', port: 'G0/0/1' } },
      { id: lid(), source: { deviceId: 'pc2', port: 'G0/0/1' }, target: { deviceId: 'sw1', port: 'G0/0/2' } },
      { id: lid(), source: { deviceId: 'sw1', port: 'G0/0/24' }, target: { deviceId: 'r1', port: 'G0/0/0' } },
      { id: lid(), source: { deviceId: 'r1', port: 'G0/0/1' }, target: { deviceId: 'pc3', port: 'G0/0/1' } },
    ],
  },
};

// ============================================================
// 教学 ② 跨交换机 VLAN 10/20 Trunk 透传与隔离
// ============================================================
const vlanTrunk: ScenarioPreset = {
  id: 'teach-vlan-trunk',
  name: '② VLAN 10/20：Trunk 透传与隔离',
  category: 'teaching',
  brief: ['SW1/SW2 之间用 Trunk 透传 VLAN 10、20；同 VLAN 跨交换机可互通，不同 VLAN 默认隔离。'],
  srcDeviceId: 'pc-a10',
  dstIp: '192.168.10.30',
  topology: {
    devices: [
      {
        id: 'pc-a10', name: 'PC-A(V10)', type: 'pc', position: { x: 40, y: 120 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.10.10', mask: '255.255.255.0' }],
      },
      {
        id: 'pc-b20', name: 'PC-B(V20)', type: 'pc', position: { x: 40, y: 300 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.20.20', mask: '255.255.255.0' }],
      },
      {
        id: 'sw1', name: 'SW1', type: 'switch', position: { x: 300, y: 200 },
        interfaces: [
          { name: 'G0/0/1', mode: 'access', pvid: 10 },
          { name: 'G0/0/2', mode: 'access', pvid: 20 },
          { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10, 20] },
        ],
      },
      {
        id: 'sw2', name: 'SW2', type: 'switch', position: { x: 560, y: 200 },
        interfaces: [
          { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10, 20] },
          { name: 'G0/0/1', mode: 'access', pvid: 10 },
          { name: 'G0/0/2', mode: 'access', pvid: 20 },
        ],
      },
      {
        id: 'pc-c10', name: 'PC-C(V10)', type: 'pc', position: { x: 820, y: 120 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.10.30', mask: '255.255.255.0' }],
      },
      {
        id: 'pc-d20', name: 'PC-D(V20)', type: 'pc', position: { x: 820, y: 300 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.20.40', mask: '255.255.255.0' }],
      },
    ],
    links: [
      { id: lid(), source: { deviceId: 'pc-a10', port: 'G0/0/1' }, target: { deviceId: 'sw1', port: 'G0/0/1' } },
      { id: lid(), source: { deviceId: 'pc-b20', port: 'G0/0/1' }, target: { deviceId: 'sw1', port: 'G0/0/2' } },
      { id: lid(), source: { deviceId: 'sw1', port: 'G0/0/24' }, target: { deviceId: 'sw2', port: 'G0/0/24' } },
      { id: lid(), source: { deviceId: 'sw2', port: 'G0/0/1' }, target: { deviceId: 'pc-c10', port: 'G0/0/1' } },
      { id: lid(), source: { deviceId: 'sw2', port: 'G0/0/2' }, target: { deviceId: 'pc-d20', port: 'G0/0/1' } },
    ],
  },
};

// ============================================================
// 教学 ③ 单臂路由跨 VLAN 互通
// ============================================================
const routerOnStick: ScenarioPreset = {
  id: 'teach-rs',
  name: '③ 单臂路由：VLAN 间互访',
  category: 'teaching',
  brief: ['R1 用一个物理口 + 两个 dot1q 子接口做 VLAN 10/20 网关，实现跨 VLAN 互通。'],
  srcDeviceId: 'pc10',
  dstIp: '192.168.20.20',
  topology: {
    devices: [
      {
        id: 'pc10', name: 'PC-V10', type: 'pc', position: { x: 40, y: 140 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.10.10', mask: '255.255.255.0', gateway: '192.168.10.1' }],
      },
      {
        id: 'pc20', name: 'PC-V20', type: 'pc', position: { x: 40, y: 320 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.20.20', mask: '255.255.255.0', gateway: '192.168.20.1' }],
      },
      {
        id: 'sw1', name: 'SW1', type: 'switch', position: { x: 320, y: 230 },
        interfaces: [
          { name: 'G0/0/1', mode: 'access', pvid: 10 },
          { name: 'G0/0/2', mode: 'access', pvid: 20 },
          { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10, 20] },
        ],
      },
      {
        id: 'r1', name: 'R1', type: 'router', position: { x: 620, y: 230 },
        interfaces: [
          { name: 'G0/0/0', mode: 'routed' },
          { name: 'G0/0/0.10', ip: '192.168.10.1', mask: '255.255.255.0', mode: 'routed', vlanId: 10, parentInterface: 'G0/0/0' },
          { name: 'G0/0/0.20', ip: '192.168.20.1', mask: '255.255.255.0', mode: 'routed', vlanId: 20, parentInterface: 'G0/0/0' },
        ],
      },
    ],
    links: [
      { id: lid(), source: { deviceId: 'pc10', port: 'G0/0/1' }, target: { deviceId: 'sw1', port: 'G0/0/1' } },
      { id: lid(), source: { deviceId: 'pc20', port: 'G0/0/1' }, target: { deviceId: 'sw1', port: 'G0/0/2' } },
      { id: lid(), source: { deviceId: 'sw1', port: 'G0/0/24' }, target: { deviceId: 'r1', port: 'G0/0/0' } },
    ],
  },
};

// ============================================================
// 教学 ④ 三路由器三角形 OSPF 最短路径
// ============================================================
const ospfTriangle: ScenarioPreset = {
  id: 'teach-ospf',
  name: '④ OSPF：三角拓扑自动收敛',
  category: 'teaching',
  brief: [
    'R1-R2-R3 全启用 OSPF，PC1 → PC2 走最短路径，直连断开时自动绕路。',
    '动手体验：点击 R1 ↔ R3 连线上的「断线」，再点「▶ 发包诊断」，观察 OSPF 实时重收敛自动改走 R1 → R2 → R3。',
  ],
  srcDeviceId: 'pc1',
  dstIp: '10.0.3.10',
  topology: {
    devices: [
      {
        id: 'pc1', name: 'PC1', type: 'pc', position: { x: 40, y: 240 },
        interfaces: [{ name: 'G0/0/1', ip: '10.0.1.10', mask: '255.255.255.0', gateway: '10.0.1.1' }],
      },
      {
        id: 'pc2', name: 'PC2', type: 'pc', position: { x: 900, y: 240 },
        interfaces: [{ name: 'G0/0/1', ip: '10.0.3.10', mask: '255.255.255.0', gateway: '10.0.3.1' }],
      },
      {
        id: 'r1', name: 'R1', type: 'router', position: { x: 300, y: 140 },
        ospfEnabled: true,
        interfaces: [
          { name: 'G0/0/0', ip: '10.0.1.1', mask: '255.255.255.0', mode: 'routed' },
          { name: 'G0/0/1', ip: '10.0.12.1', mask: '255.255.255.0', mode: 'routed' },
          { name: 'G0/0/2', ip: '10.0.13.1', mask: '255.255.255.0', mode: 'routed' },
        ],
      },
      {
        id: 'r2', name: 'R2', type: 'router', position: { x: 620, y: 90 },
        ospfEnabled: true,
        interfaces: [
          { name: 'G0/0/0', ip: '10.0.12.2', mask: '255.255.255.0', mode: 'routed' },
          { name: 'G0/0/1', ip: '10.0.23.2', mask: '255.255.255.0', mode: 'routed' },
        ],
      },
      {
        id: 'r3', name: 'R3', type: 'router', position: { x: 620, y: 360 },
        ospfEnabled: true,
        interfaces: [
          { name: 'G0/0/0', ip: '10.0.13.3', mask: '255.255.255.0', mode: 'routed' },
          { name: 'G0/0/1', ip: '10.0.23.3', mask: '255.255.255.0', mode: 'routed' },
          { name: 'G0/0/2', ip: '10.0.3.1', mask: '255.255.255.0', mode: 'routed' },
        ],
      },
    ],
    links: [
      { id: lid(), source: { deviceId: 'pc1', port: 'G0/0/1' }, target: { deviceId: 'r1', port: 'G0/0/0' } },
      { id: lid(), source: { deviceId: 'r1', port: 'G0/0/1' }, target: { deviceId: 'r2', port: 'G0/0/0' } },
      { id: lid(), source: { deviceId: 'r1', port: 'G0/0/2' }, target: { deviceId: 'r3', port: 'G0/0/0' } },
      { id: lid(), source: { deviceId: 'r2', port: 'G0/0/1' }, target: { deviceId: 'r3', port: 'G0/0/1' } },
      { id: lid(), source: { deviceId: 'r3', port: 'G0/0/2' }, target: { deviceId: 'pc2', port: 'G0/0/1' } },
    ],
  },
};

// ============================================================
// 闯关 ⑤ 宿舍电脑连不上教务系统（ACL 顺序写反）—— 默认首屏
// ============================================================
const dormAcl: ScenarioPreset = {
  id: 'trouble-dorm-acl',
  name: '⑤ 宿舍电脑连不上教务系统（ACL 顺序写反）',
  category: 'troubleshoot',
  brief: ['宿舍 PC ping 教务服务器不通，怀疑 R1 的 ACL 3000 顺序写反（先 deny 后 permit）。'],
  srcDeviceId: 'pc-dorm',
  dstIp: '10.0.1.100',
  topology: {
    devices: [
      {
        id: 'pc-dorm', name: '宿舍 PC', type: 'pc', position: { x: 40, y: 240 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.10.10', mask: '255.255.255.0', gateway: '192.168.10.1' }],
      },
      {
        id: 'sw1', name: 'SW1', type: 'switch', position: { x: 300, y: 240 },
        interfaces: [
          { name: 'G0/0/1', mode: 'access', pvid: 10 },
          { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10] },
        ],
      },
      {
        id: 'r1', name: 'R1', type: 'router', position: { x: 580, y: 240 },
        interfaces: [
          { name: 'G0/0/0', mode: 'routed' },
          { name: 'G0/0/0.10', ip: '192.168.10.1', mask: '255.255.255.0', mode: 'routed', vlanId: 10, parentInterface: 'G0/0/0', inboundAclId: '3000' },
          { name: 'G0/0/1', ip: '10.0.1.1', mask: '255.255.255.0', mode: 'routed' },
        ],
        acls: [
          { id: '10', aclId: '3000', action: 'deny', srcCidr: '192.168.10.0/24', dstCidr: '10.0.1.0/24', protocol: 'icmp' },
          { id: '20', aclId: '3000', action: 'permit', srcCidr: '192.168.10.0/24', dstCidr: '10.0.1.0/24', protocol: 'icmp' },
        ],
      },
      {
        id: 'srv-edu', name: '教务服务器', type: 'server', position: { x: 860, y: 240 },
        interfaces: [{ name: 'G0/0/1', ip: '10.0.1.100', mask: '255.255.255.0', gateway: '10.0.1.1' }],
      },
    ],
    links: [
      { id: lid(), source: { deviceId: 'pc-dorm', port: 'G0/0/1' }, target: { deviceId: 'sw1', port: 'G0/0/1' } },
      { id: lid(), source: { deviceId: 'sw1', port: 'G0/0/24' }, target: { deviceId: 'r1', port: 'G0/0/0' } },
      { id: lid(), source: { deviceId: 'r1', port: 'G0/0/1' }, target: { deviceId: 'srv-edu', port: 'G0/0/1' } },
    ],
  },
};

// ============================================================
// 闯关 ⑥ 同部门跨楼层互 Ping 不通（Trunk 漏放行 VLAN 20）
// ============================================================
const trunkMissing: ScenarioPreset = {
  id: 'trouble-trunk-vlan',
  name: '⑥ 跨楼层互 Ping 不通（Trunk 漏放行 VLAN 20）',
  category: 'troubleshoot',
  brief: ['同部门两台 PC 都在 VLAN 20，但 SW-3F 上联 Trunk 只放行了 VLAN 10，VLAN 20 被拦。'],
  srcDeviceId: 'pc1',
  dstIp: '192.168.20.30',
  topology: {
    devices: [
      {
        id: 'pc1', name: 'PC-3F', type: 'pc', position: { x: 40, y: 200 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.20.10', mask: '255.255.255.0' }],
      },
      {
        id: 'sw1', name: 'SW-3F', type: 'switch', position: { x: 320, y: 200 },
        interfaces: [
          { name: 'G0/0/1', mode: 'access', pvid: 20 },
          // 故障：trunk 漏放行 VLAN 20
          { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10] },
        ],
      },
      {
        id: 'sw2', name: 'SW-6F', type: 'switch', position: { x: 600, y: 200 },
        interfaces: [
          { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10, 20] },
          { name: 'G0/0/1', mode: 'access', pvid: 20 },
        ],
      },
      {
        id: 'pc2', name: 'PC-6F', type: 'pc', position: { x: 880, y: 200 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.20.30', mask: '255.255.255.0' }],
      },
    ],
    links: [
      { id: lid(), source: { deviceId: 'pc1', port: 'G0/0/1' }, target: { deviceId: 'sw1', port: 'G0/0/1' } },
      { id: lid(), source: { deviceId: 'sw1', port: 'G0/0/24' }, target: { deviceId: 'sw2', port: 'G0/0/24' } },
      { id: lid(), source: { deviceId: 'sw2', port: 'G0/0/1' }, target: { deviceId: 'pc2', port: 'G0/0/1' } },
    ],
  },
};

// ============================================================
// 闯关 ⑦ 数据包“有去无回”（漏配回程静态路由）
// ============================================================
const returnRoute: ScenarioPreset = {
  id: 'trouble-return-route',
  name: '⑦ 数据包“有去无回”（漏配回程路由）',
  category: 'troubleshoot',
  brief: ['PC1 → PC2 请求能到，但 R2 没有回 192.168.1.0/24 的回程静态路由，应答被丢。'],
  srcDeviceId: 'pc1',
  dstIp: '10.0.2.10',
  topology: {
    devices: [
      {
        id: 'pc1', name: 'PC1', type: 'pc', position: { x: 40, y: 240 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.1.10', mask: '255.255.255.0', gateway: '192.168.1.1' }],
      },
      {
        id: 'r1', name: 'R1', type: 'router', position: { x: 320, y: 240 },
        interfaces: [
          { name: 'G0/0/0', ip: '192.168.1.1', mask: '255.255.255.0', mode: 'routed' },
          { name: 'G0/0/1', ip: '10.0.12.1', mask: '255.255.255.0', mode: 'routed' },
        ],
        staticRoutes: [{ destination: '10.0.2.0/24', nextHop: '10.0.12.2' }],
      },
      {
        id: 'r2', name: 'R2', type: 'router', position: { x: 620, y: 240 },
        interfaces: [
          { name: 'G0/0/0', ip: '10.0.12.2', mask: '255.255.255.0', mode: 'routed' },
          { name: 'G0/0/1', ip: '10.0.2.1', mask: '255.255.255.0', mode: 'routed' },
        ],
        // 故障：缺少回 192.168.1.0/24 的静态路由
        staticRoutes: [],
      },
      {
        id: 'pc2', name: 'PC2', type: 'pc', position: { x: 900, y: 240 },
        interfaces: [{ name: 'G0/0/1', ip: '10.0.2.10', mask: '255.255.255.0', gateway: '10.0.2.1' }],
      },
    ],
    links: [
      { id: lid(), source: { deviceId: 'pc1', port: 'G0/0/1' }, target: { deviceId: 'r1', port: 'G0/0/0' } },
      { id: lid(), source: { deviceId: 'r1', port: 'G0/0/1' }, target: { deviceId: 'r2', port: 'G0/0/0' } },
      { id: lid(), source: { deviceId: 'r2', port: 'G0/0/1' }, target: { deviceId: 'pc2', port: 'G0/0/1' } },
    ],
  },
};

// ============================================================
// 闯关 ⑧ 财务部新终端断网（缺默认网关 + 缺单臂路由子接口复合故障）
// ============================================================
const composite: ScenarioPreset = {
  id: 'trouble-composite',
  name: '⑧ 财务部新终端断网（缺网关 + 缺单臂子接口）',
  category: 'troubleshoot',
  brief: ['新接入的财务 PC 既没配默认网关，R1 也没配 VLAN 30 的单臂子接口，需逐步修复。'],
  srcDeviceId: 'pc-fin',
  dstIp: '10.0.1.100',
  topology: {
    devices: [
      {
        id: 'pc-fin', name: '财务PC', type: 'pc', position: { x: 40, y: 240 },
        // 故障1：缺默认网关
        interfaces: [{ name: 'G0/0/1', ip: '192.168.30.10', mask: '255.255.255.0' }],
      },
      {
        id: 'sw1', name: 'SW1', type: 'switch', position: { x: 300, y: 240 },
        interfaces: [
          { name: 'G0/0/1', mode: 'access', pvid: 30 },
          { name: 'G0/0/24', mode: 'trunk', allowedVlans: [30] },
        ],
      },
      {
        id: 'r1', name: 'R1', type: 'router', position: { x: 580, y: 240 },
        interfaces: [
          // R1 物理口先放上网关地址，保证 add-gateway 能推断；但仍缺 dot1q 子接口处理带 VLAN30 的帧
          { name: 'G0/0/0', ip: '192.168.30.1', mask: '255.255.255.0', mode: 'routed' },
          // 故障2：缺少 G0/0/0.30 子接口
          { name: 'G0/0/1', ip: '10.0.1.1', mask: '255.255.255.0', mode: 'routed' },
        ],
      },
      {
        id: 'srv', name: '服务器', type: 'server', position: { x: 860, y: 240 },
        interfaces: [{ name: 'G0/0/1', ip: '10.0.1.100', mask: '255.255.255.0', gateway: '10.0.1.1' }],
      },
    ],
    links: [
      { id: lid(), source: { deviceId: 'pc-fin', port: 'G0/0/1' }, target: { deviceId: 'sw1', port: 'G0/0/1' } },
      { id: lid(), source: { deviceId: 'sw1', port: 'G0/0/24' }, target: { deviceId: 'r1', port: 'G0/0/0' } },
      { id: lid(), source: { deviceId: 'r1', port: 'G0/0/1' }, target: { deviceId: 'srv', port: 'G0/0/1' } },
    ],
  },
};

// ============================================================
// 闯关 ⑨ 内网电脑无法访问公网（缺出口 NAT / Easy IP）
// ============================================================
const natMissing: ScenarioPreset = {
  id: 'trouble-nat-missing',
  name: '⑨ 断网救火：内网电脑无法访问公网（缺出口 NAT）',
  category: 'troubleshoot',
  brief: [
    '办公内网 PC(192.168.10.10) 要访问公网服务器(202.100.1.100)，但出口路由器 R1 的外口 G0/0/1 没开 NAT：公网不认识私网 IP，包被丢掉。',
    '修复思路：在 R1 出口开启 NAT（Easy IP / PAT），把私网源地址转换成外口公网 IP 202.100.1.1。',
  ],
  srcDeviceId: 'pc-office',
  dstIp: '202.100.1.100',
  topology: {
    devices: [
      {
        id: 'pc-office', name: '办公 PC', type: 'pc', position: { x: 40, y: 240 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.10.10', mask: '255.255.255.0', gateway: '192.168.10.1' }],
      },
      {
        id: 'r1', name: 'R1', type: 'router', position: { x: 480, y: 240 },
        interfaces: [
          // 内口：私网网关
          { name: 'G0/0/0', ip: '192.168.10.1', mask: '255.255.255.0', mode: 'routed' },
          // 外口：公网地址；故障：缺 natOutbound（Easy IP）
          { name: 'G0/0/1', ip: '202.100.1.1', mask: '255.255.255.0', mode: 'routed' },
        ],
      },
      {
        id: 'srv-pub', name: '公网服务器', type: 'server', position: { x: 900, y: 240 },
        interfaces: [{ name: 'G0/0/1', ip: '202.100.1.100', mask: '255.255.255.0', gateway: '202.100.1.1' }],
      },
    ],
    links: [
      { id: lid(), source: { deviceId: 'pc-office', port: 'G0/0/1' }, target: { deviceId: 'r1', port: 'G0/0/0' } },
      { id: lid(), source: { deviceId: 'r1', port: 'G0/0/1' }, target: { deviceId: 'srv-pub', port: 'G0/0/1' } },
    ],
  },
};

export const SCENARIO_PRESETS: ScenarioPreset[] = [
  sameVsCross,
  vlanTrunk,
  routerOnStick,
  ospfTriangle,
  dormAcl,
  trunkMissing,
  returnRoute,
  composite,
  natMissing,
  campusNat,
];

/** 默认首屏 = 闯关 ⑤ 宿舍电脑连不上教务系统 */
export const DEFAULT_PRESET = dormAcl;

/**
 * 关卡徽章判定：只有「本次成功诊断的源设备与目标 = 当前场景要求的源目」且「诊断期间场景未切换」才授予通关徽章。
 * 自由选点 Ping 自己、Ping 别的 IP、或者诊断期间切了场景，都不给徽章。
 */
export function grantsClearance(options: {
  success: boolean;
  preset: ScenarioPreset | undefined;
  scenarioIdAtStart: string;
  scenarioIdNow: string;
  src: string;
  dst: string;
}): boolean {
  const { success, preset, scenarioIdAtStart, scenarioIdNow, src, dst } = options;
  if (!success || !preset) return false;
  if (scenarioIdAtStart !== scenarioIdNow) return false;
  return src === preset.srcDeviceId && dst === preset.dstIp;
}
