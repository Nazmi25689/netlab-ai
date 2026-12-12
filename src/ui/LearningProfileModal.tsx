import { useCallback, useEffect, useState } from 'react';
import { X, BarChart3, RotateCcw, AlertTriangle, CheckCircle2 } from 'lucide-react';
import {
  MISTAKE_SOURCE_LABEL,
  SKILL_DIMENSIONS,
  buildReport,
  loadProfile,
  restoreUserProfile,
  useDemoProfile,
  type MistakeRecord,
  type ProfileReport,
  type SkillDimension,
} from '../engine/learningProfile';

interface Props {
  onClose: () => void;
  /** 点击「重做此题」：切回对应场景或幻觉猎手挑战题 */
  onRetry: (mistake: MistakeRecord) => void;
}

const DIMENSION_LABEL: Record<SkillDimension, string> = SKILL_DIMENSIONS.reduce(
  (acc, meta) => ({ ...acc, [meta.key]: meta.label }),
  {} as Record<SkillDimension, string>,
);

const CX = 120;
const CY = 112;
const RADIUS = 78;
const RINGS = [20, 40, 60, 80, 100];

function polar(index: number, value: number): { x: number; y: number } {
  const angle = -Math.PI / 2 + (index * 2 * Math.PI) / SKILL_DIMENSIONS.length;
  const radius = (RADIUS * value) / 100;
  return { x: CX + radius * Math.cos(angle), y: CY + radius * Math.sin(angle) };
}

function polygonPoints(values: number[]): string {
  return values
    .map((value, index) => {
      const point = polar(index, value);
      return `${point.x.toFixed(1)},${point.y.toFixed(1)}`;
    })
    .join(' ');
}

/** 纯 SVG 5 维能力雷达图（无第三方图表库） */
function RadarChart({ report }: { report: ProfileReport }) {
  const values = report.radar.map((point) => point.score);

  return (
    <svg
      viewBox="-32 0 304 224"
      role="img"
      aria-label="5 维排障能力雷达图"
      className="mx-auto h-auto w-full max-w-[280px]"
    >
      {/* 同心五边形网格 */}
      {RINGS.map((ring) => (
        <polygon
          key={ring}
          points={polygonPoints(SKILL_DIMENSIONS.map(() => ring))}
          fill="none"
          stroke="#E2E8F0"
          strokeWidth={1}
        />
      ))}

      {/* 轴线 */}
      {SKILL_DIMENSIONS.map((meta, index) => {
        const end = polar(index, 100);
        return (
          <line
            key={meta.key}
            x1={CX}
            y1={CY}
            x2={end.x}
            y2={end.y}
            stroke="#E2E8F0"
            strokeWidth={1}
          />
        );
      })}

      {/* 能力多边形 */}
      <polygon
        points={polygonPoints(values)}
        fill="#2563EB"
        fillOpacity={0.14}
        stroke="#2563EB"
        strokeWidth={1.5}
      />

      {/* 数据点 */}
      {values.map((value, index) => {
        const point = polar(index, value);
        return <circle key={SKILL_DIMENSIONS[index].key} cx={point.x} cy={point.y} r={2.5} fill="#2563EB" />;
      })}

      {/* 轴标签 */}
      {report.radar.map((point, index) => {
        const label = polar(index, 122);
        const anchor = label.x > CX + 6 ? 'start' : label.x < CX - 6 ? 'end' : 'middle';
        return (
          <g key={point.key}>
            <text
              x={label.x}
              y={label.y - 2}
              textAnchor={anchor}
              fontSize={10}
              fontWeight={600}
              fill="#0F172A"
            >
              {point.label}
            </text>
            <text
              x={label.x}
              y={label.y + 10}
              textAnchor={anchor}
              fontSize={10}
              fill="#475569"
              style={{ fontVariantNumeric: 'tabular-nums' }}
            >
              {point.score}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export default function LearningProfileModal({ onClose, onRetry }: Props) {
  const [report, setReport] = useState<ProfileReport>(() => buildReport(loadProfile()));

  const refresh = useCallback(() => setReport(buildReport(loadProfile())), []);

  // 打开期间画像数据可能来自盲排考场 / 幻觉猎手，切回弹窗时重新读盘
  useEffect(() => {
    refresh();
  }, [refresh]);

  // Esc 键关闭弹窗
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleLoadDemo = () => {
    useDemoProfile();
    refresh();
  };

  const handleRestore = () => {
    restoreUserProfile();
    refresh();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/30 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="错题画像"
        className="flex max-h-[88vh] w-full max-w-3xl flex-col rounded-lg border border-line bg-surface shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
          <BarChart3 size={15} className="text-brand" />
          <span className="text-sm font-semibold text-ink">错题本 · 5 维排障能力画像</span>
          {report.demo && (
            <span className="rounded border border-warn bg-warn-soft px-1.5 py-0.5 text-[10px] font-semibold text-ink">
              评委演示画像
            </span>
          )}
          <div className="ml-auto flex items-center gap-1.5">
            {report.demo ? (
              <button
                onClick={handleRestore}
                className="rounded border border-line bg-white px-2 py-1 text-[11px] font-semibold text-ink-muted hover:border-brand hover:text-brand"
              >
                切回我的记录
              </button>
            ) : (
              <button
                onClick={handleLoadDemo}
                className="rounded border border-brand bg-brand-soft px-2 py-1 text-[11px] font-semibold text-brand hover:bg-brand hover:text-white"
              >
                加载演示画像
              </button>
            )}
            <button onClick={onClose} aria-label="关闭" className="text-ink-muted hover:text-ink">
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4 text-xs">
          {/* 雷达图 + 维度分 */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-lg border border-line bg-canvas p-3">
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-ink-faint">
                5 维能力雷达
              </div>
              <RadarChart report={report} />
            </div>

            <div className="rounded-lg border border-line bg-canvas p-3">
              <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-ink-faint">
                各维度得分（0~100）
              </div>
              <div className="space-y-1.5">
                {report.radar.map((point) => (
                  <div key={point.key}>
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-ink">{point.label}</span>
                      <span className="font-mono tabular-nums text-ink-muted">
                        {point.score}
                        <span className="ml-1 text-[10px] text-ink-faint">
                          {point.attempts > 0 ? `${point.attempts} 次尝试` : '未训练'}
                        </span>
                      </span>
                    </div>
                    <div className="mt-0.5 h-1.5 overflow-hidden rounded bg-line">
                      <div
                        className={`h-full transition-all ${
                          point.score >= 80 ? 'bg-ok' : point.score >= 60 ? 'bg-warn' : 'bg-danger'
                        }`}
                        style={{ width: `${point.score}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* 薄弱点大白话总结 */}
          <div
            className={`rounded-md border p-3 ${
              report.weakest.length > 0 ? 'border-warn bg-warn-soft' : 'border-ok bg-ok-soft'
            }`}
          >
            <div className="flex items-start gap-2">
              {report.weakest.length > 0 ? (
                <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warn" />
              ) : (
                <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-ok-deep" />
              )}
              <div className="min-w-0">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-ink-faint">薄弱点诊断</div>
                <p className="mt-0.5 leading-snug text-ink">{report.weakness}</p>
                <p className="mt-1 font-mono text-[10px] tabular-nums text-ink-muted">
                  累计错题 {report.totalMistakes} 条 · 点开无关设备 {report.irrelevantClicks} 次
                </p>
              </div>
            </div>
          </div>

          {/* 错题回放列表 */}
          <div>
            <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-ink-faint">
              错题回放（点击「重做此题」自动切回对应场景 / 考题）
            </div>
            <div className="space-y-1.5">
              {report.mistakes.map((mistake) => {
                const replayable = Boolean(mistake.scenarioId || mistake.challengeId);
                return (
                  <div
                    key={mistake.id}
                    className="rounded-md border border-line bg-white p-2.5"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded border border-line bg-canvas px-1.5 py-0.5 text-[10px] font-semibold text-ink-muted">
                        {MISTAKE_SOURCE_LABEL[mistake.source] ?? mistake.source}
                      </span>
                      <span className="rounded border border-brand bg-brand-soft px-1.5 py-0.5 text-[10px] font-semibold text-brand">
                        {DIMENSION_LABEL[mistake.dimension]}
                      </span>
                      {mistake.count > 1 && (
                        <span className="rounded-full bg-danger px-1.5 font-mono text-[10px] font-semibold tabular-nums text-white">
                          ×{mistake.count}
                        </span>
                      )}
                      <button
                        onClick={() => onRetry(mistake)}
                        disabled={!replayable}
                        title={replayable ? '切回对应场景或考题重做' : '该错题没有可回放的场景'}
                        className="ml-auto flex items-center gap-1 rounded border border-line bg-white px-2 py-0.5 text-[11px] font-semibold text-brand hover:border-brand disabled:cursor-not-allowed disabled:text-ink-faint"
                      >
                        <RotateCcw size={11} /> 重做此题
                      </button>
                    </div>
                    <div className="mt-1 text-xs font-semibold leading-snug text-ink">{mistake.title}</div>
                    {mistake.detail && (
                      <p className="mt-1 text-[11px] leading-snug text-ink-muted">{mistake.detail}</p>
                    )}
                  </div>
                );
              })}

              {report.mistakes.length === 0 && (
                <div className="flex flex-col items-center justify-center gap-1.5 rounded-md border border-line bg-white p-6 text-center text-xs text-ink-faint">
                  <CheckCircle2 size={18} className="text-ok" />
                  还没有错题记录。去开一场盲排考场或挑战 AI 幻觉猎手吧。
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
