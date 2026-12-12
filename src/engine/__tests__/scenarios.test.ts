import { describe, expect, it } from 'vitest';
import { simulatePing } from '../simulator';
import { applyFix } from '../fixApplier';
import { reviewTopologyConfig } from '../configReviewer';
import { exportCiscoCli } from '../cliExporter';
import { campusNat } from '../../scenarios/campusNat';
import { SCENARIO_PRESETS, type ScenarioPreset } from '../../scenarios/presets';

/** 教学场景：默认应全通 */
const TEACHING = SCENARIO_PRESETS.filter((p) => p.category === 'teaching');
/** 闯关场景：默认应精准丢包，修复后全通 */
const TROUBLE = SCENARIO_PRESETS.filter((p) => p.category === 'troubleshoot');

function run(preset: ScenarioPreset) {
  return simulatePing(preset.topology, preset.srcDeviceId, preset.dstIp);
}

describe('经典场景', () => {
  it('包含 4 个教学 + 6 个闯关场景', () => {
    expect(TEACHING.length).toBe(4);
    expect(TROUBLE.length).toBe(6);
    expect(TROUBLE.some((p) => p.id === 'trouble-nat-missing')).toBe(true);
    expect(TROUBLE).toContain(campusNat);
  });

  it('校园网只在 R3 检查出口 NAT，一次修复覆盖 3 个 VLAN 的所有主机', () => {
    const { topology, dstIp } = campusNat;
    const failure = run(campusNat).failure!;
    expect(failure.deviceId).toBe('r3');
    expect(failure.fixSuggestion?.kind).toBe('enable-nat');
    expect(reviewTopologyConfig(topology).issues.filter((issue) => issue.severity === 'critical')
      .map((issue) => issue.deviceId)).toEqual(['r3']);
    const fixed = applyFix(topology, failure.fixSuggestion!);
    expect(reviewTopologyConfig(fixed).counts.critical).toBe(0);
    const cli = exportCiscoCli(fixed);
    expect(cli).toContain('access-list 1 permit 200.10.0.0 0.0.31.255');
    expect(cli).toContain('ip nat inside source list 1 interface GigabitEthernet0/1 overload');
    for (const id of ['pc0', 'pc1', 'pc2', 'pc3', 'pc4', 'pc5']) {
      expect(simulatePing(topology, id, dstIp).failure?.deviceId).toBe('r3');
      const ping = simulatePing(fixed, id, dstIp);
      expect(ping.success, ping.summary).toBe(true);
      expect(ping.steps.filter((step) => step.packetSnapshot?.natTranslated)
        .map((step) => [step.deviceId, step.packetSnapshot?.natTranslated])).toEqual([
        ['r3', { direction: 'snat', fromIp: ping.srcIp, toIp: '200.10.255.3' }],
        ['r3', { direction: 'dnat', fromIp: '200.10.255.3', toIp: ping.srcIp }],
      ]);
      expect(ping.forward.at(-1)?.deviceId).toBe('server0');
      expect(ping.return.at(-1)?.deviceId).toBe(id);
    }
    const internal = simulatePing(fixed, 'pc0', '200.10.30.3');
    expect(internal.success, internal.summary).toBe(true);
    expect(internal.steps.some((step) => step.packetSnapshot?.natTranslated)).toBe(false);
  });

  it('校园网出口选错或只转换 VLAN 10 时仍能识别未覆盖的主机', () => {
    const topology = structuredClone(campusNat.topology);
    const r3 = topology.devices.find((device) => device.id === 'r3')!;
    r3.natOutbound = { egressInterface: 'G0/0' };
    expect(simulatePing(topology, 'pc0', campusNat.dstIp).failure?.fixSuggestion?.interfaceName).toBe('G0/1');
    r3.natOutbound = { egressInterface: 'G0/1', aclSrcCidr: '200.10.10.0/24' };
    expect(simulatePing(topology, 'pc0', campusNat.dstIp).success).toBe(true);
    const failure = simulatePing(topology, 'pc1', campusNat.dstIp).failure!;
    expect(failure.fixSuggestion?.kind).toBe('enable-nat');
    expect(reviewTopologyConfig(topology).counts.critical).toBe(1);
    const repaired = applyFix(topology, failure.fixSuggestion!);
    expect(simulatePing(repaired, 'pc3', campusNat.dstIp).success).toBe(true);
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
