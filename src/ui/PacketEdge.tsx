import { memo } from 'react';
import { EdgeLabelRenderer, BaseEdge, getBezierPath, type EdgeProps } from '@xyflow/react';

export interface PacketEdgeData extends Record<string, unknown> {
  /** 当前在连线上移动的包点：'forward'=瑞士蓝去程 / 'return'=翡翠绿回程 / undefined=静止 */
  packetDir?: 'forward' | 'return';
  reverse?: boolean;
  /** 包点标签，如 ICMP Req / ICMP Reply */
  packetLabel?: string;
  /** 连线基础描边色 */
  stroke?: string;
  strokeWidth?: number;
  label?: string;
  labelStyle?: React.CSSProperties;
  labelBgStyle?: React.CSSProperties;
  /** true = 该链路处于「模拟断线」状态，渲染为朱红色虚线 */
  disabled?: boolean;
  /** 一键切换链路断线 / 恢复 */
  onToggleDisabled?: (linkId: string) => void;
}

/**
 * 自定义 Edge：在发包动画播放到每一跳时，沿 SVG 贝塞尔路径渲染一个平滑移动的发光数据包圆点。
 * 去程瑞士蓝、回程翡翠绿，带简短协议标签。
 * 断线链路渲染为朱红色虚线，并在端口标签旁提供「断线 / 已断线 · 恢复」胶囊按钮。
 */
function PacketEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
}: EdgeProps) {
  const [path, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });

  const d = (data ?? {}) as PacketEdgeData;
  const packetDir = d.packetDir;
  const keyPoints = d.reverse ? '1;0' : '0;1';
  const disabled = d.disabled === true;
  const stroke = disabled ? '#EF4444' : (d.stroke ?? '#94A3B8');
  const strokeWidth = d.strokeWidth ?? 1.5;

  const packetColor = packetDir === 'forward' ? '#2563EB' : packetDir === 'return' ? '#10B981' : undefined;

  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        style={{ stroke, strokeWidth, strokeDasharray: disabled ? '6 4' : undefined }}
      />

      {/* 沿路径平滑移动的发光数据包圆点 */}
      {packetDir && packetColor && (
        <>
          {/* 外圈光晕 */}
          <circle r={9} fill={packetColor} opacity={0.25}>
            <animateMotion key={packetDir} dur="0.6s" keyPoints={keyPoints} keyTimes="0;1" calcMode="linear" fill="freeze" path={path} />
          </circle>
          {/* 核心圆点 */}
          <circle r={4} fill={packetColor} stroke="#FFFFFF" strokeWidth={1.5}>
            <animateMotion key={packetDir} dur="0.6s" keyPoints={keyPoints} keyTimes="0;1" calcMode="linear" fill="freeze" path={path} />
          </circle>
        </>
      )}

      {d.label && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              fontSize: 10,
              fontFamily: 'JetBrains Mono, Consolas, monospace',
              ...d.labelStyle,
            }}
            className="pointer-events-none rounded px-1 py-0.5"
          >
            {d.label}
          </div>
        </EdgeLabelRenderer>
      )}

      {/* 断线 / 恢复胶囊：紧贴端口标签下方，阻止冒泡避免误触发画布拖拽与选中 */}
      {d.onToggleDisabled && (
        <EdgeLabelRenderer>
          <div
            className="nodrag nopan absolute"
            style={{
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY + 15}px)`,
            }}
          >
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                d.onToggleDisabled?.(id);
              }}
              className={`pointer-events-auto whitespace-nowrap rounded-full border px-1.5 py-0.5 text-[9px] font-semibold leading-none transition-colors ${
                disabled
                  ? 'border-danger bg-danger-soft text-danger-deep'
                  : 'border-line bg-white text-ink-faint hover:border-danger hover:text-danger-deep'
              }`}
            >
              {disabled ? '已断线 · 恢复' : '断线'}
            </button>
          </div>
        </EdgeLabelRenderer>
      )}

      {/* 数据包标签：锚定在中点端口标签正上方，垂直错开 >=18px，避免压住 G0/0/x ↔ G0/0/x */}
      {packetDir && packetColor && d.packetLabel && (
        <EdgeLabelRenderer>
          <div
            className="nodrag nopan pointer-events-none absolute"
            style={{
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY - 20}px)`,
            }}
          >
            <span
              className="rounded px-1 font-mono text-[9px] font-semibold"
              style={{ color: packetColor, backgroundColor: '#FFFFFF' }}
            >
              {d.packetLabel}
            </span>
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export default memo(PacketEdge);
