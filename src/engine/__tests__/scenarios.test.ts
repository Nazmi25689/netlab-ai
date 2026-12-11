import { describe, expect, it } from 'vitest';
import { simulatePing } from '../simulator';
import { applyFix } from '../fixApplier';
import { SCENARIO_PRESETS, type ScenarioPreset } from '../../scenarios/presets';

/** 教学场景：默认应全通 */
const TEACHING = SCENARIO_PRESETS.filter((p) => p.category === 'teaching');
/** 闯关场景：默认应精准丢包，修复后全通 */
const TROUBLE = SCENARIO_PRESETS.filter((p) => p.category === 'troubleshoot');

function run(preset: ScenarioPreset) {
  return simulatePing(preset.topology, preset.srcDeviceId, preset.dstIp);
}

describe('9 大经典场景', () => {
  it('包含 4 个教学 + 5 个闯关场景（含第 9 关缺出口 NAT）', () => {
    expect(TEACHING.length).toBe(4);
    expect(TROUBLE.length).toBe(5);
    expect(TROUBLE.some((p) => p.id === 'trouble-nat-missing')).toBe(true);
  });

  describe.each(TEACHING)('教学场景默认全通：$name', (preset) => {
    it('默认 simulatePing 成功', () => {
      const r = run(preset);
      expect(r.success, `${preset.id} 期望通，实际：${r.summary}`).toBe(true);
    });
  });

  describe.each(TROUBLE)('闯关场景默认精准丢包：$name', (preset) => {
    it('默认 simulatePing 失败且给出修复建议', () => {
      const r = run(preset);
      expect(r.success, `${preset.id} 期望默认不通，实际却通了：${r.summary}`).toBe(false);
      expect(r.failure).toBeDefined();
      expect(r.failure?.fixSuggestion).toBeDefined();
    });

    it('调用 applyFix 后重测全通（含复合故障逐步修复）', () => {
      let r = run(preset);
      let topo = preset.topology;
      // 复合故障：最多连修 3 次，每次重测直到全通
      for (let i = 0; i < 3 && !r.success; i += 1) {
        if (!r.failure?.fixSuggestion) break;
        topo = applyFix(topo, r.failure.fixSuggestion);
        r = simulatePing(topo, preset.srcDeviceId, preset.dstIp);
      }
      expect(r.success, `${preset.id} 修复后应全通，仍失败：${r.summary}`).toBe(true);
    });
  });
});
