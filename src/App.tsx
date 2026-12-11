import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  ReactFlow,
  addEdge,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
  type ReactFlowInstance,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Play, RotateCcw, Download, Monitor, Network, Router, Server, Sparkles, Award, Clapperboard, Square, X } from 'lucide-react';

import DeviceNode, { type DeviceNodeData } from './ui/DeviceNode';
import PacketEdge, { type PacketEdgeData } from './ui/PacketEdge';
import DiagnosticPanel from './ui/DiagnosticPanel';
import ConfigPanel from './ui/ConfigPanel';
import ReviewPanel from './ui/ReviewPanel';
import CliExportModal from './ui/CliExportModal';
import AiLabModal from './ui/AiLabModal';
import { IDLE_ANIMATION, topologyToCanvas, type AnimationState } from './ui/canvasUtils';

import { SCENARIO_PRESETS, DEFAULT_PRESET, type ScenarioPreset } from './scenarios/presets';
import { simulatePing } from './engine/simulator';
import { applyFix } from './engine/fixApplier';
import { reviewTopologyConfig, type ConfigReviewIssue } from './engine/configReviewer';
import { decodeTopologyFromHash, type SharePayload } from './engine/shareCodec';
import type { Device, DeviceType, Link, PingResult, Topology, TraceStep } from './engine/types';

const nodeTypes = { device: DeviceNode };
const edgeTypes = { packet: PacketEdge };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type FlowNode = Node<DeviceNodeData, any>;

const DEVICE_ADD_BUTTONS: Array<{ type: DeviceType; label: string; icon: typeof Monitor }> = [
  { type: 'pc', label: 'PC', icon: Monitor },
  { type: 'switch', label: 'Switch', icon: Network },
  { type: 'router', label: 'Router', icon: Router },
  { type: 'server', label: 'Server', icon: Server },
];

let deviceSeq = 100;

function makeDevice(type: DeviceType, topY = 100): Device {
  deviceSeq += 1;
  const id = `${type}-${deviceSeq}`;
  const labelMap: Record<DeviceType, string> = { pc: 'PC', switch: 'SW', router: 'R', server: 'SRV' };
  return {
    id,
    name: `${labelMap[type]}${deviceSeq}`,
    type,
    position: { x: 100 + Math.random() * 200, y: topY + 130 },
    interfaces: [{ name: 'G0/0/1', mode: type === 'switch' ? 'access' : 'routed' }],
  };
}

interface TourStep {
  label: string;
  hint: string;
}

const TOUR_STEPS: TourStep[] = [
  { label: '① 排障：R1 爆红揪出 ACL 顺序写反', hint: '发包诊断中——注意右侧逐跳面板，R1 会爆红并指出 ACL 顺序写反' },
  { label: '② 一键修复并重测：全绿通关', hint: '自动应用修复，去程 + 回程全绿，右上角拿到「已通关」徽章' },
  { label: '③ 剪断 OSPF 主链路：实时路由表重收敛', hint: '自动切断 R1 ↔ R3，R1 实时路由表改走 R2，发包自动绕行全绿通' },
  { label: '④ 导出 CLI / A4 报告 / URL 分享', hint: '导出弹窗依次展示华为、思科配置、A4 实验报告与零后端分享链接' },
  { label: '⑤ AI 建网验真：识图→引擎验真→纠错', hint: '自动跑通一次防幻觉 3 步流水线，最终停在结果页供你亲自体验' },
];

export default function App() {
  const [topology, setTopology] = useState<Topology>(DEFAULT_PRESET.topology);
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [result, setResult] = useState<PingResult | null>(null);
  const [playingIndex, setPlayingIndex] = useState(-1);
  const [anim, setAnim] = useState<AnimationState>(IDLE_ANIMATION);
  const [applying, setApplying] = useState(false);
  const [rightTab, setRightTab] = useState<'diag' | 'config' | 'review'>('diag');
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [showCli, setShowCli] = useState(false);
  const [showAiLab, setShowAiLab] = useState(false);
  // 窄屏（<1024px）响应式：侧栏改为可折叠，画布始终可见
  const [isMobile, setIsMobile] = useState<boolean>(
    () => typeof window !== 'undefined' && window.matchMedia('(max-width: 1023px)').matches,
  );
  const [mobilePanel, setMobilePanel] = useState<'left' | 'right' | null>(null);
  // 结论是否已揭晓：动画播放完毕前为 false，避免提前剧透
  const [conclusionRevealed, setConclusionRevealed] = useState(false);
  // 当前诊断的源目（自由选点 Ping）
  const [srcDeviceId, setSrcDeviceId] = useState<string>(DEFAULT_PRESET.srcDeviceId);
  const [dstIp, setDstIp] = useState<string>(DEFAULT_PRESET.dstIp);
  // 当前选中场景
  const [activeScenarioId, setActiveScenarioId] = useState<string>(DEFAULT_PRESET.id);
  // 通关徽章
  const [cleared, setCleared] = useState<Set<string>>(new Set());
  // 30 秒体验导览
  const [tourActive, setTourActive] = useState(false);
  const [tourIdx, setTourIdx] = useState(-1);
  // AI 建网弹窗是否需要「打开即自动跑流水线」（导览 Step 4 用）
  const [aiLabAutoRun, setAiLabAutoRun] = useState(false);
  // 分享链接 / JSON 导入后的可关闭轻量提示
  const [shareNotice, setShareNotice] = useState<string | null>(null);
  // 诊断动画定时器（runDiagnosis 专属）
  const diagTimersRef = useRef<number[]>([]);
  // React Flow 实例（新增设备后自动 fitView）
  const rfInstanceRef = useRef<ReactFlowInstance | null>(null);
  // 30 秒导览定时器（startTour 专属，绝不能被诊断动画误清）
  const tourTimersRef = useRef<number[]>([]);
  // 供定时器回调读取最新场景 id
  const activeScenarioIdRef = useRef<string>(activeScenarioId);
  activeScenarioIdRef.current = activeScenarioId;

  // 初始化画布
  useEffect(() => {
    const canvas = topologyToCanvas(topology);
    setNodes(canvas.nodes);
    setEdges(canvas.edges);
  }, [topology, setNodes, setEdges]);

  // 同步设备状态到节点 data
  useEffect(() => {
    setNodes((nds) =>
      nds.map((node) => {
        const device = topology.devices.find((d) => d.id === node.id);
        if (!device) return node;
        const status = anim.deviceStatus[device.id] ?? 'idle';
        return {
          ...node,
          data: { ...node.data, device, status, bubble: anim.bubbles[device.id] },
        };
      }),
    );
  }, [topology, anim, setNodes]);

  // 页面首次加载：地址栏若带有效的 #topo= 分享片段，自动还原拓扑（含断线状态与源目 IP）
  useEffect(() => {
    let cancelled = false;
    const hash = window.location.hash;
    if (!hash || !hash.includes('topo=')) return;
    void decodeTopologyFromHash(hash).then((payload) => {
      if (cancelled || !payload) return;
      const topo = payload.topology;
      setTopology(topo);
      setResult(null);
      setAnim(IDLE_ANIMATION);
      setPlayingIndex(-1);
      setConclusionRevealed(false);
      setSelectedDeviceId(null);
      setActiveScenarioId('custom');
      setSrcDeviceId(
        payload.srcDeviceId && topo.devices.some((d) => d.id === payload.srcDeviceId)
          ? payload.srcDeviceId
          : (topo.devices[0]?.id ?? ''),
      );
      if (payload.dstIp) setDstIp(payload.dstIp);
      setShareNotice('已从分享链接加载拓扑');
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // 监听视口宽度，驱动窄屏响应式布局
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1023px)');
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  const clearDiagTimers = useCallback(() => {
    diagTimersRef.current.forEach((t) => window.clearTimeout(t));
    diagTimersRef.current = [];
  }, []);

  const clearTourTimers = useCallback(() => {
    tourTimersRef.current.forEach((t) => window.clearTimeout(t));
    tourTimersRef.current = [];
  }, []);

  // 一键「断线 / 恢复」：切换链路 disabled 并清空过期的诊断高亮，方便立即重测
  const handleToggleLinkDisabled = useCallback(
    (linkId: string) => {
      clearDiagTimers();
      setTopology((prev) => ({
        ...prev,
        links: prev.links.map((link) =>
          link.id === linkId ? { ...link, disabled: link.disabled !== true } : link,
        ),
      }));
      setResult(null);
      setAnim(IDLE_ANIMATION);
      setPlayingIndex(-1);
      setConclusionRevealed(false);
    },
    [clearDiagTimers],
  );

  // 同步包点状态、断线状态与断线按钮到边 data
  useEffect(() => {
    setEdges((eds) =>
      eds.map((edge) => {
        const packet = anim.packets[edge.id];
        const base = (edge.data ?? {}) as PacketEdgeData;
        const disabled = topology.links.some((link) => link.id === edge.id && link.disabled === true);
        return {
          ...edge,
          data: {
            ...base,
            disabled,
            onToggleDisabled: handleToggleLinkDisabled,
            packetDir: packet?.dir,
            packetLabel: packet?.label,
            stroke: packet ? (packet.dir === 'forward' ? '#2563EB' : '#10B981') : '#94A3B8',
            strokeWidth: packet ? 2.5 : 1.5,
          },
        };
      }),
    );
  }, [anim, topology, handleToggleLinkDisabled, setEdges]);

  // 根据已播放到第几跳，计算节点/连线/包点高亮状态
  const computeStateUpTo = (steps: TraceStep[], upToIndex: number, topo: Topology): AnimationState => {
    const deviceStatus: AnimationState['deviceStatus'] = {};
    const edgeStatus: AnimationState['edgeStatus'] = {};
    const bubbles: AnimationState['bubbles'] = {};
    const packets: AnimationState['packets'] = {};

    for (let i = 0; i <= upToIndex && i < steps.length; i += 1) {
      const step = steps[i];
      if (step.status === 'drop') {
        deviceStatus[step.deviceId] = 'drop';
        bubbles[step.deviceId] = step.humanSummary;
      } else if (step.status === 'delivered') {
        deviceStatus[step.deviceId] = 'delivered';
      } else if (step.status === 'pass') {
        deviceStatus[step.deviceId] = 'pass';
      }
    }

    // 包点只高亮「当前跳」正在穿越的那一条连线，避免去程回程同时满屏亮
    const currentStep = steps[upToIndex];
    if (currentStep && currentStep.status !== 'drop') {
      const linkId = findLinkForStep(topo, currentStep);
      if (linkId) {
        packets[linkId] = {
          dir: currentStep.direction,
          label: currentStep.direction === 'forward' ? 'ICMP Req' : 'ICMP Reply',
        };
      }
    }
    return { deviceStatus, edgeStatus, bubbles, packets };
  };

  // 发包诊断
  const runDiagnosis = useCallback(
    (topo: Topology, src: string, dst: string) => {
      clearDiagTimers();
      setAnim(IDLE_ANIMATION);
      setPlayingIndex(-1);
      setConclusionRevealed(false);
      const r = simulatePing(topo, src, dst);
      setResult(r);
      setRightTab('diag');

      // 逐跳播放动画
      r.steps.forEach((_step, idx) => {
        const t = window.setTimeout(() => {
          setPlayingIndex(idx);
          setAnim(computeStateUpTo(r.steps, idx, topo));
        }, 600 * (idx + 1));
        diagTimersRef.current.push(t);
      });

      // 全部结束：停掉包点，并揭晓最终结论
      const endT = window.setTimeout(() => {
        setPlayingIndex(-1);
        setAnim((prev) => ({ ...prev, packets: {} }));
        setConclusionRevealed(true);
        // 手机端：动画播完、结论揭晓时自动展开诊断面板，让用户紧接着看到结论与一键修复
        if (isMobile) setMobilePanel('right');
        // 闯关场景：修复后 Ping 通则授予通关徽章
        if (r.success) {
          setCleared((prev) => {
            if (prev.has(activeScenarioIdRef.current)) return prev;
            const next = new Set(prev);
            next.add(activeScenarioIdRef.current);
            return next;
          });
        }
      }, 600 * (r.steps.length + 1));
      diagTimersRef.current.push(endT);
    },
    [clearDiagTimers, isMobile],
  );

  // 一键修复并重测
  const handleApplyFix = useCallback(
    (step: TraceStep) => {
      if (!step.fixSuggestion) return;
      setApplying(true);
      clearDiagTimers();
      const next = applyFix(topology, step.fixSuggestion);
      setTopology(next);
      // 等拓扑更新完再重测
      const t = window.setTimeout(() => {
        runDiagnosis(next, srcDeviceId, dstIp);
        setApplying(false);
      }, 50);
      diagTimersRef.current.push(t);
    },
    [topology, runDiagnosis, srcDeviceId, dstIp, clearDiagTimers],
  );

  // 切换到某个预设场景（自动填入预设源目；重置时自动恢复所有被断开的链路）
  const applyScenario = (preset: ScenarioPreset) => {
    clearDiagTimers();
    setTopology({
      ...preset.topology,
      links: preset.topology.links.map((link) => ({ ...link, disabled: false })),
    });
    setResult(null);
    setAnim(IDLE_ANIMATION);
    setPlayingIndex(-1);
    setConclusionRevealed(false);
    setSelectedDeviceId(null);
    setActiveScenarioId(preset.id);
    setSrcDeviceId(preset.srcDeviceId);
    setDstIp(preset.dstIp);
  };

  // 导入拓扑 JSON：还原到主画布
  const handleImportTopology = (payload: SharePayload) => {
    clearDiagTimers();
    setTopology(payload.topology);
    setResult(null);
    setAnim(IDLE_ANIMATION);
    setPlayingIndex(-1);
    setConclusionRevealed(false);
    setSelectedDeviceId(null);
    setActiveScenarioId('custom');
    setSrcDeviceId(
      payload.srcDeviceId && payload.topology.devices.some((d) => d.id === payload.srcDeviceId)
        ? payload.srcDeviceId
        : (payload.topology.devices[0]?.id ?? ''),
    );
    if (payload.dstIp) setDstIp(payload.dstIp);
    setShareNotice('已从 JSON 文件导入拓扑');
  };

  // AI 验真弹窗：把某套拓扑加载到主画布
  const handleLoadTopology = (topo: Topology, src: string, dst: string) => {
    clearDiagTimers();
    setTopology(topo);
    setResult(null);
    setAnim(IDLE_ANIMATION);
    setPlayingIndex(-1);
    setConclusionRevealed(false);
    setActiveScenarioId('custom');
    setSrcDeviceId(src);
    setDstIp(dst);
    setShowAiLab(false);
  };

  // 重置场景
  const handleReset = () => {
    const preset = SCENARIO_PRESETS.find((p) => p.id === activeScenarioId) ?? DEFAULT_PRESET;
    applyScenario(preset);
  };

  // 新增设备
  const handleAddDevice = (type: DeviceType) => {
    // 取当前节点最大 y，向下方空白区偏移，避免压住连线中心
    const maxY = topology.devices.reduce((acc, d) => Math.max(acc, d.position.y), 0);
    const device = makeDevice(type, maxY);
    setTopology((prev) => ({ ...prev, devices: [...prev.devices, device] }));
    // 等新节点写入画布后自动缩放视野，避免其掉出可视区
    window.setTimeout(() => rfInstanceRef.current?.fitView({ padding: 0.18 }), 0);
  };

  // 拉线连接
  const onConnect = useCallback(
    (conn: Connection) => {
      setEdges((eds) =>
        addEdge(
          { ...conn, label: 'auto', style: { stroke: '#94A3B8', strokeWidth: 1.5 } },
          eds,
        ),
      );
      // 同步回 topology.links
      setTopology((prev) => {
        const sourceDevice = prev.devices.find((d) => d.id === conn.source);
        const targetDevice = prev.devices.find((d) => d.id === conn.target);
        if (!sourceDevice || !targetDevice) return prev;
        const srcPort = nextPort(sourceDevice);
        const dstPort = nextPort(targetDevice);
        return {
          ...prev,
          links: [
            ...prev.links,
            {
              id: `L-${Date.now()}`,
              source: { deviceId: conn.source, port: srcPort },
              target: { deviceId: conn.target, port: dstPort },
            },
          ],
          devices: prev.devices.map((d) => {
            if (d.id === sourceDevice.id && !d.interfaces.some((i) => i.name === srcPort)) {
              return { ...d, interfaces: [...d.interfaces, { name: srcPort, mode: d.type === 'switch' ? 'access' : 'routed' }] };
            }
            if (d.id === targetDevice.id && !d.interfaces.some((i) => i.name === dstPort)) {
              return { ...d, interfaces: [...d.interfaces, { name: dstPort, mode: d.type === 'switch' ? 'access' : 'routed' }] };
            }
            return d;
          }),
        };
      });
    },
    [setEdges, setTopology],
  );

  // 节点点击选中
  const onNodeClick = useCallback((_: unknown, node: FlowNode) => {
    setSelectedDeviceId(node.id);
    setRightTab('config');
  }, []);

  const selectedDevice = useMemo(
    () => topology.devices.find((d) => d.id === selectedDeviceId) ?? null,
    [topology, selectedDeviceId],
  );

  const updateSelectedDevice = useCallback(
    (next: Device) => {
      setTopology((prev) => ({
        ...prev,
        devices: prev.devices.map((d) => (d.id === next.id ? next : d)),
      }));
    },
    [],
  );

  // 配置 Code Review：拓扑一变就重新静态审查，Tab 角标实时刷新
  const reviewReport = useMemo(() => reviewTopologyConfig(topology), [topology]);

  // CLI 写配置命令：同步画布拓扑，并清掉过期的诊断高亮，方便立即重测
  const handleUpdateTopology = useCallback(
    (next: Topology) => {
      clearDiagTimers();
      setTopology(next);
      setResult(null);
      setAnim(IDLE_ANIMATION);
      setPlayingIndex(-1);
      setConclusionRevealed(false);
    },
    [clearDiagTimers],
  );

  // 点击审查问题卡片：选中对应设备并切到「设备配置」Tab
  const handleSelectIssue = useCallback((issue: ConfigReviewIssue) => {
    setSelectedDeviceId(issue.deviceId);
    setRightTab('config');
  }, []);

  const activePreset = SCENARIO_PRESETS.find((p) => p.id === activeScenarioId);

  // ============================================================
  // 30 秒体验自动导览
  // ============================================================
  const stopTour = useCallback(() => {
    clearTourTimers();
    clearDiagTimers();
    setTourActive(false);
    setTourIdx(-1);
    setAiLabAutoRun(false);
  }, [clearTourTimers, clearDiagTimers]);

  const startTour = useCallback(() => {
    // Step 0：先回到默认故障场景，保证有「R1 爆红」效果
    const preset = DEFAULT_PRESET;
    applyScenario(preset);
    setTourActive(true);
    setTourIdx(0);

    // 等场景切换完成后再触发诊断
    const t1 = window.setTimeout(() => {
      runDiagnosis(preset.topology, preset.srcDeviceId, preset.dstIp);
    }, 350);
    tourTimersRef.current.push(t1);

    // Step 1：等发包动画结束 → 自动一键修复并重测
    const t2 = window.setTimeout(() => {
      setTourIdx(1);
      // 手动模拟「一键修复」
      const r = simulatePing(preset.topology, preset.srcDeviceId, preset.dstIp);
      if (r.failure?.fixSuggestion) {
        const next = applyFix(preset.topology, r.failure.fixSuggestion);
        setTopology(next);
        const innerT = window.setTimeout(() => {
          runDiagnosis(next, preset.srcDeviceId, preset.dstIp);
        }, 200);
        tourTimersRef.current.push(innerT);
      }
    }, 6000);
    tourTimersRef.current.push(t2);

    // Step 2：切到 OSPF 三角拓扑 → 剪断 R1 ↔ R3 → 选中 R1 看实时路由表重收敛 → 发包绕行 R2
    const t3 = window.setTimeout(() => {
      setTourIdx(2);
      const ospf = SCENARIO_PRESETS.find((p) => p.id === 'teach-ospf') ?? DEFAULT_PRESET;
      applyScenario(ospf);
      const cutTopo: Topology = {
        ...ospf.topology,
        links: ospf.topology.links.map((link) => (isR1R3Link(link) ? { ...link, disabled: true } : link)),
      };
      // 先让画布切到 OSPF 拓扑，再剪断主链路并选中 R1 展示 RIB
      const cutT = window.setTimeout(() => {
        setTopology(cutTopo);
        setSelectedDeviceId('r1');
        setRightTab('config');
      }, 500);
      tourTimersRef.current.push(cutT);

      const diagT = window.setTimeout(() => {
        runDiagnosis(cutTopo, ospf.srcDeviceId, ospf.dstIp);
      }, 2500);
      tourTimersRef.current.push(diagT);
    }, 12000);
    tourTimersRef.current.push(t3);

    // Step 3：打开导出弹窗（自动轮播 华为 / 思科 / A4 报告 / URL 分享）
    const t4 = window.setTimeout(() => {
      setTourIdx(3);
      setShowCli(true);
    }, 21000);
    tourTimersRef.current.push(t4);

    // Step 4：关闭导出弹窗 → 打开 AI 建网弹窗（自动跑流水线）
    const t5 = window.setTimeout(() => {
      setShowCli(false);
      setTourIdx(4);
      setAiLabAutoRun(true);
      setShowAiLab(true);
    }, 30000);
    tourTimersRef.current.push(t5);
  }, [runDiagnosis, applyScenario]);

  // AI 建网弹窗外关时自动结束 tour
  useEffect(() => {
    if (!showAiLab && tourActive && tourIdx >= TOUR_STEPS.length - 1) {
      stopTour();
    }
  }, [showAiLab, tourActive, tourIdx, stopTour]);

  const progressPct = tourActive && tourIdx >= 0 ? Math.round(((tourIdx + 1) / TOUR_STEPS.length) * 100) : 0;

  return (
    <div className="flex h-screen flex-col bg-canvas text-ink">
      {/* 顶部栏 */}
      <header className="flex min-h-12 flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-line bg-surface px-3 py-2 shadow-xs">
        <div className="flex items-center gap-2 shrink-0">
          <div className="flex h-6 w-6 items-center justify-center rounded bg-brand text-white">
            <Network size={14} />
          </div>
          <span className="text-sm font-semibold whitespace-nowrap">NetLab AI · 拓扑诊所</span>
        </div>

        {/* 场景分组下拉 */}
        <select
          value={activeScenarioId}
          onChange={(e) => {
            const preset = SCENARIO_PRESETS.find((p) => p.id === e.target.value);
            if (preset) applyScenario(preset);
          }}
          className="max-w-[230px] truncate rounded border border-line bg-white px-1.5 py-1 text-[11px] text-ink-muted focus:border-brand focus:outline-none"
        >
          <optgroup label="教学实验">
            {SCENARIO_PRESETS.filter((p) => p.category === 'teaching').map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </optgroup>
          <optgroup label="断网救火闯关">
            {SCENARIO_PRESETS.filter((p) => p.category === 'troubleshoot').map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </optgroup>
          <option value="custom">✨ AI / 自定义拓扑</option>
        </select>

        {/* 通关徽章 */}
        {activeScenarioId !== 'custom' && cleared.has(activeScenarioId) && (
          <span className="flex items-center gap-1 rounded-full bg-ok-soft px-2 py-0.5 text-[10px] font-semibold text-ok-deep shrink-0">
            <Award size={11} /> 已通关
          </span>
        )}

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {tourActive ? (
            <button
              onClick={stopTour}
              className="flex items-center gap-1.5 whitespace-nowrap rounded border border-danger bg-danger-soft px-2.5 py-1.5 text-xs font-semibold text-danger-deep hover:bg-danger hover:text-white"
            >
              <Square size={12} /> 停止 / 接管
            </button>
          ) : (
            <button
              onClick={startTour}
              className="flex items-center gap-1.5 whitespace-nowrap rounded border border-warn bg-warn-soft px-2.5 py-1.5 text-xs font-semibold text-ink hover:bg-warn hover:text-white"
            >
              <Clapperboard size={12} /> 30 秒体验
            </button>
          )}
          <button
            onClick={() => { setAiLabAutoRun(false); setShowAiLab(true); }}
            className="flex items-center gap-1.5 whitespace-nowrap rounded border border-brand bg-brand-soft px-2.5 py-1.5 text-xs font-semibold text-brand hover:bg-brand-hover hover:text-white"
          >
            <Sparkles size={12} /> AI 建网验真
          </button>
          <button
            onClick={() => runDiagnosis(topology, srcDeviceId, dstIp)}
            className="flex items-center gap-1.5 whitespace-nowrap rounded bg-brand px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-hover"
          >
            <Play size={12} /> 发包诊断
          </button>
          <button
            onClick={handleReset}
            className="flex items-center gap-1.5 whitespace-nowrap rounded border border-line bg-white px-2.5 py-1.5 text-xs text-ink-muted hover:border-brand hover:text-brand"
          >
            <RotateCcw size={12} /> 重置
          </button>
          <button
            onClick={() => setShowCli(true)}
            className="flex items-center gap-1.5 whitespace-nowrap rounded border border-line bg-white px-2.5 py-1.5 text-xs text-ink-muted hover:border-brand hover:text-brand"
          >
            <Download size={12} /> 导出 / 报告
          </button>
        </div>
      </header>

      {/* 分享链接 / JSON 导入提示：可关闭的轻量提示条 */}
      {shareNotice && (
        <div className="flex items-center gap-2 border-b border-brand bg-brand-soft px-4 py-1.5 text-[11px] text-ink">
          <span>{shareNotice}</span>
          <button
            onClick={() => setShareNotice(null)}
            aria-label="关闭提示"
            className="ml-auto text-ink-muted hover:text-ink"
          >
            <X size={12} />
          </button>
        </div>
      )}

      {/* 30 秒体验进度条 */}
      {tourActive && tourIdx >= 0 && (
        <div className="border-b border-warn bg-warn-soft px-4 py-1.5">
          <div className="mb-1 flex items-center gap-2 text-[11px]">
            <span className="font-semibold text-ink">▶ {TOUR_STEPS[tourIdx].label}</span>
            <span className="text-ink-muted">· {TOUR_STEPS[tourIdx].hint}</span>
            <span className="ml-auto font-mono text-[10px] text-ink-faint">{progressPct}%</span>
          </div>
          <div className="h-1 overflow-hidden rounded bg-line">
            <div className="h-full bg-warn transition-all" style={{ width: `${progressPct}%` }} />
          </div>
        </div>
      )}

      <div className={`flex flex-1 overflow-hidden ${isMobile ? 'flex-col' : ''}`}>
        {/* 移动端侧栏切换工具栏 */}
        {isMobile && (
          <div className="flex shrink-0 gap-1.5 border-b border-line bg-surface p-2">
            <button
              onClick={() => setMobilePanel((p) => (p === 'left' ? null : 'left'))}
              className={`flex-1 rounded border px-2 py-1.5 text-xs font-semibold ${mobilePanel === 'left' ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-white text-ink-muted'}`}
            >
              添加设备 / 拓扑
            </button>
            <button
              onClick={() => setMobilePanel((p) => (p === 'right' ? null : 'right'))}
              className={`flex-1 rounded border px-2 py-1.5 text-xs font-semibold ${mobilePanel === 'right' ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-white text-ink-muted'}`}
            >
              诊断 / 配置 / 审查
            </button>
          </div>
        )}

        {/* 左侧栏 */}
        <aside className={`${!isMobile || mobilePanel === 'left' ? 'flex flex-col' : 'hidden'} gap-3 border-line bg-surface ${isMobile ? 'max-h-[45vh] min-h-[200px] w-full overflow-y-auto border-b p-3' : 'w-[220px] shrink-0 border-r p-3'}`}>
          <div>
            <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-ink-faint">添加设备</div>
            <div className="grid grid-cols-2 gap-1.5">
              {DEVICE_ADD_BUTTONS.map(({ type, label, icon: Icon }) => (
                <button
                  key={type}
                  onClick={() => handleAddDevice(type)}
                  className="flex items-center gap-1 rounded border border-line bg-white px-2 py-1.5 text-[11px] text-ink-muted hover:border-brand hover:text-brand"
                >
                  <Icon size={12} /> {label}
                </button>
              ))}
            </div>
          </div>

          {/* 自由选点 Ping */}
          <div className="rounded-lg border border-line bg-canvas p-2.5">
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-ink-faint">自由选点 Ping</div>
            <label className="mb-1 block">
              <span className="mb-0.5 block text-[10px] text-ink-faint">源设备</span>
              <select
                value={srcDeviceId}
                onChange={(e) => setSrcDeviceId(e.target.value)}
                className="w-full rounded border border-line bg-white px-1.5 py-1 text-[11px] text-ink focus:border-brand focus:outline-none"
              >
                {topology.devices.map((d) => (
                  <option key={d.id} value={d.id}>{d.name} ({d.id})</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-0.5 block text-[10px] text-ink-faint">目标 IP</span>
              <input
                value={dstIp}
                onChange={(e) => setDstIp(e.target.value)}
                className="w-full rounded border border-line bg-white px-1.5 py-1 font-mono text-[11px] tabular-nums text-ink focus:border-brand focus:outline-none"
              />
            </label>
          </div>

          <div className="rounded-lg border border-line bg-canvas p-2.5">
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-ink-faint">当前任务</div>
            {activePreset ? (
              activePreset.brief.map((line, i) => (
                <p key={i} className="mt-1 text-[11px] leading-snug text-ink-muted">
                  {line}
                </p>
              ))
            ) : (
              <p className="mt-1 text-[11px] leading-snug text-ink-muted">
                当前为 AI 建网验真或手动搭建的自定义拓扑，可点击「▶ 发包诊断」或「导出 / 报告」测试。
              </p>
            )}
          </div>
        </aside>

        {/* 中间画布 */}
        <main className={`relative flex-1 overflow-hidden ${isMobile ? 'min-h-[40vh]' : ''}`}>
          <ReactFlow
            nodes={nodes as unknown as Node[]}
            edges={edges}
            onNodesChange={onNodesChange as unknown as Parameters<typeof ReactFlow>[0]['onNodesChange']}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onNodeClick={onNodeClick as unknown as Parameters<typeof ReactFlow>[0]['onNodeClick']}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onInit={(inst) => { rfInstanceRef.current = inst; }}
            fitView
            fitViewOptions={{ padding: 0.18 }}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color="#CBD5E1" />
            <Controls position="bottom-left" />
          </ReactFlow>
        </main>

        {/* 右侧面板 */}
        <aside className={`${!isMobile || mobilePanel === 'right' ? 'flex flex-col' : 'hidden'} border-line bg-surface ${isMobile ? 'max-h-[45vh] min-h-[200px] w-full border-t' : 'w-[340px] shrink-0 border-l'}`}>
          <div className="flex border-b border-line">
            <button
              onClick={() => setRightTab('diag')}
              className={`flex-1 py-2 text-xs ${rightTab === 'diag' ? 'border-b-2 border-brand font-semibold text-brand' : 'text-ink-muted'}`}
            >
              逐跳诊断
            </button>
            <button
              onClick={() => setRightTab('config')}
              className={`flex-1 py-2 text-xs ${rightTab === 'config' ? 'border-b-2 border-brand font-semibold text-brand' : 'text-ink-muted'}`}
            >
              设备配置
            </button>
            <button
              onClick={() => setRightTab('review')}
              className={`flex min-w-0 flex-1 items-center justify-center gap-1 py-2 text-xs ${rightTab === 'review' ? 'border-b-2 border-brand font-semibold text-brand' : 'text-ink-muted'}`}
            >
              <span className="whitespace-nowrap">配置审查</span>
              {reviewReport.counts.critical > 0 && (
                <span className="shrink-0 rounded-full bg-danger px-1 font-mono text-[9px] font-semibold tabular-nums text-white">
                  {reviewReport.counts.critical}
                </span>
              )}
              {reviewReport.counts.warning > 0 && (
                <span className="shrink-0 rounded-full bg-warn px-1 font-mono text-[9px] font-semibold tabular-nums text-ink">
                  {reviewReport.counts.warning}
                </span>
              )}
            </button>
          </div>
          <div className="flex-1 overflow-hidden">
            {rightTab === 'diag' ? (
              <DiagnosticPanel result={result} playingIndex={playingIndex} conclusionRevealed={conclusionRevealed} onApplyFix={handleApplyFix} applying={applying} />
            ) : rightTab === 'review' ? (
              <ReviewPanel report={reviewReport} onSelectIssue={handleSelectIssue} />
            ) : (
              <ConfigPanel
                device={selectedDevice}
                topology={topology}
                onChange={updateSelectedDevice}
                onUpdateTopology={handleUpdateTopology}
              />
            )}
          </div>
        </aside>
      </div>

      {showCli && (
        <CliExportModal
          topology={topology}
          result={result}
          scenarioBrief={activePreset?.brief}
          scenarioName={activePreset?.name}
          srcDeviceId={srcDeviceId}
          dstIp={dstIp}
          onImportTopology={handleImportTopology}
          autoCycleTabs={tourActive && tourIdx === 3}
          onClose={() => setShowCli(false)}
        />
      )}
      {showAiLab && (
        <AiLabModal
          onClose={() => { setShowAiLab(false); setAiLabAutoRun(false); }}
          onLoadTopology={handleLoadTopology}
          autoRunOnOpen={aiLabAutoRun}
        />
      )}
    </div>
  );
}

// ---- helpers ----
/** 场景 ④ OSPF 三角拓扑里的 R1 ↔ R3 主链路（导览 Step 3 自动剪断它） */
function isR1R3Link(link: Link): boolean {
  return (
    (link.source.deviceId === 'r1' && link.target.deviceId === 'r3') ||
    (link.source.deviceId === 'r3' && link.target.deviceId === 'r1')
  );
}

/** 为一跳诊断明细匹配它正在穿越的物理连线 id（用设备 + 出端口反查 link） */
function findLinkForStep(topo: Topology, step: TraceStep): string | undefined {
  const port = step.outPort ?? step.inPort;
  if (!port) return undefined;
  const link = topo.links.find(
    (l) =>
      (l.source.deviceId === step.deviceId && l.source.port === port) ||
      (l.target.deviceId === step.deviceId && l.target.port === port),
  );
  return link?.id;
}

function nextPort(device: Device): string {
  for (let i = 1; i <= 24; i += 1) {
    const name = `G0/0/${i}`;
    if (!device.interfaces.some((iface) => iface.name === name)) return name;
  }
  return `G0/0/99`;
}
