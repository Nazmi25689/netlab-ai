import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, ChevronDown, GraduationCap, LoaderCircle, MessageCircleQuestion, RotateCcw, ShieldCheck, X } from 'lucide-react';
import { buildDefense, markQuiz, type Quiz, type Topic } from '../engine/defense';
import { endpointOf, evaluateAnswer, generateQuestions, type Evaluation, type ModelSettings, type Question } from '../engine/defenseAi';
import { recordMistake } from '../engine/learningProfile';
import type { ConfigReviewReport } from '../engine/configReviewer';
import type { Topology } from '../engine/types';

interface Props {
  topology: Topology;
  review: ConfigReviewReport;
  srcId: string;
  dstIp: string;
  onClose: () => void;
}

type Follow = { kind: 'local'; quiz: Quiz } | { kind: 'ai'; question: Question; main: Evaluation };
interface Round {
  topic: Topic;
  question: Question;
  answer: string;
  follow: Follow;
  reply: string;
  score: number;
  feedback: string;
}

const primary = 'inline-flex items-center justify-center gap-2 rounded-lg bg-brand px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50';
const secondary = 'inline-flex items-center justify-center gap-1.5 rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink-muted hover:border-brand hover:text-brand';
const field = 'mt-1.5 w-full rounded-lg border border-line p-2.5 font-mono text-sm text-ink focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand-soft';
const defaultSettings = { url: 'https://api.openai.com/v1/chat/completions', key: '', model: 'gpt-4o-mini' };

export default function DefenseModal({ topology, review, srcId, dstIp, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const task = useRef<AbortController | null>(null);
  const [pool] = useState(() => {
    try { return buildDefense(topology, srcId, dstIp, review); } catch { return []; }
  });
  const [offset, setOffset] = useState(0);
  const topics = [...pool.slice(offset), ...pool.slice(0, offset)].slice(0, 3);
  const [setup, setSetup] = useState(false);
  const [settings, setSettings] = useState<ModelSettings>(defaultSettings);
  const [generated, setGenerated] = useState<Question[]>();
  const [history, setHistory] = useState<Round[]>([]);
  const [answer, setAnswer] = useState('');
  const [follow, setFollow] = useState<Follow>();
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmClose, setConfirmClose] = useState(false);
  const [selected, setSelected] = useState(-1);
  const index = history.length;
  const topic = topics[index];
  const question = generated?.[index] ?? topic;
  const srcName = topology.devices.find(d => d.id === srcId)?.name;
  const pair = srcName + ' → ' + dstIp.trim();
  const started = index > 0 || !!answer || !!follow;
  let host = '';
  try { host = endpointOf(settings.url).host; } catch { /* 输入未完成 */ }

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => { task.current?.abort(); task.current = null; node.close(); };
  }, []);
  useEffect(() => { dialog.current?.scrollTo(0, 0); }, [index, follow, setup, confirmClose]);

  function close() {
    if (started && topic && !confirmClose) setConfirmClose(true);
    else onClose();
  }

  function reset(rotate = false) {
    task.current?.abort();
    task.current = null;
    setBusy(false);
    setSettings(defaultSettings);
    setGenerated(undefined);
    setSetup(false);
    setError('');
    setHistory([]);
    setAnswer('');
    setReply('');
    setFollow(undefined);
    setSelected(-1);
    if (rotate) setOffset((offset + 1) % pool.length);
  }

  async function withModel<T>(work: (signal: AbortSignal) => Promise<T>, accept: (result: T) => void) {
    if (task.current) return;
    const controller = new AbortController();
    task.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 45000);
    setBusy(true);
    setError('');
    try {
      const result = await work(controller.signal);
      if (!controller.signal.aborted) accept(result);
    } catch {
      if (task.current === controller) setError(controller.signal.aborted
        ? '模型响应超时，请重试或切回本地练习。'
        : '未能获取有效的模型结果。请检查接口、模型名、密钥及跨域设置，再重试。');
    } finally {
      window.clearTimeout(timeout);
      if (task.current === controller) {
        task.current = null;
        setBusy(false);
      }
    }
  }

  function finish(score: number, feedback: string, response: string) {
    if (!follow) return;
    setHistory([...history, { topic, question, answer, follow, reply: response, score, feedback }]);
    setAnswer('');
    setFollow(undefined);
    setSelected(-1);
    setReply('');
    if (index + 1 === topics.length) setSettings(defaultSettings);
  }

  function submit() {
    if (busy) return;
    if (!follow) {
      if (!answer.trim()) return;
      if (!generated) {
        try {
          setFollow({ kind: 'local', quiz: topic.probe(answer) });
        } catch {
          setError('仿真追问失败，请返回画布检查接口地址、掩码和路由配置。');
        }
      }
      else void withModel(signal => evaluateAnswer(settings, signal, [pair, ...topic.facts], question, answer),
        result => setFollow({ kind: 'ai', main: result.evaluation, question: result.follow! }));
    } else if (follow.kind === 'local') {
      if (selected < 0) return;
      finish(markQuiz(follow.quiz, selected) ? 100 : 0, follow.quiz.explanation, follow.quiz.choices[selected]);
    } else if (reply.trim()) {
      void withModel(signal => evaluateAnswer(settings, signal, [pair, ...topic.facts], follow.question, reply,
        { question: question.prompt, answer }), result => finish(result.evaluation.score, result.evaluation.comment, reply));
    }
  }

  const disabled = busy || (follow?.kind === 'local' ? selected < 0 : !(follow ? reply : answer).trim());
  const last = index === topics.length - 1 && follow;
  const title = follow ? (follow.kind === 'local' ? follow.quiz.prompt : follow.question.prompt) : question?.prompt;

  return (
    <dialog ref={dialog} aria-labelledby="defense-title" onCancel={e => { e.preventDefault(); close(); }}
      className="m-auto max-h-[94dvh] w-[min(960px,96vw)] max-w-none overflow-y-auto rounded-lg bg-white text-ink shadow-xl backdrop:bg-ink/30 [overflow-wrap:anywhere]">
      <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3 sm:px-6">
        <h2 id="defense-title" className="flex shrink-0 items-center gap-2 font-semibold"><GraduationCap className="text-brand" size={22}/>模拟答辩</h2>
        {topic && !started && !confirmClose && !generated && (
          <div className="ml-auto flex rounded-lg bg-canvas p-1 text-xs font-semibold">
            {['本地练习', 'AI 出题'].map((label, i) => (
              <button key={label} aria-pressed={setup === !!i} onClick={() => { if (!i) reset(); else setSetup(true); }}
                className={`rounded-md px-2 py-1.5 sm:px-4 ${setup === !!i ? 'bg-white text-brand shadow-sm' : 'text-ink-muted'}`}>{label}</button>
            ))}
          </div>
        )}
        {generated && <span className="ml-auto text-xs font-semibold text-brand">AI 出题与点评</span>}
        <button aria-label="关闭模拟答辩" onClick={close} className="rounded p-1 text-ink-muted hover:bg-canvas"><X size={20}/></button>
      </header>
      {confirmClose ? (
        <div className="space-y-5 p-7">
          <p>退出后将清除本轮回答和答辩密钥，确定退出吗？</p>
          <button className={primary} onClick={() => setConfirmClose(false)}>继续答辩</button>
          <button className="ml-4 text-sm text-danger-deep" onClick={onClose}>退出答辩</button>
        </div>
      ) : !pool.length ? (
        <div className="space-y-4 p-7 text-sm">
          <p>需要两台不同的设备才能出题。请在「自由选点 Ping」中选择已配置 IP 的源设备，并填写画布上另一台设备的有效 IPv4 地址。若仍无法出题，请检查接口和掩码。</p>
          <button className={primary} onClick={onClose}>返回画布</button>
        </div>
      ) : !topic ? (
        <Report history={history} ai={!!generated} onRestart={() => reset(true)} onClose={onClose}/>
      ) : (
        <div className="grid md:grid-cols-[282px_minmax(0,1fr)]">
          <aside className="border-b border-line bg-canvas md:border-b-0 md:border-r">
            <div className="border-b border-line px-5 py-4 md:py-6" style={{backgroundImage: 'radial-gradient(#e2e8f0 1px, transparent 1px)', backgroundSize: '14px 14px'}}>
              <p className="mb-2 text-xs font-medium text-ink-muted">当前拓扑 · {topology.devices.length} 台设备 · {topology.links.length} 条链路</p>
              <div className="flex flex-wrap items-center gap-2 font-mono text-sm font-semibold">{srcName}<ArrowRight size={15} className="text-brand"/>{dstIp.trim()}</div>
            </div>
            <ol className="hidden space-y-1 p-4 md:block">
              {topics.map((t, k) => (
                <li key={t.title} aria-current={index === k ? 'step' : undefined}
                  className={`flex items-center gap-3 rounded-lg p-2.5 text-sm ${index === k ? 'bg-brand-soft font-semibold text-brand' : 'text-ink-muted'}`}>
                  <span className={`grid h-6 w-6 place-items-center rounded-full text-xs ${index === k ? 'bg-brand text-white' : 'border border-line bg-white'}`}>
                    {k < index ? <Check size={15} className="text-ok-deep"/> : k + 1}
                  </span>{t.title}
                </li>
              ))}
            </ol>
            {!setup && <div className="px-5 py-3 md:pb-6">
              <h3 className="mb-2 text-xs font-semibold text-ink-muted">相关配置</h3>
              {topic.facts.map((fact,k) => <p key={k} className="mb-1 font-mono text-xs leading-5">{fact}</p>)}
            </div>}
          </aside>
          <section className="flex min-w-0 flex-col gap-4 p-5 sm:gap-5 sm:p-8">
            {setup ? (
              <>
                <h3 className="text-lg font-semibold">使用自己的模型出题</h3>
                <p className="text-sm leading-6 text-ink-muted">需要支持 Chat Completions 和浏览器跨域请求的接口。每轮通常调用 7 次，费用由你的模型账号承担。</p>
                <label className="text-xs font-semibold">HTTPS 接口地址
                  <input className={field} type="url" disabled={busy} value={settings.url}
                    onChange={e => setSettings({...settings, url: e.target.value, key: ''})}/>
                  {!host && <span className="mt-1 block font-normal text-danger-deep">请输入完整 HTTPS 地址，不要附加密钥或查询参数。</span>}
                </label>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-xs font-semibold">模型名<input className={field} value={settings.model} disabled={busy}
                    onChange={e => setSettings({...settings, model: e.target.value})}/></label>
                  <label className="text-xs font-semibold">API Key<input className={field} value={settings.key} type="password" autoComplete="off" disabled={busy}
                    onChange={e => setSettings({...settings, key: e.target.value})}/></label>
                </div>
                <div className="flex gap-2 rounded-lg bg-brand-soft p-3 text-xs leading-5">
                  <ShieldCheck size={18} className="shrink-0 text-brand"/>
                  <p>答辩密钥仅在本轮使用，应用不写入本地存储或分享链接。确认后，浏览器将密钥、相关设备配置和回答直接发送至 <strong>{host || '待确认的接口'}</strong>。请核对域名，使用可信服务和限额密钥，勿提交敏感信息。</p>
                </div>
                <button className={primary} disabled={busy || !host || !settings.key.trim() || !settings.model.trim()}
                  onClick={() => void withModel(signal => generateQuestions(settings, signal, topics, pair), questions => {
                    setGenerated(questions);
                    setSetup(false);
                  })}>{busy ? '正在出题…' : '确认并让 AI 出题'}</button>
              </>
            ) : (
              <>
                <div className="flex items-center gap-2 text-sm font-semibold text-brand">
                  <MessageCircleQuestion size={18}/>第 {index + 1} / {topics.length} 题 · {follow ? '老师追问' : topic.title}
                  <span className="ml-auto text-xs font-normal text-ink-muted">{generated ? 'AI 点评' : '本地练习 · 无需密钥'}</span>
                </div>
                {follow && <details className="rounded-lg bg-canvas px-3 py-2 text-sm leading-6 text-ink-muted">
                  <summary className="cursor-pointer">查看主问题与我的回答</summary>
                  <p className="mt-2">{question.prompt}</p><p className="whitespace-pre-wrap">{answer}</p>
                </details>}
                <h3 aria-live="polite" className="text-lg font-semibold leading-relaxed sm:text-xl sm:leading-relaxed">{title}</h3>
                {follow?.kind === 'local' ? (
                  <fieldset className="space-y-2">
                    <legend className="sr-only">选择追问答案</legend>
                    {follow.quiz.choices.map((text, k) => <label key={k}
                      className={`flex cursor-pointer items-center gap-3 rounded-lg border p-3 text-sm ${selected === k ? 'border-brand bg-brand-soft' : 'border-line hover:border-brand'}`}>
                      <input type="radio" name="probe" checked={selected === k} onChange={() => setSelected(k)}/>{text}
                    </label>)}
                  </fieldset>
                ) : (
                  <textarea key={index + '-' + !!follow} aria-label={follow ? '追问回答' : '我的回答'} maxLength={1200} disabled={busy}
                    placeholder="用自己的话回答，试着结合具体设备和配置说明理由。"
                    className="min-h-36 w-full resize-y rounded-lg border border-line p-4 text-sm leading-6 outline-none placeholder:text-ink-faint focus:border-brand focus:ring-2 focus:ring-brand-soft"
                    value={follow ? reply : answer} onChange={e => follow ? setReply(e.target.value) : setAnswer(e.target.value)}/>
                )}
                <p className="text-xs leading-5 text-ink-muted">{generated ? 'AI 将结合你的回答追问和评分，结果仅供练习参考。' :
                  '每题追问一次。自由回答对照要点自评，只有追问选择题计入正确率。'}</p>
                <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
                  {follow ? <span className="text-xs text-ink-muted">本题第 2 问</span> :
                    <button className="text-sm text-ink-muted hover:text-brand" disabled={busy} onClick={() => setAnswer('暂时不会')}>暂时不会</button>}
                  <button className={primary} onClick={submit} disabled={disabled}>
                    {busy ? <><LoaderCircle size={16} className="animate-spin motion-reduce:animate-none"/>正在点评…</> :
                      <>{last ? '查看答辩报告' : follow ? '提交并进入下一题' : '提交回答，查看追问'}<ArrowRight size={16}/></>}
                  </button>
                </div>
              </>
            )}
            {error && <p role="alert" className="text-sm text-danger-deep">{error}</p>}
            {generated && <button className="self-start text-xs text-ink-muted underline" onClick={() => reset()}>清除本轮记录，改用本地练习</button>}
          </section>
        </div>
      )}
    </dialog>
  );
}

function Report({ history, ai, onRestart, onClose }: { history: Round[]; ai: boolean; onRestart: () => void; onClose: () => void }) {
  const [saved, setSaved] = useState(false);
  const [checked, setChecked] = useState<string[]>([]);
  const total = history.reduce((sum, r) => sum + r.score + (r.follow.kind === 'ai' ? r.follow.main.score : 0), 0);
  const wrong = history.filter(r => r.follow.kind === 'local' && !r.score);
  const review = history.filter((r,i) => r.follow.kind === 'ai' ? Math.min(r.score, r.follow.main.score) < 80 :
    !r.score || r.question.points.some((_, k) => !checked.includes(i + '-' + k)));
  return <div className="space-y-5 p-5 sm:p-8">
    <div className="flex flex-wrap items-end justify-between gap-2">
      <h3 className="text-xl font-semibold">答辩报告</h3>
      <strong className="text-lg text-brand">{ai ? 'AI 参考均分 ' + Math.round(total / (history.length * 2)) + ' / 100' :
        '追问答对 ' + total / 100 + ' / ' + history.length + ' 题'}</strong>
    </div>
    <p className="text-sm text-ink-muted">{ai ? '主问题和追问等权计分。任一回答低于 80 分的主题列入复习建议。' :
      '逐题勾选自己讲清楚的要点。漏讲或追问答错的主题会列入复习建议，自评不影响追问成绩。'}</p>
    <div className="rounded-lg bg-brand-soft p-4 text-sm leading-6">
      <strong>复习建议</strong>
      <p>{review.length ? '优先回顾' + review.map(r => '「' + r.topic.title + '」').join('、') + '，结合配置再解释一次。' :
        '尝试更换发包目标，解释路径和策略为什么会变化。'}</p>
    </div>
    {history.map((r, i) => (
      <details key={i} open={i === 0} className="group border-b border-line pb-4 text-sm leading-6">
        <summary className="flex cursor-pointer items-center gap-2 font-semibold">
          {i+1}. {r.topic.title}
          <span className="ml-auto text-xs">{r.follow.kind === 'ai' ? `主问 ${r.follow.main.score} · 追问 ${r.score}` :
            r.score ? '追问正确' : '追问答错'}</span>
          <ChevronDown size={16} className="group-open:rotate-180"/>
        </summary>
        <div className="mt-4 space-y-2">
          <p className="font-semibold">{r.question.prompt}</p>
          <p className="whitespace-pre-wrap rounded-lg bg-canvas p-3 text-ink-muted">我的回答　{r.answer}</p>
          {r.follow.kind === 'ai' && <p>{r.follow.main.comment}</p>}
          <p className="font-semibold text-ok-deep">参考要点</p>
          {r.question.points.map((p, k) => {
            const id = i + '-' + k;
            return <label key={id} className="flex items-start gap-2">{!ai &&
              <input type="checkbox" className="mt-1.5" checked={checked.includes(id)}
                onChange={e => setChecked(e.target.checked ? [...checked, id] : checked.filter(x => x !== id))}/>}{p}</label>;
          })}
          <p className="pt-2 font-semibold">追问　{r.follow.kind === 'ai' ? r.follow.question.prompt : r.follow.quiz.prompt}</p>
          <p className="whitespace-pre-wrap text-ink-muted">我的回答　{r.reply}</p>
          <p className="text-ok-deep">参考回答　{r.follow.kind === 'ai' ? r.follow.question.points.join(' ') : r.follow.quiz.choices[r.follow.quiz.correct]}</p>
          <p>{r.feedback}</p>
        </div>
      </details>
    ))}
    <div className="flex flex-wrap items-center justify-end gap-2">
      {!!wrong.length && <button className={secondary + ' mr-auto'} disabled={saved} onClick={() => {
        wrong.forEach(r => {
          if (r.follow.kind === 'local') recordMistake({source: 'defense', dimension: r.topic.dimension,
            title: r.topic.title + ' · ' + r.follow.quiz.prompt, detail: r.feedback});
        });
        setSaved(true);
      }}>{saved ? '已加入错题本' : '将答错的追问加入错题本'}</button>}
      <button className={secondary} onClick={onClose}>返回画布</button>
      <button className={primary} onClick={onRestart}><RotateCcw size={15}/>再练一轮</button>
    </div>
  </div>;
}
