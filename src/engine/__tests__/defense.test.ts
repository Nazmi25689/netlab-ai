import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PRESET, SCENARIO_PRESETS } from '../../scenarios/presets';
import { buildDefense, markQuiz } from '../defense';
import { endpointOf, evaluateAnswer, generateQuestions } from '../defenseAi';
import { reviewTopologyConfig } from '../configReviewer';
import { simulatePing } from '../simulator';
import { applyFix } from '../fixApplier';

function topics(p = DEFAULT_PRESET) {
  return buildDefense(p.topology, p.srcDeviceId, p.dstIp, reviewTopologyConfig(p.topology));
}

describe('本地模拟答辩', () => {
  it.each(SCENARIO_PRESETS)('$name 可答辩，追问不会改变拓扑或发包结果', p => {
    const snapshot = structuredClone(p.topology);
    const before = simulatePing(p.topology, p.srcDeviceId, p.dstIp);
    const pool = topics(p);
    expect(new Set(pool.map(t => t.title)).size).toBeGreaterThanOrEqual(3);
    for (const t of pool) {
      expect(t.points).toHaveLength(2);
      for (const answer of ['不会', '网关和路由，首条命中，回程映射']) {
        const quiz = t.probe(answer);
        expect(quiz.choices.filter((_, k) => markQuiz(quiz, k))).toHaveLength(1);
        expect(markQuiz(quiz, -1)).toBe(false);
        expect(quiz.explanation).toBeTruthy();
      }
    }
    expect(p.topology).toEqual(snapshot);
    expect(simulatePing(p.topology, p.srcDeviceId, p.dstIp)).toEqual(before);
  });

  it('ACL 规则交换前后，仿真追问的正确答案随之反转', () => {
    const p = DEFAULT_PRESET;
    const fixed = applyFix(p.topology, simulatePing(p.topology, p.srcDeviceId, p.dstIp).failure!.fixSuggestion!);
    expect(topics(p)[0].probe('顺序').correct).toBe(0);
    expect(topics({...p, topology:fixed})[0].probe('顺序').correct).toBe(1);
  });

  it('在原始双向验收题中区分回程和去程失败', () => {
    const p = SCENARIO_PRESETS.find(p => p.id === 'trouble-return-route')!;
    expect(topics(p).find(t => t.title === '双向验收')!.probe('').correct).toBe(2);
  });

  it('根据学生提及的概念选择不同的追问，不靠关键词给分', () => {
    const vlan = topics().find(t => t.dimension === 'vlan')!;
    expect(vlan.probe('网关').prompt).not.toBe(vlan.probe('不知道').prompt);
    const acl = topics()[0];
    expect(acl.probe('入方向').prompt).toContain('解绑');
    expect(acl.probe('入方向').correct).toBe(0);
    expect(acl.probe('顺序').prompt).toContain('对调');
  });

  it('OSPF 主链路断开后备用链路仍可用', () => {
    const quiz = topics(SCENARIO_PRESETS.find(p => p.id === 'teach-ospf'))[0].probe('');
    expect(quiz.prompt).toContain('R1');
    expect(quiz.prompt).toContain('R3');
    expect(quiz.explanation).toContain('R2');
    expect(quiz.correct).toBe(0);
  });

  it('自定义设备名进入题目，无效测试目标不产生题目', () => {
    const p = structuredClone(DEFAULT_PRESET);
    p.topology.devices.find(d => d.id === 'r1')!.name = '实验楼网关';
    expect(topics(p)[0].prompt).toContain('实验楼网关');
    for (const dstIp of ['', 'not-ip', '192.168.10.10', '1.2.3.4']) expect(topics({...p, dstIp})).toEqual([]);
    expect(topics({...p, srcDeviceId:'missing'})).toEqual([]);
  });
});

describe('AI 答辩接口（模拟请求）', () => {
  afterEach(() => vi.unstubAllGlobals());
  const settings = { url: 'https://example.org/v1/chat/completions', key: 'fake-test-only', model: 'demo' };
  const signal = new AbortController().signal;
  const question = { prompt: 'R1 如何匹配 ACL？', points: ['逐条匹配', '命中即停'] };
  function respond(data: unknown) {
    const mock = vi.fn().mockResolvedValue({ok:true, json:async () => ({choices:[{message:{content:JSON.stringify(data)}}]})});
    vi.stubGlobal('fetch', mock);
    return mock;
  }
  it.each(['http://example.org', 'https://user:pw@example.org', 'https://example.org?token=xxx', 'file:///key'])('拒绝不适合传送密钥的地址 %s', url => {
    expect(() => endpointOf(url)).toThrow();
  });
  it('只在 Authorization 中传入密钥且禁止重定向', async () => {
    const mock = respond({questions:[question]});
    expect(await generateQuestions(settings,signal,topics().slice(0,1),'PC → 教务')).toEqual([question]);
    const [url, options] = mock.mock.calls[0];
    expect(url.href).toBe(settings.url);
    expect(options.redirect).toBe('error');
    expect(options.headers.Authorization).toBe('Bearer ' + settings.key);
    expect(options.body).not.toContain(settings.key);
    expect(options.body).toContain('3000');
  });
  it('按自由回答生成下一问，对追问回答提供独立评价', async () => {
    const mock = respond({score:78,comment:'补充规则顺序',follow:question});
    const first = await evaluateAnswer(settings,signal,[],question,'第一条命中');
    expect(first.follow).toEqual(question);
    const second = await evaluateAnswer(settings,signal,[],question,'第二次作答',{question:question.prompt,answer:'第一条命中'});
    expect(second.follow).toBeUndefined();
    expect(mock.mock.calls[1][1].body).toContain('第一条命中');
    expect(mock.mock.calls[1][1].body).toContain('第二次作答');
  });
  it('拒绝无效题数、越界评分和回显的密钥', async () => {
    respond({questions:[]});
    await expect(generateQuestions(settings,signal,topics(),'')).rejects.toThrow();
    respond({score:101,comment:'好的',follow:question});
    await expect(evaluateAnswer(settings,signal,[],question,'答案')).rejects.toThrow();
    respond({score:66,comment:settings.key,follow:question});
    await expect(evaluateAnswer(settings,signal,[],question,'答案')).rejects.toThrow();
  });
});
