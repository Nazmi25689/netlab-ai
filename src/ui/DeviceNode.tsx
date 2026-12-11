import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { Monitor, Server, Network, Router } from 'lucide-react';
import type { Device } from '../engine/types';

const TYPE_META: Record<Device['type'], { icon: typeof Monitor; color: string; bar: string }> = {
  pc: { icon: Monitor, color: 'text-brand', bar: 'bg-brand' },
  server: { icon: Server, color: 'text-ok-deep', bar: 'bg-ok' },
  switch: { icon: Network, color: 'text-amber-600', bar: 'bg-warn' },
  // 平时用深靛蓝，红色严格留给丢包报错状态
  router: { icon: Router, color: 'text-[#6366F1]', bar: 'bg-[#6366F1]' },
};

export interface DeviceNodeData extends Record<string, unknown> {
  device: Device;
  status?: 'idle' | 'pass' | 'drop' | 'delivered';
  bubble?: string;
}

function DeviceNode({ data }: NodeProps) {
  const { device, status = 'idle', bubble } = data as unknown as DeviceNodeData;
  const meta = TYPE_META[device.type];
  const Icon = meta.icon;

  const ringClass =
    status === 'drop'
      ? 'border-danger shadow-[0_0_0_3px_#FEF2F2] animate-[shake_0.4s_ease-in-out]'
      : status === 'pass' || status === 'delivered'
        ? 'border-ok shadow-[0_0_0_3px_#ECFDF5]'
        : 'border-line hover:border-brand';

  const ipIfaces = device.interfaces.filter((iface) => iface.ip);
  const ipLabels = ipIfaces.slice(0, 3).map((iface) => iface.ip);
  const extraIpCount = Math.max(0, ipIfaces.length - ipLabels.length);

  return (
    <div className={`relative w-[168px] rounded-lg border bg-surface px-3 py-2.5 shadow-sm transition-colors ${ringClass}`}>
      <div className={`absolute left-0 top-2 bottom-2 w-[3px] rounded-full ${meta.bar}`} />
      <Handle type="target" position={Position.Left} className="!h-2 !w-2 !border-2 !border-surface !bg-ink-faint" />
      <div className="flex items-center gap-2">
        <Icon size={16} strokeWidth={1.5} className={meta.color} />
        <div className="min-w-0">
          <div className="truncate text-xs font-semibold text-ink">{device.name}</div>
          <div className="font-mono text-[10px] uppercase tracking-wide text-ink-faint">{device.type}</div>
        </div>
      </div>
      {ipLabels.length > 0 && (
        <div className="mt-1.5 space-y-0.5 font-mono text-[10px] tabular-nums text-ink-muted">
          {ipLabels.map((ip) => (
            <div key={ip}>{ip}</div>
          ))}
          {extraIpCount > 0 && <div className="text-ink-faint">+{extraIpCount}</div>}
        </div>
      )}
      <Handle type="source" position={Position.Right} className="!h-2 !w-2 !border-2 !border-surface !bg-ink-faint" />
      {bubble && (
        <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-2 w-max max-w-[200px] -translate-x-1/2 rounded-md border border-danger bg-danger-soft px-2.5 py-1.5 text-[11px] leading-snug text-danger-deep shadow-md">
          {bubble}
          <div className="absolute -bottom-1 left-1/2 h-2 w-2 -translate-x-1/2 rotate-45 border-b border-r border-danger bg-danger-soft" />
        </div>
      )}
    </div>
  );
}

export default memo(DeviceNode);
