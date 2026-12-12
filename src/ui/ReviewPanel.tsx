import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import type {
  ConfigIssueSeverity,
  ConfigReviewIssue,
  ConfigReviewReport,
} from '../engine/configReviewer';

interface Props {
  report: ConfigReviewReport;
  /** 点击问题卡片：选中对应设备并切到「设备配置」Tab */
  onSelectIssue: (issue: ConfigReviewIssue) => void;
  /** 自动导览：跳转前高亮的那条问题（描边 + 滚入可视区） */
  highlightIssueId?: string;
}

const SEVERITY_META: Record<
  ConfigIssueSeverity,
  { label: string; bar: string; badge: string }
> = {
  critical: {
    label: '致命',
    bar: 'bg-danger',
    badge: 'border-danger bg-danger-soft text-danger-deep',
  },
  warning: {
    label: '警告',
    bar: 'bg-warn',
    badge: 'border-warn bg-warn-soft text-ink',
  },
  info: {
    label: '建议',
    bar: 'bg-brand',
    badge: 'border-brand bg-brand-soft text-brand',
  },
};

type Filter = 'all' | ConfigIssueSeverity;

const FILTERS: Array<{ key: Filter; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'critical', label: '致命' },
  { key: 'warning', label: '警告' },
  { key: 'info', label: '建议' },
];

export default function ReviewPanel({ report, onSelectIssue, highlightIssueId }: Props) {
  const [filter, setFilter] = useState<Filter>('all');
  const highlightRef = useRef<HTMLButtonElement | null>(null);

  // 导览高亮时把目标卡片滚进可视区
  useEffect(() => {
    highlightRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [highlightIssueId]);

  const visible = useMemo(
    () => (filter === 'all' ? report.issues : report.issues.filter((issue) => issue.severity === filter)),
    [report.issues, filter],
  );

  const scoreTone =
    report.score >= 80
      ? { text: 'text-ok-deep', bar: 'bg-ok' }
      : report.score >= 60
        ? { text: 'text-ink', bar: 'bg-warn' }
        : { text: 'text-danger-deep', bar: 'bg-danger' };

  const countOf = (key: Filter): number =>
    key === 'all' ? report.issues.length : report.counts[key];

  return (
    <div className="flex h-full flex-col">
      {/* 顶部：健康度评分卡 + 严重度统计 + 筛选 */}
      <div className="m-2 rounded-md border border-line bg-white p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-ink-faint">
              配置健康度
            </div>
            <div className="mt-0.5 flex items-baseline gap-1">
              <span className={`font-mono text-2xl font-semibold tabular-nums ${scoreTone.text}`}>
                {report.score}
              </span>
              <span className="text-[11px] text-ink-faint">/ 100</span>
            </div>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <span className="rounded border border-danger bg-danger-soft px-1.5 py-0.5 text-[10px] font-semibold text-danger-deep">
              致命 {report.counts.critical}
            </span>
            <span className="rounded border border-warn bg-warn-soft px-1.5 py-0.5 text-[10px] font-semibold text-ink">
              警告 {report.counts.warning}
            </span>
            <span className="rounded border border-brand bg-brand-soft px-1.5 py-0.5 text-[10px] font-semibold text-brand">
              建议 {report.counts.info}
            </span>
          </div>
        </div>

        <div className="mt-2 h-1.5 overflow-hidden rounded bg-line">
          <div className={`h-full transition-all ${scoreTone.bar}`} style={{ width: `${report.score}%` }} />
        </div>

        <div className="mt-2 flex flex-wrap gap-1">
          {FILTERS.map((item) => (
            <button
              key={item.key}
              onClick={() => setFilter(item.key)}
              className={`rounded border px-2 py-0.5 text-[11px] ${
                filter === item.key
                  ? 'border-brand bg-brand-soft font-semibold text-brand'
                  : 'border-line bg-white text-ink-muted hover:border-brand hover:text-brand'
              }`}
            >
              {item.label}
              <span className="ml-1 font-mono text-[10px] tabular-nums text-ink-faint">
                {countOf(item.key)}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* 问题卡片列表：GitHub PR Review 风格 */}
      <div className="flex-1 space-y-1.5 overflow-y-auto px-2 pb-3">
        {visible.map((issue) => {
          const meta = SEVERITY_META[issue.severity];
          const highlighted = issue.id === highlightIssueId;
          return (
            <button
              key={issue.id}
              ref={highlighted ? highlightRef : undefined}
              onClick={() => onSelectIssue(issue)}
              className={`block w-full overflow-hidden rounded-md border bg-white text-left transition-colors hover:border-brand ${
                highlighted ? 'border-brand ring-2 ring-brand/40' : 'border-line'
              }`}
            >
              <div className="flex">
                <span className={`w-1 shrink-0 ${meta.bar}`} />
                <div className="min-w-0 flex-1 p-2">
                  <div className="flex items-center gap-1.5">
                    <span className={`shrink-0 rounded border px-1 py-0.5 text-[10px] font-semibold ${meta.badge}`}>
                      {meta.label}
                    </span>
                    <span className="truncate text-xs font-semibold text-ink">{issue.deviceName}</span>
                    {issue.interfaceName && (
                      <span className="truncate font-mono text-[10px] text-ink-faint">
                        {issue.interfaceName}
                      </span>
                    )}
                  </div>

                  <div className="mt-1 break-all font-mono text-[10px] text-ink-faint">{issue.ruleCode}</div>
                  <div className="mt-1 text-xs font-semibold leading-snug text-ink">{issue.title}</div>
                  <p className="mt-1 text-[11px] leading-snug text-ink-muted">{issue.detail}</p>

                  <div className="mt-1.5 rounded bg-canvas p-1.5 text-[11px] leading-snug text-ink">
                    <span className="font-semibold text-ink-muted">修改建议：</span>
                    {issue.suggestion}
                  </div>

                  {issue.cliHint && (
                    <pre className="mt-1.5 whitespace-pre-wrap break-words rounded border border-line bg-canvas p-1.5 font-mono text-[10px] leading-relaxed text-ink-muted">
                      {issue.cliHint}
                    </pre>
                  )}
                </div>
              </div>
            </button>
          );
        })}

        {visible.length === 0 && (
          <div className="flex flex-col items-center justify-center gap-1.5 p-6 text-center text-xs text-ink-faint">
            {report.issues.length === 0 ? (
              <>
                <CheckCircle2 size={18} className="text-ok" />
                当前配置静态审查全部通过，没有发现问题。
              </>
            ) : (
              '当前筛选条件下没有问题。'
            )}
          </div>
        )}
      </div>
    </div>
  );
}
