/**
 * AI 识图建网 × 防幻觉验真 —— 纯逻辑层。
 * 1) 内置 2 个免 Key 保底识图样例（手绘/草图 → 拓扑 JSON）
 * 2) 真视觉大模型返回 JSON 的校验与清洗（结构兜底，避免模型幻觉直接崩 UI）
 * 3) OpenAI 兼容多模态 /v1/chat/completions 的系统 prompt 构造器
 *
 * 所有函数均为纯函数，便于单测覆盖。
 */

import type { Device, DeviceInterface, Link, Topology } from './types';
import { simulatePing } from './simulator';
import { applyFix } from './fixApplier';
import { isTopology } from './shareCodec';
import { isIpv4 } from './ip';
import { campusNat } from '../scenarios/campusNat';

// ============================================================
// ① 内置保底识图样例
// ============================================================

export interface VisionSample {
  id: string;
  title: string;
  /** 模拟"识图提取"后给评委看的一句话说明 */
  visionNote: string;
  /** 用户文字补充要求 */
  userPrompt: string;
  /** 识图直接输出的拓扑（含典型"识图幻觉"——常见配置遗漏） */
  extracted: Topology;
  srcDeviceId: string;
  dstIp: string;
}

let vLinkSeq = 0;
function vl(a: [string, string], b: [string, string]): Link {
  vLinkSeq += 1;
  return {
    id: `LV${vLinkSeq}`,
    source: { deviceId: a[0], port: a[1] },
    target: { deviceId: b[0], port: b[1] },
  };
}

/**
 * 样例 A：校园网手绘拓扑图（双交换机 + 单臂路由）
 * 识图幻觉：R1 已正确抽出 VLAN20 子接口 G0/0/0.20，但把 VLAN10 网关 IP 误配在物理口
 * G0/0/0 上（缺 G0/0/0.10 子接口）。该错因可被 applyFix 的 add-subinterface 单轮自动修通。
 */
const campusHandDrawn: VisionSample = {
  id: 'vision-campus',
  title: '校园网手绘拓扑图：双交换机单臂路由',
  visionNote:
    '已识别：SW1、SW2 接入交换机 + R1 单臂路由；已正确抽出 VLAN20 子接口 G0/0/0.20，但 R1 把 VLAN10 网关 IP 误配在物理口 G0/0/0 上（缺 G0/0/0.10 子接口）。',
  userPrompt: '教学楼主机 VLAN10(192.168.10.0/24) 与宿舍楼主机 VLAN20(192.168.20.0/24) 互通',
  srcDeviceId: 'pc-teach',
  dstIp: '192.168.20.20',
  extracted: {
    devices: [
      {
        id: 'pc-teach', name: '教学楼PC', type: 'pc', position: { x: 40, y: 120 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.10.10', mask: '255.255.255.0', gateway: '192.168.10.1' }],
      },
      {
        id: 'pc-dorm', name: '宿舍PC', type: 'pc', position: { x: 40, y: 320 },
        interfaces: [{ name: 'G0/0/1', ip: '192.168.20.20', mask: '255.255.255.0', gateway: '192.168.20.1' }],
      },
      {
        id: 'sw1', name: 'SW1', type: 'switch', position: { x: 300, y: 230 },
        interfaces: [
          { name: 'G0/0/1', mode: 'access', pvid: 10 },
          { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10, 20] },
        ],
      },
      {
        id: 'sw2', name: 'SW2', type: 'switch', position: { x: 560, y: 230 },
        interfaces: [
          { name: 'G0/0/1', mode: 'access', pvid: 20 },
          { name: 'G0/0/24', mode: 'trunk', allowedVlans: [10, 20] },
        ],
      },
      {
        // 幻觉：把 VLAN10 网关 IP 直接配在物理口 G0/0/0（正确姿势应是 dot1q 子接口 G0/0/0.10）
        // 已正确识别出 VLAN20 子接口 G0/0/0.20，仅漏配 VLAN10 子接口
        id: 'r1', name: 'R1', type: 'router', position: { x: 820, y: 230 },
        interfaces: [
          { name: 'G0/0/0', ip: '192.168.10.1', mask: '255.255.255.0', mode: 'routed' },
          { name: 'G0/0/0.20', ip: '192.168.20.1', mask: '255.255.255.0', mode: 'routed', vlanId: 20, parentInterface: 'G0/0/0' },
        ],
      },
    ],
    links: [
      vl(['pc-teach', 'G0/0/1'], ['sw1', 'G0/0/1']),
      vl(['sw1', 'G0/0/24'], ['sw2', 'G0/0/24']),
      vl(['sw2', 'G0/0/1'], ['pc-dorm', 'G0/0/1']),
      vl(['sw1', 'G0/0/24'], ['r1', 'G0/0/0']),
    ],
  },
};

/**
 * 样例 B：三路由器 OSPF 冗余链路草图
 * 识图幻觉：R1/R2/R3 都"看起来"启用了 OSPF，但 R3 漏掉 ospfEnabled，导致 R3 旁边那条冗余链路不可达
 */
const ospfSketch: VisionSample = {
  id: 'vision-ospf',
  title: '三路由器 OSPF 冗余链路草图',
  visionNote:
    '已识别：R1-R2-R3 三角形拓扑，PC1(10.0.1.0/24) → PC2(10.0.3.0/24)；R1-R2、R2-R3、R1-R3 三条直连。',
  userPrompt: 'R1-R2-R3 全部启用 OSPF，任一链路断了能自动绕路',
  srcDeviceId: 'pc1',
  dstIp: '10.0.3.10',
  extracted: {
    devices: [
      {
        id: 'pc1', name: 'PC1', type: 'pc', position: { x: 40, y: 240 },
        interfaces: [{ name: 'G0/0/1', ip: '10.0.1.10', mask: '255.255.255.0', gateway: '10.0.1.1' }],
      },
      {
        id: 'pc2', name: 'PC2', type: 'pc', position: { x: 920, y: 240 },
        interfaces: [{ name: 'G0/0/1', ip: '10.0.3.10', mask: '255.255.255.0', gateway: '10.0.3.1' }],
      },
      {
        id: 'r1', name: 'R1', type: 'router', position: { x: 300, y: 130 },
        ospfEnabled: true,
        interfaces: [
          { name: 'G0/0/0', ip: '10.0.1.1', mask: '255.255.255.0', mode: 'routed' },
          { name: 'G0/0/1', ip: '10.0.12.1', mask: '255.255.255.0', mode: 'routed' },
          { name: 'G0/0/2', ip: '10.0.13.1', mask: '255.255.255.0', mode: 'routed' },
        ],
      },
      {
        id: 'r2', name: 'R2', type: 'router', position: { x: 610, y: 80 },
        ospfEnabled: true,
        interfaces: [
          { name: 'G0/0/0', ip: '10.0.12.2', mask: '255.255.255.0', mode: 'routed' },
          { name: 'G0/0/1', ip: '10.0.23.2', mask: '255.255.255.0', mode: 'routed' },
        ],
      },
      {
        // 幻觉：R3 未启用 OSPF（草图上标了"OSPF"但漏了开关）
        id: 'r3', name: 'R3', type: 'router', position: { x: 610, y: 380 },
        interfaces: [
          { name: 'G0/0/0', ip: '10.0.13.3', mask: '255.255.255.0', mode: 'routed' },
          { name: 'G0/0/1', ip: '10.0.23.3', mask: '255.255.255.0', mode: 'routed' },
          { name: 'G0/0/2', ip: '10.0.3.1', mask: '255.255.255.0', mode: 'routed' },
        ],
      },
    ],
    links: [
      vl(['pc1', 'G0/0/1'], ['r1', 'G0/0/0']),
      vl(['r1', 'G0/0/1'], ['r2', 'G0/0/0']),
      vl(['r1', 'G0/0/2'], ['r3', 'G0/0/0']),
      vl(['r2', 'G0/0/1'], ['r3', 'G0/0/1']),
      vl(['r3', 'G0/0/2'], ['pc2', 'G0/0/1']),
    ],
  },
};

export const VISION_SAMPLES: VisionSample[] = [campusHandDrawn, ospfSketch, {
  id: 'vision-campus-nat',
  title: campusNat.name,
  extracted: campusNat.topology,
  srcDeviceId: campusNat.srcDeviceId,
  dstIp: campusNat.dstIp,
  userPrompt: 'PC0 通过 R3 出口 NAT 访问 Server0',
  visionNote: '内置简化实验，未识别上传图片。预置主机地址、单区域 OSPF、单条有效上联和已连通的广域网链路。',
}];

// ============================================================
// ④ 自动纠错闭环（防幻觉验真的核心：反复 applyFix → 复测直到修通）
// ============================================================

export interface RepairOutcome {
  /** 纠错后的拓扑 */
  topology: Topology;
  /** 纠错后的复测结果 */
  result: ReturnType<typeof simulatePing>;
  /** 实际执行了几轮 applyFix */
  rounds: number;
}

/**
 * 对一套（含幻觉）拓扑反复执行「验真 → applyFix → 复测」，直到 Ping 通或达到轮数上限。
 * 纯函数：不修改入参；每轮只根据上一轮 failure.fixSuggestion 打一个结构化补丁。
 */
export function repairUntilGreen(
  topology: Topology,
  srcDeviceId: string,
  dstIp: string,
  maxRounds = 4,
): RepairOutcome {
  let topo = topology;
  let result = simulatePing(topo, srcDeviceId, dstIp);
  let rounds = 0;
  for (let i = 0; i < maxRounds && !result.success && result.failure?.fixSuggestion; i += 1) {
    topo = applyFix(topo, result.failure.fixSuggestion);
    result = simulatePing(topo, srcDeviceId, dstIp);
    rounds += 1;
  }
  return { topology: topo, result, rounds };
}

// ============================================================
// ② 模型 JSON 校验与清洗（防幻觉第一道闸）
// ============================================================

export interface ParseResult {
  ok: boolean;
  topology?: Topology;
  srcDeviceId?: string;
  dstIp?: string;
  error?: string;
}

function asDeviceArray(value: unknown): Device[] | null {
  if (!Array.isArray(value)) return null;
  const devices: Device[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') return null;
    const d = raw as Record<string, unknown>;
    if (typeof d.id !== 'string' || typeof d.name !== 'string') return null;
    const allowedTypes = ['pc', 'switch', 'router', 'server'];
    if (typeof d.type !== 'string' || !allowedTypes.includes(d.type)) return null;
    const pos = (d.position ?? {}) as Record<string, unknown>;
    const x = typeof pos.x === 'number' ? pos.x : 0;
    const y = typeof pos.y === 'number' ? pos.y : 0;
    const interfacesRaw = Array.isArray(d.interfaces) ? d.interfaces : [];
    const interfaces: DeviceInterface[] = [];
    for (const ifaceRaw of interfacesRaw) {
      if (!ifaceRaw || typeof ifaceRaw !== 'object') return null;
      const iface = ifaceRaw as Record<string, unknown>;
      if (typeof iface.name !== 'string') return null;
      interfaces.push({
        name: iface.name,
        ip: typeof iface.ip === 'string' ? iface.ip : undefined,
        mask: typeof iface.mask === 'string' ? iface.mask : undefined,
        gateway: typeof iface.gateway === 'string' ? iface.gateway : undefined,
        mode:
          iface.mode === 'access' || iface.mode === 'trunk' || iface.mode === 'routed'
            ? iface.mode
            : undefined,
        pvid: typeof iface.pvid === 'number' ? iface.pvid : undefined,
        allowedVlans: Array.isArray(iface.allowedVlans)
          ? (iface.allowedVlans as unknown[]).filter((v): v is number => typeof v === 'number')
          : undefined,
        vlanId: typeof iface.vlanId === 'number' ? iface.vlanId : undefined,
        parentInterface: typeof iface.parentInterface === 'string' ? iface.parentInterface : undefined,
        inboundAclId: typeof iface.inboundAclId === 'string' ? iface.inboundAclId : undefined,
        outboundAclId: typeof iface.outboundAclId === 'string' ? iface.outboundAclId : undefined,
      });
    }
    // 只保留引擎认识的转发配置，随后按拓扑导入规则校验地址与网段。
    const forwarding = {
      staticRoutes: d.staticRoutes ?? undefined,
      natRequirement: d.natRequirement ?? undefined,
      natOutbound: d.natOutbound ?? undefined,
      acls: d.acls ?? undefined,
    };
    const candidate = { devices: [{
      ...forwarding,
      id: d.id,
      name: d.name,
      type: d.type as Device['type'],
      position: { x, y },
      interfaces,
      ospfEnabled: d.ospfEnabled === true,
    }], links: [] };
    if (!isTopology(candidate)) return null;
    const device: Device = candidate.devices[0];
    if (device.staticRoutes?.some(r => typeof r.nextHop !== 'string' || !isIpv4(r.nextHop) ||
        (r.interfaceName !== undefined && typeof r.interfaceName !== 'string') ||
        (r.metric !== undefined && !Number.isFinite(r.metric)))) return null;
    if (device.acls?.some(r => typeof r.id !== 'string' || typeof r.aclId !== 'string' ||
        !['deny','permit'].includes(r.action) || !['any','icmp','tcp','udp'].includes(r.protocol) ||
        (r.dstPort !== undefined && !Number.isInteger(r.dstPort)))) return null;
    if (device.natOutbound?.aclId !== undefined && typeof device.natOutbound.aclId !== 'string') return null;
    devices.push(device);
  }
  return devices;
}

function asLinkArray(value: unknown, deviceIds: Set<string>): Link[] | null {
  if (!Array.isArray(value)) return null;
  const links: Link[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') return null;
    const l = raw as Record<string, unknown>;
    const src = l.source as Record<string, unknown> | undefined;
    const dst = l.target as Record<string, unknown> | undefined;
    if (!src || !dst) return null;
    if (typeof src.deviceId !== 'string' || typeof src.port !== 'string') return null;
    if (typeof dst.deviceId !== 'string' || typeof dst.port !== 'string') return null;
    // 模型幻觉：链路引用了不存在的设备，直接丢弃这条 link
    if (!deviceIds.has(src.deviceId) || !deviceIds.has(dst.deviceId)) continue;
    links.push({
      id: typeof l.id === 'string' ? l.id : `L-MODEL-${links.length + 1}`,
      source: { deviceId: src.deviceId, port: src.port },
      target: { deviceId: dst.deviceId, port: dst.port },
    });
  }
  return links;
}

/**
 * 把模型返回的任意 JSON 解析成 Topology。
 * - 允许模型返回 `{ topology: {...} }` 或直接返回 `{ devices, links }`
 * - 自动剥掉 markdown ```json 围栏
 * - 严格按字段类型清洗，缺失字段给默认值，引用不存在设备的 link 直接剔除
 */
export function parseModelTopology(input: string): ParseResult {
  if (!input || typeof input !== 'string') {
    return { ok: false, error: '模型返回为空，请重试或改用保底样例。' };
  }
  // 剥围栏
  let cleaned = input.trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) cleaned = fenceMatch[1].trim();
  // 定位第一个 { 到最后一个 }
  const first = cleaned.indexOf('{');
  const last = cleaned.lastIndexOf('}');
  if (first >= 0 && last > first) cleaned = cleaned.slice(first, last + 1);

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return { ok: false, error: '模型返回不是合法 JSON，请重试或改用保底样例。' };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: '模型返回不是对象结构，请重试。' };
  }
  const obj = parsed as Record<string, unknown>;
  const topoRaw = (obj.topology ?? obj) as Record<string, unknown>;
  const devices = asDeviceArray(topoRaw.devices);
  if (!devices) {
    return { ok: false, error: '请检查模型返回的设备类型、接口 IP、点分掩码、静态路由与 NAT/ACL 网段。' };
  }
  if (devices.length === 0) {
    return { ok: false, error: '模型返回的拓扑里没有任何设备。' };
  }
  const deviceIds = new Set(devices.map((d) => d.id));
  const links = asLinkArray(topoRaw.links, deviceIds);
  if (!links) {
    return { ok: false, error: '模型返回的 links 数组格式不合法。' };
  }
  if (deviceIds.size !== devices.length) return { ok: false, error: '设备 ID 重复，请重新识图。' };
  const sourceId = obj.srcDeviceId ?? topoRaw.srcDeviceId;
  const source = devices.find(d => d.id === sourceId) ?? devices.find(d => d.type === 'pc') ?? devices[0];
  const target = obj.dstIp ?? topoRaw.dstIp;
  const peers = devices.filter(d => d !== source);
  const dstIp = typeof target === 'string' && isIpv4(target) && !source.interfaces.some(i => i.ip === target)
    ? target
    : ['server', 'pc', 'router', 'switch'].map(type =>
        peers.find(d => d.type === type && d.interfaces.some(i => i.ip))?.interfaces.find(i => i.ip)?.ip
      ).find(Boolean);
  return { ok: true, topology: { devices, links }, srcDeviceId: source.id, dstIp };
}

// ============================================================
// ③ OpenAI 兼容多模态 Prompt 构造
// ============================================================

export const TOPOLOGY_JSON_SCHEMA_HINT = `请把识别到的网络拓扑转换为如下严格 JSON（不要任何额外解释文字）：
{
  "topology": {
    "devices": [
      {
        "id": "r1",
        "name": "R1",
        "type": "router | switch | pc | server",
        "position": { "x": 0, "y": 0 },
        "interfaces": [
          { "name": "G0/0/0", "ip": "192.168.1.1", "mask": "255.255.255.0", "mode": "access | trunk | routed", "pvid": 10, "allowedVlans": [10, 20], "gateway": "192.168.1.1" }
        ],
        "ospfEnabled": false
      }
    ],
    "links": [
      { "id": "L1", "source": { "deviceId": "pc1", "port": "G0/0/1" }, "target": { "deviceId": "sw1", "port": "G0/0/1" } }
    ]
  },
  "srcDeviceId": "pc1",
  "dstIp": "10.0.0.1"
}`;

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: unknown;
}

/** 构造 OpenAI 兼容多模态请求的 messages 数组 */
export function buildVisionMessages(userText: string, imageDataUrl: string): ChatMessage[] {
  return [
    {
      role: 'system',
      content:
        '你是一名资深网络工程师，擅长把手绘拓扑图/截图转换为可执行的标准拓扑 JSON。' +
        '只输出 JSON，不要多余解释。保留图中设备名和端口名，连线两端必须对应已有接口。按图布局，坐标不要重叠。' +
        '选择内网 PC 到外部服务器作为默认测试路径，填写 srcDeviceId 和 dstIp。掩码用点分十进制。' +
        '根据标注补齐主机地址和网关、双向 staticRoutes（数组元素含 destination CIDR 和 nextHop IP）。' +
        '单臂路由子接口填 parentInterface 和数字 vlanId。仅模拟单区域 OSPF，自动获取地址用预置地址代替。' +
        '明确要求出口 NAT 时，在指定路由器设置 natRequirement 和 natOutbound，二者均为含 egressInterface 和 aclSrcCidr 的对象，源 CIDR 覆盖所有指定内网。' +
        TOPOLOGY_JSON_SCHEMA_HINT,
    },
    {
      role: 'user',
      content: [
        { type: 'text', text: userText || '请识别这张网络拓扑图并转换为标准 JSON。' },
        { type: 'image_url', image_url: { url: imageDataUrl } },
      ],
    },
  ];
}
