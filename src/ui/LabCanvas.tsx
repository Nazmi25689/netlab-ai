import { useMemo } from 'react';
import { Background, BackgroundVariant, ReactFlow, type Edge, type Node } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import DeviceNode, { type DeviceNodeData } from './DeviceNode';
import PacketEdge, { type PacketEdgeData } from './PacketEdge';
import type { Topology } from '../engine/types';

const nodeTypes = { device: DeviceNode };
const edgeTypes = { packet: PacketEdge };

export type CanvasStatus = Record<string, 'idle' | 'pass' | 'drop' | 'delivered'>;

type Props = {
  topology: Topology;
  selectedId?: string;
  onSelect?: (deviceId: string) => void;
  /** 传入后连线中点显示「断线 / 恢复」胶囊，用于模拟链路故障 */
  onToggleLink?: (linkId: string) => void;
  status?: CanvasStatus;
  bubbles?: Record<string, string>;
  height?: string;
  ariaLabel?: string;
};

/** 教学画布：复用现有设备节点与连线组件，只读展示 + 选中设备 + 模拟断线 */
export default function LabCanvas({
  topology,
  selectedId,
  onSelect,
  onToggleLink,
  status,
  bubbles,
  height = '420px',
  ariaLabel = '网络拓扑画布',
}: Props) {
  const nodes = useMemo<Node<DeviceNodeData>[]>(
    () =>
      topology.devices.map((device) => ({
        id: device.id,
        type: 'device',
        position: { x: device.position.x, y: device.position.y },
        className: device.id === selectedId ? 'ring-2 ring-brand rounded-lg' : undefined,
        data: {
          device,
          status: status?.[device.id] ?? 'idle',
          bubble: bubbles?.[device.id],
        },
      })) as Node<DeviceNodeData>[],
    [topology, selectedId, status, bubbles],
  );

  const edges = useMemo<Edge[]>(
    () =>
      topology.links.map((link) => {
        const label = `${link.source.port} ↔ ${link.target.port}`;
        const data: PacketEdgeData = {
          stroke: '#94A3B8',
          strokeWidth: 1.5,
          label,
          disabled: link.disabled === true,
          onToggleDisabled: onToggleLink,
        };
        return {
          id: link.id,
          source: link.source.deviceId,
          target: link.target.deviceId,
          type: 'packet',
          label,
          labelStyle: { fontSize: 10, fill: '#475569', fontFamily: 'JetBrains Mono, Consolas, monospace' },
          labelBgStyle: { fill: '#F8FAFC', fillOpacity: 0.9 },
          style: { stroke: '#94A3B8', strokeWidth: 1.5 },
          data,
        };
      }),
    [topology, onToggleLink],
  );

  return (
    <div style={{ height }} className="w-full overflow-hidden rounded-lg border border-line bg-canvas" role="group" aria-label={ariaLabel}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        fitViewOptions={{ padding: 0.18 }}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        zoomOnScroll={false}
        minZoom={0.3}
        maxZoom={1.6}
        onNodeClick={(_event, node) => onSelect?.(node.id)}
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color="#CBD5E1" />
      </ReactFlow>
    </div>
  );
}
