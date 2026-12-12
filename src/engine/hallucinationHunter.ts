/**
 * AI 幻觉猎手 —— 把「防幻觉」从演示升级为学生实战训练。
 *
 * 内置 5 道精选挑战题：每题给出「AI 生成的带坑配置」+ 完整拓扑，
 * 学生需要自己用发包诊断、RIB、配置审查或 CLI 查表定位「哪台设备藏了幻觉」+「哪种协议幻觉」。
 * 裁判完全由确定性引擎判定，不依赖任何大模型。
 */
import type { Device, Link, Topology } from './types';
import type { SkillDimension } from './learningProfile';

export type HunterFaultKind =
  | 'missing-return-route'
  | 'acl-order-reversed'
  | 'physical-ip-no-subinterface'
  | 'trunk-vlan-missing'
  | 'nat-missing';

export const HUNTER_FAULT_KINDS: Array<{ kind: HunterFaultKind; label: string }> = [
  { kind: 'missing-return-route', label: '漏配回程路由' },
  { kind: 'acl-order-reversed', label: 'ACL 顺序写反' },
  { kind: 'physical-ip-no-subinterface', label: '物理口误配 IP（缺子接口）' },
  { kind: 'trunk-vlan-missing', label: 'Trunk 漏放 VLAN' },
  { kind: 'nat-missing', label: '出口漏配 NAT' },
];

const FAULT_LABEL: Record<HunterFaultKind, string> = {
  'missing-return-route': '漏配回程路由',
  'acl-order-reversed': 'ACL 顺序写反',
  'physical-ip-no-subinterface': '物理口误配 IP（缺子接口）',
  'trunk-vlan-missing': 'Trunk 漏放 VLAN',
  'nat-missing': '出口漏配 NAT',
};

/** 答对得分 / 答错扣分 */
export const HUNTER_REWARD = 10;
export const HUNTER_PENALTY = 5;

export interface HunterChallenge {
  id: string;
  title: string;
  /** 用户给 AI 的原始需求 */
  prompt: string;
  /** AI 给出的配置文本片段（等宽展示，学生就是要在里面找坑） */
  aiConfig: string;
  topology: Topology;
  srcDeviceId: string;
  dstIp: string;
  /** 标准答案：目标设备 + 幻觉类型 */
  answer: {
    deviceId: string;
    faultKind: HunterFaultKind;
  };
  /** 协议因果链解析：逐跳说明为什么不通 */
  causalChain: string[];
  /** 修复要点 */
  fixHint: string;
  /** 关联的能力维度（用于错题画像） */
  dimension: SkillDimension;
}

export interface HunterVerdict {
  challengeId: string;
  correct: boolean;
  deviceCorrect: boolean;
  kindCorrect: boolean;
  /** 得分变化：答对 +10、答错 -5 */
  delta: number;
  answer: {
    deviceId: string;
    deviceName: string;
    faultKind: HunterFaultKind;
    faultLabel: string;
  };
  /** 协议因果链解析 */
  explanation: string[];
}

let linkSeq = 0;
function link(a: [string, string], b: [string, string]): Link {
  linkSeq += 1;
  return { id: `LH${linkSeq}`, source: { deviceId: a[0], port: a[1] }, target: { deviceId: b[0], port: b[1] } };
}

function deviceOf(topology: Topology, id: string): Device | undefined {
  return topology.devices.find((device) => device.id === id);
}

// ============================================================
// 挑战 ①：漏配回程路由
// ============================================================
const returnRoute: HunterChallenge = {
  id: 'hunter-return-route',
  title: '① 办公网：AI 漏配回程路由',
  prompt: 'PC1(192.168.1.10) 要访问文件服务器(10.0.2.10)，中间经 R1、R2 转发。',
  aiConfig: `# R1
ip route-static 10.0.2.0 255.255.255.0 10.0.12.2

# R2
interface GigabitEthernet0/0/0
 ip address 10.0.12.2 255.255.255.0
interface GigabitEthernet0/0/1
 ip address 10.0.2.1 255.255.255.0`,
  srcDeviceId: 'pc1',
  dstIp: '10.0.2.10',
  answer: { deviceId: 'r2', faultKind: 'missing-return-route' },
  causalChain: [
    'PC1 查表：10.0.2.10 不在 192.168.1.0/24 → 交给默认网关 192.168.1.1（R1）。',
    'R1 命中静态路由 10.0.2.0/24 via 10.0.12.2，TTL 减 1 后转发给 R2。',
    'R2 命中直连网段 10.0.2.0/24，二层送达文件服务器 —— 去程全绿，请求确实到了。',
    '服务器回包：目的 192.168.1.10，交给自己的网关 10.0.2.1（R2）。',
    'R2 查路由表：只有 connected 10.0.12.0/24 与 10.0.2.0/24，没有 192.168.1.0/24，也没有默认路由 → 丢包。',
    '表现：ping「有去无回」，ICMP Echo Request 到、Echo Reply 回不来。',
  ],
  fixHint: '在 R2 上补回程静态路由：ip route-static 192.168.1.0 255.255.255.0 10.0.12.1',
  dimension: 'route',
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
        staticRoutes: [],
      },
      {
        id: 'srv', name: '文件服务器', type: 'server', position: { x: 900, y: 240 },
        interfaces: [{ name: 'G0/0/1', ip: '10.0.2.10', mask: '255.255.255.0', gateway: '10.0.2.1' }],
      },
    ],
    links: [
      link(['pc1', 'G0/0/1'], ['r1', 'G0/0/0']),
      link(['r1', 'G0/0/1'], ['r2', 'G0/0/0']),
      link(['r2', 'G0/0/1'], ['srv', 'G0/0/1']),
    ],
  },
};

// ============================================================
// 挑战 ②：ACL 顺序写反
// ============================================================
const aclOrder: HunterChallenge = {
  id: 'hunter-acl-order',
  title: '② 宿舍网：AI 把 ACL 顺序写反',
  prompt: '宿舍 PC 访问教务服务器，只允许宿舍网段访问教务，其余一律拒绝。',
  aiConfig: `acl number 3000
 rule 10 deny icmp source 192.168.10.0 0.0.0.255 destination 10.0.1.0 0.0.0.255
 rule 20 permit icmp source 192.168.10.0 0.0.0.255 destination 10.0.1.0 0.0.0.255
interface GigabitEthernet0/0/0.10
 traffic-filter inbound acl 3000`,
  srcDeviceId: 'pc-dorm',
  dstIp: '10.0.1.100',
  answer: { deviceId: 'r1', faultKind: 'acl-order-reversed' },
  causalChain: [
    '宿舍 PC 把包交给网关 192.168.10.1，经 SW1 的 Trunk 以 VLAN 10 标签送到 R1 的子接口 G0/0/0.10。',
    'R1 入方向绑定了 ACL 3000：ACL 从上到下逐条匹配、命中即停。',
    '第 1 条 rule 10 就是 deny，匹配范围与 rule 20 完全相同 → 包在这里直接被丢弃。',
    'rule 20 的 permit 永远不会被评估到，等于白写。',
    '表现：去程第一跳路由器就丢包，回程根本没机会发生。',
  ],
  fixHint: '把 permit 规则挪到 deny 之前（先精确放行、再范围拒绝），例如 rule 10 permit / rule 20 deny。',
  dimension: 'acl',
  topology: {
    devices: [
      {
        id: 'pc-dorm', name: '宿舍PC', type: 'pc', position: { x: 40, y: 240 },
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
          {
            name: 'G0/0/0.10', ip: '192.168.10.1', mask: '255.255.255.0', mode: 'routed',
            vlanId: 10, parentInterface: 'G0/0/0', inboundAclId: '3000',
          },
          { name: 'G0/0/1', ip: '10.0.1.1', mask: '255.255.255.0', mode: 'routed' },
        ],
        acls: [
          { id: '10', aclId: '3000', action: 'deny', srcCidr: '192.168.10.0/24', dstCidr: '10.0.1.0/24', protocol: 'icmp' },
          { id: '20', aclId: '3000', action: 'permit', srcCidr: '192.168.10.0/24', dstCidr: '10.0.1.0/24', protocol: 'icmp' },
        ],
      },
      {
        id: 'srv', name: '教务服务器', type: 'server', position: { x: 860, y: 240 },
        interfaces: [{ name: 'G0/0/1', ip: '10.0.1.100', mask: '255.255.255.0', gateway: '10.0.1.1' }],
      },
    ],
    links: [
      link(['pc-dorm', 'G0/0/1'], ['sw1', 'G0/0/1']),
      link(['sw1', 'G0/0/24'], ['r1', 'G0/0/0']),
      link(['r1', 'G0/0/1'], ['srv', 'G0/0/1']),
    ],
  },
};

// ============================================================
// 挑战 ③：物理口误配 IP（缺 dot1q 子接口）
// ============================================================
const physicalIp: HunterChallenge = {
  id: 'hunter-physical-ip',
  title: '③ 教学楼：AI 把网关 IP 配在了物理口上',
  prompt: 'VLAN 10(192.168.10.0/24) 与 VLAN 20(192.168.20.0/24) 通过 R1 单臂路由互通。',
  aiConfig: `# R1 —— AI 给的「单臂路由」
interface GigabitEthernet0/0/0
 ip address 192.168.10.1 255.255.255.0
interface GigabitEthernet0/0/0.20
 dot1q termination vid 20
 ip address 192.168.20.1 255.255.255.0`,
  srcDeviceId: 'pc-teach',
  dstIp: '192.168.20.20',
  answer: { deviceId: 'r1', faultKind: 'physical-ip-no-subinterface' },
  causalChain: [
    '教学楼 PC 把包交给网关 192.168.10.1；SW1 在 Trunk 上给帧压入 802.1Q 标签 vid=10。',
    '带 VLAN 10 标签的帧到达 R1 的物理口 G0/0/0。',
    '物理三层口只能处理不带标签的帧；带标签的帧必须由 dot1q 子接口终结。',
    'R1 上只有 G0/0/0.20（vid 20）子接口，没有 G0/0/0.10 → 找不到能处理 vid=10 的三层接口，帧被丢弃。',
    '表现：只有 VLAN 1（不带标签）可能通，VLAN 10 主机跨网段 100% 丢包。',
  ],
  fixHint: '物理口不要配 IP；新增子接口 G0/0/0.10，配置 dot1q termination vid 10 + ip address 192.168.10.1 255.255.255.0 + arp broadcast enable。',
  dimension: 'vlan',
  topology: {
    devices: [
      {
        id: 'pc-teach', name: '教学楼PC', type: 'pc', position: { x: 40, y: 140 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.10.10', mask: '255.255.255.0', gateway: '192.168.10.1' }],
      },
      {
        id: 'pc-dorm', name: '宿舍PC', type: 'pc', position: { x: 40, y: 320 },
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
          { name: 'G0/0/0', ip: '192.168.10.1', mask: '255.255.255.0', mode: 'routed' },
          {
            name: 'G0/0/0.20', ip: '192.168.20.1', mask: '255.255.255.0', mode: 'routed',
            vlanId: 20, parentInterface: 'G0/0/0',
          },
        ],
      },
    ],
    links: [
      link(['pc-teach', 'G0/0/1'], ['sw1', 'G0/0/1']),
      link(['pc-dorm', 'G0/0/1'], ['sw1', 'G0/0/2']),
      link(['sw1', 'G0/0/24'], ['r1', 'G0/0/0']),
    ],
  },
};

// ============================================================
// 挑战 ④：Trunk 漏放 VLAN
// ============================================================
const trunkVlan: HunterChallenge = {
  id: 'hunter-trunk-vlan',
  title: '④ 实验室：AI 的 Trunk 漏放 VLAN 20',
  prompt: 'SW1 与 SW2 之间走 Trunk，让 VLAN 10 与 VLAN 20 的主机跨交换机互通。',
  aiConfig: `# SW1
interface GigabitEthernet0/0/24
 port link-type trunk
 port trunk allow-pass vlan 10

# SW2
interface GigabitEthernet0/0/24
 port link-type trunk
 port trunk allow-pass vlan 10 20`,
  srcDeviceId: 'pc-v20',
  dstIp: '192.168.20.20',
  answer: { deviceId: 'sw1', faultKind: 'trunk-vlan-missing' },
  causalChain: [
    'PC-V20 与 PC-V20B 同属 192.168.20.0/24，源主机判定目的在本网段，直接二层转发（不需要网关）。',
    'SW1 从 access 口 G0/0/2 收到无标签帧，按 PVID 20 划入 VLAN 20。',
    'SW1 要把帧从干道口 G0/0/24 送出，但该 Trunk 只放行 VLAN 10。',
    '802.1Q 帧 vid=20 不在 allowed list 中 → 在 SW1 的出端口被直接丢弃（VLAN 过滤丢弃）。',
    '表现：同 VLAN 跨交换机不通，同交换机内互通；ping 丢在二层，没有任何 ICMP 报错。',
  ],
  fixHint: '在 SW1 的 G0/0/24 上追加放行：port trunk allow-pass vlan add 20（注意用 add，不要整表覆盖）。',
  dimension: 'vlan',
  topology: {
    devices: [
      {
        id: 'pc-v10', name: 'PC-V10', type: 'pc', position: { x: 40, y: 140 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.10.10', mask: '255.255.255.0' }],
      },
      {
        id: 'pc-v20', name: 'PC-V20', type: 'pc', position: { x: 40, y: 320 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.20.10', mask: '255.255.255.0' }],
      },
      {
        id: 'sw1', name: 'SW1', type: 'switch', position: { x: 320, y: 230 },
        interfaces: [
          { name: 'G0/0/1', mode: 'access', pvid: 10 },
          { name: 'G0/0/2', mode: 'access', pvid: 20 },
          { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10] },
        ],
      },
      {
        id: 'sw2', name: 'SW2', type: 'switch', position: { x: 620, y: 230 },
        interfaces: [
          { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10, 20] },
          { name: 'G0/0/1', mode: 'access', pvid: 20 },
        ],
      },
      {
        id: 'pc-v20b', name: 'PC-V20B', type: 'pc', position: { x: 900, y: 320 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.20.20', mask: '255.255.255.0' }],
      },
    ],
    links: [
      link(['pc-v10', 'G0/0/1'], ['sw1', 'G0/0/1']),
      link(['pc-v20', 'G0/0/1'], ['sw1', 'G0/0/2']),
      link(['sw1', 'G0/0/24'], ['sw2', 'G0/0/24']),
      link(['sw2', 'G0/0/1'], ['pc-v20b', 'G0/0/1']),
    ],
  },
};

// ============================================================
// 挑战 ⑤：出口漏配 NAT
// ============================================================
const natMissing: HunterChallenge = {
  id: 'hunter-nat',
  title: '⑤ 办公出口：AI 漏配出口 NAT',
  prompt: '内网 PC(192.168.10.10) 要访问公网服务器(202.100.1.100)。',
  aiConfig: `# R1
interface GigabitEthernet0/0/0
 ip address 192.168.10.1 255.255.255.0
interface GigabitEthernet0/0/1
 ip address 202.100.1.1 255.255.255.0`,
  srcDeviceId: 'pc-office',
  dstIp: '202.100.1.100',
  answer: { deviceId: 'r1', faultKind: 'nat-missing' },
  causalChain: [
    '内网 PC 把包交给网关 192.168.10.1（R1），源地址是 RFC1918 私网地址。',
    'R1 查表命中直连网段 202.100.1.0/24，从公网口 G0/0/1 送出。',
    '出接口位于公网侧、目的地址也是公网地址：此时必须做源地址转换（Easy IP / PAT）。',
    'R1 没有配置 nat outbound，私网源地址直接裸奔上公网 —— 公网上没有任何设备认识私网 IP。',
    '表现：包在出口路由器被丢弃，即使强行放出去回包也永远回不来。',
  ],
  fixHint: 'acl number 2000 / rule 5 permit source 192.168.10.0 0.0.0.255，然后 interface G0/0/1 / nat outbound 2000。',
  dimension: 'natGateway',
  topology: {
    devices: [
      {
        id: 'pc-office', name: '办公PC', type: 'pc', position: { x: 40, y: 240 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.10.10', mask: '255.255.255.0', gateway: '192.168.10.1' }],
      },
      {
        id: 'r1', name: 'R1', type: 'router', position: { x: 480, y: 240 },
        interfaces: [
          { name: 'G0/0/0', ip: '192.168.10.1', mask: '255.255.255.0', mode: 'routed' },
          { name: 'G0/0/1', ip: '202.100.1.1', mask: '255.255.255.0', mode: 'routed' },
        ],
      },
      {
        id: 'srv-pub', name: '公网服务器', type: 'server', position: { x: 900, y: 240 },
        interfaces: [{ name: 'G0/0/1', ip: '202.100.1.100', mask: '255.255.255.0', gateway: '202.100.1.1' }],
      },
    ],
    links: [
      link(['pc-office', 'G0/0/1'], ['r1', 'G0/0/0']),
      link(['r1', 'G0/0/1'], ['srv-pub', 'G0/0/1']),
    ],
  },
};

export const HUNTER_CHALLENGES: HunterChallenge[] = [returnRoute, aclOrder, physicalIp, trunkVlan, natMissing];

export function getHunterChallenge(id: string): HunterChallenge | undefined {
  return HUNTER_CHALLENGES.find((challenge) => challenge.id === id);
}

/**
 * 幻觉猎手裁判：由确定性引擎判定对错并返回协议因果链解析。
 * 设备与幻觉类型都对才算答对（+10），否则答错（-5）。
 */
export function judgeHunterAnswer(
  challengeId: string,
  guessedDeviceId: string,
  guessedFaultKind: HunterFaultKind | string,
): HunterVerdict {
  const challenge = getHunterChallenge(challengeId);
  if (!challenge) {
    return {
      challengeId,
      correct: false,
      deviceCorrect: false,
      kindCorrect: false,
      delta: -HUNTER_PENALTY,
      answer: { deviceId: '', deviceName: '', faultKind: 'missing-return-route', faultLabel: '未知题目' },
      explanation: ['题目不存在：请从题库中重新选择一道挑战题。'],
    };
  }

  const deviceCorrect = guessedDeviceId === challenge.answer.deviceId;
  const kindCorrect = guessedFaultKind === challenge.answer.faultKind;
  const correct = deviceCorrect && kindCorrect;
  const answerDevice = deviceOf(challenge.topology, challenge.answer.deviceId);

  const head = correct
    ? `回答正确：幻觉藏在 ${answerDevice?.name ?? challenge.answer.deviceId}，类型是「${FAULT_LABEL[challenge.answer.faultKind]}」。`
    : `回答错误：真正藏了幻觉的是 ${answerDevice?.name ?? challenge.answer.deviceId}，类型是「${FAULT_LABEL[challenge.answer.faultKind]}」` +
      `（你选了 ${deviceOf(challenge.topology, guessedDeviceId)?.name ?? guessedDeviceId} / ${
        FAULT_LABEL[guessedFaultKind as HunterFaultKind] ?? String(guessedFaultKind)
      }）。`;

  return {
    challengeId,
    correct,
    deviceCorrect,
    kindCorrect,
    delta: correct ? HUNTER_REWARD : -HUNTER_PENALTY,
    answer: {
      deviceId: challenge.answer.deviceId,
      deviceName: answerDevice?.name ?? challenge.answer.deviceId,
      faultKind: challenge.answer.faultKind,
      faultLabel: FAULT_LABEL[challenge.answer.faultKind],
    },
    explanation: [head, ...challenge.causalChain, `修复要点：${challenge.fixHint}`],
  };
}
