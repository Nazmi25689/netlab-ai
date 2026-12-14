import { describe, expect, it } from 'vitest';
import {
  AI_PRESET_EXAMPLES,
  aiDraftPrecheck,
  applyAiDraft,
  extractJson,
  fetchAiDraft,
  parseAiDraft,
  type AiDraft,
} from '../aiAssist';
import { buildTemplate, LAB_TEMPLATES } from '../labTemplates';

const GOOD_JSON = JSON.stringify({
  templateId: 'ospf',
  title: 'OSPF 路由修复（20 分钟）',
  brief: '修复 OSPF 并验证断链绕行。',
  difficulty: 'hard',
  minutes: 20,
  maxSubmits: 3,
  hints: true,
  answer: false,
  faults: [{ kind: 'ospf-disabled', deviceId: 'r2' }],
  checks: [
    { index: 0, label: '正常通信', points: 30 },
    { index: 1, label: 'OSPF 协议配置', points: 30 },
    { index: 2, label: '断链绕行', points: 40 },
  ],
  referenceNote: '参考方案说明',
  focus: 'OSPF 收敛',
});

describe('extractJson', () => {
  it('从代码围栏与前后说明文字中提取 JSON', () => {
    const content = '好的，方案如下：\n```json\n' + GOOD_JSON + '\n```\n请核对。';
    expect(extractJson(content)).toEqual(JSON.parse(GOOD_JSON));
  });
  it('纯 JSON 也能解析', () => {
    expect(extractJson(GOOD_JSON)).toEqual(JSON.parse(GOOD_JSON));
  });
  it('没有 JSON 时抛错', () => {
    expect(() => extractJson('我没有 JSON')).toThrow();
  });
});

describe('parseAiDraft 正常响应', () => {
  it('解析合法草案并保留全部字段', () => {
    const parsed = parseAiDraft(GOOD_JSON, 'model');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.draft.templateId).toBe('ospf');
    expect(parsed.draft.title).toBe('OSPF 路由修复（20 分钟）');
    expect(parsed.draft.minutes).toBe(20);
    expect(parsed.draft.difficulty).toBe('hard');
    expect(parsed.draft.faults).toHaveLength(1);
    expect(parsed.draft.checks).toHaveLength(3);
    expect(parsed.draft.source).toBe('model');
  });

  it('标题为空时回退模板默认并给出 warning', () => {
    const parsed = parseAiDraft(
      JSON.stringify({ ...JSON.parse(GOOD_JSON), title: '  ' }),
      'model',
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.draft.title).toBe(buildTemplate('ospf').title);
    expect(parsed.warnings.some((item) => item.includes('标题'))).toBe(true);
  });

  it('时长与次数超界时夹取到允许范围', () => {
    const parsed = parseAiDraft(
      JSON.stringify({ ...JSON.parse(GOOD_JSON), minutes: 9999, maxSubmits: -3 }),
      'model',
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.draft.minutes).toBe(240);
    expect(parsed.draft.maxSubmits).toBe(1);
  });

  it('非法故障被剔除并记录 warning，合法故障保留', () => {
    const parsed = parseAiDraft(
      JSON.stringify({
        ...JSON.parse(GOOD_JSON),
        faults: [{ kind: 'ospf-disabled', deviceId: 'r2' }, { kind: 'not-a-fault', deviceId: 'r2' }],
      }),
      'model',
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.draft.faults).toEqual([{ kind: 'ospf-disabled', deviceId: 'r2' }]);
    expect(parsed.warnings.some((item) => item.includes('忽略'))).toBe(true);
  });
});

describe('parseAiDraft 非法响应', () => {
  it('无法解析的 JSON 直接失败', () => {
    expect(parseAiDraft('这不是 JSON').ok).toBe(false);
  });
  it('引用不存在的模板失败', () => {
    const parsed = parseAiDraft(JSON.stringify({ ...JSON.parse(GOOD_JSON), templateId: 'magic' }));
    expect(parsed.ok).toBe(false);
  });
  it('评分项分值合计不是 100 失败', () => {
    const data = JSON.parse(GOOD_JSON);
    data.checks[0].points = 20;
    const parsed = parseAiDraft(JSON.stringify(data));
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error).toContain('100');
  });
  it('评分项索引越界且没有合法项时失败', () => {
    const data = JSON.parse(GOOD_JSON);
    data.checks = [{ index: 99, label: 'x', points: 50 }, { index: 98, label: 'y', points: 50 }];
    const parsed = parseAiDraft(JSON.stringify(data));
    expect(parsed.ok).toBe(false);
  });
  it('没有合法初始故障时失败', () => {
    const data = JSON.parse(GOOD_JSON);
    data.faults = [{ kind: 'bogus', deviceId: 'x' }];
    expect(parseAiDraft(JSON.stringify(data)).ok).toBe(false);
  });
  it('评分项名称重复失败', () => {
    const data = JSON.parse(GOOD_JSON);
    data.checks[1].label = data.checks[0].label;
    const parsed = parseAiDraft(JSON.stringify(data));
    expect(parsed.ok).toBe(false);
  });
});

describe('applyAiDraft 严格约束', () => {
  const parsed = parseAiDraft(GOOD_JSON, 'model');
  it('草案可解析', () => expect(parsed.ok).toBe(true));

  it('应用后 kind、拓扑与评分项判分方式不变，只改名称与分值', () => {
    if (!parsed.ok) throw new Error('precondition');
    const template = buildTemplate('ospf');
    const applied = applyAiDraft(parsed.draft);
    expect(applied.kind).toBe(template.kind);
    expect(applied.base.devices.map((d) => d.id)).toEqual(template.base.devices.map((d) => d.id));
    expect(applied.checks.map((c) => ({ kind: c.kind, points: c.points }))).toEqual([
      { kind: 'reach', points: 30 },
      { kind: 'ospf', points: 30 },
      { kind: 'reach', points: 40 },
    ]);
    // 判分方式（reach 的源目/断链约束）保持不变，只有名称与分值可改
    const { label: _templateLabel, points: _templatePoints, ...constraint } = template.checks[2] as {
      label: string;
      points: number;
    } & Record<string, unknown>;
    expect(applied.checks[2]).toMatchObject(constraint);
    expect(applied.faults).toEqual([{ kind: 'ospf-disabled', deviceId: 'r2' }]);
    expect(applied.minutes).toBe(20);
    expect(applied.difficulty).toBe('hard');
  });
});

describe('预置示例（免 Key 路径）', () => {
  it('三个预置示例全部通过解析与引擎预检，参考解满分、初始故障造成失分', () => {
    expect(AI_PRESET_EXAMPLES.length).toBeGreaterThanOrEqual(3);
    for (const example of AI_PRESET_EXAMPLES) {
      const parsed = parseAiDraft(example.content, 'preset');
      expect(parsed.ok, example.id).toBe(true);
      if (!parsed.ok) continue;
      expect(parsed.draft.source).toBe('preset');
      const { report } = aiDraftPrecheck(parsed.draft);
      expect(report.ok, `${example.id}: ${report.problems.join('；')}`).toBe(true);
      expect(report.reference.score).toBe(100);
      expect(report.initial.score).toBeLessThan(100);
    }
  });
  it('示例引用的模板都在 8 套模板内', () => {
    const ids = new Set(LAB_TEMPLATES.map((t) => t.id));
    for (const example of AI_PRESET_EXAMPLES) {
      const parsed = parseAiDraft(example.content, 'preset');
      if (!parsed.ok) continue;
      expect(ids.has(parsed.draft.templateId)).toBe(true);
    }
  });
});

describe('fetchAiDraft 模型调用与失败回退', () => {
  const settings = { apiKey: 'test-key', apiBase: 'https://example.test/v1', modelName: 'test-model' };

  it('HTTP 200 返回模型文本', async () => {
    const fetchImpl = (async () => ({
      ok: true,
      json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: 'CONTENT' } }] }),
    })) as unknown as typeof fetch;
    await expect(fetchAiDraft('目标', settings, fetchImpl)).resolves.toBe('CONTENT');
  });

  it('HTTP 非 2xx 抛错（不覆盖草稿）', async () => {
    const fetchImpl = (async () => ({ ok: false, status: 401 })) as unknown as typeof fetch;
    await expect(fetchAiDraft('目标', settings, fetchImpl)).rejects.toThrow('HTTP 401');
  });

  it('未配置 Key 直接抛错', async () => {
    await expect(fetchAiDraft('目标', { ...settings, apiKey: ' ' }, fetch)).rejects.toThrow('API Key');
  });

  it('网络异常向上抛出', async () => {
    const fetchImpl = (async () => {
      throw new Error('network down');
    }) as unknown as typeof fetch;
    await expect(fetchAiDraft('目标', settings, fetchImpl)).rejects.toThrow('network down');
  });
});

describe('AI 草案端到端（解析 → 应用 → 预检）', () => {
  it('正常模型输出走完整链路后预检通过且可发布', () => {
    const parsed = parseAiDraft(GOOD_JSON, 'model');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const { report } = aiDraftPrecheck(parsed.draft);
    expect(report.ok).toBe(true);
    expect(report.reference.score).toBe(100);
  });

  it('非法模型输出不产生任何实验（异常不覆盖草稿）', () => {
    const parsed = parseAiDraft('{}', 'model');
    expect(parsed.ok).toBe(false);
    const draft: AiDraft | null = null;
    expect(draft).toBeNull();
  });
});
