import type { Edge, Node } from '@xyflow/react';
import type { Device, Link, TraceStep, Topology } from '../engine/types';
import type { DeviceNodeData } from './DeviceNode';

export interface CanvasState {
  nodes: Node<DeviceNodeData>[];
  edges: Edge[];
}

export interface AnimationState {
  /** 当前高亮的设备 id（含节点外框颜色） */
  deviceStatus: Record<string, 'idle' | 'pass' | 'drop' | 'delivered'>;
  /** 当前高亮的 link id（颜色） */
  edgeStatus: Record<string, 'idle' | 'pass' | 'drop'>;
  /** 设备上的大白话气泡 */
  bubbles: Record<string, string>;
  /** 当前在连线上移动的包点：linkId → 方向 + 标签 */
  packets: Record<string, { dir: 'forward' | 'return'; label: string; reverse: boolean }>;
}

export const IDLE_ANIMATION: AnimationState = {
  deviceStatus: {},
  edgeStatus: {},
  bubbles: {},
  packets: {},
};

function portOf(endpoint: { deviceId: string; port: string }): string {
  return endpoint.port;
}

/** Topology → React Flow nodes/edges */
export function topologyToCanvas(topology: Topology): CanvasState {
  const nodes: Node<DeviceNodeData>[] = topology.devices.map((device) => ({
    id: device.id,
    type: 'device',
    position: { x: device.position.x, y: device.position.y },
    data: { device, status: 'idle' },
  })) as Node<DeviceNodeData>[];

  const edges: Edge[] = topology.links.map((link) => ({
    id: link.id,
    source: link.source.deviceId,
    target: link.target.deviceId,
    type: 'packet',
    label: `${portOf(link.source)} ↔ ${portOf(link.target)}`,
    labelStyle: { fontSize: 10, fill: '#475569', fontFamily: 'JetBrains Mono, Consolas, monospace' },
    labelBgStyle: { fill: '#F8FAFC', fillOpacity: 0.9 },
    style: { stroke: '#94A3B8', strokeWidth: 1.5 },
    data: { stroke: '#94A3B8', strokeWidth: 1.5, label: `${portOf(link.source)} ↔ ${portOf(link.target)}` },
  }));

  return { nodes, edges };
}

/**
 * 根据已播放到第几跳，计算节点/连线的高亮状态。
 * steps 是完整 TraceStep 列表；upToIndex 表示已经播放到第几步（含）。
 */
export function computeAnimationState(
  steps: TraceStep[],
  upToIndex: number,
): AnimationState {
  const deviceStatus: AnimationState['deviceStatus'] = {};
  const edgeStatus: AnimationState['edgeStatus'] = {};
  const bubbles: AnimationState['bubbles'] = {};

  for (let i = 0; i <= upToIndex && i < steps.length; i += 1) {
    const step = steps[i];
    if (step.status === 'drop') {
      deviceStatus[step.deviceId] = 'drop';
      bubbles[step.deviceId] = step.humanSummary;
    } else if (step.status === 'delivered') {
      deviceStatus[step.deviceId] = 'delivered';
    } else if (step.status === 'pass') {
      deviceStatus[step.deviceId] = 'pass';
    }
  }

  // 已经播放过的连线按 direction 着色
  for (let i = 0; i <= upToIndex && i < steps.length; i += 1) {
    const step = steps[i];
    if (!step.inPort && !step.outPort) continue;
    // 找到这一跳对应的 link id
    // link 是按 source.port/target.port 匹配 deviceId
    // 这里简化：只要 step 涉及的 deviceId+port，我们在动画面板渲染时另外用 CSS class 控制
  }

  return { deviceStatus, edgeStatus, bubbles, packets: {} };
}

/** 为指定设备+端口找到链路 id */
export function findLinkId(links: Link[], deviceId: string, port?: string): string | undefined {
  if (!port) return undefined;
  const link = links.find(
    (l) =>
      (l.source.deviceId === deviceId && l.source.port === port) ||
      (l.target.deviceId === deviceId && l.target.port === port),
  );
  return link?.id;
}

/**
 * 手动连线时优先复用「空闲接口」，而不是无脑新建空白端口：
 * - 已占用端口 = 被任何一条 link 引用过的端口；
 * - 空闲接口里优先选已配 IP 的（PC/server 预配同网段 IP 后直连应接到原接口上），再按端口号升序；
 * - 没有空闲接口时返回 null，调用方再新建一个端口。
 * 这样画布连线、导出拓扑与仿真实际使用的接口保持一致。
 */
export function pickConnectPort(topology: Topology, device: Device): string | null {
  const used = new Set<string>();
  for (const link of topology.links) {
    if (link.source.deviceId === device.id) used.add(link.source.port);
    if (link.target.deviceId === device.id) used.add(link.target.port);
  }
  const idle = device.interfaces.filter((iface) => !used.has(iface.name));
  if (idle.length === 0) return null;
  const withIp = idle.filter((iface) => iface.ip);
  const candidates = withIp.length > 0 ? withIp : idle;
  candidates.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  return candidates[0].name;
}
