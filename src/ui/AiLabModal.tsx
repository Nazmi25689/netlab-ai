import { useCallback, useEffect, useRef, useState } from 'react';
import {
  X, Sparkles, ShieldCheck, Wand2, AlertTriangle, CheckCircle2,
  ChevronDown, ChevronUp, Image as ImageIcon, Upload, Loader2,
} from 'lucide-react';
import type { Topology } from '../engine/types';
import { simulatePing } from '../engine/simulator';
import { AI_LAB_TEMPLATES, type AiLabTemplate } from '../scenarios/aiLab';
import { VISION_SAMPLES, buildVisionMessages, parseModelTopology, repairUntilGreen, type VisionSample } from '../engine/aiVision';

interface Props {
  onClose: () => void;
  /** 把拓扑加载到主画布 */
  onLoadTopology: (topo: Topology, srcDeviceId: string, dstIp: string) => void;
  /** 打开时自动跑通一次 3 步防幻觉演示流水线（用于「30 秒体验」导览 Step 4） */
  autoRunOnOpen?: boolean;
}

type Stage = 'idle' | 'generating' | 'verifying' | 'fixed' | 'done';

const API_KEY_STORAGE = 'netlab-ai.vision-api-key';
const API_BASE_STORAGE = 'netlab-ai.vision-api-base';
const DEFAULT_API_BASE = 'https://api.openai.com/v1/chat/completions';

export default function AiLabModal({ onClose, onLoadTopology, autoRunOnOpen }: Props) {
  // ---------- 语言模板流水线 ----------
  const [tplIdx, setTplIdx] = useState(0);
  const [stage, setStage] = useState<Stage>('idle');
  const [halluResult, setHalluResult] = useState<ReturnType<typeof simulatePing> | null>(null);
  const [fixedTopo, setFixedTopo] = useState<Topology | null>(null);
  const [fixedResult, setFixedResult] = useState<ReturnType<typeof simulatePing> | null>(null);
  const [activeExtracted, setActiveExtracted] = useState<Topology | null>(null);
  const [activeSrc, setActiveSrc] = useState<string>('');
  const [activeDst, setActiveDst] = useState<string>('');
  const [activeLabel, setActiveLabel] = useState<string>('');
  const [activeNote, setActiveNote] = useState<string>('');

  // ---------- 图片区 ----------
  const [imageDataUrl, setImageDataUrl] = useState<string | null>(null);
  const [imageName, setImageName] = useState<string>('');
  const [caption, setCaption] = useState('');
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const advancedRef = useRef<HTMLDivElement | null>(null);

  // ---------- 真视觉大模型 ----------
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [apiKey, setApiKey] = useState<string>(() => localStorage.getItem(API_KEY_STORAGE) ?? '');
  const [apiBase, setApiBase] = useState<string>(() => localStorage.getItem(API_BASE_STORAGE) ?? DEFAULT_API_BASE);
  const [modelName, setModelName] = useState<string>(() => localStorage.getItem('netlab-ai.vision-model') ?? 'gpt-4o-mini');
  const [visionBusy, setVisionBusy] = useState(false);
  const [visionError, setVisionError] = useState('');

  const tpl: AiLabTemplate = AI_LAB_TEMPLATES[tplIdx];

  // ---------- 共用：把一套（含幻觉）拓扑跑进「3步流水线」 ----------
  const runPipeline = useCallback(
    (extracted: Topology, src: string, dst: string, label: string, note: string) => {
      setStage('generating');
      setHalluResult(null);
      setFixedTopo(null);
      setFixedResult(null);
      setActiveExtracted(extracted);
      setActiveSrc(src);
      setActiveDst(dst);
      setActiveLabel(label);
      setActiveNote(note);

      // Step 1：模拟"AI/识图"初版生成
      window.setTimeout(() => {
        // Step 2：确定性引擎静默验真
        const r = simulatePing(extracted, src, dst);
        setHalluResult(r);
        setStage('verifying');

        window.setTimeout(() => {
          // Step 3：自动纠错 & 复测（最多 4 轮 applyFix，直到修通）
          const outcome = repairUntilGreen(extracted, src, dst);
          setFixedTopo(outcome.topology);
          setFixedResult(outcome.result);
          setStage(outcome.result.success ? 'done' : 'fixed');
        }, 900);
      }, 700);
    },
    [],
  );

  const handleRunLanguageTpl = () => {
    runPipeline(tpl.hallucinated, tpl.srcDeviceId, tpl.dstIp, tpl.title, tpl.hallucinationNote);
  };

  const handleRunVisionSample = (sample: VisionSample) => {
    runPipeline(sample.extracted, sample.srcDeviceId, sample.dstIp, sample.title, sample.visionNote);
  };

  // 导览打开时自动跑通一次（用第一个识图样例，贴合「识图→验真→纠错」演示）
  useEffect(() => {
    if (!autoRunOnOpen) return;
    const sample = VISION_SAMPLES[0];
    runPipeline(sample.extracted, sample.srcDeviceId, sample.dstIp, sample.title, sample.visionNote);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRunOnOpen, runPipeline]);

  // 展开高级配置时自动滚动到可视区域
  useEffect(() => {
    if (showAdvanced) {
      advancedRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [showAdvanced]);

  // ---------- 图片读取 ----------
  const readFileAsDataUrl = useCallback((file: File) => {
    if (!file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setImageDataUrl(reader.result);
        setImageName(file.name);
        setVisionError('');
      }
    };
    reader.readAsDataURL(file);
  }, []);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            readFileAsDataUrl(file);
            setImageName('粘贴的截图');
            e.preventDefault();
          }
          break;
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [readFileAsDataUrl]);

  // ---------- 真视觉大模型调用 ----------
  const handleVisionGenerate = async () => {
    setVisionError('');
    const key = apiKey.trim();
    if (!key) {
      setVisionError('请先填入 API Key（仅保存在你浏览器 localStorage），或改用上方免 Key 样例。');
      return;
    }
    if (!imageDataUrl) {
      setVisionError('请先上传 / 拖拽 / Ctrl+V 粘贴一张拓扑图，再调用视觉模型。');
      return;
    }
    setVisionBusy(true);
    try {
      localStorage.setItem(API_KEY_STORAGE, key);
      localStorage.setItem(API_BASE_STORAGE, apiBase.trim() || DEFAULT_API_BASE);
      localStorage.setItem('netlab-ai.vision-model', modelName.trim() || 'gpt-4o-mini');

      const messages = buildVisionMessages(caption.trim(), imageDataUrl);
      const resp = await fetch(apiBase.trim() || DEFAULT_API_BASE, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          model: modelName.trim() || 'gpt-4o-mini',
          messages,
          temperature: 0.2,
        }),
      });
      if (!resp.ok) {
        const text = await resp.text().catch(() => '');
        throw new Error(`HTTP ${resp.status} ${resp.statusText} ${text.slice(0, 200)}`);
      }
      const data = await resp.json();
      const content: string | undefined = data?.choices?.[0]?.message?.content;
      if (!content) throw new Error('模型返回为空');

      const parsed = parseModelTopology(content);
      if (!parsed.ok || !parsed.topology) {
        throw new Error(parsed.error ?? '解析失败');
      }
      // 自动推断 src/dst：取第一个 pc/server 设备当源、第一个非本机 IP 当目的
      const srcDevice =
        parsed.topology.devices.find((d) => d.type === 'pc') ?? parsed.topology.devices[0];
      const dstIface =
        parsed.topology.devices
          .flatMap((d) => d.interfaces.map((i) => ({ d, i })))
          .find(({ i }) => i.ip && i.ip !== srcDevice.interfaces.find((x) => x.ip)?.ip);
      runPipeline(
        parsed.topology,
        srcDevice.id,
        dstIface?.i.ip ?? '1.1.1.1',
        '识图结果（视觉模型）',
        '视觉大模型已从拓扑图中提取网元与连线初版，正在交由确定性引擎验真…',
      );
    } catch (err) {
      setVisionError(`识图失败：${err instanceof Error ? err.message : String(err)}。保底模板依然可用。`);
    } finally {
      setVisionBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/30 p-6" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="AI 建网验真"
        className="flex max-h-[88vh] w-full max-w-3xl flex-col rounded-lg border border-line bg-surface shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
          <Sparkles size={15} className="text-brand" />
          <span className="text-sm font-semibold text-ink">AI 建网 × 识图 × 确定性引擎防幻觉验真</span>
          <button onClick={onClose} aria-label="关闭" className="ml-auto text-ink-muted hover:text-ink">
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4 text-xs">
          {/* ---------- 模板 1：自然语言 ---------- */}
          <section>
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-ink-faint">① 自然语言需求模板（免 Key）</div>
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
          </section>

          {/* ---------- 模板 2：识图建网 ---------- */}
          <section className="rounded-lg border border-line bg-canvas p-2.5">
            <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-ink-faint">② 识图建网（手绘/截图上传）</div>

            {/* 2 个免 Key 保底识图样例 */}
            <div className="mb-2 grid grid-cols-2 gap-1.5">
              {VISION_SAMPLES.map((s) => (
                <button
                  key={s.id}
                  onClick={() => handleRunVisionSample(s)}
                  className="flex items-start gap-1.5 rounded border border-line bg-white px-2 py-1.5 text-left text-[11px] text-ink-muted hover:border-brand hover:text-brand"
                >
                  <ImageIcon size={12} className="mt-0.5 shrink-0" />
                  <span>
                    <span className="font-semibold text-ink">{s.title}</span>
                    <br />
                    <span className="text-[10px] text-ink-faint">免 Key · 模拟「识图→验真→纠错」</span>
                  </span>
                </button>
              ))}
            </div>

            {/* 拖拽 / 上传 / 粘贴区域 */}
            <div
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                const f = e.dataTransfer.files?.[0];
                if (f) readFileAsDataUrl(f);
              }}
              className={`rounded-md border-2 border-dashed p-3 text-center transition-colors ${dragging ? 'border-brand bg-brand-soft' : 'border-line bg-white'}`}
            >
              {imageDataUrl ? (
                <div className="space-y-2">
                  <img src={imageDataUrl} alt="拓扑图" className="mx-auto max-h-40 rounded border border-line" />
                  <div className="text-[10px] text-ink-faint">
                    {imageName || '已加载图片'} · <button className="text-brand underline" onClick={() => { setImageDataUrl(null); setImageName(''); }}>移除</button>
                  </div>
                </div>
              ) : (
                <div className="space-y-1">
                  <Upload size={16} className="mx-auto text-ink-faint" />
                  <div>把拓扑图拖到这里，或 <button className="text-brand underline" onClick={() => fileInputRef.current?.click()}>点此选择文件</button>，或直接 <kbd className="rounded border border-line bg-canvas px-1 font-mono">Ctrl+V</kbd> 粘贴截图</div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) readFileAsDataUrl(f);
                    }}
                  />
                </div>
              )}
            </div>

            <label className="mt-2 block">
              <span className="mb-0.5 block text-[10px] text-ink-faint">补充文字要求（可选，比如"两台 VLAN 互通"）</span>
              <textarea
                value={caption}
                onChange={(e) => setCaption(e.target.value)}
                rows={2}
                placeholder="给视觉模型的补充说明…"
                className="w-full rounded border border-line bg-white px-1.5 py-1 text-[11px] focus:border-brand focus:outline-none"
              />
            </label>
          </section>

          <button
            onClick={handleRunLanguageTpl}
            disabled={stage === 'generating' || stage === 'verifying'}
            className="flex w-full items-center justify-center gap-1.5 rounded bg-brand px-3 py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-60"
          >
            <Wand2 size={13} /> 生成并验真（自然语言模板）
          </button>

          {/* ---------- 三步流水线展示 ---------- */}
          {stage !== 'idle' && (
            <div className="space-y-2">
              {activeLabel && (
                <div className="rounded-md bg-canvas p-1.5 text-[10px] text-ink-muted">
                  当前运行：<span className="font-semibold text-ink">{activeLabel}</span>
                </div>
              )}
              {/* Step 1 */}
              <div className={`rounded-md border p-2.5 ${stage === 'generating' ? 'border-brand bg-brand-soft' : 'border-line bg-white'}`}>
                <div className="flex items-center gap-1.5 font-semibold text-ink">
                  <span className="rounded bg-brand px-1 text-[10px] text-white">1</span>
                  AI / 识图初版生成
                </div>
                {stage === 'generating' ? (
                  <p className="mt-1 flex items-center gap-1 text-ink-muted"><Loader2 size={11} className="animate-spin" /> 正在生成拓扑配置…</p>
                ) : (
                  <p className="mt-1 leading-snug text-ink-muted">
                    {activeNote}
                  </p>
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
                  {fixedTopo && activeExtracted && (
                    <div className="mt-2 flex gap-1.5">
                      <button
                        onClick={() => onLoadTopology(activeExtracted, activeSrc, activeDst)}
                        className="flex-1 rounded border border-line bg-white px-2 py-1 text-[11px] text-ink-muted hover:border-danger hover:text-danger"
                      >
                        加载幻觉版到画布亲测
                      </button>
                      <button
                        onClick={() => onLoadTopology(fixedTopo, activeSrc, activeDst)}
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

          {/* ---------- 可选自由大模型模式 ---------- */}
          <div ref={advancedRef} className="rounded-md border border-line bg-white">
            <button
              onClick={() => setShowAdvanced(!showAdvanced)}
              className="flex w-full items-center gap-1.5 px-2.5 py-2 text-[11px] font-semibold text-ink-muted"
            >
              {showAdvanced ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              高级：接入真视觉大模型（OpenAI 兼容 /v1/chat/completions，Key 只存浏览器）
            </button>
            {showAdvanced && (
              <div className="space-y-2 border-t border-line p-2.5">
                <div className="grid grid-cols-3 gap-2">
                  <label className="block">
                    <span className="mb-0.5 block text-[10px] text-ink-faint">API Key</span>
                    <input
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder="sk-..."
                      type="password"
                      className="w-full rounded border border-line bg-white px-1.5 py-1 font-mono text-[11px] focus:border-brand focus:outline-none"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-0.5 block text-[10px] text-ink-faint">模型名</span>
                    <input
                      value={modelName}
                      onChange={(e) => setModelName(e.target.value)}
                      placeholder="gpt-4o-mini"
                      className="w-full rounded border border-line bg-white px-1.5 py-1 font-mono text-[11px] focus:border-brand focus:outline-none"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-0.5 block text-[10px] text-ink-faint">API Base URL</span>
                    <input
                      value={apiBase}
                      onChange={(e) => setApiBase(e.target.value)}
                      placeholder="https://api.openai.com/v1/chat/completions"
                      className="w-full rounded border border-line bg-white px-1.5 py-1 font-mono text-[11px] focus:border-brand focus:outline-none"
                    />
                  </label>
                </div>
                {visionError && <p className="text-[11px] text-danger-deep">{visionError}</p>}
                <button
                  onClick={handleVisionGenerate}
                  disabled={visionBusy}
                  className="flex items-center gap-1 rounded bg-brand px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60"
                >
                  {visionBusy ? <Loader2 size={12} className="animate-spin" /> : <ImageIcon size={12} />}
                  识图并强制验真
                </button>
                <p className="text-[10px] leading-snug text-ink-faint">
                  模型返回的拓扑 JSON 会先被 parseModelTopology 结构清洗，再强制走 simulatePing 验真 + applyFix 自动纠错；
                  任何异常都会显示中文提示，上方的免 Key 模板始终可用。
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
