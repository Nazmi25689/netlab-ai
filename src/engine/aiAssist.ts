/**
 * V5.2 教学版 —— AI 辅助出题（严格约束版）。
 *
 * 设计约束：
 * - 只在教师主动点击「生成」时调用外部模型（OpenAI 兼容接口，复用 AI 实验室已保存的
 *   Key / 接口地址 / 模型名设置），提示词与请求体不携带任何学生信息。
 * - 模型输出被解析为「结构化草案」，严格约束到现有 8 套实验模板：
 *   模板 id 必须存在；初始故障必须是模板拓扑上可枚举的故障（listFaultOptions）；
 *   评分项只允许按索引调整名称与分值，kind 与引用的设备 / IP / 链路一律不变，
 *   调整后分值合计必须为 100。模型不能凭空造拓扑或造评分规则。
 * - 解析失败、校验失败、网络失败一律不覆盖草稿，回退到「预置示例」路径；
 *   预置示例清晰标注「未调用模型」，绝不冒充真实 AI。
 * - 应用草案后仍需通过原有 precheck 引擎预检，教师修改后手动发布，服务端二次校验。
 */
import {
  buildTemplate,
  LAB_TEMPLATES,
} from './labTemplates';
import {
  describeFault,
  faultKey,
  listFaultOptions,
  precheck,
  type Experiment,
  type FaultSpec,
  type LabDifficulty,
} from './classroom';
import type { Topology } from './types';

// ------------------------------------------------------------------
// 结构化草案
// ------------------------------------------------------------------

export type AiCheckAdjust = { index: number; label: string; points: number };

export type AiDraft = {
  /** 必须命中现有模板 id */
  templateId: string;
  title: string;
  brief: string;
  difficulty: LabDifficulty;
  minutes: number;
  maxSubmits: number;
  hints: boolean;
  answer: boolean;
  /** 从模板拓扑的可枚举故障中挑选（非法项在解析时被剔除） */
  faults: FaultSpec[];
  /** 只按索引调整名称与分值；总分必须为 100 */
  checks: AiCheckAdjust[];
  /** 模型给出的参考方案说明（仅供教师预览，不参与评分） */
  referenceNote: string;
  /** 模型给出的教学重点（仅供教师预览） */
  focus: string;
  /** 生成来源：preset = 内置示例，model = 真实模型 */
  source: 'preset' | 'model';
};

export type AiParseResult =
  | { ok: true; draft: AiDraft; warnings: string[] }
  | { ok: false; error: string; warnings: string[] };

const clampInt = (value: unknown, min: number, max: number): number | null => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.min(max, Math.max(min, Math.round(value)));
};

const isDifficulty = (value: unknown): value is LabDifficulty =>
  value === 'easy' || value === 'medium' || value === 'hard';

/** 从模型文本中提取 JSON 对象（容忍 ```json 代码围栏与前后说明文字） */
export function extractJson(content: string): unknown {
  const fenced = content.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : content;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('模型返回中没有 JSON 对象');
  return JSON.parse(body.slice(start, end + 1));
}

/**
 * 解析并校验模型输出为可安全应用的草案。
 * - 硬性错误（解析失败 / 模板不存在 / 评分项总分不是 100 / 评分项索引非法 / 没有任何合法故障）直接失败。
 * - 软性偏差（标题为空、时长超界、部分故障不在可选项内）回退到模板默认值并记录 warning。
 */
export function parseAiDraft(content: string, source: 'preset' | 'model' = 'model'): AiParseResult {
  const warnings: string[] = [];
  let raw: unknown;
  try {
    raw = extractJson(content);
  } catch (error) {
    return { ok: false, error: `模型返回无法解析：${error instanceof Error ? error.message : String(error)}`, warnings };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, error: '模型返回的结构不是对象', warnings };
  }
  const data = raw as Record<string, unknown>;

  const templateId = typeof data.templateId === 'string' ? data.templateId.trim() : '';
  const template = LAB_TEMPLATES.find((item) => item.id === templateId);
  if (!template) {
    return { ok: false, error: `模型引用了不存在的实验模板「${templateId || '（空）'}」`, warnings };
  }
  const base = buildTemplate(template.id);

  // ---- 标题 / 说明：非法时回退模板默认 ----
  let title = typeof data.title === 'string' ? data.title.trim().slice(0, 60) : '';
  if (!title) {
    title = base.title;
    warnings.push('标题为空，已使用模板默认标题');
  }
  let brief = typeof data.brief === 'string' ? data.brief.trim().slice(0, 600) : '';
  if (!brief) {
    brief = base.brief;
    warnings.push('任务说明为空，已使用模板默认说明');
  }

  // ---- 时长 / 次数 / 难度：非法时夹取或回退 ----
  const minutes = clampInt(data.minutes, 5, 240);
  if (minutes === null) warnings.push('时长非法，已使用模板默认值');
  const maxSubmits = clampInt(data.maxSubmits, 1, 20);
  if (maxSubmits === null) warnings.push('提交次数非法，已使用模板默认值');
  const difficulty: LabDifficulty = isDifficulty(data.difficulty)
    ? data.difficulty
    : typeof data.difficulty === 'string'
      ? (warnings.push('难度非法，已回退为「进阶」'), 'medium')
      : 'medium';

  // ---- 初始故障：只接受模板拓扑上可枚举的故障 ----
  const allowed = new Set(listFaultOptions(base.base).map(faultKey));
  const faults: FaultSpec[] = [];
  if (Array.isArray(data.faults)) {
    for (const item of data.faults) {
      if (typeof item !== 'object' || item === null) {
        warnings.push('忽略了一条无法识别的故障');
        continue;
      }
      const fault = item as FaultSpec;
      if (allowed.has(faultKey(fault))) faults.push(fault);
      else warnings.push(`忽略不在模板内的故障：${describeFault(fault, base.base)}`);
    }
  }
  if (faults.length === 0) {
    return { ok: false, error: '模型没有给出任何模板内可用的初始故障', warnings };
  }

  // ---- 评分项：只允许按索引调整名称与分值，总分必须 100 ----
  const checks: AiCheckAdjust[] = [];
  if (Array.isArray(data.checks)) {
    for (const item of data.checks) {
      if (typeof item !== 'object' || item === null) continue;
      const record = item as Record<string, unknown>;
      const index = typeof record.index === 'number' && Number.isInteger(record.index) ? record.index : null;
      if (index === null || index < 0 || index >= base.checks.length) {
        warnings.push(`忽略超出模板范围的评分项索引 ${String(record.index)}`);
        continue;
      }
      const label = typeof record.label === 'string' ? record.label.trim().slice(0, 40) : '';
      const points = typeof record.points === 'number' && Number.isInteger(record.points) ? record.points : null;
      if (!label || points === null || points < 1 || points > 100) {
        warnings.push(`评分项 #${index + 1} 的名称或分值非法，保持模板原样`);
        continue;
      }
      checks.push({ index, label, points });
    }
  }
  if (checks.length === 0) {
    return { ok: false, error: '模型没有给出任何合法的评分项调整', warnings };
  }
  const total = checks.reduce((sum, check) => sum + check.points, 0);
  if (total !== 100) {
    return { ok: false, error: `模型给出的评分项分值合计为 ${total}，必须恰好为 100`, warnings };
  }
  const labels = new Set(checks.map((check) => check.label));
  if (labels.size !== checks.length) {
    return { ok: false, error: '模型给出的评分项名称重复', warnings };
  }

  const referenceNote =
    typeof data.referenceNote === 'string' ? data.referenceNote.trim().slice(0, 500) : '';
  const focus = typeof data.focus === 'string' ? data.focus.trim().slice(0, 300) : '';

  return {
    ok: true,
    warnings,
    draft: {
      templateId: template.id,
      title,
      brief,
      difficulty,
      minutes: minutes ?? base.minutes,
      maxSubmits: maxSubmits ?? base.maxSubmits,
      hints: typeof data.hints === 'boolean' ? data.hints : base.hints,
      answer: typeof data.answer === 'boolean' ? data.answer : base.answer,
      faults,
      checks,
      referenceNote,
      focus,
      source,
    },
  };
}

/** 把校验后的草案应用到模板实验上：kind、拓扑与评分项引用一律不变 */
export function applyAiDraft(draft: AiDraft): Experiment {
  const base = buildTemplate(draft.templateId);
  const adjust = new Map(draft.checks.map((check) => [check.index, check]));
  return {
    ...base,
    title: draft.title,
    brief: draft.brief,
    difficulty: draft.difficulty,
    minutes: draft.minutes,
    maxSubmits: draft.maxSubmits,
    hints: draft.hints,
    answer: draft.answer,
    faults: draft.faults.map((fault) => ({ ...fault })),
    checks: base.checks.map((check, index) => {
      const change = adjust.get(index);
      return change ? { ...check, label: change.label, points: change.points } : check;
    }),
  };
}

/** 应用草案并跑一遍原引擎预检（初始故障与参考解验收），供预览与覆盖前把关 */
export function aiDraftPrecheck(draft: AiDraft): {
  experiment: Experiment;
  report: ReturnType<typeof precheck>;
  base: Topology;
} {
  const experiment = applyAiDraft(draft);
  return { experiment, report: precheck(experiment), base: experiment.base };
}

// ------------------------------------------------------------------
// 预置示例（免 Key、离线可体验，明确标注「未调用模型」）
// ------------------------------------------------------------------

export type AiPresetExample = {
  id: string;
  goal: string;
  /** 展示用 JSON 文本：与真实模型返回同构，走同一条解析校验链路 */
  content: string;
};

const preset = (id: string, goal: string, data: unknown): AiPresetExample => ({
  id,
  goal,
  content: JSON.stringify(data, null, 2),
});

export const AI_PRESET_EXAMPLES: AiPresetExample[] = [
  preset('ospf-20min', '大二 OSPF 路由修复，断链绕行，20 分钟', {
    templateId: 'ospf',
    title: 'OSPF 路由修复与断链绕行（20 分钟）',
    brief:
      '三台路由器组建 OSPF 域，PC1 与 PC2 需要双向互通。请修复 OSPF 配置，并确保 R1 与 R3 之间的主链路断开后流量仍能经 R2 绕行。只补静态路由拿不到协议分与绕行分。',
    difficulty: 'hard',
    minutes: 20,
    maxSubmits: 3,
    hints: true,
    answer: false,
    faults: [{ kind: 'ospf-disabled', deviceId: 'r2' }],
    checks: [
      { index: 0, label: '正常通信', points: 30 },
      { index: 1, label: 'OSPF 协议配置', points: 30 },
      { index: 2, label: '断链后备用路径绕行', points: 40 },
    ],
    referenceNote:
      '参考方案：在 R2 上启用 OSPF（进程与三台路由器同区域），等待邻居建立后主链路断开由 OSPF 重新收敛经 R2 绕行。',
    focus: 'OSPF 收敛、备用路径、静态路由反绕过',
  }),
  preset('acl-class', 'ACL 放行与拒绝，30 分钟，可看参考答案', {
    templateId: 'acl',
    title: '宿舍网络 ACL 放行与拒绝',
    brief:
      '只有宿舍 PC 允许访问教务系统，访客 PC 必须被拒绝。ACL 从上到下命中即停，请修正规则顺序并确认子接口绑定。',
    difficulty: 'medium',
    minutes: 30,
    maxSubmits: 5,
    hints: true,
    answer: true,
    faults: [{ kind: 'acl-order-reversed', deviceId: 'r1', aclId: '3000' }],
    checks: [
      { index: 0, label: '宿舍 PC 可访问教务系统', points: 40 },
      { index: 1, label: '访客 PC 被 ACL 拒绝', points: 40 },
      { index: 2, label: 'R1 子接口已绑定 ACL', points: 20 },
    ],
    referenceNote: '参考方案：把 permit 规则放在 deny 规则之前，并确认 G0/0/0.10 子接口绑定了 ACL 3000。',
    focus: 'ACL 规则顺序、命中即停、接口绑定',
  }),
  preset('vlan-start', 'VLAN 接入划分入门，15 分钟，2 次提交', {
    templateId: 'vlan',
    title: 'VLAN 接入划分（入门）',
    brief: 'PC-A 与 PC-C 属于 VLAN 10，PC-B 与 PC-D 属于 VLAN 20。修正交换机接入口的 VLAN 划分，使同 VLAN 的主机跨交换机互通。',
    difficulty: 'easy',
    minutes: 15,
    maxSubmits: 2,
    hints: true,
    answer: false,
    faults: [{ kind: 'access-pvid-wrong', deviceId: 'sw1', interfaceName: 'G0/0/1', pvid: 20 }],
    checks: [
      { index: 0, label: 'VLAN 10 跨交换机互通', points: 40 },
      { index: 1, label: 'VLAN 20 跨交换机互通', points: 30 },
      { index: 2, label: 'SW1 接入口 VLAN 正确', points: 30 },
    ],
    referenceNote: '参考方案：把 SW1 的 G0/0/1 接入口改回 access VLAN 10。',
    focus: '接入口 PVID、同 VLAN 跨交换机互通',
  }),
];

// ------------------------------------------------------------------
// 真实模型调用（OpenAI 兼容 chat/completions，纯文本，不携带学生信息）
// ------------------------------------------------------------------

export type AiDraftModelSettings = {
  apiKey: string;
  apiBase: string;
  modelName: string;
};

/** AI 实验室保存模型设置的 localStorage 键（与 AiLabModal 保持一致） */
export const AI_DRAFT_KEY_STORAGE = 'netlab-ai.vision-api-key';
export const AI_DRAFT_BASE_STORAGE = 'netlab-ai.vision-api-base';
export const AI_DRAFT_MODEL_STORAGE = 'netlab-ai.vision-model';
export const AI_DRAFT_DEFAULT_BASE = 'https://api.openai.com/v1/chat/completions';
export const AI_DRAFT_DEFAULT_MODEL = 'gpt-4o-mini';

export function loadAiDraftModelSettings(): AiDraftModelSettings {
  try {
    return {
      apiKey: localStorage.getItem(AI_DRAFT_KEY_STORAGE) ?? '',
      apiBase: localStorage.getItem(AI_DRAFT_BASE_STORAGE) || AI_DRAFT_DEFAULT_BASE,
      modelName: localStorage.getItem(AI_DRAFT_MODEL_STORAGE) || AI_DRAFT_DEFAULT_MODEL,
    };
  } catch {
    return { apiKey: '', apiBase: AI_DRAFT_DEFAULT_BASE, modelName: AI_DRAFT_DEFAULT_MODEL };
  }
}

/** 构建严格约束的提示词：只输出结构化 JSON，模板与故障全部列举 */
export function buildAiDraftMessages(goal: string) {
  const templates = LAB_TEMPLATES.map(
    (template) =>
      `- ${template.id}（${template.name}，${template.kind}）：${template.summary}`,
  ).join('\n');
  const system =
    '你是网络实验教学出题助手。请根据教师的中文教学目标，输出一个 JSON 对象（不要输出任何其他文字），字段如下：\n' +
    '{\n' +
    '  "templateId": "必须从下方模板 id 中选择",\n' +
    '  "title": "实验标题（60 字内）",\n' +
    '  "brief": "任务说明（600 字内）",\n' +
    '  "difficulty": "easy | medium | hard",\n' +
    '  "minutes": "时长分钟数（5~240）",\n' +
    '  "maxSubmits": "提交次数（1~20）",\n' +
    '  "hints": true 或 false（是否允许查看排查提示）,\n' +
    '  "answer": true 或 false（是否允许查看参考答案）,\n' +
    '  "faults": [初始故障数组，只能从所选模板的拓扑上挑选，例如 {"kind":"ospf-disabled","deviceId":"r2"}],\n' +
    '  "checks": [{"index": 0, "label": "评分项名称", "points": 40}，按模板原有评分项顺序逐项调整，分值合计必须恰好为 100],\n' +
    '  "referenceNote": "参考方案说明（给教师看）",\n' +
    '  "focus": "教学重点（给教师看）"\n' +
    '}\n\n' +
    '硬性约束：\n' +
    '1. templateId 只能从下方模板中选择；\n' +
    '2. faults 必须是所选模板拓扑上真实存在的配置（如 ospf-disabled/access-pvid-wrong/trunk-vlan-missing/static-route-missing/acl-order-reversed/nat-disabled/link-down 等），引用真实存在的设备名、接口名或链路 id；\n' +
    '3. checks 的 index 从 0 开始按模板评分项顺序排列，只允许修改名称与分值，不允许增删评分项或改判分方式，分值合计必须恰好为 100；\n' +
    '4. 只输出 JSON，不要 Markdown 代码围栏。\n\n' +
    `可用模板：\n${templates}`;
  return [
    { role: 'system', content: system },
    { role: 'user', content: `教师的教学目标：${goal.trim()}` },
  ];
}

/**
 * 调用外部模型生成出题草案。失败（网络 / HTTP / 超时）一律抛出，由调用方回退，绝不覆盖草稿。
 * fetch 可注入以便测试。
 */
export async function fetchAiDraft(
  goal: string,
  settings: AiDraftModelSettings,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 60000,
): Promise<string> {
  if (!settings.apiKey.trim()) throw new Error('尚未配置 API Key');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchImpl(settings.apiBase, {
      signal: controller.signal,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.apiKey.trim()}`,
      },
      body: JSON.stringify({
        model: settings.modelName,
        messages: buildAiDraftMessages(goal),
        temperature: 0.2,
      }),
    });
    if (!resp.ok) throw new Error(`接口返回 HTTP ${resp.status}，请检查接口地址、密钥和模型权限`);
    const data = (await resp.json()) as {
      choices?: { finish_reason?: string; message?: { content?: string } }[];
    };
    if (data?.choices?.[0]?.finish_reason === 'length') throw new Error('模型输出被截断，请简化教学目标后重试');
    const content = data?.choices?.[0]?.message?.content;
    if (!content) throw new Error('模型返回为空');
    if (content.includes(settings.apiKey.trim())) throw new Error('接口返回了敏感信息，已停止处理');
    return content;
  } catch (error) {
    if (controller.signal.aborted) throw new Error('生成超时，请重试');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
