import type { Topology } from '../engine/types';

/**
 * 默认首屏场景：《紧急救火：为什么宿舍电脑连不上教务系统？》
 *
 * 拓扑：宿舍 PC(192.168.10.10/24) → SW1(access vlan 10) → R1(G0/0/0.10 单臂路由) → R1(G0/0/1 直连教务网段) → 教务服务器(10.0.1.100/24)
 *
 * 故障：R1 的 ACL 3000 顺序写反 —— 先 deny 192.168.10.0/24，后面才 permit 宿舍到教务的流量。
 * 仿真会精准卡在 R1 爆红并给出 reorder-acl 修复建议；一键修复后即全程 Ping 通。
 */

export const defaultScenario = {
  id: 'dorm-to-registrar',
  name: '紧急救火：为什么宿舍电脑连不上教务系统？',
  brief: [
    '宿舍电脑 192.168.10.10  ping 教务服务器 10.0.1.100 不通，其余网关、路由都已配置正常。',
    '怀疑出口路由器 R1 的访问控制列表顺序写反，需要逐跳定位并一键修复。',
  ],
  srcDeviceId: 'pc-dorm',
  dstIp: '10.0.1.100',
  topology: {
    devices: [
      {
        id: 'pc-dorm',
        name: '宿舍 PC',
        type: 'pc',
        position: { x: 40, y: 240 },
        interfaces: [
          { name: 'G0/0/1', ip: '192.168.10.10', mask: '255.255.255.0', gateway: '192.168.10.1' },
        ],
      },
      {
        id: 'sw1',
        name: 'SW1',
        type: 'switch',
        position: { x: 300, y: 240 },
        interfaces: [
          { name: 'G0/0/1', mode: 'access', pvid: 10 },
          { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10] },
        ],
      },
      {
        id: 'r1',
        name: 'R1',
        type: 'router',
        position: { x: 580, y: 240 },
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
            id: '10',
            aclId: '3000',
            action: 'deny',
            // 顺序写反：先把宿舍整个网段拒掉
            srcCidr: '192.168.10.0/24',
            dstCidr: '10.0.1.0/24',
            protocol: 'icmp',
          },
          {
            id: '20',
            aclId: '3000',
            action: 'permit',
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
        position: { x: 860, y: 240 },
        interfaces: [
          { name: 'G0/0/1', ip: '10.0.1.100', mask: '255.255.255.0', gateway: '10.0.1.1' },
        ],
      },
    ],
    links: [
      {
        id: 'L1',
        source: { deviceId: 'pc-dorm', port: 'G0/0/1' },
        target: { deviceId: 'sw1', port: 'G0/0/1' },
      },
      {
        id: 'L2',
        source: { deviceId: 'sw1', port: 'G0/0/24' },
        target: { deviceId: 'r1', port: 'G0/0/0' },
      },
      {
        id: 'L3',
        source: { deviceId: 'r1', port: 'G0/0/1' },
        target: { deviceId: 'srv-edu', port: 'G0/0/1' },
      },
    ],
  } satisfies Topology,
};

export type DefaultScenario = typeof defaultScenario;
