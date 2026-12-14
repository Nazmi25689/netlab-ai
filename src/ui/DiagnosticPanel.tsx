import { PacketWalk } from './PacketWalk';
import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, XCircle, Zap, ChevronDown, ChevronRight } from 'lucide-react';
import type { PacketSnapshot, PingResult, TraceStep, VlanAction } from '../engine/types';

interface Props {
  result: PingResult | null;
  natChecks?: { name: string; passed: boolean }[];
  playingIndex: number;
  /** 动画是否已播放完毕、最终结论可否揭晓 */
  conclusionRevealed: boolean;
  onApplyFix: (step: TraceStep) => void;
  /** 盲排考场：隐藏「一键修复」按钮，由学生自行定位并修复 */
  examMode?: boolean;
}

const VLAN_ACTION_LABEL: Record<VlanAction, string> = {
  untagged: 'untagged · 无标签',
  tagged: 'tagged · 透传标签',
  pushed: 'pushed · 压入标签',
  popped: 'popped · 剥离标签',
};

function DecodeLayer({
  title,
  highlight,
  children,
}: {
  title: string;
  highlight?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className={`min-w-0 rounded border px-1.5 py-1 ${highlight ? 'border-brand bg-brand-soft' : 'border-line bg-white'}`}>
      <div className={`text-[9px] font-semibold uppercase tracking-wide ${highlight ? 'text-brand' : 'text-ink-faint'}`}>
        {title}
      </div>
      <div className="mt-0.5 min-w-0 space-y-0.5 break-all text-ink">{children}</div>
    </div>
  );
}

/** Wireshark 风格逐跳协议栈解码卡：Ethernet II / 802.1Q / IPv4 / ICMP-L4 分层展示 */
function PacketDecodeCard({ snapshot }: { snapshot?: PacketSnapshot }) {
  if (!snapshot) return null;

  const hasTag = snapshot.vlanTag !== undefined;
  const vlanAction = snapshot.vlanAction ? VLAN_ACTION_LABEL[snapshot.vlanAction] : 'untagged · 无标签';
  const l4 = [
    snapshot.protocol,
    snapshot.icmpType,
    snapshot.dstPort !== undefined ? `dport ${snapshot.dstPort}` : undefined,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="mt-2 min-w-0 rounded border border-line bg-canvas p-1.5">
      <div className="mb-1 text-[9px] font-semibold uppercase tracking-wide text-ink-faint">
        Wireshark 协议栈解码
      </div>
      <div className="min-w-0 space-y-1 font-mono text-[10px] leading-snug tabular-nums">
        <DecodeLayer title="Ethernet II">
          <div>src {snapshot.srcMac}</div>
          <div>dst {snapshot.dstMac}</div>
          <div>type {snapshot.etherType}</div>
        </DecodeLayer>

        <DecodeLayer title="802.1Q VLAN" highlight={hasTag}>
          {hasTag ? (
            <>
              <div>vid {snapshot.vlanTag}</div>
              <div>{vlanAction}</div>
            </>
          ) : (
            <div className="text-ink-muted">{vlanAction}</div>
          )}
        </DecodeLayer>

        <DecodeLayer title="IPv4 (TTL)">
          <div>src {snapshot.srcIp}</div>
          <div>dst {snapshot.dstIp}</div>
          <div>ttl {snapshot.ttl}</div>
        </DecodeLayer>

        {snapshot.natTranslated && (
          <DecodeLayer title="NAT" highlight>
            <div>
              NAT ({snapshot.natTranslated.direction.toUpperCase()}): {snapshot.natTranslated.fromIp} →{' '}
              {snapshot.natTranslated.toIp}
            </div>
          </DecodeLayer>
        )}

        <DecodeLayer title="ICMP / L4">
          <div>{l4}</div>
        </DecodeLayer>
      </div>
    </div>
  );
}

function StepRow({ step, active }: { step: TraceStep; active: boolean }) {
  const [open, setOpen] = useState(false);
  const statusColor =
    step.status === 'drop'
      ? 'bg-danger-soft text-danger-deep border-danger'
      : step.status === 'delivered'
        ? 'bg-ok-soft text-ok-deep border-ok'
        : 'bg-brand-soft text-brand border-brand';

  return (
    <div
      className={`rounded-md border px-2.5 py-2 text-xs transition-all ${
        active ? 'border-brand shadow-[0_0_0_2px_#EFF6FF]' : 'border-line'
      }`}
    >
      <div className="flex items-center gap-2">
        <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${statusColor}`}>
          {step.hopIndex}·{step.direction === 'forward' ? '去' : '回'}
        </span>
        <span className="font-semibold text-ink">{step.deviceName}</span>
        <span className="font-mono text-[10px] text-ink-faint">{step.layer}</span>
        <button
          onClick={() => setOpen(!open)}
          aria-label={open ? '收起该跳详情' : '展开该跳详情'}
          aria-expanded={open}
          className="ml-auto text-ink-muted hover:text-ink"
        >
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
      </div>
      <p className="mt-1.5 leading-snug text-ink-muted">{step.humanSummary}</p>
      {open && (
        <>
          <div className="mt-2 rounded bg-canvas p-2 font-mono text-[10px] leading-relaxed text-ink-muted">
            <div>{step.techDetail}</div>
            {step.inPort && <div className="mt-1">in: {step.inPort}{step.outPort ? ` → out: ${step.outPort}` : ''}</div>}
            {step.vlan !== undefined && <div>vlan: {step.vlan}</div>}
          </div>
          <PacketDecodeCard snapshot={step.packetSnapshot} />
        </>
      )}
    </div>
  );
}

export default function DiagnosticPanel({ result, natChecks, playingIndex, conclusionRevealed, onApplyFix, examMode = false }: Props) {
  const traceRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const trace = traceRef.current;
    if (trace && (playingIndex >= 0 || conclusionRevealed)) trace.scrollTop = trace.scrollHeight;
  }, [playingIndex, conclusionRevealed]);

  if (!result) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center text-xs text-ink-faint">
        点击顶部「▶ 发包诊断」发起一次 Ping，
        <br />
        这里会逐跳显示诊断结果。
      </div>
    );
  }

  const failure = result.failure;

  return (
    <div className="flex h-full flex-col overflow-y-auto">
      {/* 顶部结果卡：动画播放完毕后才揭晓，避免提前剧透 */}
      {conclusionRevealed ? (
        <div
          className={`m-2 rounded-md border p-3 ${
            result.success
              ? 'border-ok bg-ok-soft'
              : 'border-danger bg-danger-soft'
          }`}
        >
          <div className="flex items-center gap-2">
            {result.success ? (
              <CheckCircle2 size={16} className="text-ok-deep" />
            ) : (
              <XCircle size={16} className="text-danger-deep" />
            )}
            <span className={`text-xs font-semibold ${result.success ? 'text-ok-deep' : 'text-danger-deep'}`}>
              {result.success ? 'Ping 通' : 'Ping 不通'}
            </span>
          </div>
          <p className="mt-1.5 text-[11px] leading-snug text-ink">{result.summary}</p>
          {result.steps.map((step) => {
            const nat = step.packetSnapshot?.natTranslated;
            if (!nat) return null;
            return (
              <div key={step.direction} className="mt-1 text-[11px] text-ink">
                {step.deviceName} {nat.direction === 'snat' ? '去程源地址' : '回程目的地址'}
                <div className="font-mono">{nat.fromIp} → {nat.toIp}</div>
              </div>
            );
          })}
          {natChecks && (
            <div className="mt-2 border-t border-line pt-1.5 text-[11px] text-ink">
              双向 NAT 验收 · {natChecks.filter((check) => check.passed).length}/{natChecks.length} 台通过
              <div className="mt-1 flex flex-wrap gap-1">
                {natChecks.map(({ name, passed }) => (
                  <span key={name} className={`rounded bg-white px-1 py-0.5 ${passed ? 'text-ok-deep' : 'text-danger-deep'}`}>
                    {passed ? '✓' : '×'} {name}
                  </span>
                ))}
              </div>
            </div>
          )}
          {examMode && !result.success && (
            <p className="mt-2 rounded border border-dashed border-line bg-white px-2 py-1.5 text-[11px] leading-snug text-ink-muted">
              盲排模式：已隐藏「一键修复」。请自行定位故障、修好后再点左侧「提交验通」。
            </p>
          )}
          {failure?.fixSuggestion && !result.success && !examMode && (
            <button
              onClick={() => onApplyFix(failure)}
              className="mt-2 flex w-full items-center justify-center gap-1.5 rounded bg-brand px-3 py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-60"
            >
              <Zap size={13} className="shrink-0" />
              <span className="text-balance">一键修复：{failure.fixSuggestion.title}</span>
            </button>
          )}
        </div>
      ) : (
        <div className="m-2 flex items-center gap-2 rounded-md border border-dashed border-line bg-canvas p-3 text-[11px] text-ink-faint">
          <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-brand" />
          逐跳诊断播放中，播放完毕后揭晓最终结论…
        </div>
      )}

      {conclusionRevealed && !examMode && result.steps.length > 0 && <PacketWalk steps={result.steps} />}
      {/* 跳列表：播放中只渲染已播跳次（index <= playingIndex），揭晓后展示全部，做到真正逐跳揭晓 */}
      <div ref={traceRef} className="min-h-[80px] flex-1 space-y-1.5 overflow-y-auto px-2 pb-3">
        {result.steps.map((step, index) => {
          if (!conclusionRevealed && index > playingIndex) return null;
          return <StepRow key={`${step.direction}-${step.hopIndex}-${index}`} step={step} active={index === playingIndex} />;
        })}
      </div>
    </div>
  );
}
