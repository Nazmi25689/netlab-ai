import { describe, expect, it } from 'vitest';
import { parseModelTopology, buildVisionMessages, VISION_SAMPLES, repairUntilGreen } from '../aiVision';
import { campusNat } from '../../scenarios/campusNat';
import { simulatePing } from '../simulator';

describe('校园网识图验真', () => {
  it('保留路由、出口 NAT 与指定测试路径，三组 VLAN 都能往返', () => {
    const { topology } = repairUntilGreen(campusNat.topology, 'pc0', campusNat.dstIp);
    const parsed = parseModelTopology(JSON.stringify({ topology, srcDeviceId: 'pc3', dstIp: campusNat.dstIp }));
    expect(parsed).toMatchObject({ ok: true, srcDeviceId: 'pc3', dstIp: campusNat.dstIp });
    for (const src of campusNat.natCheck!.sourceIds) {
      const ping = simulatePing(parsed.topology!, src, parsed.dstIp!);
      expect(ping.success).toBe(true);
      expect(ping.steps.filter(s => s.packetSnapshot?.natTranslated).map(s => s.deviceId)).toEqual(['r3', 'r3']);
    }
  });

  it('未指定路径时优先选服务器，指定其他目标时保留指定地址', () => {
    expect(parseModelTopology(JSON.stringify(campusNat.topology)).dstIp).toBe(campusNat.dstIp);
    expect(parseModelTopology(JSON.stringify({ topology: campusNat.topology, dstIp: '200.10.20.3' })).dstIp).toBe('200.10.20.3');
  });

  it('拒绝无效的路由与 NAT 配置', () => {
    for (const invalid of [{ staticRoutes: [{destination:'0.0.0.0/0'}] },
      { natOutbound: {egressInterface:'G0/1', aclSrcCidr:'bad'} }]) {
      const topo = structuredClone(campusNat.topology);
      Object.assign(topo.devices.find(d => d.id === 'r3')!, invalid);
      expect(parseModelTopology(JSON.stringify(topo)).ok).toBe(false);
    }
  });
});

describe('parseModelTopology', () => {
  it('解析合法的裸 JSON 拓扑', () => {
    const raw = JSON.stringify({
      devices: [
        { id: 'pc1', name: 'PC1', type: 'pc', position: { x: 0, y: 0 }, interfaces: [{ name: 'G0/0/1', ip: '1.1.1.1', mask: '255.255.255.0' }] },
        { id: 'r1', name: 'R1', type: 'router', position: { x: 1, y: 1 }, interfaces: [] },
      ],
      links: [
        { id: 'L1', source: { deviceId: 'pc1', port: 'G0/0/1' }, target: { deviceId: 'r1', port: 'G0/0/0' } },
      ],
    });
    const r = parseModelTopology(raw);
    expect(r.ok).toBe(true);
    expect(r.topology?.devices).toHaveLength(2);
    expect(r.topology?.links).toHaveLength(1);
  });

  it('剥掉 markdown ```json 围栏', () => {
    const raw = '```json\n{ "devices": [], "links": [] }\n```';
    const r = parseModelTopology(raw);
    // devices=[] 应被视为空拓扑报错
    expect(r.ok).toBe(false);
    expect(r.error).toContain('没有任何设备');
  });

  it('支持包装在 topology 字段下', () => {
    const raw = JSON.stringify({
      topology: {
        devices: [{ id: 'a', name: 'A', type: 'pc', position: { x: 0, y: 0 }, interfaces: [] }],
        links: [],
      },
    });
    const r = parseModelTopology(raw);
    expect(r.ok).toBe(true);
    expect(r.topology?.devices[0].id).toBe('a');
  });

  it('剔除引用不存在设备的 link', () => {
    const raw = JSON.stringify({
      devices: [
        { id: 'pc1', name: 'PC1', type: 'pc', position: { x: 0, y: 0 }, interfaces: [] },
      ],
      links: [
        { id: 'L1', source: { deviceId: 'pc1', port: 'G0/0/1' }, target: { deviceId: 'ghost', port: 'G0/0/0' } },
        { id: 'L2', source: { deviceId: 'pc1', port: 'G0/0/1' }, target: { deviceId: 'pc1', port: 'G0/0/2' } },
      ],
    });
    const r = parseModelTopology(raw);
    expect(r.ok).toBe(true);
    expect(r.topology?.links).toHaveLength(1);
    expect(r.topology?.links[0].id).toBe('L2');
  });

  it('非法 JSON 返回中文错误提示', () => {
    const r = parseModelTopology('这不是JSON');
    expect(r.ok).toBe(false);
    expect(r.error).toBeDefined();
  });

  it('devices 缺 type 字段时报错', () => {
    const raw = JSON.stringify({
      devices: [{ id: 'a', name: 'A', position: { x: 0, y: 0 }, interfaces: [] }],
      links: [],
    });
    const r = parseModelTopology(raw);
    expect(r.ok).toBe(false);
  });
});

describe('buildVisionMessages', () => {
  it('构造包含 image_url 的多模态消息', () => {
    const msgs = buildVisionMessages('画一个校园网', 'data:image/png;base64,AAA');
    expect(msgs).toHaveLength(2);
    const userContent = msgs[1].content as Array<Record<string, unknown>>;
    expect(Array.isArray(userContent)).toBe(true);
    expect(userContent[1]).toMatchObject({ type: 'image_url' });
  });
});

describe('VISION_SAMPLES', () => {
  it('至少提供 2 个保底样例', () => {
    expect(VISION_SAMPLES.length).toBeGreaterThanOrEqual(2);
  });
  it('每个样例都含合法拓扑与 srcDeviceId', () => {
    for (const s of VISION_SAMPLES) {
      expect(s.extracted.devices.length).toBeGreaterThan(0);
      expect(s.extracted.devices.some((d) => d.id === s.srcDeviceId)).toBe(true);
    }
  });
});

describe('repairUntilGreen（防幻觉自动纠错闭环）', () => {
  it('识图样例经自动纠错后全部 Ping 通', () => {
    for (const s of VISION_SAMPLES) {
      // 先证明初始识图结果确有幻觉（Ping 不通）
      const initial = repairUntilGreen(s.extracted, s.srcDeviceId, s.dstIp, 0);
      expect(initial.result.success).toBe(false);

      // 自动纠错（最多 4 轮 applyFix）后必须 100% 修通
      const outcome = repairUntilGreen(s.extracted, s.srcDeviceId, s.dstIp);
      expect(outcome.result.success, `样例 ${s.id} 未修通`).toBe(true);
      expect(outcome.rounds).toBeGreaterThan(0);
      expect(outcome.rounds).toBeLessThanOrEqual(4);
    }
  });
});
