import { useState } from 'react';
import { X, Sparkles, ShieldCheck, Wand2, AlertTriangle, CheckCircle2, ChevronDown, ChevronUp } from 'lucide-react';
import type { Topology } from '../engine/types';
import { simulatePing } from '../engine/simulator';
import { applyFix } from '../engine/fixApplier';
import { AI_LAB_TEMPLATES, type AiLabTemplate } from '../scenarios/aiLab';

interface Props {
  onClose: () => void;
  /** 把拓扑加载到主画布 */
  onLoadTopology: (topo: Topology, srcDeviceId: string, dstIp: string) => void;
}

type Stage = 'idle' | 'generating' | 'verifying' | 'fixed' | 'done';

export default function AiLabModal({ onClose, onLoadTopology }: Props) {
  const [tplIdx, setTplIdx] = useState(0);
  const [stage, setStage] = useState<Stage>('idle');
  const [halluResult, setHalluResult] = useState<ReturnType<typeof simulatePing> | null>(null);
  const [fixedTopo, setFixedTopo] = useState<Topology | null>(null);
  const [fixedResult, setFixedResult] = useState<ReturnType<typeof simulatePing> | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [customPrompt, setCustomPrompt] = useState('');
  const [customError, setCustomError] = useState('');

  const tpl: AiLabTemplate = AI_LAB_TEMPLATES[tplIdx];

  const runPipeline = () => {
    setStage('generating');
    setHalluResult(null);
    setFixedTopo(null);
    setFixedResult(null);

    // Step 1：AI 初版（含幻觉），稍作停顿模拟生成
    window.setTimeout(() => {
      // Step 2：确定性引擎静默验真
      const r = simulatePing(tpl.hallucinated, tpl.srcDeviceId, tpl.dstIp);
      setHalluResult(r);
      setStage('verifying');

      window.setTimeout(() => {
        // Step 3：自动纠错 & 复测
        let topo: Topology = tpl.hallucinated;
        if (r.failure?.fixSuggestion) {
          topo = applyFix(topo, r.failure.fixSuggestion);
        }
        const r2 = simulatePing(topo, tpl.srcDeviceId, tpl.dstIp);
        // 复合故障可能需要二次修复
        let finalTopo = topo;
        let finalResult = r2;
        if (!r2.success && r2.failure?.fixSuggestion) {
          finalTopo = applyFix(finalTopo, r2.failure.fixSuggestion);
          finalResult = simulatePing(finalTopo, tpl.srcDeviceId, tpl.dstIp);
        }
        setFixedTopo(finalTopo);
        setFixedResult(finalResult);
        setStage(finalResult.success ? 'done' : 'fixed');
      }, 900);
    }, 700);
  };

  const handleCustomGenerate = async () => {
    setCustomError('');
    if (!apiKey.trim()) {
      setCustomError('请先填入 OpenAI 兼容 API Key，或改用上方免 Key 模板。');
      return;
    }
    if (!customPrompt.trim()) {
      setCustomError('请输入你的建网需求。');
      return;
    }
    // 真实调用留给用户接入；这里做解析失败兜底提示
    setCustomError('自由大模型模式：已收到需求与 Key，可在此对接 /v1/chat/completions 解析拓扑 JSON；当前演示环境返回兜底模板。');
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/30 p-6" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="AI 建网验真"
        className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-lg border border-line bg-surface shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
          <Sparkles size={15} className="text-brand" />
          <span className="text-sm font-semibold text-ink">✨ AI 建网 × 确定性引擎防幻觉验真</span>
          <button onClick={onClose} aria-label="关闭" className="ml-auto text-ink-muted hover:text-ink">
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4 text-xs">
          {/* 模板选择 */}
          <div>
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-ink-faint">选择一个自然语言需求模板</div>
            <div className="grid grid-cols-3 gap-1.5">
              {AI_LAB_TEMPLATES.map((t, i) => (
                <button
                  key={t.id}
                  onClick={() => { setTplIdx(i); setStage('idle'); setHalluResult(null); setFixedTopo(null); setFixedResult(null); }}
                  className={`rounded border px-2 py-1.5 text-left text-[11px] ${i === tplIdx ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-white text-ink-muted hover:border-brand'}`}
                >
                  {t.title}
                </button>
              ))}
            </div>
            <p className="mt-2 rounded-md bg-canvas p-2 leading-snug text-ink">
              <span className="text-ink-faint">需求：</span>{tpl.prompt}
            </p>
          </div>

          <button
            onClick={runPipeline}
            disabled={stage === 'generating' || stage === 'verifying'}
            className="flex w-full items-center justify-center gap-1.5 rounded bg-brand px-3 py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-60"
          >
            <Wand2 size={13} /> 生成并验真
          </button>

          {/* 三步流水线 */}
          {(stage !== 'idle') && (
            <div className="space-y-2">
              {/* Step 1 */}
              <div className={`rounded-md border p-2.5 ${stage === 'generating' ? 'border-brand bg-brand-soft' : 'border-line bg-white'}`}>
                <div className="flex items-center gap-1.5 font-semibold text-ink">
                  <span className="rounded bg-brand px-1 text-[10px] text-white">1</span>
                  AI 初版生成
                </div>
                {stage === 'generating' ? (
                  <p className="mt-1 text-ink-muted">AI 正在生成拓扑配置…</p>
                ) : (
                  <p className="mt-1 leading-snug text-ink-muted">{tpl.hallucinationNote}</p>
                )}
              </div>

              {/* Step 2 */}
              {halluResult && (
                <div className={`rounded-md border p-2.5 ${halluResult.success ? 'border-ok bg-ok-soft' : 'border-danger bg-danger-soft'}`}>
                  <div className="flex items-center gap-1.5 font-semibold text-ink">
                    <span className="rounded bg-danger px-1 text-[10px] text-white">2</span>
                    确定性引擎静默验真
                    {halluResult.success ? <CheckCircle2 size={13} className="text-ok-deep" /> : <AlertTriangle size={13} className="text-danger-deep" />}
                  </div>
                  <p className="mt-1 leading-snug text-ink">
                    simulatePing 实测：{halluResult.success ? '通过' : '不通过 —— ' + (halluResult.failure?.humanSummary ?? '存在丢包')}
                  </p>
                  {halluResult.failure && (
                    <p className="mt-1 font-mono text-[10px] leading-relaxed text-danger-deep">
                      证据：{halluResult.failure.techDetail}
                    </p>
                  )}
                </div>
              )}

              {/* Step 3 */}
              {fixedResult && (
                <div className={`rounded-md border p-2.5 ${fixedResult.success ? 'border-ok bg-ok-soft' : 'border-warn bg-warn-soft'}`}>
                  <div className="flex items-center gap-1.5 font-semibold text-ink">
                    <span className="rounded bg-ok px-1 text-[10px] text-white">3</span>
                    自动纠错 &amp; 复测
                    <ShieldCheck size={13} className="text-ok-deep" />
                  </div>
                  <p className="mt-1 leading-snug text-ink">
                    {fixedResult.success
                      ? `applyFix 已修正，复测全绿：${fixedResult.summary}`
                      : '纠错后仍有残留问题，请人工复核。'}
                  </p>
                  {fixedTopo && (
                    <div className="mt-2 flex gap-1.5">
                      <button
                        onClick={() => onLoadTopology(tpl.hallucinated, tpl.srcDeviceId, tpl.dstIp)}
                        className="flex-1 rounded border border-line bg-white px-2 py-1 text-[11px] text-ink-muted hover:border-danger hover:text-danger"
                      >
                        加载幻觉版到画布亲测
                      </button>
                      <button
                        onClick={() => onLoadTopology(fixedTopo, tpl.srcDeviceId, tpl.dstIp)}
                        className="flex-1 rounded bg-ok px-2 py-1 text-[11px] font-semibold text-white hover:opacity-90"
                      >
                        加载修复版到画布
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* 可选自由大模型模式 */}
          <div className="rounded-md border border-line bg-white">
            <button
              onClick={() => setShowAdvanced(!showAdvanced)}
              className="flex w-full items-center gap-1.5 px-2.5 py-2 text-[11px] font-semibold text-ink-muted"
            >
              {showAdvanced ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              高级：接入自由大模型（OpenAI 兼容 API）
            </button>
            {showAdvanced && (
              <div className="space-y-2 border-t border-line p-2.5">
                <label className="block">
                  <span className="mb-0.5 block text-[10px] text-ink-faint">API Key（DeepSeek / 通义千问等）</span>
                  <input
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder="sk-..."
                    className="w-full rounded border border-line bg-white px-1.5 py-1 font-mono text-[11px] focus:border-brand focus:outline-none"
                  />
                </label>
                <label className="block">
                  <span className="mb-0.5 block text-[10px] text-ink-faint">你的建网需求</span>
                  <textarea
                    value={customPrompt}
                    onChange={(e) => setCustomPrompt(e.target.value)}
                    rows={2}
                    placeholder="例如：两台 PC 跨两台交换机，中间用单臂路由互通…"
                    className="w-full rounded border border-line bg-white px-1.5 py-1 text-[11px] focus:border-brand focus:outline-none"
                  />
                </label>
                {customError && <p className="text-[11px] text-danger-deep">{customError}</p>}
                <button
                  onClick={handleCustomGenerate}
                  className="rounded bg-brand px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-brand-hover"
                >
                  生成拓扑并强制验真
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
