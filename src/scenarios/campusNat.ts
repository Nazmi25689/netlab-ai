import type { Device, DeviceInterface, Link } from '../engine/types';
import type { ScenarioPreset } from './presets';

const mask = '255.255.255.0';
const vlans = [10, 20, 30];
const outsideServer = '222.222.222.192';

function host(name: string, x: number, y: number, ip: string): Device {
  return {
    id: name.toLowerCase(), name, type: name === 'Server0' ? 'server' : 'pc',
    position: { x, y },
    interfaces: [{ name: 'F0', ip, mask, gateway: ip.replace(/\.\d+$/, '.1') }],
  };
}

function trunk(name: string): DeviceInterface {
  return { name, mode: 'trunk', allowedVlans: [...vlans] };
}

function accessSwitch(name: string, y: number): Device {
  return {
    id: name.toLowerCase(), name, type: 'switch', position: { x: 300, y },
    interfaces: [
      ...vlans.map((pvid, index): DeviceInterface => ({
        name: `F0/${index + 1}`, mode: 'access', pvid,
      })),
      trunk('G0/1'),
    ],
  };
}

function routed(name: string, ip: string): DeviceInterface {
  return { name, mode: 'routed', ip, mask };
}

function link(from: string, port: string, to: string, peerPort: string): Link {
  return {
    id: `${from}-${to}`,
    source: { deviceId: from, port },
    target: { deviceId: to, port: peerPort },
  };
}

export const campusNat: ScenarioPreset = {
  id: 'trouble-campus-nat',
  name: '⑩ 校园网实战 · R3 出口 NAT',
  category: 'troubleshoot',
  brief: [
    '让三个 VLAN 的 6 台电脑都能访问 Server0。先从 PC0 发包，检查 R3 出口，再对比去程和回程地址。',
    '本案例预置主机地址，以单条 Trunk 表示有效上联。R1–R3 使用单区域 OSPF，R4–R5 按已连通的三层链路演示。',
  ],
  srcDeviceId: 'pc0',
  dstIp: outsideServer,
  natCheck: { sourceIds: ['pc0', 'pc1', 'pc2', 'pc3', 'pc4', 'pc5'], routerId: 'r3' },
  topology: {
    devices: [
      host('PC0', 0, 0, '200.10.10.2'),
      host('PC1', 0, 108, '200.10.20.2'),
      host('PC2', 0, 216, '200.10.30.2'),
      host('PC5', 0, 350, '200.10.10.3'),
      host('PC4', 0, 458, '200.10.20.3'),
      host('PC3', 0, 566, '200.10.30.3'),
      accessSwitch('S3', 120),
      accessSwitch('S4', 470),
      {
        id: 's1', name: 'S1', type: 'switch', position: { x: 600, y: 250 },
        interfaces: [trunk('G0/1'), trunk('G0/2'), trunk('F0/24')],
      },
      {
        id: 'r1', name: 'R1', type: 'router', position: { x: 900, y: 50 },
        ospfEnabled: true,
        interfaces: [
          { name: 'G0/0', mode: 'routed' },
          ...vlans.map((vlanId) => ({
            ...routed(`G0/0.${vlanId}`, `200.10.${vlanId}.1`),
            parentInterface: 'G0/0', vlanId,
          })),
          routed('G0/1', '200.10.12.1'),
        ],
        staticRoutes: [{ destination: '0.0.0.0/0', nextHop: '200.10.12.2' }],
      },
      {
        id: 'r2', name: 'R2', type: 'router', position: { x: 1200, y: 260 },
        ospfEnabled: true,
        interfaces: [routed('G0/0', '200.10.12.2'), routed('G0/1', '200.10.23.2')],
        staticRoutes: [{ destination: '0.0.0.0/0', nextHop: '200.10.23.3' }],
      },
      {
        id: 'r3', name: 'R3', type: 'router', position: { x: 900, y: 460 },
        ospfEnabled: true,
        interfaces: [routed('G0/0', '200.10.23.3'), routed('G0/1', '200.10.255.3')],
        staticRoutes: [{ destination: '0.0.0.0/0', nextHop: '200.10.255.4' }],
        // /19 覆盖三个学生网段及内部互联地址，排除 200.10.255.0/24。
        natRequirement: { egressInterface: 'G0/1', aclSrcCidr: '200.10.0.0/19' },
      },
      {
        id: 'r4', name: 'R4', type: 'router', position: { x: 600, y: 555 },
        interfaces: [routed('G0/0', '200.10.255.4'), routed('G0/1', '209.189.0.4')],
        staticRoutes: [{ destination: '222.222.222.0/24', nextHop: '209.189.0.5' }],
      },
      {
        id: 'r5', name: 'R5', type: 'router', position: { x: 300, y: 705 },
        interfaces: [routed('G0/1', '209.189.0.5'), routed('G0/0', '222.222.222.1')],
        staticRoutes: [{ destination: '200.10.255.0/24', nextHop: '209.189.0.4' }],
      },
      {
        id: 'switch0', name: 'Switch0', type: 'switch', position: { x: 600, y: 865 },
        interfaces: ['G0/1', 'F0/1', 'F0/2'].map((name) => ({ name, mode: 'access', pvid: 1 })),
      },
      host('Server0', 900, 770, outsideServer),
      host('PC6', 900, 935, '222.222.222.2'),
    ],
    links: [
      link('pc0', 'F0', 's3', 'F0/1'),
      link('pc1', 'F0', 's3', 'F0/2'),
      link('pc2', 'F0', 's3', 'F0/3'),
      link('pc5', 'F0', 's4', 'F0/1'),
      link('pc4', 'F0', 's4', 'F0/2'),
      link('pc3', 'F0', 's4', 'F0/3'),
      link('s3', 'G0/1', 's1', 'G0/1'),
      link('s4', 'G0/1', 's1', 'G0/2'),
      link('s1', 'F0/24', 'r1', 'G0/0'),
      link('r1', 'G0/1', 'r2', 'G0/0'),
      link('r3', 'G0/0', 'r2', 'G0/1'),
      link('r4', 'G0/0', 'r3', 'G0/1'),
      link('r5', 'G0/1', 'r4', 'G0/1'),
      link('r5', 'G0/0', 'switch0', 'G0/1'),
      link('switch0', 'F0/1', 'server0', 'F0'),
      link('switch0', 'F0/2', 'pc6', 'F0'),
    ],
  },
};
