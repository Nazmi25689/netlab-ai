import { useMemo, useRef, useState } from 'react';
import { Bot, CheckCircle2, ChevronDown, CircleAlert, Loader2, Sparkles, TriangleAlert, WandSparkles } from 'lucide-react';
import { Badge } from './ClassroomShared';
import {
  AI_PRESET_EXAMPLES,
  aiDraftPrecheck,
  fetchAiDraft,
  loadAiDraftModelSettings,
  parseAiDraft,
  type AiDraft,
} from '../engine/aiAssist';
import { describeFault, faultHints, LAB_DIFFICULTY_LABEL, type Experiment } from '../engine/classroom';
import { LAB_TEMPLATES } from '../engine/labTemplates';

type Props = {
  /** 应用草案到编辑器（只应用，不发布；异常时编辑器草稿保持不变） */
  onApply: (experiment: Experiment, templateId: string) => void;
};

type Preview = {
  draft: AiDraft;
  experiment: Experiment;
  report: ReturnType<typeof import('../engine/classroom').precheck>;
  warnings: string[];
};

export default function AiDraftPanel({ onApply }: Props) {
  const [open, setOpen] = useState(false);
  const [goal, setGoal] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const runRef = useRef(0);

  const settings = useMemo(loadAiDraftModelSettings, []);
  const hasKey = settings.apiKey.trim().length > 0;

  function showDraft(draft: AiDraft, warnings: string[], sourceNote: string) {
    const { experiment, report } = aiDraftPrecheck(draft);
    setPreview({ draft, experiment, report, warnings });
    setError('');
    setNotice(sourceNote);
  }

  /** 预置示例：免 Key、离线可用，走与真实模型相同的解析校验链路 */
  function useExample(id: string) {
    const example = AI_PRESET_EXAMPLES.find((item) => item.id === id);
    if (!example) return;
    const parsed = parseAiDraft(example.content, 'preset');
    if (!parsed.ok) {
      setError(`预置示例自身校验失败：${parsed.error}`);
      setPreview(null);
      return;
    }
    showDraft(parsed.draft, parsed.warnings, '预置示例 · 未调用任何模型，仅供快速体验');
  }

  /** 真实模型生成：只在教师主动点击时调用；失败/解析失败一律不覆盖草稿 */
  async function generate() {
    if (busy) return;
    const id = runRef.current + 1;
    runRef.current = id;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (!goal.trim()) {
        setError('请先填写中文教学目标，例如：大二 OSPF 路由修复、断链绕行、20 分钟');
        return;
      }
      if (!hasKey) {
        setError('未配置模型 API Key。可到「AI 实验室」配置后重试，或直接使用下方免 Key 预置示例。');
        return;
      }
      const content = await fetchAiDraft(goal, settings);
      if (id !== runRef.current) return;
      const parsed = parseAiDraft(content, 'model');
      if (!parsed.ok) {
        setError(`模型返回未通过校验：${parsed.error}。原草稿保持不变，可修改目标重试或改用预置示例。`);
        setPreview(null);
        return;
      }
      showDraft(parsed.draft, parsed.warnings, '由模型生成 · 仅发送了教学目标文本，需教师人工核对后使用');
    } catch (generateError) {
      if (id === runRef.current) {
        setError(
          `生成失败：${generateError instanceof Error ? generateError.message : String(generateError)}。原草稿保持不变，可改用预置示例。`,
        );
        setPreview(null);
      }
    } finally {
      if (id === runRef.current) setBusy(false);
    }
  }

  function apply() {
    if (!preview || !preview.report.ok) return;
    onApply(preview.experiment, preview.draft.templateId);
    setNotice('已应用到编辑器。请核对后再手动发布，发布前仍需通过引擎预检。');
    setPreview(null);
  }

  const templateName = (id: string) => LAB_TEMPLATES.find((item) => item.id === id)?.name ?? id;

  return (
    <section className="rounded-lg border border-line bg-surface p-3">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 text-left"
        aria-expanded={open}
      >
        <WandSparkles size={15} className="text-brand" />
        <h2 className="text-sm font-semibold text-ink">AI 辅助出题（可选）</h2>
        <span className="text-[11px] text-ink-faint">输入中文教学目标，生成严格约束到 8 套模板的实验方案</span>
        <ChevronDown size={14} className={`ml-auto text-ink-faint transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="mt-3 space-y-3">
          <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_320px]">
            <div>
              <label className="block text-xs text-ink-muted">
                中文教学目标
                <textarea
                  value={goal}
                  rows={2}
                  maxLength={300}
                  placeholder="例：大二 OSPF 路由修复、断链绕行、20 分钟"
                  onChange={(event) => setGoal(event.target.value)}
                  className="mt-1 w-full rounded border border-line bg-white p-2 text-xs text-ink"
                />
              </label>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy || !goal.trim()}
                  onClick={generate}
                  className="flex items-center gap-1 rounded bg-brand px-3 py-1.5 text-xs font-medium text-white hover:bg-brand-hover disabled:opacity-50"
                >
                  {busy ? <Loader2 size={13} className="animate-spin" /> : <Bot size={13} />}
                  {busy ? '生成中…' : hasKey ? '生成实验方案' : '生成（需先在 AI 实验室配置 API Key）'}
                </button>
                <span className="text-[11px] text-ink-faint">
                  {hasKey
                    ? `将调用已配置模型（${settings.modelName}），只发送教学目标文本，不携带任何学生信息。`
                    : '未配置模型 Key：可到 AI 实验室配置后调用真实模型，或直接使用右侧免 Key 预置示例。'}
                </span>
              </div>
            </div>
            <div className="rounded border border-line bg-canvas p-2">
              <p className="text-[11px] font-medium text-ink">免 Key 预置示例（离线可体验，未调用模型）</p>
              <div className="mt-1.5 space-y-1.5">
                {AI_PRESET_EXAMPLES.map((example) => (
                  <button
                    key={example.id}
                    type="button"
                    disabled={busy}
                    onClick={() => useExample(example.id)}
                    className="block w-full rounded border border-line bg-white px-2 py-1 text-left text-[11px] text-ink-muted hover:border-brand hover:text-brand disabled:opacity-50"
                  >
                    <Sparkles size={11} className="mr-1 inline text-brand" />
                    {example.goal}
                  </button>
                ))}
              </div>
              <p className="mt-1.5 text-[10px] text-ink-faint">
                预置示例与真实模型走同一套解析与引擎预检，只是标注来源，绝不冒充真实 AI。
              </p>
            </div>
          </div>

          {error && (
            <p className="flex items-start gap-1 rounded border border-danger/40 bg-danger-soft px-3 py-1.5 text-xs text-danger-deep">
              <CircleAlert size={13} className="mt-0.5 shrink-0" />
              {error}
            </p>
          )}
          {notice && !preview && (
            <p className="rounded border border-ok/40 bg-ok-soft px-3 py-1.5 text-xs text-ok-deep">{notice}</p>
          )}

          {preview && (
            <div className="rounded-lg border border-brand/30 bg-brand-soft/40 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-ink">{preview.experiment.title}</h3>
                <Badge tone={preview.draft.source === 'preset' ? 'muted' : 'brand'}>
                  {preview.draft.source === 'preset' ? '预置示例 · 未调用模型' : '模型生成 · 需人工核对'}
                </Badge>
                <Badge tone="brand">{templateName(preview.draft.templateId)}</Badge>
                <Badge tone="muted">难度 · {LAB_DIFFICULTY_LABEL[preview.draft.difficulty]}</Badge>
              </div>
              <p className="mt-1 text-[11px] text-ink-faint">
                {notice} · {preview.draft.minutes} 分钟 · 可提交 {preview.draft.maxSubmits} 次 ·
                提示{preview.draft.hints ? '已开启' : '关闭'} · 参考答案{preview.draft.answer ? '已开启' : '关闭'}
              </p>
              <div className="mt-2 grid gap-3 lg:grid-cols-2">
                <div className="space-y-2 text-xs text-ink-muted">
                  <div>
                    <p className="text-ink-faint">目标要求</p>
                    <p className="mt-0.5">{preview.experiment.brief}</p>
                  </div>
                  <div>
                    <p className="text-ink-faint">初始故障与分级提示</p>
                    <ul className="mt-0.5 space-y-0.5">
                      {preview.experiment.faults.map((fault, index) => (
                        <li key={index}>
                          · {describeFault(fault, preview.experiment.base)}
                          {preview.draft.hints && (
                            <span className="text-ink-faint">（提示：{faultHints(preview.experiment)[index]}）</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <p className="text-ink-faint">评分项（合计 {preview.experiment.checks.reduce((sum, c) => sum + c.points, 0)} 分）</p>
                    <ul className="mt-0.5 space-y-0.5">
                      {preview.experiment.checks.map((check) => (
                        <li key={check.label} className="flex justify-between gap-2">
                          <span>{check.label}</span>
                          <span className="font-mono tabular-nums">{check.points} 分</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
                <div className="space-y-2 text-xs text-ink-muted">
                  <div>
                    <p className="text-ink-faint">参考方案（模型/示例说明，供教师核对）</p>
                    <p className="mt-0.5">{preview.draft.referenceNote || '（未提供）'}</p>
                  </div>
                  {preview.draft.focus && (
                    <div>
                      <p className="text-ink-faint">教学重点</p>
                      <p className="mt-0.5">{preview.draft.focus}</p>
                    </div>
                  )}
                  <div className="rounded border border-line bg-white p-2">
                    <p className="text-ink-faint">引擎预检（初始故障与参考解实测）</p>
                    <p className="mt-1 font-mono text-xs tabular-nums">
                      参考解 <span className={preview.report.reference.score === 100 ? 'text-ok-deep' : 'text-danger-deep'}>{preview.report.reference.score}</span>
                      {' / '}
                      初始故障 <span className={preview.report.initial.score === 100 ? 'text-danger-deep' : 'text-ink'}>{preview.report.initial.score}</span>
                      {' 分 · '}
                      {preview.report.ok ? <span className="text-ok-deep">预检通过</span> : <span className="text-danger-deep">预检未通过</span>}
                    </p>
                    {preview.report.problems.length > 0 && (
                      <ul className="mt-1 space-y-0.5 text-[11px] text-danger-deep">
                        {preview.report.problems.map((problem) => (
                          <li key={problem} className="flex items-start gap-1">
                            <TriangleAlert size={11} className="mt-0.5 shrink-0" />
                            {problem}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </div>
              {preview.warnings.length > 0 && (
                <p className="mt-2 text-[11px] text-ink-faint">
                  校验说明：{preview.warnings.join('；')}。非法内容已回退或剔除，未影响模板约束。
                </p>
              )}
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={!preview.report.ok}
                  onClick={apply}
                  className="flex items-center gap-1 rounded bg-brand px-3 py-1.5 text-xs font-medium text-white hover:bg-brand-hover disabled:opacity-50"
                >
                  <CheckCircle2 size={13} />
                  应用到编辑器（不发布）
                </button>
                <span className="text-[11px] text-ink-faint">
                  应用后教师仍可修改全部字段；发布前必须再次通过引擎预检，由教师手动发布。
                </span>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
