import { useState } from 'react';
import { CheckCircle2, XCircle, Zap, ChevronDown, ChevronRight } from 'lucide-react';
import type { PingResult, TraceStep } from '../engine/types';

interface Props {
  result: PingResult | null;
  playingIndex: number;
  /** 动画是否已播放完毕、最终结论可否揭晓 */
  conclusionRevealed: boolean;
  onApplyFix: (step: TraceStep) => void;
  applying: boolean;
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
          className="ml-auto text-ink-muted hover:text-ink"
        >
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
      </div>
      <p className="mt-1.5 leading-snug text-ink-muted">{step.humanSummary}</p>
      {open && (
        <div className="mt-2 rounded bg-canvas p-2 font-mono text-[10px] leading-relaxed text-ink-muted">
          <div>{step.techDetail}</div>
          {step.inPort && <div className="mt-1">in: {step.inPort}{step.outPort ? ` → out: ${step.outPort}` : ''}</div>}
          {step.vlan !== undefined && <div>vlan: {step.vlan}</div>}
        </div>
      )}
    </div>
  );
}

export default function DiagnosticPanel({ result, playingIndex, conclusionRevealed, onApplyFix, applying }: Props) {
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
    <div className="flex h-full flex-col">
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
          {failure?.fixSuggestion && !result.success && (
            <button
              onClick={() => onApplyFix(failure)}
              disabled={applying}
              className="mt-2 flex w-full items-center justify-center gap-1.5 rounded bg-brand px-3 py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-60"
            >
              <Zap size={13} className="shrink-0" />
              <span className="text-balance">{applying ? '修复并重测中…' : `一键修复：${failure.fixSuggestion.title}`}</span>
            </button>
          )}
        </div>
      ) : (
        <div className="m-2 flex items-center gap-2 rounded-md border border-dashed border-line bg-canvas p-3 text-[11px] text-ink-faint">
          <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-brand" />
          逐跳诊断播放中，播放完毕后揭晓最终结论…
        </div>
      )}

      {/* 跳列表：播放中只渲染已播跳次（index <= playingIndex），揭晓后展示全部，做到真正逐跳揭晓 */}
      <div className="flex-1 space-y-1.5 overflow-y-auto px-2 pb-3">
        {result.steps.map((step, index) => {
          if (!conclusionRevealed && index > playingIndex) return null;
          return <StepRow key={`${step.direction}-${step.hopIndex}-${index}`} step={step} active={index === playingIndex} />;
        })}
      </div>
    </div>
  );
}
