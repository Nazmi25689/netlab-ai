/**
 * 错题本 + 5 维排障能力画像 —— 纯 TS 持久化模块。
 *
 * 记录四类学习行为：发包诊断丢包类型、盲排考场求助 / 失败、AI 幻觉猎手误报、
 * 排障过程中点击无关设备的次数；并据此计算 5 维能力分（0~100）与大白话薄弱点诊断。
 *
 * 存储优先用 localStorage；在没有 localStorage 的环境（如单测的 node 环境）自动降级为内存存储，
 * 因此本模块所有函数都可以在测试里直接调用。
 */

import type { PingResult } from './types';

export type SkillDimension = 'route' | 'vlan' | 'acl' | 'ospf' | 'natGateway';

export interface DimensionMeta {
  key: SkillDimension;
  label: string;
  /** 大白话知识点描述，用于薄弱点文案 */
  topic: string;
}

export const SKILL_DIMENSIONS: DimensionMeta[] = [
  { key: 'route', label: '路由', topic: '回程路由' },
  { key: 'vlan', label: 'VLAN', topic: 'Trunk 与 VLAN 放行' },
  { key: 'acl', label: 'ACL', topic: 'ACL 顺序' },
  { key: 'ospf', label: 'OSPF', topic: 'OSPF 收敛与链路' },
  { key: 'natGateway', label: 'NAT 与网关', topic: '出口 NAT 与默认网关' },
];

export type MistakeSource = 'diagnosis' | 'exam-hint' | 'exam-fail' | 'hunter' | 'irrelevant-click' | 'defense';

export const MISTAKE_SOURCE_LABEL: Record<MistakeSource, string> = {
  diagnosis: '发包诊断',
  'exam-hint': '盲排求助',
  'exam-fail': '盲排失败',
  hunter: '幻觉猎手误报',
  defense: '答辩追问',
  'irrelevant-click': '点开无关设备',
};

const DEFAULT_WEIGHT: Record<MistakeSource, number> = {
  diagnosis: 1,
  'exam-hint': 0.5,
  'exam-fail': 1,
  hunter: 1,
  defense: 1,
  'irrelevant-click': 0.5,
};

export interface MistakeRecord {
  /** 稳定 ID：source + dimension + title，同类失误自动合并计数 */
  id: string;
  source: MistakeSource;
  dimension: SkillDimension;
  title: string;
  detail: string;
  createdAt: number;
  /** 同类失误重复出现次数 */
  count: number;
  /** 计入能力分时的扣分权重 */
  weight: number;
  /** 重做入口：场景 id */
  scenarioId?: string;
  /** 重做入口：AI 幻觉猎手挑战题 id */
  challengeId?: string;
}

export interface DimensionStat {
  attempts: number;
  errors: number;
}

export interface LearningProfileData {
  version: 1;
  stats: Record<SkillDimension, DimensionStat>;
  mistakes: MistakeRecord[];
  /** 排障过程中点击无关设备的次数 */
  irrelevantClicks: number;
  updatedAt: number;
}

export interface RadarPoint extends DimensionMeta {
  score: number;
  attempts: number;
  errors: number;
}

export interface ProfileReport {
  radar: RadarPoint[];
  /** 错题回放列表（最近在前） */
  mistakes: MistakeRecord[];
  totalMistakes: number;
  irrelevantClicks: number;
  /** 大白话薄弱点诊断 */
  weakness: string;
  /** 最薄弱的能力维度（可能为空） */
  weakest: SkillDimension[];
  /** 当前展示的是否为评委演示画像 */
  demo: boolean;
}

export interface MistakeInput {
  source: MistakeSource;
  /** 故障类型：simulator 的 fixSuggestion.kind / faultInjector 的 FaultKind / 幻觉猎手的 FaultKind */
  faultKind?: string;
  /** 显式指定能力维度（优先于 faultKind 推断） */
  dimension?: SkillDimension;
  title: string;
  detail?: string;
  scenarioId?: string;
  challengeId?: string;
  weight?: number;
}

// ------------------------------------------------------------------
// 存储层：localStorage 优先，缺失时降级为内存
// ------------------------------------------------------------------

const STORAGE_KEY = 'netlab-ai.learning-profile.v1';
const BACKUP_KEY = 'netlab-ai.learning-profile.backup.v1';
const DEMO_FLAG_KEY = 'netlab-ai.learning-profile.demo';

const memoryStore = new Map<string, string>();

interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function memoryFallback(): KeyValueStore {
  return {
    getItem: (key) => memoryStore.get(key) ?? null,
    setItem: (key, value) => {
      memoryStore.set(key, value);
    },
    removeItem: (key) => {
      memoryStore.delete(key);
    },
  };
}

function store(): KeyValueStore {
  try {
    // 只在浏览器环境访问 localStorage，避免在 node 环境触发实验性警告
    if (typeof window === 'undefined') return memoryFallback();
    const candidate = window.localStorage;
    if (candidate && typeof candidate.getItem === 'function') return candidate;
  } catch {
    // 隐私模式等场景下访问 localStorage 会抛错，降级为内存存储
  }
  return memoryFallback();
}

function readRaw(key: string): string | null {
  try {
    return store().getItem(key);
  } catch {
    return null;
  }
}

function writeRaw(key: string, value: string): void {
  try {
    store().setItem(key, value);
  } catch {
    // 存储配额满等情况静默忽略，不影响主流程
  }
}

function removeRaw(key: string): void {
  try {
    store().removeItem(key);
  } catch {
    // 同上
  }
}

// ------------------------------------------------------------------
// 维度映射与能力分
// ------------------------------------------------------------------

const FAULT_DIMENSION: Record<string, SkillDimension> = {
  'add-static-route': 'route',
  'add-default-route': 'route',
  'check-ip-config': 'route',
  'missing-return-route': 'route',
  'return-route-missing': 'route',
  'add-trunk-vlan': 'vlan',
  'change-access-pvid': 'vlan',
  'add-subinterface': 'vlan',
  'trunk-vlan-missing': 'vlan',
  'trunk-missing-vlan': 'vlan',
  'physical-ip-no-subinterface': 'vlan',
  'reorder-acl': 'acl',
  'add-acl-permit': 'acl',
  'acl-order-reversed': 'acl',
  'enable-ospf': 'ospf',
  'check-cabling': 'ospf',
  'link-down': 'ospf',
  'enable-nat': 'natGateway',
  'add-gateway': 'natGateway',
  'nat-missing': 'natGateway',
  'nat-disabled': 'natGateway',
  'missing-gateway': 'natGateway',
};

/** 故障类型 → 能力维度（未知类型归入「路由」） */
export function dimensionOfFaultKind(kind: string): SkillDimension {
  return FAULT_DIMENSION[kind] ?? 'route';
}

/**
 * 发包诊断 → 错题记录（纯函数，UI 与单测共用）：
 * - 成功或没有丢包点 → null；
 * - 输入不合法（目标 IP 为空 / 格式错误 / 超出 IPv4 范围）→ null：这是操作错误而非协议故障，
 *   错题数与能力分必须保持不变；
 * - 合法 IP 发生真实协议丢包 → 返回错题记录（如漏配回程路由仍归入「路由」维度）。
 */
export function diagnosisMistakeOf(result: PingResult, scenarioId?: string): MistakeInput | null {
  if (result.success || !result.failure) return null;
  if (result.invalidInput) return null;
  const kind = result.failure.fixSuggestion?.kind ?? 'check-ip-config';
  return {
    source: 'diagnosis',
    faultKind: kind,
    title: `发包诊断丢包：${result.failure.deviceName}（${kind}）`,
    detail: result.failure.humanSummary,
    scenarioId,
  };
}

/** 没有任何记录时的基准分：避免雷达图塌成一片空白 */
export const BASE_SCORE = 60;

function scoreOf(stat: DimensionStat): number {
  if (stat.attempts <= 0) return BASE_SCORE;
  const ratio = stat.errors / stat.attempts;
  return Math.max(0, Math.min(100, Math.round(100 * (1 - ratio))));
}

function emptyStats(): Record<SkillDimension, DimensionStat> {
  return {
    route: { attempts: 0, errors: 0 },
    vlan: { attempts: 0, errors: 0 },
    acl: { attempts: 0, errors: 0 },
    ospf: { attempts: 0, errors: 0 },
    natGateway: { attempts: 0, errors: 0 },
  };
}

export function emptyProfile(): LearningProfileData {
  return { version: 1, stats: emptyStats(), mistakes: [], irrelevantClicks: 0, updatedAt: Date.now() };
}

const MAX_MISTAKES = 60;

function isDimension(value: unknown): value is SkillDimension {
  return SKILL_DIMENSIONS.some((meta) => meta.key === value);
}

function sanitize(raw: unknown): LearningProfileData | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const data = raw as Partial<LearningProfileData>;
  if (data.version !== 1) return undefined;

  const stats = emptyStats();
  for (const meta of SKILL_DIMENSIONS) {
    const stat = data.stats?.[meta.key];
    if (stat && Number.isFinite(stat.attempts) && Number.isFinite(stat.errors)) {
      stats[meta.key] = { attempts: Math.max(0, stat.attempts), errors: Math.max(0, stat.errors) };
    }
  }

  const mistakes: MistakeRecord[] = [];
  for (const item of Array.isArray(data.mistakes) ? data.mistakes : []) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Partial<MistakeRecord>;
    if (typeof record.title !== 'string' || typeof record.source !== 'string') continue;
    if (!isDimension(record.dimension)) continue;
    mistakes.push({
      id: typeof record.id === 'string' ? record.id : `${record.source}:${record.dimension}:${record.title}`,
      source: record.source as MistakeSource,
      dimension: record.dimension,
      title: record.title,
      detail: typeof record.detail === 'string' ? record.detail : '',
      createdAt: typeof record.createdAt === 'number' && Number.isFinite(record.createdAt) ? record.createdAt : Date.now(),
      count: typeof record.count === 'number' && Number.isFinite(record.count) && record.count > 0 ? record.count : 1,
      weight: typeof record.weight === 'number' && Number.isFinite(record.weight) && record.weight > 0
        ? record.weight
        : DEFAULT_WEIGHT[record.source as MistakeSource] ?? 1,
      scenarioId: typeof record.scenarioId === 'string' ? record.scenarioId : undefined,
      challengeId: typeof record.challengeId === 'string' ? record.challengeId : undefined,
    });
  }

  return {
    version: 1,
    stats,
    mistakes: mistakes.slice(0, MAX_MISTAKES),
    irrelevantClicks: typeof data.irrelevantClicks === 'number' && Number.isFinite(data.irrelevantClicks)
      ? Math.max(0, data.irrelevantClicks)
      : 0,
    updatedAt: typeof data.updatedAt === 'number' && Number.isFinite(data.updatedAt) ? data.updatedAt : Date.now(),
  };
}

// ------------------------------------------------------------------
// 读写
// ------------------------------------------------------------------

export function loadProfile(): LearningProfileData {
  const raw = readRaw(STORAGE_KEY);
  if (!raw) return emptyProfile();
  try {
    return sanitize(JSON.parse(raw)) ?? emptyProfile();
  } catch {
    return emptyProfile();
  }
}

export function saveProfile(profile: LearningProfileData): void {
  writeRaw(STORAGE_KEY, JSON.stringify(profile));
}

export function clearProfile(): LearningProfileData {
  const empty = emptyProfile();
  removeRaw(STORAGE_KEY);
  removeRaw(BACKUP_KEY);
  removeRaw(DEMO_FLAG_KEY);
  saveProfile(empty);
  return empty;
}

export function isDemoActive(): boolean {
  return readRaw(DEMO_FLAG_KEY) === '1';
}

// ------------------------------------------------------------------
// 记录行为
// ------------------------------------------------------------------

function withStat(
  profile: LearningProfileData,
  dimension: SkillDimension,
  attempts: number,
  errors: number,
): LearningProfileData {
  const current = profile.stats[dimension];
  return {
    ...profile,
    stats: {
      ...profile.stats,
      [dimension]: {
        attempts: current.attempts + attempts,
        errors: current.errors + errors,
      },
    },
  };
}

/** 记一条错题：自动合并同类失误、累加维度统计并持久化 */
export function recordMistake(input: MistakeInput): LearningProfileData {
  const profile = loadProfile();
  const dimension = input.dimension ?? dimensionOfFaultKind(input.faultKind ?? '');
  const weight = input.weight ?? DEFAULT_WEIGHT[input.source] ?? 1;
  const id = `${input.source}:${dimension}:${input.title}`;
  const now = Date.now();

  const existing = profile.mistakes.find((item) => item.id === id);
  const mistakes = existing
    ? [
        { ...existing, detail: input.detail || existing.detail, createdAt: now, count: existing.count + 1 },
        ...profile.mistakes.filter((item) => item.id !== id),
      ]
    : [
        {
          id,
          source: input.source,
          dimension,
          title: input.title,
          detail: input.detail ?? '',
          createdAt: now,
          count: 1,
          weight,
          scenarioId: input.scenarioId,
          challengeId: input.challengeId,
        },
        ...profile.mistakes,
      ].slice(0, MAX_MISTAKES);

  const next: LearningProfileData = {
    ...withStat(profile, dimension, 1, weight),
    mistakes,
    irrelevantClicks: profile.irrelevantClicks + (input.source === 'irrelevant-click' ? 1 : 0),
    updatedAt: now,
  };
  saveProfile(next);
  return next;
}

/** 记一次成功排障：只增加尝试次数，不扣分 */
export function recordSuccess(dimension: SkillDimension, count = 1): LearningProfileData {
  const profile = loadProfile();
  const next: LearningProfileData = {
    ...withStat(profile, dimension, count, 0),
    updatedAt: Date.now(),
  };
  saveProfile(next);
  return next;
}

/** 排障过程中点开了与故障无关的设备 */
export function recordIrrelevantClick(input: { deviceName: string; dimension?: SkillDimension }): LearningProfileData {
  return recordMistake({
    source: 'irrelevant-click',
    dimension: input.dimension ?? 'route',
    title: `排障时点开了无关设备（${input.deviceName}）`,
    detail: '盲排时先锁定「流量经过的设备」，不要在无关设备上逐台翻配置。',
  });
}

// ------------------------------------------------------------------
// 画像计算
// ------------------------------------------------------------------

function weaknessText(radar: RadarPoint[], totalErrors: number): string {
  if (totalErrors <= 0) {
    return '还没有记录到失误：发一次包诊断、开一场盲排考场或挑战一次 AI 幻觉猎手，这里会自动生成你的薄弱点画像。';
  }
  const ranked = [...radar].filter((point) => point.errors > 0).sort((a, b) => b.errors - a.errors);
  const top = ranked.slice(0, 2);
  const topErrors = top.reduce((sum, point) => sum + point.errors, 0);
  const share = Math.min(100, Math.max(10, Math.round(((topErrors / totalErrors) * 100) / 10) * 10));
  const topics = top.map((point) => point.topic).join(' 与 ');
  const weakest = top[0];
  return `你 ${share}% 的失误集中在 ${topics}；其中「${weakest.label}」能力分只有 ${weakest.score}，建议优先重做错题本里的 ${weakest.label} 题目。`;
}

/** 由原始记录计算 5 维雷达、薄弱点文案与错题回放列表 */
export function buildReport(profile: LearningProfileData): ProfileReport {
  const radar: RadarPoint[] = SKILL_DIMENSIONS.map((meta) => {
    const stat = profile.stats[meta.key];
    return { ...meta, score: scoreOf(stat), attempts: stat.attempts, errors: stat.errors };
  });

  const totalErrors = radar.reduce((sum, point) => sum + point.errors, 0);
  const weakest = [...radar]
    .filter((point) => point.errors > 0)
    .sort((a, b) => b.errors - a.errors)
    .slice(0, 2)
    .map((point) => point.key);

  return {
    radar,
    mistakes: [...profile.mistakes].sort((a, b) => b.createdAt - a.createdAt),
    totalMistakes: profile.mistakes.reduce((sum, item) => sum + item.count, 0),
    irrelevantClicks: profile.irrelevantClicks,
    weakness: weaknessText(radar, totalErrors),
    weakest,
    demo: isDemoActive(),
  };
}

/** 读出画像报告（读盘 + 计算） */
export function loadReport(): ProfileReport {
  return buildReport(loadProfile());
}

// ------------------------------------------------------------------
// 评委演示画像
// ------------------------------------------------------------------

const DEMO_TIMESTAMP = 1797000000000;

/** 预设的评委演示画像数据：打开 1 秒就能看到完整雷达图与错题分析 */
export function buildDemoProfile(): LearningProfileData {
  const mistake = (
    source: MistakeSource,
    dimension: SkillDimension,
    title: string,
    detail: string,
    extra: Partial<MistakeRecord> = {},
  ): MistakeRecord => ({
    id: `${source}:${dimension}:${title}`,
    source,
    dimension,
    title,
    detail,
    createdAt: DEMO_TIMESTAMP,
    count: 1,
    weight: DEFAULT_WEIGHT[source],
    ...extra,
  });

  return {
    version: 1,
    stats: {
      route: { attempts: 8, errors: 4 },
      vlan: { attempts: 6, errors: 1 },
      acl: { attempts: 10, errors: 6 },
      ospf: { attempts: 4, errors: 0.5 },
      natGateway: { attempts: 6, errors: 3 },
    },
    mistakes: [
      mistake('hunter', 'acl', 'AI 幻觉猎手：ACL 顺序写反（答错）', '把 deny 写在了 permit 前面，ACL 命中即停，正常流量被误杀。', {
        challengeId: 'hunter-acl-order',
        count: 3,
      }),
      mistake('hunter', 'vlan', 'AI 幻觉猎手：Trunk 漏放 VLAN（答错）', '干道口只放行了 VLAN 10，VLAN 20 的帧在出端口被静默丢弃。', {
        challengeId: 'hunter-trunk-vlan',
        count: 2,
      }),
      mistake('exam-fail', 'natGateway', '盲排考场：2 处复合故障未通过', '出口 NAT 被关掉 + 回程路由被删，提交验通时仍不通。', {
        scenarioId: 'trouble-nat-missing',
      }),
      mistake('exam-hint', 'route', '盲排考场：查看了 3 条阶梯提示', '遇到路由类故障习惯性直接看提示，缺少先查 RIB 的习惯。', {
        scenarioId: 'trouble-return-route',
        count: 3,
      }),
      mistake('diagnosis', 'acl', '发包诊断：ACL 顺序写反导致误杀', '宿舍 PC 访问教务服务器被 R1 的 ACL 3000 拦下。', {
        scenarioId: 'trouble-dorm-acl',
        count: 4,
      }),
      mistake('diagnosis', 'route', '发包诊断：漏配回程路由（有去无回）', '请求到达服务器，但 R2 没有回源网段的路由，应答被丢弃。', {
        scenarioId: 'trouble-return-route',
        count: 2,
      }),
      mistake('diagnosis', 'natGateway', '发包诊断：出口缺 NAT', '私网源地址直接出公网，在出口路由器被丢弃。', {
        scenarioId: 'trouble-nat-missing',
      }),
      mistake('irrelevant-click', 'vlan', '排障时点开了无关设备（SW2）', '盲排时先锁定「流量经过的设备」，不要在无关设备上逐台翻配置。', {
        count: 5,
      }),
    ],
    irrelevantClicks: 5,
    updatedAt: DEMO_TIMESTAMP,
  };
}

/** 一键切到评委演示画像（先备份你自己的记录） */
export function useDemoProfile(): LearningProfileData {
  const current = loadProfile();
  writeRaw(BACKUP_KEY, JSON.stringify(current));
  writeRaw(DEMO_FLAG_KEY, '1');
  const demo = buildDemoProfile();
  saveProfile(demo);
  return demo;
}

/** 一键切回自己的记录 */
export function restoreUserProfile(): LearningProfileData {
  const backup = readRaw(BACKUP_KEY);
  removeRaw(DEMO_FLAG_KEY);
  removeRaw(BACKUP_KEY);
  if (backup) {
    writeRaw(STORAGE_KEY, backup);
    return loadProfile();
  }
  const empty = emptyProfile();
  saveProfile(empty);
  return empty;
}
