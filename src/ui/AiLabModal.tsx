import { useCallback, useEffect, useRef, useState } from 'react';
import {
  X, Sparkles, ShieldCheck, Wand2, AlertTriangle, CheckCircle2,
  ChevronDown, ChevronUp, Image as ImageIcon, Upload, Loader2, Target, Play,
} from 'lucide-react';
import type { Topology } from '../engine/types';
import { simulatePing } from '../engine/simulator';
import type { SkillDimension } from '../engine/learningProfile';
import { AI_LAB_TEMPLATES, type AiLabTemplate } from '../scenarios/aiLab';
import { VISION_SAMPLES, buildVisionMessages, parseModelTopology, repairUntilGreen, type VisionSample } from '../engine/aiVision';
import {
  HUNTER_CHALLENGES,
  HUNTER_FAULT_KINDS,
  getHunterChallenge,
  judgeHunterAnswer,
  type HunterFaultKind,
  type HunterVerdict,
} from '../engine/hallucinationHunter';

export interface HunterAnswerPayload {
  challengeId: string;
  challengeTitle: string;
  correct: boolean;
  guessedDeviceId: string;
  guessedFaultKind: string;
  /** 关联的能力维度（用于错题画像） */
  dimension: SkillDimension;
}

interface Props {
  onClose: () => void;
  /** 把拓扑加载到主画布 */
  onLoadTopology: (topo: Topology, srcDeviceId: string, dstIp: string) => void;
  /** 打开时自动跑通一次 3 步防幻觉演示流水线（用于「30 秒体验」导览 Step 4） */
  autoRunOnOpen?: boolean;
  /** 打开时默认停在哪个 Tab */
  initialTab?: 'verify' | 'hunter';
  /** 打开时默认选中的幻觉猎手挑战题 id */
  initialChallengeId?: string;
  /** 幻觉猎手作答回调：答对 +10，答错 -5 并自动记入错题本 */
  onHunterAnswer?: (payload: HunterAnswerPayload) => void;
}

type Stage = 'idle' | 'generating' | 'verifying' | 'fixed' | 'done';

const API_KEY_STORAGE = 'netlab-ai.vision-api-key';
const API_BASE_STORAGE = 'netlab-ai.vision-api-base';
const DEFAULT_API_BASE = 'https://api.openai.com/v1/chat/completions';

export default function AiLabModal({
  onClose,
  onLoadTopology,
  autoRunOnOpen,
  initialTab = 'verify',
  initialChallengeId,
  onHunterAnswer,
}: Props) {
  // ---------- 双 Tab：识图/文本验真 | AI 幻觉猎手 ----------
  const [tab, setTab] = useState<'verify' | 'hunter'>(initialTab);

  // ---------- AI 幻觉猎手 ----------
  const [challengeId, setChallengeId] = useState<string>(
    () => initialChallengeId ?? HUNTER_CHALLENGES[0].id,
  );
  const [guessedDeviceId, setGuessedDeviceId] = useState<string>('');
  const [guessedKind, setGuessedKind] = useState<HunterFaultKind>(HUNTER_FAULT_KINDS[0].kind);
  const [verdict, setVerdict] = useState<HunterVerdict | null>(null);
  const [hunterScore, setHunterScore] = useState(0);

  const challenge = getHunterChallenge(challengeId) ?? HUNTER_CHALLENGES[0];

  // 外部（如错题本「重做此题」）指定题号 / Tab 时同步过来
  useEffect(() => {
    if (initialChallengeId) {
      setChallengeId(initialChallengeId);
      setGuessedDeviceId('');
      setVerdict(null);
    }
  }, [initialChallengeId]);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  // 切题时清空上一题的作答状态
  const handleSelectChallenge = (id: string) => {
    setChallengeId(id);
    setGuessedDeviceId('');
    setVerdict(null);
  };

  const handleSubmitHunter = () => {
    if (!guessedDeviceId) return;
    const result = judgeHunterAnswer(challenge.id, guessedDeviceId, guessedKind);
    setVerdict(result);
    setHunterScore((prev) => prev + result.delta);
    onHunterAnswer?.({
      challengeId: challenge.id,
      challengeTitle: challenge.title,
      correct: result.correct,
      guessedDeviceId,
      guessedFaultKind: guessedKind,
      dimension: challenge.dimension,
    });
  };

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
  const [apiKey, setApiKey] = useState('');
  const [apiBase, setApiBase] = useState(() => {
    try { return localStorage.getItem(API_BASE_STORAGE) ?? DEFAULT_API_BASE; } catch { return DEFAULT_API_BASE; }
  });
  const [modelName, setModelName] = useState(() => {
    try { return localStorage.getItem('netlab-ai.vision-model') ?? 'gpt-4o-mini'; } catch { return 'gpt-4o-mini'; }
  });
  const [visionBusy, setVisionBusy] = useState(false);
  const [visionError, setVisionError] = useState('');

  const tpl: AiLabTemplate = AI_LAB_TEMPLATES[tplIdx];
  const runId = useRef(0);
  const request = useRef<AbortController | null>(null);
  const resetRun = useCallback(() => {
    ++runId.current;
    request.current?.abort();
    setVisionBusy(false);
    setVisionError('');
    setStage('idle');
  }, []);
  useEffect(() => () => {
    ++runId.current;
    request.current?.abort();
  }, []);

  // ---------- 共用：把一套（含幻觉）拓扑跑进「3步流水线」 ----------
  const runPipeline = useCallback(
    (extracted: Topology, src: string, dst: string, label: string, note: string) => {
      const id = ++runId.current;
      setVisionError('');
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
        if (id !== runId.current) return;
        // Step 2：确定性引擎静默验真
        const r = simulatePing(extracted, src, dst);
        setHalluResult(r);
        setStage('verifying');

        window.setTimeout(() => {
          if (id !== runId.current) return;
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
    resetRun();
    const id = runId.current;
    setImageDataUrl(null);
    if (!file.type.startsWith('image/')) {
      setVisionError('请选择图片文件。');
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => {
      if (id === runId.current) setVisionError('读取图片失败，请重新选择文件。');
    };
    reader.onload = () => {
      if (id === runId.current && typeof reader.result === 'string') {
        setImageDataUrl(reader.result);
        setImageName(file.name);
        setVisionError('');
      }
    };
    reader.readAsDataURL(file);
  }, [resetRun]);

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

  // Esc 键关闭弹窗
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  // ---------- 真视觉大模型调用 ----------
  const handleVisionGenerate = async () => {
    resetRun();
    const key = apiKey.trim();
    if (!key) {
      setVisionError('请先填入 API Key，或改用上方免 Key 样例。');
      return;
    }
    if (!imageDataUrl) {
      setVisionError('请先上传 / 拖拽 / Ctrl+V 粘贴一张拓扑图，再调用视觉模型。');
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    const id = runId.current;
    const timeout = window.setTimeout(() => controller.abort(), 90000);
    setVisionBusy(true);
    try {

      try {
        localStorage.setItem(API_BASE_STORAGE, apiBase.trim() || DEFAULT_API_BASE);
        localStorage.setItem('netlab-ai.vision-model', modelName.trim() || 'gpt-4o-mini');
      } catch { /* 允许在禁用存储的浏览器中使用当前设置 */ }
      const messages = buildVisionMessages(caption.trim(), imageDataUrl);
      const resp = await fetch(apiBase.trim() || DEFAULT_API_BASE, {
        signal: controller.signal,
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
        throw new Error(`接口返回 HTTP ${resp.status}，请检查接口地址、密钥和模型权限`);
      }
      const data = await resp.json();
      if (id !== runId.current) return;
      if (data?.choices?.[0]?.finish_reason === 'length') throw new Error('拓扑 JSON 被截断，请提高模型输出上限或简化拓扑');
      const content: string | undefined = data?.choices?.[0]?.message?.content;
      if (!content) throw new Error('模型返回为空');
      if (content.includes(key)) throw new Error('接口返回了敏感信息，已停止处理');

      const parsed = parseModelTopology(content);
      if (!parsed.ok || !parsed.topology) {
        throw new Error(parsed.error ?? '解析失败');
      }
      if (!parsed.srcDeviceId || !parsed.dstIp) throw new Error('缺少测试源或目标 IP，请在补充要求中指定设备和地址');
      runPipeline(
        parsed.topology,
        parsed.srcDeviceId,
        parsed.dstIp,
        '识图结果（视觉模型）',
        `模型返回 ${parsed.topology.devices.length} 台设备、${parsed.topology.links.length} 条连线。验真路径：${parsed.srcDeviceId} → ${parsed.dstIp}。请对照原图核对。`,
      );
    } catch (err) {
      if (id === runId.current) setVisionError(controller.signal.aborted ? '识图超时，请重试。' :
        `识图失败：${err instanceof Error ? err.message : String(err)}。可改用内置样例。`);
    } finally {
      window.clearTimeout(timeout);
      if (request.current === controller) {
        request.current = null;
        setVisionBusy(false);
      }
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/30 p-3 sm:p-6" onClick={onClose}>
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

        {/* 顶部双 Tab 切换 */}
        <div className="flex flex-wrap items-center gap-1 border-b border-line px-4 py-1.5">
          <button
            onClick={() => setTab('verify')}
            className={`rounded px-2.5 py-1 text-[11px] ${
              tab === 'verify'
                ? 'bg-brand font-semibold text-white'
                : 'border border-line bg-white text-ink-muted hover:border-brand hover:text-brand'
            }`}
          >
            识图/文本验真
          </button>
          <button
            onClick={() => setTab('hunter')}
            className={`rounded px-2.5 py-1 text-[11px] ${
              tab === 'hunter'
                ? 'bg-brand font-semibold text-white'
                : 'border border-line bg-white text-ink-muted hover:border-brand hover:text-brand'
            }`}
          >
            🎯 AI 幻觉猎手
          </button>
          {tab === 'hunter' && (
            <span className="ml-auto self-center font-mono text-[10px] tabular-nums text-ink-faint">
              本轮得分 {hunterScore >= 0 ? `+${hunterScore}` : hunterScore}
            </span>
          )}
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4 text-xs">
          {tab === 'hunter' ? (
            <>
              {/* ---------- 幻觉猎手：题库 ---------- */}
              <section>
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-ink-faint">
                  挑战题库（AI 生成的带坑配置）
                </div>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {HUNTER_CHALLENGES.map((item) => (
                    <button
                      key={item.id}
                      onClick={() => handleSelectChallenge(item.id)}
                      className={`rounded border px-2 py-1.5 text-left text-[11px] ${
                        item.id === challenge.id
                          ? 'border-brand bg-brand-soft text-brand'
                          : 'border-line bg-white text-ink-muted hover:border-brand'
                      }`}
                    >
                      {item.title}
                    </button>
                  ))}
                </div>
              </section>

              {/* ---------- 当前挑战题 ---------- */}
              <section className="rounded-lg border border-line bg-canvas p-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Target size={13} className="text-brand" />
                  <span className="text-xs font-semibold text-ink">{challenge.title}</span>
                  <button
                    onClick={() =>
                      onLoadTopology(challenge.topology, challenge.srcDeviceId, challenge.dstIp)
                    }
                    className="ml-auto flex items-center gap-1 rounded border border-brand bg-white px-2 py-1 text-[11px] font-semibold text-brand hover:bg-brand hover:text-white"
                  >
                    <Play size={11} /> 加载到画布排查
                  </button>
                </div>
                <p className="mt-1.5 leading-snug text-ink">
                  <span className="text-ink-faint">需求：</span>
                  {challenge.prompt}
                </p>
                <p className="mt-1 font-mono text-[10px] tabular-nums text-ink-muted">
                  验证路径：{challenge.srcDeviceId} → {challenge.dstIp}
                </p>

                <div className="mt-2">
                  <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-ink-faint">
                    AI 给出的配置片段（坑就在里面）
                  </div>
                  <pre className="max-w-full overflow-x-auto whitespace-pre-wrap break-words rounded border border-line bg-white p-2 font-mono text-[10px] leading-relaxed text-ink">
                    {challenge.aiConfig}
                  </pre>
                </div>
              </section>

              {/* ---------- 作答 ---------- */}
              <section className="rounded-lg border border-line bg-white p-2.5">
                <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-ink-faint">
                  用发包诊断 / 实时路由表 / 配置审查 / CLI 查表定位后作答
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <label className="block">
                    <span className="mb-0.5 block text-[10px] text-ink-faint">哪台设备藏了幻觉</span>
                    <select
                      value={guessedDeviceId}
                      onChange={(e) => setGuessedDeviceId(e.target.value)}
                      className="w-full rounded border border-line bg-white px-1.5 py-1 text-[11px] text-ink focus:border-brand focus:outline-none"
                    >
                      <option value="">请选择设备…</option>
                      {challenge.topology.devices.map((device) => (
                        <option key={device.id} value={device.id}>
                          {device.name}（{device.type}）
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    <span className="mb-0.5 block text-[10px] text-ink-faint">哪种协议幻觉</span>
                    <select
                      value={guessedKind}
                      onChange={(e) => setGuessedKind(e.target.value as HunterFaultKind)}
                      className="w-full rounded border border-line bg-white px-1.5 py-1 text-[11px] text-ink focus:border-brand focus:outline-none"
                    >
                      {HUNTER_FAULT_KINDS.map((item) => (
                        <option key={item.kind} value={item.kind}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <button
                  onClick={handleSubmitHunter}
                  disabled={!guessedDeviceId}
                  className="mt-2 flex w-full items-center justify-center gap-1.5 rounded bg-brand px-3 py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Target size={13} /> 提交作答（答对 +10 / 答错 -5）
                </button>
              </section>

              {/* ---------- 判分结果与因果链 ---------- */}
              {!verdict && (
                <p className="rounded-md border border-dashed border-line bg-white px-2.5 py-2 text-[11px] leading-snug text-ink-faint">
                  尚未作答：选好「哪台设备」与「哪种幻觉」后提交，这里会给出判分与完整因果链。
                </p>
              )}
              {verdict && (
                <section
                  className={`rounded-lg border p-2.5 ${
                    verdict.correct ? 'border-ok bg-ok-soft' : 'border-danger bg-danger-soft'
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-semibold text-ink">
                    {verdict.correct ? (
                      <CheckCircle2 size={13} className="text-ok-deep" />
                    ) : (
                      <AlertTriangle size={13} className="text-danger-deep" />
                    )}
                    <span className={verdict.correct ? 'text-ok-deep' : 'text-danger-deep'}>
                      {verdict.correct ? '回答正确 +10 分' : '回答错误 -5 分，已自动记入错题本'}
                    </span>
                  </div>
                  <ol className="mt-1.5 space-y-1 text-[11px] leading-snug text-ink">
                    {verdict.explanation.map((line, index) => (
                      <li key={index} className="flex gap-1.5">
                        <span className="shrink-0 font-mono text-[10px] tabular-nums text-ink-faint">
                          {index + 1}.
                        </span>
                        <span className="min-w-0 break-words">{line}</span>
                      </li>
                    ))}
                  </ol>
                </section>
              )}
            </>
          ) : (
          <>
          {/* ---------- 模板 1：自然语言 ---------- */}
          <section>
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-ink-faint">① 自然语言需求模板（免 Key）</div>
            <div className="grid grid-cols-3 gap-1.5">
              {AI_LAB_TEMPLATES.map((t, i) => (
                <button
                  key={t.id}
                  onClick={() => { setTplIdx(i); resetRun(); }}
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

            <div className="mb-2 grid gap-1.5 sm:grid-cols-3">
              {VISION_SAMPLES.map((s) => (
                <button
                  key={s.id}
                  disabled={visionBusy}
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
                    {imageName || '已加载图片'} · <button className="text-brand underline" onClick={() => { resetRun(); setImageDataUrl(null); setImageName(''); }}>移除</button>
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
                    aria-label="选择拓扑图片文件"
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

          {visionError && <p role="alert" className="text-xs text-danger-deep">{visionError}</p>}
          {imageDataUrl ? <div className="space-y-2 text-xs">
            <p>图片已在本机预览。识别自己的图片需要支持图片输入的模型和 API Key。内置样例不会读取图片。</p>
            <button className="w-full rounded bg-brand px-3 py-2 font-semibold text-white"
              onClick={() => {
                setShowAdvanced(true);
                advancedRef.current?.scrollIntoView({ block: 'start' });
              }}>
              {visionBusy ? '正在识图…' : '配置视觉模型 · 下一步确认发送图片'}
            </button>
          </div> : <button
            onClick={handleRunLanguageTpl}
            disabled={stage === 'generating' || stage === 'verifying'}
            className="flex w-full items-center justify-center gap-1.5 rounded bg-brand px-3 py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-60"
          >
            <Wand2 size={13} /> 生成并验真（自然语言模板）
          </button>}

          {/* ---------- 三步流水线展示 ---------- */}
          {stage === 'idle' && !imageDataUrl && (
            <p className="rounded-md border border-dashed border-line bg-white px-2.5 py-2 text-[11px] leading-snug text-ink-faint">
              尚未运行：点上方「生成并验真」或任一识图样例，开始「生成 → 验真 → 纠错」3 步流水线。
            </p>
          )}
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
                      ? `${halluResult?.success ? '初版已通过，无需修复' : '修复后复测通过'}：${fixedResult.summary}`
                      : '纠错后仍有残留问题，请人工复核。'}
                  </p>
                  {fixedTopo && activeExtracted && (
                    <div className="mt-2 flex gap-1.5">
                      <button
                        onClick={() => onLoadTopology(activeExtracted, activeSrc, activeDst)}
                        className="flex-1 rounded border border-line bg-white px-2 py-1 text-[11px] text-ink-muted hover:border-danger hover:text-danger"
                      >
                        加载初版到画布
                      </button>
                      <button
                        onClick={() => onLoadTopology(fixedTopo, activeSrc, activeDst)}
                        className="flex-1 rounded bg-ok px-2 py-1 text-[11px] font-semibold text-white hover:opacity-90"
                      >
                        {fixedResult.success ? '加载验真版到画布' : '加载待复核版到画布'}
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
              高级：接入视觉大模型（OpenAI 兼容 /v1/chat/completions）
            </button>
            {showAdvanced && (
              <div className="space-y-2 border-t border-line p-2.5">
                <p className="text-xs leading-5 text-ink-muted">
                  识图时，浏览器会将密钥和图片发送给指定接口，新输入的密钥仅在当前窗口打开期间使用。请核对接口地址，避免在公用电脑上填写。模拟答辩单独填写密钥，不会读取这里的密钥。
                </p>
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
                <button type="button" disabled={visionBusy} className="text-xs text-brand underline" onClick={() => {
                  setApiKey('');
                  try { localStorage.removeItem(API_KEY_STORAGE); } catch { /* 浏览器禁用了存储 */ }
                }}>清除本机识图密钥</button>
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
          </>
          )}
        </div>
      </div>
    </div>
  );
}
