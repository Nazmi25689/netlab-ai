import { useState } from 'react';
import { CheckCircle2, Copy, XCircle } from 'lucide-react';
import { qrPath } from '../engine/qr';
import type { GradeResult } from '../engine/classroom';

/** 分项得分与验证证据 */
export function Evidence({ result, title }: { result: GradeResult; title?: string }) {
  return (
    <div className="space-y-2">
      {title && <h3 className="text-sm font-semibold text-ink">{title}</h3>}
      {result.rows.map((row) => (
        <div key={row.label} className="rounded-lg border border-line bg-surface p-3">
          <div className="flex items-center justify-between gap-2">
            <strong className={`flex items-center gap-1.5 text-sm ${row.ok ? 'text-ok-deep' : 'text-danger-deep'}`}>
              {row.ok ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
              {row.label}
            </strong>
            <span className="font-mono text-xs tabular-nums text-ink-muted">
              {row.earned} / {row.max}
            </span>
          </div>
          <p className="mt-1 text-xs text-ink-muted">{row.detail}</p>
          <p className="mt-1 font-mono text-[11px] leading-relaxed text-ink-faint">{row.evidence}</p>
        </div>
      ))}
    </div>
  );
}

export function Stat({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded-lg border border-line bg-surface px-3 py-2.5">
      <div className="text-[11px] text-ink-faint">{label}</div>
      <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-ink">{value}</div>
      {hint && <div className="text-[10px] text-ink-faint">{hint}</div>}
    </div>
  );
}

/** 扫码进入：把作答链接渲染成二维码 */
export function QrCode({ text, size = 148 }: { text: string; size?: number }) {
  const { size: modules, path } = qrPath(text);
  // 四周留 4 个模块的静区，保证手机扫码识别率
  const quiet = 4;
  return (
    <svg
      width={size}
      height={size}
      viewBox={`-${quiet} -${quiet} ${modules + quiet * 2} ${modules + quiet * 2}`}
      role="img"
      aria-label="作答链接二维码"
      className="rounded border border-line bg-white"
    >
      <rect x={-quiet} y={-quiet} width={modules + quiet * 2} height={modules + quiet * 2} fill="#FFFFFF" />
      <path d={path} fill="#0F172A" />
    </svg>
  );
}

export function LinkBox({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <input
        aria-label={label}
        readOnly
        value={value}
        onFocus={(event) => event.currentTarget.select()}
        className="w-full rounded border border-line bg-white px-2 py-1 font-mono text-[11px] text-ink"
      />
      <button
        type="button"
        className="shrink-0 rounded border border-line bg-surface px-2 py-1 text-xs text-ink-muted hover:border-brand hover:text-brand"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          } catch {
            /* 剪贴板不可用时保持输入框可手动复制 */
          }
        }}
      >
        <Copy size={12} className="mr-1 inline" />
        {copied ? '已复制' : '复制'}
      </button>
    </div>
  );
}

export function downloadCsv(filename: string, csv: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }));
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function Badge({ tone, children }: { tone: 'ok' | 'danger' | 'warn' | 'brand' | 'muted'; children: React.ReactNode }) {
  const toneClass = {
    ok: 'border-ok/40 bg-ok-soft text-ok-deep',
    danger: 'border-danger/40 bg-danger-soft text-danger-deep',
    warn: 'border-warn/40 bg-warn-soft text-ink',
    brand: 'border-brand/40 bg-brand-soft text-brand',
    muted: 'border-line bg-canvas text-ink-muted',
  }[tone];
  return <span className={`inline-block rounded border px-1.5 py-0.5 text-[11px] ${toneClass}`}>{children}</span>;
}
