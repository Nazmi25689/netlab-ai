import type { Topology } from '../engine/types';

/**
 * AI 建网 × 确定性引擎防幻觉验真 —— 免 Key 保底体验数据。
 * 每个模板提供「AI 初版（含典型幻觉）」与「引擎纠错版」两套拓扑，
 * 由 simulatePing 实测、applyFix 纠错闭环。
 */

export interface AiLabTemplate {
  id: string;
  title: string;
  /** 用户自然语言需求 */
  prompt: string;
  /** AI 初版拓扑（含常见幻觉） */
  hallucinated: Topology;
  /** 引擎纠错后的正确拓扑 */
  corrected: Topology;
  srcDeviceId: string;
  dstIp: string;
  /** 一句话点出 AI 初版的幻觉在哪 */
  hallucinationNote: string;
}

let s = 0;
function l(): string {
  s += 1;
  return `L${s}`;
}

/** 模板 A：办公网 —— AI 漏配回程静态路由（有去无回） */
const officeLan: AiLabTemplate = {
  id: 'ai-office',
  title: '办公网：PC 访问文件服务器',
  prompt: '帮我搭一个办公网：PC1(192.168.1.10) 经 R1、R2 访问文件服务器(10.0.2.10)，R1 已有去程路由。',
  srcDeviceId: 'pc1',
  dstIp: '10.0.2.10',
  hallucinationNote: 'AI 只配了 R1 的去程路由，漏掉 R2 回 192.168.1.0/24 的回程路由 —— 典型“有去无回”幻觉。',
  hallucinated: {
    devices: [
      { id: 'pc1', name: 'PC1', type: 'pc', position: { x: 40, y: 240 }, interfaces: [{ name: 'G0/0/1', ip: '192.168.1.10', mask: '255.255.255.0', gateway: '192.168.1.1' }] },
      { id: 'r1', name: 'R1', type: 'router', position: { x: 320, y: 240 }, interfaces: [
        { name: 'G0/0/0', ip: '192.168.1.1', mask: '255.255.255.0', mode: 'routed' },
        { name: 'G0/0/1', ip: '10.0.12.1', mask: '255.255.255.0', mode: 'routed' },
      ], staticRoutes: [{ destination: '10.0.2.0/24', nextHop: '10.0.12.2' }] },
      { id: 'r2', name: 'R2', type: 'router', position: { x: 620, y: 240 }, interfaces: [
        { name: 'G0/0/0', ip: '10.0.12.2', mask: '255.255.255.0', mode: 'routed' },
        { name: 'G0/0/1', ip: '10.0.2.1', mask: '255.255.255.0', mode: 'routed' },
      ], staticRoutes: [] },
      { id: 'srv', name: '文件服务器', type: 'server', position: { x: 900, y: 240 }, interfaces: [{ name: 'G0/0/1', ip: '10.0.2.10', mask: '255.255.255.0', gateway: '10.0.2.1' }] },
    ],
    links: [
      { id: l(), source: { deviceId: 'pc1', port: 'G0/0/1' }, target: { deviceId: 'r1', port: 'G0/0/0' } },
      { id: l(), source: { deviceId: 'r1', port: 'G0/0/1' }, target: { deviceId: 'r2', port: 'G0/0/0' } },
      { id: l(), source: { deviceId: 'r2', port: 'G0/0/1' }, target: { deviceId: 'srv', port: 'G0/0/1' } },
    ],
  },
  corrected: {
    devices: [
      { id: 'pc1', name: 'PC1', type: 'pc', position: { x: 40, y: 240 }, interfaces: [{ name: 'G0/0/1', ip: '192.168.1.10', mask: '255.255.255.0', gateway: '192.168.1.1' }] },
      { id: 'r1', name: 'R1', type: 'router', position: { x: 320, y: 240 }, interfaces: [
        { name: 'G0/0/0', ip: '192.168.1.1', mask: '255.255.255.0', mode: 'routed' },
        { name: 'G0/0/1', ip: '10.0.12.1', mask: '255.255.255.0', mode: 'routed' },
      ], staticRoutes: [{ destination: '10.0.2.0/24', nextHop: '10.0.12.2' }] },
      { id: 'r2', name: 'R2', type: 'router', position: { x: 620, y: 240 }, interfaces: [
        { name: 'G0/0/0', ip: '10.0.12.2', mask: '255.255.255.0', mode: 'routed' },
        { name: 'G0/0/1', ip: '10.0.2.1', mask: '255.255.255.0', mode: 'routed' },
      ], staticRoutes: [{ destination: '192.168.1.0/24', nextHop: '10.0.12.1' }] },
      { id: 'srv', name: '文件服务器', type: 'server', position: { x: 900, y: 240 }, interfaces: [{ name: 'G0/0/1', ip: '10.0.2.10', mask: '255.255.255.0', gateway: '10.0.2.1' }] },
    ],
    links: [
      { id: l(), source: { deviceId: 'pc1', port: 'G0/0/1' }, target: { deviceId: 'r1', port: 'G0/0/0' } },
      { id: l(), source: { deviceId: 'r1', port: 'G0/0/1' }, target: { deviceId: 'r2', port: 'G0/0/0' } },
      { id: l(), source: { deviceId: 'r2', port: 'G0/0/1' }, target: { deviceId: 'srv', port: 'G0/0/1' } },
    ],
  },
};

/** 模板 B：实验室 VLAN —— AI 的 Trunk 漏放 VLAN 20 */
const labVlan: AiLabTemplate = {
  id: 'ai-vlan',
  title: '实验室：跨交换机 VLAN 互通',
  prompt: 'SW1、SW2 之间走 Trunk，让 VLAN 10 与 VLAN 20 的主机跨交换机互通。',
  srcDeviceId: 'pc1',
  dstIp: '192.168.20.20',
  hallucinationNote: 'AI 把 SW1 上联 Trunk 配成只放行 VLAN 10，VLAN 20 的帧被静默丢弃 —— Trunk 漏放行幻觉。',
  hallucinated: {
    devices: [
      { id: 'pc1', name: 'PC-V10', type: 'pc', position: { x: 40, y: 140 }, interfaces: [{ name: 'G0/0/1', ip: '192.168.10.10', mask: '255.255.255.0' }] },
      { id: 'pc2', name: 'PC-V20', type: 'pc', position: { x: 40, y: 320 }, interfaces: [{ name: 'G0/0/1', ip: '192.168.20.10', mask: '255.255.255.0' }] },
      { id: 'sw1', name: 'SW1', type: 'switch', position: { x: 320, y: 230 }, interfaces: [
        { name: 'G0/0/1', mode: 'access', pvid: 10 },
        { name: 'G0/0/2', mode: 'access', pvid: 20 },
        { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10] },
      ] },
      { id: 'sw2', name: 'SW2', type: 'switch', position: { x: 620, y: 230 }, interfaces: [
        { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10, 20] },
        { name: 'G0/0/1', mode: 'access', pvid: 10 },
        { name: 'G0/0/2', mode: 'access', pvid: 20 },
      ] },
      { id: 'pc3', name: 'PC-V20B', type: 'pc', position: { x: 900, y: 320 }, interfaces: [{ name: 'G0/0/1', ip: '192.168.20.20', mask: '255.255.255.0' }] },
    ],
    links: [
      { id: l(), source: { deviceId: 'pc1', port: 'G0/0/1' }, target: { deviceId: 'sw1', port: 'G0/0/1' } },
      { id: l(), source: { deviceId: 'pc2', port: 'G0/0/1' }, target: { deviceId: 'sw1', port: 'G0/0/2' } },
      { id: l(), source: { deviceId: 'sw1', port: 'G0/0/24' }, target: { deviceId: 'sw2', port: 'G0/0/24' } },
      { id: l(), source: { deviceId: 'sw2', port: 'G0/0/2' }, target: { deviceId: 'pc3', port: 'G0/0/1' } },
    ],
  },
  corrected: {
    devices: [
      { id: 'pc1', name: 'PC-V10', type: 'pc', position: { x: 40, y: 140 }, interfaces: [{ name: 'G0/0/1', ip: '192.168.10.10', mask: '255.255.255.0' }] },
      { id: 'pc2', name: 'PC-V20', type: 'pc', position: { x: 40, y: 320 }, interfaces: [{ name: 'G0/0/1', ip: '192.168.20.10', mask: '255.255.255.0' }] },
      { id: 'sw1', name: 'SW1', type: 'switch', position: { x: 320, y: 230 }, interfaces: [
        { name: 'G0/0/1', mode: 'access', pvid: 10 },
        { name: 'G0/0/2', mode: 'access', pvid: 20 },
        { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10, 20] },
      ] },
      { id: 'sw2', name: 'SW2', type: 'switch', position: { x: 620, y: 230 }, interfaces: [
        { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10, 20] },
        { name: 'G0/0/1', mode: 'access', pvid: 10 },
        { name: 'G0/0/2', mode: 'access', pvid: 20 },
      ] },
      { id: 'pc3', name: 'PC-V20B', type: 'pc', position: { x: 900, y: 320 }, interfaces: [{ name: 'G0/0/1', ip: '192.168.20.20', mask: '255.255.255.0' }] },
    ],
    links: [
      { id: l(), source: { deviceId: 'pc1', port: 'G0/0/1' }, target: { deviceId: 'sw1', port: 'G0/0/1' } },
      { id: l(), source: { deviceId: 'pc2', port: 'G0/0/1' }, target: { deviceId: 'sw1', port: 'G0/0/2' } },
      { id: l(), source: { deviceId: 'sw1', port: 'G0/0/24' }, target: { deviceId: 'sw2', port: 'G0/0/24' } },
      { id: l(), source: { deviceId: 'sw2', port: 'G0/0/2' }, target: { deviceId: 'pc3', port: 'G0/0/1' } },
    ],
  },
};

/** 模板 C：宿舍网 —— AI 的 ACL 顺序写反 */
const dormAcl: AiLabTemplate = {
  id: 'ai-acl',
  title: '宿舍网：放行访问教务系统',
  prompt: '宿舍 PC 访问教务服务器，要求在 R1 上用 ACL 只允许宿舍网段访问教务，其余拒绝。',
  srcDeviceId: 'pc-dorm',
  dstIp: '10.0.1.100',
  hallucinationNote: 'AI 把“拒绝其余”的 deny 规则写在了 permit 之前 —— ACL 从上到下命中即停，正常流量被先误杀。',
  hallucinated: {
    devices: [
      { id: 'pc-dorm', name: '宿舍PC', type: 'pc', position: { x: 40, y: 240 }, interfaces: [{ name: 'G0/0/1', ip: '192.168.10.10', mask: '255.255.255.0', gateway: '192.168.10.1' }] },
      { id: 'sw1', name: 'SW1', type: 'switch', position: { x: 300, y: 240 }, interfaces: [
        { name: 'G0/0/1', mode: 'access', pvid: 10 },
        { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10] },
      ] },
      { id: 'r1', name: 'R1', type: 'router', position: { x: 580, y: 240 }, interfaces: [
        { name: 'G0/0/0', mode: 'routed' },
        { name: 'G0/0/0.10', ip: '192.168.10.1', mask: '255.255.255.0', mode: 'routed', vlanId: 10, parentInterface: 'G0/0/0', inboundAclId: '3000' },
        { name: 'G0/0/1', ip: '10.0.1.1', mask: '255.255.255.0', mode: 'routed' },
      ], acls: [
        { id: '10', aclId: '3000', action: 'deny', srcCidr: '192.168.10.0/24', dstCidr: '10.0.1.0/24', protocol: 'icmp' },
        { id: '20', aclId: '3000', action: 'permit', srcCidr: '192.168.10.0/24', dstCidr: '10.0.1.0/24', protocol: 'icmp' },
      ] },
      { id: 'srv', name: '教务服务器', type: 'server', position: { x: 860, y: 240 }, interfaces: [{ name: 'G0/0/1', ip: '10.0.1.100', mask: '255.255.255.0', gateway: '10.0.1.1' }] },
    ],
    links: [
      { id: l(), source: { deviceId: 'pc-dorm', port: 'G0/0/1' }, target: { deviceId: 'sw1', port: 'G0/0/1' } },
      { id: l(), source: { deviceId: 'sw1', port: 'G0/0/24' }, target: { deviceId: 'r1', port: 'G0/0/0' } },
      { id: l(), source: { deviceId: 'r1', port: 'G0/0/1' }, target: { deviceId: 'srv', port: 'G0/0/1' } },
    ],
  },
  corrected: {
    devices: [
      { id: 'pc-dorm', name: '宿舍PC', type: 'pc', position: { x: 40, y: 240 }, interfaces: [{ name: 'G0/0/1', ip: '192.168.10.10', mask: '255.255.255.0', gateway: '192.168.10.1' }] },
      { id: 'sw1', name: 'SW1', type: 'switch', position: { x: 300, y: 240 }, interfaces: [
        { name: 'G0/0/1', mode: 'access', pvid: 10 },
        { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10] },
      ] },
      { id: 'r1', name: 'R1', type: 'router', position: { x: 580, y: 240 }, interfaces: [
        { name: 'G0/0/0', mode: 'routed' },
        { name: 'G0/0/0.10', ip: '192.168.10.1', mask: '255.255.255.0', mode: 'routed', vlanId: 10, parentInterface: 'G0/0/0', inboundAclId: '3000' },
        { name: 'G0/0/1', ip: '10.0.1.1', mask: '255.255.255.0', mode: 'routed' },
      ], acls: [
        { id: '10', aclId: '3000', action: 'permit', srcCidr: '192.168.10.0/24', dstCidr: '10.0.1.0/24', protocol: 'icmp' },
        { id: '20', aclId: '3000', action: 'deny', srcCidr: '0.0.0.0/0', dstCidr: '0.0.0.0/0', protocol: 'any' },
      ] },
    ],
    links: [
      { id: l(), source: { deviceId: 'pc-dorm', port: 'G0/0/1' }, target: { deviceId: 'sw1', port: 'G0/0/1' } },
      { id: l(), source: { deviceId: 'sw1', port: 'G0/0/24' }, target: { deviceId: 'r1', port: 'G0/0/0' } },
      { id: l(), source: { deviceId: 'r1', port: 'G0/0/1' }, target: { deviceId: 'srv', port: 'G0/0/1' } },
    ],
  },
};

export const AI_LAB_TEMPLATES: AiLabTemplate[] = [officeLan, labVlan, dormAcl];
