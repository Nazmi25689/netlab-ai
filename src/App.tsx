import { CourseCheck } from './ui/CourseCheck';
import { currentPage, go, LearningHome } from './ui/LearningHome';
import { readDraft, useCanvasDraft } from './ui/useCanvasDraft';
import { House, Undo2, Redo2 } from 'lucide-react';
import { CampusLab } from './ui/CampusLab';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  ReactFlow,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
  type ReactFlowInstance,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Play, RotateCcw, Download, Monitor, Network, Router, Server, Sparkles, Award, Clapperboard, Square, X, Lightbulb, Wrench, CheckCircle2, GraduationCap } from 'lucide-react';

import DeviceNode, { type DeviceNodeData } from './ui/DeviceNode';
import PacketEdge, { type PacketEdgeData } from './ui/PacketEdge';
import DiagnosticPanel from './ui/DiagnosticPanel';
import ConfigPanel from './ui/ConfigPanel';
import ReviewPanel from './ui/ReviewPanel';
import CliExportModal from './ui/CliExportModal';
import AiLabModal, { type HunterAnswerPayload } from './ui/AiLabModal';
import LearningProfileModal from './ui/LearningProfileModal';
import DefenseModal from './ui/DefenseModal';
import { IDLE_ANIMATION, nextPort, pickConnectPort, topologyToCanvas, updateDevicePorts, type AnimationState } from './ui/canvasUtils';

import { SCENARIO_PRESETS, DEFAULT_PRESET, grantsClearance, type ScenarioPreset } from './scenarios/presets';
import { simulatePing } from './engine/simulator';
import { applyFix } from './engine/fixApplier';
import { reviewTopologyConfig, type ConfigReviewIssue } from './engine/configReviewer';
import { decodeTopologyFromHash, type SharePayload } from './engine/shareCodec';
import {
  DEFAULT_EXAM_SEED,
  emptyExamSession,
  endExamSession,
  injectRandomFaults,
  markExamPassRecorded,
  removesExamDevice,
  revealNextHint,
  submitExam,
  type ExamGrade,
  type ExamSession,
  type InjectedExam,
} from './engine/faultInjector';
import {
  diagnosisMistakeOf,
  dimensionOfFaultKind,
  recordIrrelevantClick,
  recordMistake,
  recordSuccess,
  type MistakeRecord,
  type SkillDimension,
} from './engine/learningProfile';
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
  { label: '① 宿舍 ACL 爆红排障', hint: '发包诊断中——右侧逐跳面板里 R1 爆红，指出 ACL 3000 顺序写反' },
  { label: '② 一键修复通关', hint: '自动应用修复，去程 + 回程全绿，顶栏亮起「已通关」徽章' },
  { label: '③ OSPF 断线重收敛 + 实时 RIB', hint: '剪断 R1 ↔ R3 主链路，R1 实时路由表改走 R2，发包自动绕行全绿' },
  { label: '④ 配置 Code Review 跳设备 + CLI 查表', hint: '静态审查逐条列坑，点问题卡片直达设备，并在 CLI 终端里 display 查表' },
  { label: '⑤ AI 建网验真 / 幻觉猎手', hint: '识图 → 引擎验真 → 自动纠错 3 步流水线，随后切到幻觉猎手挑战题' },
  { label: '⑥ 错题画像与导出 A4 报告', hint: '5 维能力雷达 + 错题回放，最后导出 A4 实验报告' },
];

export default function App() {
  const [page, setPage] = useState(currentPage);
  const [speed, setSpeed] = useState(600);
  const [lab, setLab] = useState(false);
  const [initial] = useState(() => readDraft());
  const [topology, setTopology] = useState<Topology>(initial?.topology ?? DEFAULT_PRESET.topology);
  const [demoCanvas, setDemoCanvas] = useState(false);
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [result, setResult] = useState<PingResult | null>(null);
  const [playingIndex, setPlayingIndex] = useState(-1);
  const [anim, setAnim] = useState<AnimationState>(IDLE_ANIMATION);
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
  // 最近一次诊断实际使用的源设备 / 目标 IP 与是否命中关卡验收（报告「已通关」判定的唯一依据）
  const [lastDiagnosis, setLastDiagnosis] = useState<{ srcDeviceId: string; dstIp: string; cleared: boolean } | null>(null);
  // 当前诊断的源目（自由选点 Ping）
  const [srcDeviceId, setSrcDeviceId] = useState<string>(initial?.srcDeviceId ?? DEFAULT_PRESET.srcDeviceId);
  const [dstIp, setDstIp] = useState<string>(initial?.dstIp ?? DEFAULT_PRESET.dstIp);
  // 当前选中场景
  const [activeScenarioId, setActiveScenarioId] = useState<string>(initial?.name ?? DEFAULT_PRESET.id);
  // 30 秒体验导览
  const [tourActive, setTourActive] = useState(false);
  const [tourIdx, setTourIdx] = useState(-1);
  // 导览 Step ④：跳转前高亮的那条审查问题
  const [tourHighlightIssueId, setTourHighlightIssueId] = useState<string | undefined>(undefined);
  // AI 建网弹窗是否需要「打开即自动跑流水线」（导览 Step 4 用）
  const [aiLabAutoRun, setAiLabAutoRun] = useState(false);
  // 分享链接 / JSON 导入后的可关闭轻量提示
  const [shareNotice, setShareNotice] = useState<string | null>(null);
  // ---- 第八阶段：盲排考场 / 错题画像 ----
  const [showProfile, setShowProfile] = useState(false);
  const [showDefense, setShowDefense] = useState(false);
  const [examCount, setExamCount] = useState<1 | 2>(1);
  // 考场会话：考题 + 已用提示数 + 已揭晓提示；exam 为 null 即「未开考 / 已结束」
  const [examSession, setExamSession] = useState<ExamSession>(emptyExamSession);
  const [examElapsed, setExamElapsed] = useState(0);
  const [examGrade, setExamGrade] = useState<ExamGrade | null>(null);
  const [examNotice, setExamNotice] = useState<string | null>(null);
  // 排障工具箱：一键打开选中设备的 CLI 终端并执行一条命令
  const [pendingCli, setPendingCli] = useState<{ id: number; huawei: string; cisco: string } | null>(null);
  // AI 弹窗默认 Tab 与挑战题（错题本「重做此题」用）
  const [aiLabTab, setAiLabTab] = useState<'verify' | 'hunter'>('verify');
  const [aiLabChallengeId, setAiLabChallengeId] = useState<string | undefined>(undefined);
  // 开考前保存的基线，退出考场时原样还原
  const examBaseRef = useRef<{ topology: Topology; scenarioId: string; srcDeviceId: string; dstIp: string } | null>(null);
  const examSeedRef = useRef<number>(DEFAULT_EXAM_SEED);
  const examSessionRef = useRef<ExamSession>(examSession);
  examSessionRef.current = examSession;
  const examRef = useRef<InjectedExam | null>(null);
  examRef.current = examSession.exam;
  const exam = examSession.exam;
  const examOn = exam !== null;
  const canvas = useCanvasDraft(
    { v: 1, name: activeScenarioId, topology, srcDeviceId, dstIp },
    page === 'canvas' && !examOn && !tourActive && !demoCanvas && !location.hash.startsWith('#topo='),
  );
  const topologyRef = useRef<Topology>(topology);
  topologyRef.current = topology;
  // 诊断动画定时器（runDiagnosis 专属）
  const diagTimersRef = useRef<number[]>([]);
  // React Flow 实例（新增设备后自动 fitView）
  const rfInstanceRef = useRef<ReactFlowInstance | null>(null);
  // 30 秒导览定时器（startTour 专属，绝不能被诊断动画误清）
  const tourTimersRef = useRef<number[]>([]);
  // 供定时器回调读取最新场景 id
  const activeScenarioIdRef = useRef<string>(activeScenarioId);
  activeScenarioIdRef.current = activeScenarioId;
  // 最近一次发包诊断实际使用的源设备与目标 IP（一键修复后按原目标重测）
  const lastDiagnosisRef = useRef<{ src: string; dst: string } | null>(null);
  // 自动导览期间不写错题画像（演示丢包不应污染用户真实记录）
  const tourActiveRef = useRef(false);
  tourActiveRef.current = tourActive;

  // 初始化画布
  const fitScenarioRef = useRef(false);
  useEffect(() => {
    const canvas = topologyToCanvas(topology);
    setNodes(canvas.nodes);
    setEdges(canvas.edges);
    if (fitScenarioRef.current) {
      fitScenarioRef.current = false;
      window.requestAnimationFrame(() => rfInstanceRef.current?.fitView({ padding: 0.12 }));
    }
  }, [topology, setNodes, setEdges]);

  // 窄屏展开底部面板后画布高度改变，重新容纳完整路径。
  useEffect(() => {
    if (!isMobile) return;
    const frame = window.requestAnimationFrame(() => rfInstanceRef.current?.fitView({ padding: 0.12 }));
    return () => window.cancelAnimationFrame(frame);
  }, [isMobile, mobilePanel]);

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

  const clearDiagTimers = useCallback(() => {
    diagTimersRef.current.forEach((t) => window.clearTimeout(t));
    diagTimersRef.current = [];
  }, []);

  // 清除旧诊断：停掉动画、清空结果与「本次诊断」元信息，防止过期结果 / 报告继续被引用。
  // 设备拖动不经过这里；只有影响转发的配置变更、CLI 写配置、断线、切场景 / 导入 / AI 加载才调用。
  const clearDiagnosisView = useCallback(() => {
    clearDiagTimers();
    setResult(null);
    setAnim(IDLE_ANIMATION);
    setPlayingIndex(-1);
    setConclusionRevealed(false);
    setLastDiagnosis(null);
    lastDiagnosisRef.current = null;
  }, [clearDiagTimers]);

  // 整张拓扑被替换（切场景 / 重置 / JSON 导入 / AI 加载 / 分享链接）时结束当前考题：
  // 只清考场状态，不还原开考前的基线拓扑——新拓扑是用户主动换上的，必须保留
  const endExamForTopologyReplace = useCallback(() => {
    clearDiagTimers();
    if (!examSessionRef.current.exam) return;
    examBaseRef.current = null;
    setExamSession(endExamSession(examSessionRef.current));
    setExamElapsed(0);
    setExamGrade(null);
    setExamNotice('原考题已结束：整张拓扑已被替换，需要重新出题。');
  }, [clearDiagTimers]);

  const hashLoadTokenRef = useRef(0);
  const customBaseRef = useRef<SharePayload | null>(initial?.name === 'custom' ? initial : null);

  // 监听视口宽度，驱动窄屏响应式布局
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1023px)');
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  const clearTourTimers = useCallback(() => {
    tourTimersRef.current.forEach((t) => window.clearTimeout(t));
    tourTimersRef.current = [];
  }, []);

  // 停止导览：清定时器、收进度条，保留当前画面交给用户接管；
  // 若动画还没播完（结论未揭晓），同步结束播放状态并清掉这次未完成的诊断，
  // 避免 A4 报告一直处于「播放中」被禁用，也避免把半途中断的结果写进报告。
  const stopTour = useCallback(() => {
    clearTourTimers();
    clearDiagTimers();
    if (!conclusionRevealed) clearDiagnosisView();
    tourActiveRef.current = false;
    setTourActive(false);
    setTourIdx(-1);
    setAiLabAutoRun(false);
    setTourHighlightIssueId(undefined);
  }, [clearDiagTimers, clearDiagnosisView, clearTourTimers, conclusionRevealed]);

  // 导览期间用户一旦手动操作，立即停止导览把控制权交还用户（避免定时器覆盖用户操作）
  const takeOver = useCallback(() => {
    if (tourActiveRef.current) stopTour();
  }, [stopTour]);

  const beginTopologyEdit = useCallback(() => {
    takeOver();
    setDemoCanvas(false);
    clearDiagnosisView();
    if (!examSessionRef.current.passedRecorded) setExamGrade(null);
  }, [takeOver, clearDiagnosisView]);

  // 一键「断线 / 恢复」：切换链路 disabled 并清空过期的诊断高亮，方便立即重测
  const handleToggleLinkDisabled = useCallback(
    (linkId: string) => {
      beginTopologyEdit();
      setTopology((prev) => ({
        ...prev,
        links: prev.links.map((link) =>
          link.id === linkId ? { ...link, disabled: link.disabled !== true } : link,
        ),
      }));
    },
    [beginTopologyEdit],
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
            reverse: packet?.reverse,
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
        // 盲排考场：隐藏保姆级大白话丢包气泡，留给学生自己定位
        if (!examRef.current) bubbles[step.deviceId] = step.humanSummary;
      } else if (step.status === 'delivered') {
        deviceStatus[step.deviceId] = 'delivered';
      } else if (step.status === 'pass') {
        deviceStatus[step.deviceId] = 'pass';
      }
    }

    // 包点只高亮「当前跳」正在穿越的那一条连线，避免去程回程同时满屏亮
    const currentStep = steps[upToIndex];
    if (currentStep && currentStep.status !== 'drop') {
      const link = findLinkForStep(topo, currentStep);
      if (link) {
        packets[link.id] = {
          reverse: link.target.deviceId === currentStep.deviceId,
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
      // 记住本次诊断实际使用的源目：一键修复后按原目标重测，不跟随自由选点 Ping 的后续改动
      lastDiagnosisRef.current = { src, dst };
      // 诊断开始时的场景快照：动画播放期间用户可能已经切走场景，徽章不能记到别的场景头上
      const scenarioIdAtStart = activeScenarioIdRef.current;
      const presetAtStart = SCENARIO_PRESETS.find((p) => p.id === scenarioIdAtStart);

      const r = simulatePing(topo, src, dst);
      setResult(r);
      // 结果与源目必须来自同一次运行：立即把本次源目写入报告元信息（cleared 待动画结束时再定）。
      // 否则动画播放期间导出会「源目来自上一次、逐跳证据来自这一次」混用。
      setLastDiagnosis({ srcDeviceId: src, dstIp: dst, cleared: false });
      setRightTab('diag');

      // 错题画像：只记录真实协议丢包；输入不合法（空 / 格式错误 / 超出 IPv4 范围）不算错题。
      // 盲排考场与自动导览内不记录，避免剧透 / 污染真实画像
      const mistake = diagnosisMistakeOf(r, scenarioIdAtStart !== 'custom' ? scenarioIdAtStart : undefined);
      if (mistake && !examRef.current && !tourActiveRef.current) recordMistake(mistake);

      const interval = tourActiveRef.current ? 600 : speed;
      // 逐跳播放动画
      r.steps.forEach((_step, idx) => {
        const t = window.setTimeout(() => {
          setPlayingIndex(idx);
          setAnim(computeStateUpTo(r.steps, idx, topo));
        }, interval * (idx + 1));
        diagTimersRef.current.push(t);
      });

      // 全部结束：停掉包点，并揭晓最终结论
      const endT = window.setTimeout(() => {
        setPlayingIndex(-1);
        setAnim((prev) => ({ ...prev, packets: {} }));
        setConclusionRevealed(true);
        // 手机端：动画播完、结论揭晓时自动展开诊断面板，让用户紧接着看到结论与一键修复
        if (isMobile) setMobilePanel('right');
        // 闯关场景：只有「本次成功诊断的源设备与目标 = 当前场景要求的源目」且诊断期间场景未切换，才授予通关徽章
        const cleared = grantsClearance({
          success: r.success && !examRef.current,
          preset: presetAtStart,
          scenarioIdAtStart,
          scenarioIdNow: activeScenarioIdRef.current,
          src,
          dst,
        });
        // 报告「已通关」判定与徽章一致：把本次诊断的源目与验收结果记下来，供报告引用
        setLastDiagnosis({ srcDeviceId: src, dstIp: dst, cleared });
      }, interval * (r.steps.length + 1));
      diagTimersRef.current.push(endT);
    },
    [clearDiagTimers, isMobile, speed],
  );

  // 一键修复并重测
  const handleApplyFix = useCallback(
    (step: TraceStep) => {
      if (!step.fixSuggestion || examRef.current || step !== result?.failure) return;
      takeOver();
      const next = applyFix(topology, step.fixSuggestion);
      setTopology(next);
      const pair = lastDiagnosisRef.current ?? { src: srcDeviceId, dst: dstIp };
      runDiagnosis(next, pair.src, pair.dst);
    },
    [topology, runDiagnosis, srcDeviceId, dstIp, result, takeOver],
  );

  // 切换到某个预设场景（自动填入预设源目；重置时自动恢复所有被断开的链路）
  // 整张拓扑被替换 → 原考题作废
  const applyScenario = (preset: ScenarioPreset, demo = false) => {
    setDemoCanvas(demo);
    canvas.clear();
    endExamForTopologyReplace();
    hashLoadTokenRef.current += 1;
    setShareNotice(null);
    setPendingCli(null);
    fitScenarioRef.current = true;
    clearDiagnosisView();
    setRightTab('diag');
    setTopology({
      ...preset.topology,
      links: preset.topology.links.map((link) => ({ ...link, disabled: false })),
    });
    setSelectedDeviceId(null);
    setActiveScenarioId(preset.id);
    setSrcDeviceId(preset.srcDeviceId);
    setDstIp(preset.dstIp);
  };


  // 重置场景
  const handleReset = () => {
    takeOver();
    if (exam) {
      // 保留本题及已用提示，避免把普通预设的拓扑拿来给考题评分。
      beginTopologyEdit();
      fitScenarioRef.current = true;
      setTopology({ ...exam.faultedTopology });
      setSrcDeviceId(exam.srcDeviceId);
      setDstIp(exam.dstIp);
      setSelectedDeviceId(null);
      setPendingCli(null);
      setRightTab('diag');
      return;
    }
    if (activeScenarioId === 'custom' && customBaseRef.current) {
      loadCustomTopology(customBaseRef.current);
      return;
    }
    const preset = SCENARIO_PRESETS.find((p) => p.id === activeScenarioId) ?? DEFAULT_PRESET;
    applyScenario(preset);
  };

  // 新增设备
  const handleAddDevice = (type: DeviceType) => {
    beginTopologyEdit();
    // 取当前节点最大 y，向下方空白区偏移，避免压住连线中心
    const maxY = topology.devices.reduce((acc, d) => Math.max(acc, d.position.y), 0);
    const device = makeDevice(type, maxY);
    if (topology.devices.length === 0) setSrcDeviceId(device.id);
    setTopology((prev) => ({ ...prev, devices: [...prev.devices, device] }));
    // 等新节点写入画布后自动缩放视野，避免其掉出可视区
    window.setTimeout(() => rfInstanceRef.current?.fitView({ padding: 0.18 }), 0);
  };

  // React Flow 自身只会移除画布元素。同步删除设备和相连链路，保持发包与导出一致。
  const handleDelete = ({ nodes: removedNodes, edges: removedEdges }: { nodes: Node[]; edges: Edge[] }) => {
    if (!removedNodes.length && !removedEdges.length) return;
    beginTopologyEdit();
    const deviceIds = new Set(removedNodes.map((node) => node.id));
    const linkIds = new Set(removedEdges.map((edge) => edge.id));
    const devices = topology.devices.filter((device) => !deviceIds.has(device.id));
    const links = topology.links.filter((link) => !linkIds.has(link.id) &&
      !deviceIds.has(link.source.deviceId) && !deviceIds.has(link.target.deviceId));
    setTopology({ ...topology, devices, links });
    if (selectedDeviceId && deviceIds.has(selectedDeviceId)) setSelectedDeviceId(null);
    if (deviceIds.has(srcDeviceId)) {
      const source = devices.find((device) => device.type === 'pc') ?? devices[0];
      setSrcDeviceId(source?.id ?? '');
      setShareNotice(source ? `原发包源已删除，当前源设备已切换为 ${source.name}。` : '画布已清空，请先添加设备再发包。');
    }
    // 删除原题的端点或故障设备后结束考试，避免继续对失效的路径评分。
    const session = examSessionRef.current;
    const current = session.exam;
    if (current && removesExamDevice(current, deviceIds)) {
      examBaseRef.current = null;
      setExamSession(endExamSession(session));
      setExamElapsed(0);
      setExamGrade(null);
      setExamNotice('原考题已结束：考题涉及的设备被删除，需要重新出题。');
    }
  };

  const savePositions = (moved: Node[]) => {
    takeOver();
    const positions = new Map(moved.map((node) => [node.id, node.position]));
    setTopology((prev) => ({
      ...prev,
      devices: prev.devices.map((device) => {
        const position = positions.get(device.id);
        return position ? { ...device, position: { ...position } } : device;
      }),
    }));
  };

  // 拉线连接
  const onConnect = useCallback(
    (conn: Connection) => {
      if (conn.source === conn.target) return;
      beginTopologyEdit();
      // 同步回 topology.links
      setTopology((prev) => {
        const sourceDevice = prev.devices.find((d) => d.id === conn.source);
        const targetDevice = prev.devices.find((d) => d.id === conn.target);
        if (!sourceDevice || !targetDevice) return prev;
        // 优先复用空闲接口（保留已配 IP 的接口），无空闲时才新建端口
        const srcPort = pickConnectPort(prev, sourceDevice) ?? nextPort(sourceDevice);
        const dstPort = pickConnectPort(prev, targetDevice) ?? nextPort(targetDevice);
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
    [beginTopologyEdit],
  );

  // 节点点击选中
  const onNodeClick = useCallback((_: unknown, node: FlowNode) => {
    takeOver();
    setSelectedDeviceId(node.id);
    setRightTab('config');
    if (isMobile) setMobilePanel('right');
    // 盲排考场：点开与故障无关的设备会计入错题画像；本场已通过（成绩定格）后不再记账
    const current = examRef.current;
    if (current && !examSessionRef.current.passedRecorded && !current.faults.some((fault) => fault.deviceId === node.id)) {
      const device = topologyRef.current.devices.find((item) => item.id === node.id);
      recordIrrelevantClick({
        deviceName: device?.name ?? node.id,
        dimension: dimensionOfFaultKind(current.faults[0]?.kind ?? ''),
      });
    }
  }, [takeOver, isMobile]);

  const selectedDevice = useMemo(
    () => topology.devices.find((d) => d.id === selectedDeviceId) ?? null,
    [topology, selectedDeviceId],
  );

  // 可视化表单修改设备配置：可能影响转发，须停掉旧动画并清除旧诊断，防止过期结果继续显示 / 被报告引用。
  // 接口删除 / 重命名会通过 updateDevicePorts 同步改写关联链路，避免画布连线残留。
  // 设备拖动走 React Flow 的 onNodesChange，不经由这里，不会误清诊断。
  const updateSelectedDevice = useCallback(
    (next: Device) => {
      beginTopologyEdit();
      setTopology((prev) => updateDevicePorts(prev, next));
    },
    [beginTopologyEdit],
  );

  // 配置 Code Review：拓扑一变就重新静态审查，Tab 角标实时刷新
  const reviewReport = useMemo(() => reviewTopologyConfig(topology), [topology]);

  // CLI 写配置命令：同步画布拓扑，并清掉过期的诊断高亮，方便立即重测
  const handleUpdateTopology = useCallback(
    (next: Topology) => {
      beginTopologyEdit();
      setTopology(next);
    },
    [beginTopologyEdit],
  );

  // 点击审查问题卡片：选中对应设备并切到「设备配置」Tab
  const handleSelectIssue = useCallback((issue: ConfigReviewIssue) => {
    takeOver();
    setSelectedDeviceId(issue.deviceId);
    setRightTab('config');
  }, [takeOver]);

  // ============================================================
  // 盲排故障注入考场
  // ============================================================

  // 考试计时器：过关后停表
  useEffect(() => {
    if (page !== 'canvas' || !examOn || examGrade?.passed) return undefined;
    const timer = window.setInterval(() => setExamElapsed((seconds) => seconds + 1), 1000);
    return () => window.clearInterval(timer);
  }, [examOn, examGrade?.passed, page]);

  const startExam = useCallback(
    (count: 1 | 2) => {
      takeOver();
      examSeedRef.current += 1;

      let base = topologyRef.current;
      let next = injectRandomFaults(base, count, examSeedRef.current);
      let notice: string | null = null;
      let fallbackScenarioId: string | null = null;

      // 当前拓扑本身就不通（没有任何健康通路可出题）时，退回到健康基线场景
      if (next.faults.length === 0) {
        const fallback = SCENARIO_PRESETS.find((p) => p.id === 'teach-same-cross') ?? DEFAULT_PRESET;
        base = fallback.topology;
        next = injectRandomFaults(base, count, examSeedRef.current);
        notice = `当前拓扑没有可用于出题的健康通路，已切到健康基线「${fallback.name}」出题。`;
        fallbackScenarioId = fallback.id;
      }

      if (next.faults.length === 0) {
        setExamNotice('这张拓扑里找不到可注入的隐蔽故障点，请换一个场景再试。');
        return;
      }

      if (!examBaseRef.current) {
        examBaseRef.current = {
          topology: topologyRef.current,
          scenarioId: activeScenarioIdRef.current,
          srcDeviceId,
          dstIp,
        };
      }

      fitScenarioRef.current = true;
      setPendingCli(null);
      setExamSession({ exam: next, hintCount: 0, revealed: [], passedRecorded: false });
      setExamElapsed(0);
      setExamGrade(null);
      setExamNotice(notice);
      setTopology(next.faultedTopology);
      // 备用拓扑：让场景下拉 / 场景名对齐实际考题所在的拓扑，而非开考前的旧场景
      if (fallbackScenarioId) setActiveScenarioId(fallbackScenarioId);
      setSelectedDeviceId(null);
      setSrcDeviceId(next.srcDeviceId);
      setDstIp(next.dstIp);
      clearDiagnosisView();
    },
    [takeOver, dstIp, clearDiagnosisView, srcDeviceId],
  );

  const exitExam = useCallback(() => {
    fitScenarioRef.current = true;
    setPendingCli(null);
    setSelectedDeviceId(null);
    setRightTab('diag');
    const base = examBaseRef.current;
    examBaseRef.current = null;
    setExamSession(endExamSession(examSessionRef.current));
    setExamElapsed(0);
    setExamGrade(null);
    setExamNotice(null);
    if (base) {
      setTopology(base.topology);
      setActiveScenarioId(base.scenarioId);
      setSrcDeviceId(base.srcDeviceId);
      setDstIp(base.dstIp);
    }
    clearDiagnosisView();
  }, [clearDiagnosisView]);

  // 三种导入方式共用同一套重置逻辑，取消上一张拓扑的动画和考试。
  const loadCustomTopology = useCallback((payload: SharePayload, notice?: string) => {
    takeOver();
    endExamForTopologyReplace();
    hashLoadTokenRef.current += 1;
    canvas.clear();
    setDemoCanvas(false);
    customBaseRef.current = payload;
    fitScenarioRef.current = true;
    clearDiagnosisView();
    setShowDefense(false);
    setShowAiLab(false);
    setShowCli(false);
    setPendingCli(null);
    setRightTab('diag');
    setSelectedDeviceId(null);
    setTopology({ ...payload.topology });
    setActiveScenarioId('custom');
    const devices = payload.topology.devices;
    setSrcDeviceId(devices.find((device) => device.id === payload.srcDeviceId)?.id ?? devices[0]?.id ?? '');
    setDstIp(payload.dstIp ?? '');
    setShareNotice(notice ?? null);
  }, [endExamForTopologyReplace, clearDiagnosisView, takeOver]);

  const handleImportTopology = (payload: SharePayload) => loadCustomTopology(payload, '已从 JSON 文件导入拓扑');
  const handleLoadTopology = (topology: Topology, srcDeviceId: string, dstIp: string) =>
    loadCustomTopology({ v: 1, topology, srcDeviceId, dstIp });

  const navigation = useRef({ takeOver, loadCustomTopology });
  navigation.current = { takeOver, loadCustomTopology };
  useEffect(() => {
    const loadHash = async () => {
      const token = ++hashLoadTokenRef.current;
      const hash = window.location.hash;
      const next = currentPage();
      setPage(next);
      setLab(false);
      if (next !== 'canvas') {
        navigation.current.takeOver();
        setShowCli(false);
        setShowDefense(false);
        setShowAiLab(false);
        setShowProfile(false);
      }
      if (!hash.startsWith('#topo=')) return;
      const payload = await decodeTopologyFromHash(hash);
      if (token !== hashLoadTokenRef.current) return;
      if (payload) navigation.current.loadCustomTopology(payload, '已从分享链接加载拓扑');
      else setShareNotice('分享链接无效，请检查拓扑数据。');
    };
    void loadHash();
    window.addEventListener('hashchange', loadHash);
    return () => {
      window.removeEventListener('hashchange', loadHash);
      hashLoadTokenRef.current += 1;
    };
  }, []);

  // 阶梯提示：每看一条扣 10 分，并计入错题画像的「盲排求助」；通过后不再可看（首次成绩已成定局）
  const handleRevealHint = useCallback(() => {
    const session = examSessionRef.current;
    const current = session.exam;
    if (!current || session.passedRecorded) return;
    const hint = revealNextHint(current, session.hintCount);
    if (!hint) return;
    setExamSession({
      ...session,
      hintCount: session.hintCount + 1,
      revealed: [...session.revealed, hint],
    });
    recordMistake({
      source: 'exam-hint',
      faultKind: current.faults[hint.faultIndex]?.kind,
      title: `盲排考场：查看第 ${hint.level} 级提示`,
      detail: hint.text,
    });
  }, []);

  // 提交验通：始终用本场考题保存的源设备与目标 IP 判分（自由选点 Ping 只用于排查，不参与判分）
  const handleSubmitExam = useCallback(() => {
    const session = examSessionRef.current;
    const current = session.exam;
    // 已通过 = 本场考试完成：首次成绩 / 用时 / 答案已定格，不再重复判分或被后续提示改写
    if (session.passedRecorded) return;
    const grade = submitExam(topologyRef.current, session);
    if (!grade) return;
    setExamGrade(grade);
    if (grade.passed) {
      // 同一场考试只在首次通过时写入一次成功记录，连续重复提交不重复入账
      const nextSession = markExamPassRecorded(session);
      examSessionRef.current = nextSession;
      setExamSession(nextSession);
      const dimensions = new Set<SkillDimension>(
        (current?.faults ?? []).map((fault) => dimensionOfFaultKind(fault.kind)),
      );
      dimensions.forEach((dimension) => recordSuccess(dimension));
      return;
    }
    recordMistake({
      source: 'exam-fail',
      faultKind: current?.faults[0]?.kind,
      title: '盲排考场：提交验通未通过',
      detail: grade.summary,
    });
  }, []);

  // 排障工具箱：一键打开选中设备的 CLI 终端并执行诊断命令
  const runToolboxCommand = useCallback(
    (huawei: string, cisco: string) => {
      takeOver();
      const targetId = selectedDeviceId ?? srcDeviceId;
      if (!targetId) return;
      setSelectedDeviceId(targetId);
      setRightTab('config');
      if (isMobile) setMobilePanel('right');
      setPendingCli({ id: Date.now(), huawei, cisco });
    },
    [isMobile, selectedDeviceId, srcDeviceId, takeOver],
  );

  // AI 幻觉猎手作答：答对记成功，答错自动记入错题本
  const handleHunterAnswer = useCallback((payload: HunterAnswerPayload) => {
    if (payload.correct) {
      recordSuccess(payload.dimension);
      return;
    }
    recordMistake({
      source: 'hunter',
      dimension: payload.dimension,
      title: `AI 幻觉猎手：${payload.challengeTitle}（答错）`,
      detail: `你选了设备 ${payload.guessedDeviceId} / 幻觉类型 ${payload.guessedFaultKind}。`,
      challengeId: payload.challengeId,
    });
  }, []);

  // 错题本「重做此题」：切回对应场景或幻觉猎手挑战题
  const handleRetryMistake = useCallback(
    (mistake: MistakeRecord) => {
      takeOver();
      setShowProfile(false);
      if (mistake.challengeId) {
        setAiLabTab('hunter');
        setAiLabChallengeId(mistake.challengeId);
        setAiLabAutoRun(false);
        setShowAiLab(true);
        return;
      }
      const preset = SCENARIO_PRESETS.find((p) => p.id === mistake.scenarioId);
      if (!preset) return;
      // applyScenario 会整张替换拓扑并自动结束当前考题
      applyScenario(preset);
    },
    [takeOver],
  );

  const activePreset = SCENARIO_PRESETS.find((p) => p.id === activeScenarioId);
  const natChecks = useMemo(() => {
    const check = activePreset?.natCheck;
    if (!check || examOn || !conclusionRevealed || result?.dstIp !== activePreset.dstIp) return;
    return check.sourceIds.map((id) => {
      const ping = id === result.srcDeviceId ? result : simulatePing(topology, id, activePreset.dstIp);
      const translated = ping.steps.filter((step) => step.deviceId === check.routerId)
        .map((step) => step.packetSnapshot?.natTranslated?.direction);
      return {
        name: topology.devices.find((device) => device.id === id)?.name ?? id,
        passed: ping.success && translated.includes('snat') && translated.includes('dnat'),
      };
    });
  }, [activePreset, examOn, conclusionRevealed, result, topology]);

  const cleared = lastDiagnosis?.cleared === true && !examOn &&
    (!activePreset?.natCheck || natChecks?.every((check) => check.passed) === true);

  // 盲排考场中：任务面板改用「实际考题」的源 / 目标，而不是开考前的场景简介
  const examTaskLines = useMemo(() => {
    if (!examSession.exam) return null;
    const srcName = topology.devices.find((d) => d.id === examSession.exam!.srcDeviceId)?.name ?? examSession.exam!.srcDeviceId;
    return [
      `盲排考场 · 已注入 ${examSession.exam.faults.length} 处隐蔽故障`,
      `让「${srcName}」能 Ping 通 ${examSession.exam.dstIp}，修复后点「提交验通」判分。`,
    ];
  }, [examSession.exam, topology.devices]);

  // ============================================================
  // 30 秒体验自动导览
  // ============================================================
  // 串演收尾：只清定时器，保留最后停留的弹窗交给用户继续体验
  const finishTour = useCallback(() => {
    clearTourTimers();
    tourActiveRef.current = false;
    setTourActive(false);
    setTourIdx(-1);
    setAiLabAutoRun(false);
    setTourHighlightIssueId(undefined);
  }, [clearTourTimers]);

  const startTour = useCallback(() => {
    // 开演前先清场：关掉所有弹窗，回到默认故障场景（applyScenario 会自动结束盲排考题）
    setShowCli(false);
    setShowAiLab(false);
    setShowProfile(false);
    setPendingCli(null);
    setShareNotice(null);
    setTourHighlightIssueId(undefined);
    const preset = DEFAULT_PRESET;
    applyScenario(preset, true);
    tourActiveRef.current = true;
    setTourActive(true);
    setTourIdx(0);

    const later = (fn: () => void, ms: number) => {
      const id = window.setTimeout(fn, ms);
      tourTimersRef.current.push(id);
    };

    // Step ①：宿舍 ACL 场景发包诊断，R1 爆红
    later(() => {
      runDiagnosis(preset.topology, preset.srcDeviceId, preset.dstIp);
    }, 350);

    // Step ②：自动一键修复并重测，拿到通关徽章
    later(() => {
      setTourIdx(1);
      const r = simulatePing(preset.topology, preset.srcDeviceId, preset.dstIp);
      if (!r.failure?.fixSuggestion) return;
      const next = applyFix(preset.topology, r.failure.fixSuggestion);
      setTopology(next);
      later(() => {
        runDiagnosis(next, preset.srcDeviceId, preset.dstIp);
      }, 200);
    }, 6000);

    // Step ③：OSPF 三角拓扑剪断 R1 ↔ R3 → 实时 RIB 重收敛 → 发包绕行 R2
    later(() => {
      setTourIdx(2);
      const ospf = SCENARIO_PRESETS.find((p) => p.id === 'teach-ospf') ?? DEFAULT_PRESET;
      applyScenario(ospf, true);
      const cutTopo: Topology = {
        ...ospf.topology,
        links: ospf.topology.links.map((link) => (isR1R3Link(link) ? { ...link, disabled: true } : link)),
      };
      // 先让画布切到 OSPF 拓扑，再剪断主链路并选中 R1 展示 RIB（RIB 停留 3.5 秒后再发包）
      later(() => {
        setTopology(cutTopo);
        setSelectedDeviceId('r1');
        setRightTab('config');
        if (isMobile) setMobilePanel('right');
      }, 500);
      later(() => {
        runDiagnosis(cutTopo, ospf.srcDeviceId, ospf.dstIp);
      }, 4000);
    }, 13000);

    // Step ④：配置 Code Review → 高亮问题卡片 → 跳到对应设备 → CLI 终端查表
    later(() => {
      setTourIdx(3);
      setRightTab('review');
      if (isMobile) setMobilePanel('right');
      let target: ConfigReviewIssue | undefined;
      later(() => {
        const topo = topologyRef.current;
        const issues = reviewTopologyConfig(topo).issues;
        target =
          issues.find((issue) => topo.devices.some((d) => d.id === issue.deviceId && d.type === 'router')) ??
          issues[0];
        setTourHighlightIssueId(target?.id);
      }, 1200);
      later(() => {
        const topo = topologyRef.current;
        setSelectedDeviceId(
          target?.deviceId ??
            topo.devices.find((d) => d.type === 'router')?.id ??
            topo.devices[0]?.id ??
            null,
        );
        setRightTab('config');
        setTourHighlightIssueId(undefined);
      }, 2600);
      later(() => {
        setPendingCli({ id: Date.now(), huawei: 'display ip routing-table', cisco: 'show ip route' });
      }, 5200);
    }, 25000);

    // Step ⑤：AI 建网验真 3 步流水线 → 切到 AI 幻觉猎手挑战题
    later(() => {
      setTourIdx(4);
      setAiLabAutoRun(true);
      setAiLabTab('verify');
      setAiLabChallengeId(undefined);
      setShowAiLab(true);
    }, 36000);
    later(() => {
      setAiLabTab('hunter');
    }, 43000);

    // Step ⑥：错题画像 → 导出 A4 实验报告
    later(() => {
      setTourIdx(5);
      setShowAiLab(false);
      setAiLabAutoRun(false);
      setShowProfile(true);
    }, 50000);
    later(() => {
      setShowProfile(false);
      setShowCli(true);
    }, 56000);
    later(() => {
      finishTour();
    }, 62000);
  }, [finishTour, isMobile, runDiagnosis]);

  const progressPct = tourActive && tourIdx >= 0 ? Math.round(((tourIdx + 1) / TOUR_STEPS.length) * 100) : 0;

  function openCanvas() {
    setMobilePanel(null);
    go('canvas');
  }
  function moveHistory(delta: 1 | -1) {
    const saved = canvas.step(delta);
    if (!saved) return;
    beginTopologyEdit();
    setSelectedDeviceId(null);
    setPendingCli(null);
    setTopology(saved.topology);
    setSrcDeviceId(saved.srcDeviceId ?? '');
    setDstIp(saved.dstIp ?? '');
  }

  const overlays = <>
    {showAiLab && <AiLabModal
      onClose={() => { setShowAiLab(false); setAiLabAutoRun(false); }}
      onLoadTopology={(...args) => { handleLoadTopology(...args); if (page !== 'canvas') openCanvas(); }}
      autoRunOnOpen={aiLabAutoRun} initialTab={aiLabTab} initialChallengeId={aiLabChallengeId}
      onHunterAnswer={handleHunterAnswer} />}
    {showProfile && <LearningProfileModal onClose={() => setShowProfile(false)}
      onRetry={mistake => {
        handleRetryMistake(mistake);
        if (!mistake.challengeId && page !== 'canvas') openCanvas();
      }} />}
  </>;

  if (page === 'campus' || page === 'campus-practice') {
    const fromLibrary = page === 'campus-practice';
    return <CampusLab backText={fromLibrary ? '返回厂商实训' : '返回画布'}
      close={() => go(fromLibrary ? 'vendors' : 'canvas')} />;
  }
  if (page !== 'canvas') {
    const draft = canvas.draft;
    const preset = SCENARIO_PRESETS.find(p => p.id === draft?.name);
    return <>
      <LearningHome page={page} speed={speed} changeSpeed={setSpeed}
        resume={examOn ? '盲排考场' : draft ? preset?.name ?? '自由画布' : undefined}
        onSelect={p => { applyScenario(p); openCanvas(); }}
        onStart={action => {
          if (action === 'profile') { setShowProfile(true); return; }
          if (action === 'ai') {
            setAiLabAutoRun(false);
            setAiLabTab('verify');
            setAiLabChallengeId(undefined);
            setShowAiLab(true);
            return;
          }
          openCanvas();
          if (action === 'tour') { startTour(); return; }
          if (action === 'exam') {
            if (!examOn) startExam(examCount);
            if (isMobile) setMobilePanel('left');
            return;
          }
          if (action === 'resume' && examOn) {
            if (isMobile) setMobilePanel('left');
            return;
          }
          const saved = action === 'free' ? canvas.freeDraft : draft;
          if (action !== 'blank' && saved) {
            if (saved.topology !== topology || examOn || demoCanvas) {
              loadCustomTopology(saved);
              if (saved.name && saved.name !== 'custom') setActiveScenarioId(saved.name);
            }
          } else {
            loadCustomTopology({ v: 1, topology: { devices: [], links: [] } });
            if (isMobile) setMobilePanel('left');
          }
        }} />
      {overlays}
    </>;
  }
  return (
    <div className="flex h-screen flex-col bg-canvas text-ink">
      {/* 顶部栏 */}
      <header className="flex min-h-12 flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-line bg-surface px-3 py-2 shadow-xs">
        <div className="flex items-center gap-2 shrink-0">
          <button className="flex items-center gap-1 rounded bg-brand px-2 py-1 text-xs text-white" onClick={() => { takeOver(); go('home'); }}><House size={14}/>首页</button>
          <span className="text-sm font-semibold whitespace-nowrap">NetLab AI</span>
          <span className="rounded border border-line bg-canvas px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-ink-faint">
            v5.1.1
          </span>
        </div>

        {/* 场景分组下拉 */}
        <select
          value={activeScenarioId}
          aria-label="选择实验场景"
          onChange={(e) => {
            takeOver();
            const preset = SCENARIO_PRESETS.find((p) => p.id === e.target.value);
            if (preset) {
              applyScenario(preset);
            }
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

        <button className="rounded bg-blue-600 px-2 py-1 text-xs text-white" onClick={() => { takeOver(); setLab(true); }}>⑩ 思科实训</button>
        {lab && <CampusLab close={() => setLab(false)} />}
        <button aria-label="撤销" title="撤销" disabled={!canvas.canUndo} className="p-1 disabled:opacity-30" onClick={() => moveHistory(-1)}><Undo2 size={16}/></button>
        <button aria-label="重做" title="重做" disabled={!canvas.canRedo} className="p-1 disabled:opacity-30" onClick={() => moveHistory(1)}><Redo2 size={16}/></button>
        {demoCanvas && !tourActive && <button className="text-xs text-brand" onClick={() => setDemoCanvas(false)}>保存演示画布</button>}
        {canvas.warning && <span className="text-xs text-danger">仅当前页保留，请导出 JSON</span>}
        {/* 通关徽章 */}
        {cleared && (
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
              title="6 步高光串演，约 1 分钟；期间手动操作会自动接管"
              className="flex items-center gap-1.5 whitespace-nowrap rounded border border-warn bg-warn-soft px-2.5 py-1.5 text-xs font-semibold text-ink hover:bg-warn hover:text-white"
            >
              <Clapperboard size={12} /> 60 秒体验
            </button>
          )}
          <button
            onClick={() => { takeOver(); setAiLabAutoRun(false); setAiLabTab('verify'); setAiLabChallengeId(undefined); setShowAiLab(true); }}
            className="flex items-center gap-1.5 whitespace-nowrap rounded border border-brand bg-brand-soft px-2.5 py-1.5 text-xs font-semibold text-brand hover:bg-brand-hover hover:text-white"
          >
            <Sparkles size={12} /> AI 建网验真
          </button>
          <button
            disabled={examOn}
            title={examOn ? '请先退出盲排考场' : '根据当前拓扑练习答辩与追问'}
            onClick={() => { takeOver(); setShowDefense(true); }}
            className="flex items-center gap-1.5 whitespace-nowrap rounded border border-brand bg-white px-2.5 py-1.5 text-xs font-semibold text-brand hover:bg-brand-soft disabled:cursor-not-allowed disabled:opacity-50"
          >
            <GraduationCap size={15} /> 模拟答辩
          </button>
          <button
            onClick={() => { takeOver(); setShowProfile(true); }}
            className="flex items-center gap-1 whitespace-nowrap rounded border border-line bg-white px-2 py-1.5 text-xs text-ink-muted hover:border-brand hover:text-brand"
          >
            📊 错题画像
          </button>
          <button
            disabled={!srcDeviceId}
            title={srcDeviceId ? undefined : '画布中没有可用的源设备'}
            onClick={() => { takeOver(); runDiagnosis(topology, srcDeviceId, dstIp); }}
            className="flex items-center gap-1.5 whitespace-nowrap rounded bg-brand px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50"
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
            onClick={() => { takeOver(); setShowCli(true); }}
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
          <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
            <span className="font-semibold text-ink">▶ {TOUR_STEPS[tourIdx].label}</span>
            <span className="min-w-0 break-words text-ink-muted">· {TOUR_STEPS[tourIdx].hint}</span>
            <span className="ml-auto shrink-0 font-mono text-[10px] tabular-nums text-ink-faint">
              第 {tourIdx + 1}/{TOUR_STEPS.length} 步 · {progressPct}%
            </span>
          </div>
          <div className="h-1 overflow-hidden rounded bg-line">
            <div className="h-full bg-warn transition-all" style={{ width: `${progressPct}%` }} />
          </div>
        </div>
      )}

      <div className={`flex min-h-0 flex-1 ${isMobile ? 'flex-col overflow-y-auto' : 'overflow-hidden'}`}>
        {/* 移动端侧栏切换工具栏 */}
        {isMobile && (
          <div className="flex shrink-0 gap-1.5 border-b border-line bg-surface p-2">
            <button
              onClick={() => { takeOver(); setMobilePanel((p) => (p === 'left' ? null : 'left')); }}
              className={`flex-1 rounded border px-2 py-1.5 text-xs font-semibold ${mobilePanel === 'left' ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-white text-ink-muted'}`}
            >
              添加设备 / 拓扑
            </button>
            <button
              onClick={() => { takeOver(); setMobilePanel((p) => (p === 'right' ? null : 'right')); }}
              className={`flex-1 rounded border px-2 py-1.5 text-xs font-semibold ${mobilePanel === 'right' ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-white text-ink-muted'}`}
            >
              诊断 / 配置 / 审查
            </button>
          </div>
        )}

        {/* 左侧栏 */}
        <aside className={`${!isMobile || mobilePanel === 'left' ? 'flex flex-col [&>div]:shrink-0' : 'hidden'} gap-3 border-line bg-surface ${isMobile ? 'max-h-[45vh] min-h-[200px] w-full overflow-y-auto border-b p-3' : 'w-[220px] shrink-0 overflow-y-auto border-r p-3'}`}>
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
                onChange={(e) => { takeOver(); clearDiagnosisView(); setSrcDeviceId(e.target.value); }}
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
                onChange={(e) => { takeOver(); clearDiagnosisView(); setDstIp(e.target.value); }}
                className="w-full rounded border border-line bg-white px-1.5 py-1 font-mono text-[11px] tabular-nums text-ink focus:border-brand focus:outline-none"
              />
            </label>
          </div>

          {/* 盲排故障注入考场 */}
          <div className="rounded-lg border border-line bg-canvas p-2.5">
            <div className="mb-1 flex items-center gap-1">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-ink-faint">🎲 盲排考场</span>
              <label className="ml-auto flex items-center gap-1 text-[10px] text-ink-muted">
                <input
                  type="checkbox"
                  checked={examOn}
                  onChange={(e) => { takeOver(); if (e.target.checked) startExam(examCount); else exitExam(); }}
                />
                开启
              </label>
            </div>

            {!examOn ? (
              <>
                <label className="mb-1.5 block">
                  <span className="mb-0.5 block text-[10px] text-ink-faint">难度</span>
                  <select
                    value={examCount}
                    onChange={(e) => setExamCount(Number(e.target.value) === 2 ? 2 : 1)}
                    className="w-full rounded border border-line bg-white px-1.5 py-1 text-[11px] text-ink focus:border-brand focus:outline-none"
                  >
                    <option value={1}>1 处故障</option>
                    <option value={2}>2 处复合故障</option>
                  </select>
                </label>
                <button
                  onClick={() => { takeOver(); startExam(examCount); }}
                  className="w-full rounded bg-brand px-2 py-1.5 text-[11px] font-semibold text-white hover:bg-brand-hover"
                >
                  出题并开考
                </button>
                {examNotice && (
                  <p className="mt-1.5 text-[10px] leading-snug text-danger-deep">{examNotice}</p>
                )}
              </>
            ) : (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-mono tabular-nums text-ink">
                    ⏱ {String(Math.floor(examElapsed / 60)).padStart(2, '0')}:
                    {String(examElapsed % 60).padStart(2, '0')}
                  </span>
                  <span className="font-mono text-[10px] tabular-nums text-ink-muted">
                    提示 {examSession.hintCount} / {examSession.exam?.hints.length ?? 0}
                  </span>
                </div>

                <button
                  onClick={handleRevealHint}
                  disabled={!examSession.exam || examSession.passedRecorded || examSession.hintCount >= examSession.exam.hints.length}
                  className="flex w-full items-center justify-center gap-1 rounded border border-warn bg-warn-soft px-2 py-1 text-[11px] font-semibold text-ink hover:bg-warn hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Lightbulb size={11} /> 阶梯提示（每次 -10 分）
                </button>

                <div>
                  <div className="mb-1 flex items-center gap-1 text-[10px] text-ink-faint">
                    <Wrench size={10} /> 排障工具箱（选中设备 CLI）
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {toolboxCommands(dstIp).map((command) => (
                      <button
                        key={command.label}
                        onClick={() => runToolboxCommand(command.huawei, command.cisco)}
                        className="rounded border border-line bg-white px-1.5 py-0.5 text-[10px] text-ink-muted hover:border-brand hover:text-brand"
                      >
                        {command.label}
                      </button>
                    ))}
                  </div>
                </div>

                {exam && (
                  <p className="break-words text-[11px] text-ink-muted">
                    评分路径 · {topology.devices.find((device) => device.id === exam.srcDeviceId)?.name ?? exam.srcDeviceId} → {exam.dstIp}
                  </p>
                )}
                <button
                  onClick={handleSubmitExam}
                  disabled={examSession.passedRecorded}
                  className="flex w-full items-center justify-center gap-1 rounded bg-ok px-2 py-1.5 text-[11px] font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <CheckCircle2 size={12} /> {examSession.passedRecorded ? '已完成' : '提交验通'}
                </button>

                {examGrade && (
                  <div
                    className={`rounded border p-1.5 text-[11px] leading-snug ${
                      examGrade.passed
                        ? 'border-ok bg-ok-soft text-ok-deep'
                        : 'border-danger bg-danger-soft text-danger-deep'
                    }`}
                  >
                    {examGrade.summary}
                  </div>
                )}

                {examGrade?.passed && examSession.exam && (
                  <div className="rounded border border-line bg-white p-1.5 text-[10px] leading-snug text-ink">
                    <div className="font-semibold text-ink-muted">答案揭晓</div>
                    {examSession.exam.faults.map((fault, index) => (
                      <div key={`${fault.kind}-${index}`} className="mt-0.5 break-words">
                        · {fault.title}；{fault.fixHint}
                      </div>
                    ))}
                  </div>
                )}

                {examSession.revealed.length > 0 && (
                  <ol className="space-y-1">
                    {examSession.revealed.map((hint, index) => (
                      <li
                        key={`${hint.level}-${hint.faultIndex}-${index}`}
                        className="break-words rounded border border-warn bg-warn-soft p-1.5 text-[10px] leading-snug text-ink"
                      >
                        <span className="font-mono text-ink-faint">L{hint.level}</span> {hint.text}
                      </li>
                    ))}
                  </ol>
                )}

                {examNotice && (
                  <p className="text-[10px] leading-snug text-ink-faint">{examNotice}</p>
                )}

                <button
                  onClick={exitExam}
                  className="w-full rounded border border-line bg-white px-2 py-1 text-[11px] text-ink-muted hover:border-danger hover:text-danger"
                >
                  退出考场
                </button>
              </div>
            )}
          </div>

          <div className="rounded-lg border border-line bg-canvas p-2.5">
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-ink-faint">当前任务</div>
            {examTaskLines ? (
              examTaskLines.map((line, i) => (
                <p key={i} className="mt-1 text-[11px] leading-snug text-ink-muted">
                  {line}
                </p>
              ))
            ) : activePreset ? (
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
            {!examOn && activePreset?.category === 'teaching' &&
              <CourseCheck key={activePreset.id} id={activePreset.id} tested={conclusionRevealed && !!result && !result.invalidInput}/>}
          </div>
        </aside>

        {/* 中间画布 */}
        <main className={`relative flex-1 overflow-hidden ${isMobile ? 'min-h-[120px]' : ''}`}>
          <ReactFlow
            nodes={nodes as unknown as Node[]}
            edges={edges}
            onNodesChange={onNodesChange as unknown as Parameters<typeof ReactFlow>[0]['onNodesChange']}
            onEdgesChange={onEdgesChange}
            onDelete={handleDelete}
            onNodeDragStop={(_, _node, moved) => savePositions(moved)}
            onSelectionDragStop={(_, moved) => savePositions(moved)}
            onConnect={onConnect}
            onNodeClick={onNodeClick as unknown as Parameters<typeof ReactFlow>[0]['onNodeClick']}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onInit={(inst) => { rfInstanceRef.current = inst; }}
            fitView
            fitViewOptions={{ padding: 0.18 }}
            minZoom={0.15}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color="#CBD5E1" />
            <Controls position="bottom-left" />
          </ReactFlow>
          {topology.devices.length === 0 && <div className="pointer-events-none absolute inset-0 grid place-content-center text-center text-sm text-ink-muted">
            <strong className="mb-2 text-lg text-ink">搭建你的第一个网络</strong>
            <p>从「添加设备」放入两台 PC，再拖动端口连线。</p>
            <p>点击设备配置地址，选择目标 IP 后发包。</p>
          </div>}
        </main>

        {/* 右侧面板 */}
        <aside className={`${!isMobile || mobilePanel === 'right' ? 'flex flex-col' : 'hidden'} border-line bg-surface ${isMobile ? 'h-[45vh] min-h-[230px] w-full shrink-0 border-t' : 'w-[340px] shrink-0 border-l'}`}>
          <div className="flex border-b border-line">
            <button
              onClick={() => { takeOver(); setRightTab('diag'); }}
              className={`flex-1 py-2 text-xs ${rightTab === 'diag' ? 'border-b-2 border-brand font-semibold text-brand' : 'text-ink-muted'}`}
            >
              逐跳诊断
            </button>
            <button
              onClick={() => { takeOver(); setRightTab('config'); }}
              className={`flex-1 py-2 text-xs ${rightTab === 'config' ? 'border-b-2 border-brand font-semibold text-brand' : 'text-ink-muted'}`}
            >
              设备配置
            </button>
            <button
              onClick={() => { takeOver(); setRightTab('review'); }}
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
              <DiagnosticPanel
                result={result}
                natChecks={natChecks}
                playingIndex={playingIndex}
                conclusionRevealed={conclusionRevealed}
                onApplyFix={handleApplyFix}
                examMode={examOn}
              />
            ) : rightTab === 'review' ? (
              <ReviewPanel
                report={reviewReport}
                onSelectIssue={handleSelectIssue}
                highlightIssueId={tourHighlightIssueId}
              />
            ) : (
              <ConfigPanel
                device={selectedDevice}
                topology={topology}
                onChange={updateSelectedDevice}
                onUpdateTopology={handleUpdateTopology}
                pendingCli={pendingCli}
              />
            )}
          </div>
        </aside>
      </div>

      {showCli && (
        <CliExportModal
          topology={topology}
          result={result}
          scenarioBrief={examTaskLines ?? activePreset?.brief}
          scenarioName={activePreset?.name}
          srcDeviceId={srcDeviceId}
          dstIp={dstIp}
          diagnostic={lastDiagnosis && { ...lastDiagnosis, cleared }}
          animating={result !== null && !conclusionRevealed}
          onImportTopology={handleImportTopology}
          initialTab={tourActive && tourIdx === 5 ? 'report' : undefined}
          onClose={() => setShowCli(false)}
        />
      )}
      {overlays}
      {showDefense && (
        <DefenseModal topology={topology} review={reviewReport} srcId={srcDeviceId} dstIp={dstIp}
          onClose={() => setShowDefense(false)} />
      )}

    </div>
  );
}

// ---- helpers ----
/** 排障工具箱：一键在选中设备的 CLI 终端里执行的诊断命令（华为 / 思科双语法） */
function toolboxCommands(dstIp: string): Array<{ label: string; huawei: string; cisco: string }> {
  return [
    { label: 'ping', huawei: `ping ${dstIp}`, cisco: `ping ${dstIp}` },
    { label: 'tracert', huawei: `tracert ${dstIp}`, cisco: `traceroute ${dstIp}` },
    { label: '路由表', huawei: 'display ip routing-table', cisco: 'show ip route' },
    { label: '接口状态', huawei: 'display ip interface brief', cisco: 'show ip interface brief' },
    { label: 'ACL', huawei: 'display acl all', cisco: 'show access-lists' },
  ];
}

/** 场景 ④ OSPF 三角拓扑里的 R1 ↔ R3 主链路（导览 Step 3 自动剪断它） */
function isR1R3Link(link: Link): boolean {
  return (
    (link.source.deviceId === 'r1' && link.target.deviceId === 'r3') ||
    (link.source.deviceId === 'r3' && link.target.deviceId === 'r1')
  );
}

/** 单臂路由子接口与父接口共用同一条物理连线。 */
function findLinkForStep(topo: Topology, step: TraceStep) {
  if (!step.outPort) return;
  const device = topo.devices.find((item) => item.id === step.deviceId);
  const port = device?.interfaces.find((iface) => iface.name === step.outPort)?.parentInterface ?? step.outPort;
  return topo.links.find(
    (l) =>
      (l.source.deviceId === step.deviceId && l.source.port === port) ||
      (l.target.deviceId === step.deviceId && l.target.port === port),
  );
}
