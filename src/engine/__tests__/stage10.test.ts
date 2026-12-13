import { describe, expect, it } from 'vitest';
import { repairUntilGreen } from '../aiVision';
import { simulatePing } from '../simulator';
import { SCENARIO_PRESETS } from '../../scenarios/presets';
import { nextPort, pickConnectPort, updateDevicePorts } from '../../ui/canvasUtils';
import { DEFAULT_EXAM_SEED, emptyExamSession, injectRandomFaults, markExamPassRecorded, removesExamDevice, revealNextHint, revertFaults, submitExam, type ExamSession } from '../faultInjector';
import { clearProfile, dimensionOfFaultKind, loadProfile, recordSuccess } from '../learningProfile';
import type { Device, DeviceInterface, Topology } from '../types';

const preset = (id: string) => SCENARIO_PRESETS.find((item) => item.id === id)!;

function iface(name: string, ip?: string): DeviceInterface {
  return { name, ip, mode: 'routed' };
}
function pc(id: string, name: string, interfaces: DeviceInterface[]): Device {
  return { id, name, type: 'pc', position: { x: 0, y: 0 }, interfaces };
}
function sw(id: string, name: string, interfaces: DeviceInterface[]): Device {
  return { id, name, type: 'switch', position: { x: 0, y: 0 }, interfaces: interfaces.map((i) => ({ ...i, mode: 'access' })) };
}
function topo(devices: Device[], links: Topology['links'] = []): Topology {
  return { devices, links };
}

// ============================================================
// Bug16：手动连线应复用空闲接口，而非新建空白端口
// ============================================================

describe('手动连线取端口回归：优先复用空闲接口', () => {
  it('PC 预配同网段 IP 后直连：复用已配 IP 的 G0/0/1', () => {
    const a = pc('a', 'PC-A', [iface('G0/0/1', '192.168.1.10')]);
    const b = pc('b', 'PC-B', [iface('G0/0/1', '192.168.1.20')]);
    const t = topo([a, b]);

    expect(pickConnectPort(t, a)).toBe('G0/0/1');
    expect(pickConnectPort(t, b)).toBe('G0/0/1');
  });

  it('已有接口被占用时：跳过占用端口，取下一个空闲端口', () => {
    const a = pc('a', 'PC-A', [iface('G0/0/1', '192.168.1.10'), iface('G0/0/2')]);
    const b = pc('b', 'PC-B', [iface('G0/0/1', '192.168.1.20')]);
    // G0/0/1 已被某条连线占用
    const t = topo([a, b], [{ id: 'L1', source: { deviceId: 'a', port: 'G0/0/1' }, target: { deviceId: 'b', port: 'G0/0/1' } }]);

    expect(pickConnectPort(t, a)).toBe('G0/0/2');
  });

  it('无空闲接口时返回 null（调用方新建端口）', () => {
    const a = pc('a', 'PC-A', [iface('G0/0/1', '192.168.1.10')]);
    const t = topo([a], [{ id: 'L1', source: { deviceId: 'a', port: 'G0/0/1' }, target: { deviceId: 'x', port: 'G0/0/1' } }]);

    expect(pickConnectPort(t, a)).toBeNull();
  });

  it('二层交换机端口无 IP：复用空闲 access 口（最小端口号）', () => {
    const s = sw('s1', 'SW-1', [iface('G0/0/1'), iface('G0/0/2'), iface('G0/0/3')]);
    const t = topo([s], [{ id: 'L1', source: { deviceId: 's1', port: 'G0/0/1' }, target: { deviceId: 'x', port: 'G0/0/1' } }]);

    expect(pickConnectPort(t, s)).toBe('G0/0/2');
  });
});

// ============================================================
// Bug18：盲排首次通过即完成态，后续提示 / 重复提交不改写成绩与画像
// ============================================================

describe('盲排完成态回归：首次通过后锁定成绩', () => {
  function startExamOnDefaultPage(): ExamSession {
    const broken = preset('trouble-dorm-acl').topology;
    const first = injectRandomFaults(broken, 1, DEFAULT_EXAM_SEED + 1);
    const exam =
      first.faults.length === 0
        ? injectRandomFaults(preset('teach-same-cross').topology, 1, DEFAULT_EXAM_SEED + 1)
        : first;
    return { ...emptyExamSession(), exam };
  }

  it('删除原题目标主机会结束考试，删除无关设备不影响考试', () => {
    const exam = startExamOnDefaultPage().exam!;
    const target = exam.faultedTopology.devices.find(d => d.interfaces.some(i => i.ip === exam.dstIp))!;
    const unrelated = exam.faultedTopology.devices.find(d => d.id !== target.id && d.id !== exam.srcDeviceId)!;
    const task = { ...exam, faults: [{ ...exam.faults[0], deviceId: exam.srcDeviceId }] };
    expect(removesExamDevice(task, new Set([unrelated.id]))).toBe(false);
    expect(removesExamDevice(task, new Set([target.id]))).toBe(true);
  });

  it('通过后：阶梯提示被禁用、重复提交不改写成绩、画像只记一次', () => {
    clearProfile();
    const session = startExamOnDefaultPage();
    const exam = session.exam!;
    const fixed = revertFaults(exam.faultedTopology, exam.faults);
    const dims = [...new Set(exam.faults.map((fault) => dimensionOfFaultKind(fault.kind)))];

    // 复刻 App.handleSubmitExam（通过后 early return）
    const submit = (s: ExamSession): ExamSession => {
      if (s.passedRecorded) return s;
      const grade = submitExam(fixed, s);
      if (!grade || !grade.passed) return s;
      const next = markExamPassRecorded(s);
      dims.forEach((dimension) => recordSuccess(dimension));
      return next;
    };
    // 复刻 App.handleRevealHint（通过后 early return）
    const reveal = (s: ExamSession): ExamSession => {
      if (s.passedRecorded) return s;
      const hint = revealNextHint(s.exam!, s.hintCount);
      if (!hint) return s;
      return { ...s, hintCount: s.hintCount + 1, revealed: [...s.revealed, hint] };
    };

    const passed = submit(session);
    expect(passed.passedRecorded).toBe(true);
    const profileAfterPass = loadProfile();
    const attemptsAfterPass = dims.map((dimension) => profileAfterPass.stats[dimension].attempts);

    // 通过后再看提示 → 状态不变
    const afterHint = reveal(passed);
    expect(afterHint).toBe(passed);
    expect(afterHint.hintCount).toBe(passed.hintCount);

    // 通过后再提交 → 状态不变
    const afterResubmit = submit(passed);
    expect(afterResubmit).toBe(passed);

    // 画像 attempts 不变（没有重复入账）
    const profileAfter = loadProfile();
    dims.forEach((dimension, index) => {
      expect(profileAfter.stats[dimension].attempts).toBe(attemptsAfterPass[index]);
    });
  });

  it('新开一场考题通过后可再次记录', () => {
    clearProfile();
    const first = markExamPassRecorded(startExamOnDefaultPage());
    expect(first.passedRecorded).toBe(true);

    const fresh = startExamOnDefaultPage();
    expect(fresh.passedRecorded).toBe(false);
  });
});

describe('编辑已接线的接口', () => {
  const a = pc('a', 'A', [iface('G0/0/1'), iface('G0/0/2')]);
  const b = pc('b', 'B', [iface('G0/0/1'), iface('G0/0/2')]);
  const network = topo([a, b], [1, 2].map((index) => ({
    id: String(index),
    source: { deviceId: 'a', port: `G0/0/${index}` },
    target: { deviceId: 'b', port: `G0/0/${index}` },
  })));

  it('删除目标接口只移除对应链路，再添加时复用空缺编号', () => {
    const edited = updateDevicePorts(network, { ...b, interfaces: [b.interfaces[1]] });
    expect(edited.links).toEqual([network.links[1]]);
    expect(nextPort(edited.devices[1])).toBe('G0/0/1');
    expect(network.links).toHaveLength(2);
  });

  it('重命名只更新该设备的链路端点与 NAT 绑定', () => {
    const router: Device = { ...a, type: 'router', natOutbound: { egressInterface: 'G0/0/1' } };
    const edited = updateDevicePorts(topo([router, b], network.links), {
      ...router, interfaces: [iface('G0/0/7'), a.interfaces[1]],
    });
    expect(edited.links[0].source.port).toBe('G0/0/7');
    expect(edited.links[0].target.port).toBe('G0/0/1');
    expect(edited.devices[0].natOutbound?.egressInterface).toBe('G0/0/7');
  });

  it('校园网出口改名后仍在同一接口验收 NAT，删除出口后清理绑定', () => {
    const { topology, srcDeviceId, dstIp } = preset('trouble-campus-nat');
    const fixed = repairUntilGreen(topology, srcDeviceId, dstIp).topology;
    const router = fixed.devices.find(d => d.id === 'r3')!;
    const renamed = updateDevicePorts(fixed, { ...router, interfaces: router.interfaces.map(i =>
      i.name === 'G0/1' ? { ...i, name: 'WAN' } : i) });
    const ping = simulatePing(renamed, srcDeviceId, dstIp);
    expect(ping.steps.filter(s => s.packetSnapshot?.natTranslated)).toHaveLength(2);
    expect(ping.success).toBe(true);
    const next = renamed.devices.find(d => d.id === 'r3')!;
    const removed = updateDevicePorts(renamed, { ...next, interfaces: next.interfaces.filter(i => i.name !== 'WAN') });
    expect(removed.devices.find(d => d.id === 'r3')?.natRequirement).toBeUndefined();
  });

  it('新连线不会占用逻辑子接口', () => {
    const device = { ...a, interfaces: [
      { ...iface('G0/0/1.10', '192.168.1.1'), parentInterface: 'G0/0/1' },
      iface('G0/0/1'),
    ] };
    expect(pickConnectPort(topo([device]), device)).toBe('G0/0/1');
  });
});

describe('错题画像容错：损坏的 localStorage 数据安全降级', () => {
  const KEY = 'netlab-ai.learning-profile.v1';

  function withLocalStorage(body: (memory: Map<string, string>) => void) {
    const memory = new Map<string, string>();
    const original = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = {
      localStorage: {
        getItem: (key: string) => memory.get(key) ?? null,
        setItem: (key: string, value: string) => memory.set(key, value),
        removeItem: (key: string) => memory.delete(key),
      },
    };
    try {
      body(memory);
    } finally {
      (globalThis as Record<string, unknown>).window = original;
    }
  }

  it('非法统计值被钳制为零，NaN 权重回退默认权重，语法损坏回退空画像', () => {
    withLocalStorage((memory) => {
      memory.set(KEY, JSON.stringify({
        version: 1,
        stats: { route: { attempts: 'x', errors: -5 }, vlan: { attempts: 2, errors: 1 } },
        mistakes: [{ source: 'exam-fail', dimension: 'route', title: 't', weight: null, count: 0 }],
        irrelevantClicks: -3,
      }));
      const profile = loadProfile();
      expect(profile.stats.route.attempts).toBe(0);
      expect(profile.stats.route.errors).toBe(0);
      expect(profile.stats.vlan.attempts).toBe(2);
      expect(profile.mistakes).toHaveLength(1);
      expect(profile.mistakes[0].weight).toBe(1);
      expect(profile.mistakes[0].count).toBe(1);
      expect(profile.irrelevantClicks).toBe(0);

      memory.set(KEY, 'not json at all');
      expect(loadProfile().stats.route.attempts).toBe(0);
    });
  });

  it('损坏数据下记错题与记成功不产生 NaN 能力分', () => {
    withLocalStorage((memory) => {
      memory.set(KEY, JSON.stringify({
        version: 1,
        stats: { route: { attempts: 'x', errors: -5 } },
        mistakes: [],
        irrelevantClicks: -3,
      }));
      const after = recordSuccess('route');
      expect(Number.isFinite(after.stats.route.attempts)).toBe(true);
      expect(after.stats.route.attempts).toBe(1);
      expect(after.stats.route.errors).toBe(0);
    });
  });
});
