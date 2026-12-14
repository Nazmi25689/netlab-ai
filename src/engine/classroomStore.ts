/**
 * V5.1 课堂数据仓库：同一套界面在两种模式下工作。
 *
 * - online：连着 Node 服务端，教师凭「教师管理链接」里的密钥、学生凭专属作答链接里的密钥访问，
 *   成绩一律由服务端用同一套引擎重算。
 * - demo：离线单文件或纯前端预览时使用，数据只存在当前标签页（sessionStorage），界面明确标注为演示数据。
 *
 * 两种模式共用 engine/classroom.ts 的纯函数，评分逻辑完全一致。
 */
import {
  closeAssignment,
  publishAssignment,
  regradeAssignment,
  reviewSubmission,
  startAttempt,
  studentView,
  submitWork,
  type Assignment,
  type Experiment,
  type PublicExperiment,
  type Submission,
  type Work,
} from './classroom';
import { buildTemplate } from './labTemplates';

export type ClassRecord = {
  id: string;
  name: string;
  course: string;
  roster: string[];
  archived: boolean;
  createdAt: number;
  /** 演示数据标记：与正式教学数据隔离 */
  demo: boolean;
};

export type TeacherData = {
  classes: ClassRecord[];
  assignments: Assignment[];
  /** online 模式下的体验到期时间；demo 模式恒为 0 */
  expiresAt: number;
};

export type StudentSession = {
  name: string;
  assignmentId: string;
  experiment: PublicExperiment;
  closed: boolean;
  deadline?: number;
  serverTime?: number;
  submits: number;
  submission?: Omit<Submission, 'name'>;
};

export type StudentHandle = { key?: string; assignmentId?: string; name?: string };

export type PublishResult = {
  data: TeacherData;
  assignment: Assignment;
  /** 每个学生的专属作答密钥（online 模式可直接拼成链接） */
  invites: { name: string; key: string }[];
};

export interface ClassroomStore {
  readonly kind: 'demo' | 'online';
  readonly label: string;
  teacher(): Promise<TeacherData>;
  saveClass(input: { id?: string; name: string; course: string; roster: string[] }): Promise<TeacherData>;
  archiveClass(id: string, archived: boolean): Promise<TeacherData>;
  resetClass(id: string): Promise<TeacherData>;
  publish(classId: string, experiment: Experiment): Promise<PublishResult>;
  review(assignmentId: string, name: string, score: number, comment: string): Promise<TeacherData>;
  regrade(assignmentId: string): Promise<TeacherData>;
  close(assignmentId: string): Promise<TeacherData>;
  student(handle: StudentHandle): Promise<StudentSession>;
  submit(handle: StudentHandle, work: Work, revision: number): Promise<StudentSession>;
}

// ------------------------------------------------------------------
// 演示数据（明确标注，仅本标签页有效）
// ------------------------------------------------------------------

export const DEMO_CLASS_ID = 'demo-class';
const DEMO_ROSTER = ['学生 01', '学生 02', '学生 03', '学生 04'];
const STORAGE_KEY = 'netlab.classroom.v51';
const DEMO_TTL = 24 * 60 * 60 * 1000;

export function demoSeed(now: number = Date.now()): TeacherData {
  const experiment = { ...buildTemplate('ospf'), demo: true, group: '网络工程 · 1 班（演示数据）' };
  const klass: ClassRecord = {
    id: DEMO_CLASS_ID,
    name: '网络工程 · 1 班（演示数据）',
    course: '计算机网络',
    roster: [...DEMO_ROSTER],
    archived: false,
    createdAt: now,
    demo: true,
  };
  let assignment: Assignment = {
    ...publishAssignment(experiment, klass.roster, now),
    id: 'demo-assignment',
    classId: DEMO_CLASS_ID,
  };
  const fixed = structuredClone(assignment.experiment);
  const r2 = fixed.base.devices.find((device) => device.id === 'r2');
  if (r2) r2.ospfEnabled = true;
  assignment = submitWork(
    assignment,
    DEMO_ROSTER[1],
    {
      topology: fixed.base,
      note: '主链路正常时没发现 R2 的问题，断链后才发现备用路径失效。',
      log: ['断链复测', '开启 R2 OSPF'],
    },
    now - 600000,
  );
  assignment = submitWork(
    assignment,
    DEMO_ROSTER[2],
    {
      topology: assignment.experiment.base,
      note: '还没开始排查。',
      log: ['查看拓扑'],
    },
    now - 300000,
  );
  return { classes: [klass], assignments: [assignment], expiresAt: 0 };
}

function readDemo(): TeacherData {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as TeacherData & { expires?: number };
      if (saved.expires && saved.expires > Date.now() && Array.isArray(saved.classes) && saved.classes.length)
        return { classes: saved.classes, assignments: saved.assignments ?? [], expiresAt: 0 };
    }
  } catch {
    /* 存储不可用时退回内存演示数据 */
  }
  return demoSeed();
}

function writeDemo(data: TeacherData): TeacherData {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ ...data, expires: Date.now() + DEMO_TTL }));
  } catch {
    /* 忽略：隐私模式或配额不足时只在内存中保留 */
  }
  return data;
}

function demoKey(assignmentId: string, name: string): string {
  return `demo:${assignmentId}:${name}`;
}

export function createDemoStore(): ClassroomStore {
  let data = readDemo();
  const commit = (next: TeacherData) => {
    data = writeDemo(next);
    return data;
  };
  const findAssignment = (id: string) => {
    const assignment = data.assignments.find((item) => item.id === id);
    if (!assignment) throw new Error('作业不存在或已被清理');
    return assignment;
  };
  const replaceAssignment = (assignment: Assignment) =>
    commit({ ...data, assignments: data.assignments.map((item) => (item.id === assignment.id ? assignment : item)) });

  return {
    kind: 'demo',
    label: '演示数据 · 仅本标签页有效',
    teacher: async () => data,
    saveClass: async (input) => {
      if (!input.name.trim() || !input.course.trim()) throw new Error('请填写班级名称与所属课程');
      const roster = input.roster.map((name) => name.trim()).filter(Boolean);
      const duplicated = roster.length !== new Set(roster).size;
      if (duplicated) throw new Error('学生编号不能重复');
      if (!roster.length) throw new Error('班级名单不能为空');
      const classes = input.id
        ? data.classes.map((item) => (item.id === input.id ? { ...item, ...input, roster } : item))
        : [
            ...data.classes,
            {
              id: `C${Date.now().toString(36)}`,
              name: input.name.trim(),
              course: input.course.trim(),
              roster,
              archived: false,
              createdAt: Date.now(),
              demo: true,
            } satisfies ClassRecord,
          ];
      return commit({ ...data, classes });
    },
    archiveClass: async (id, archived) =>
      commit({ ...data, classes: data.classes.map((item) => (item.id === id ? { ...item, archived } : item)) }),
    resetClass: async (id) => {
      const assignments = data.assignments.filter((assignment) => assignmentClassId(assignment) !== id);
      return commit({ ...data, assignments });
    },
    publish: async (classId, experiment) => {
      const klass = data.classes.find((item) => item.id === classId);
      if (!klass) throw new Error('请先选择班级');
      if (klass.archived) throw new Error('已归档的班级不能发布作业');
      const assignment = {
        ...publishAssignment({ ...experiment, group: klass.name, course: klass.course }, klass.roster),
        classId,
      };
      commit({ ...data, assignments: [assignment, ...data.assignments] });
      return {
        data,
        assignment,
        invites: klass.roster.map((name) => ({ name, key: demoKey(assignment.id, name) })),
      };
    },
    review: async (assignmentId, name, score, comment) => {
      replaceAssignment(reviewSubmission(findAssignment(assignmentId), name, score, comment));
      return data;
    },
    regrade: async (assignmentId) => {
      replaceAssignment(regradeAssignment(findAssignment(assignmentId)));
      return data;
    },
    close: async (assignmentId) => {
      replaceAssignment(closeAssignment(findAssignment(assignmentId)));
      return data;
    },
    student: async (handle) => {
      const assignment = findAssignment(handle.assignmentId ?? '');
      const name = handle.name ?? '';
      if (!assignment.roster.includes(name)) throw new Error('该学生不在班级名单中');
      const started = startAttempt(assignment, name);
      if (started !== assignment) replaceAssignment(started);
      return toSession(started, name);
    },
    submit: async (handle, work) => {
      const assignment = findAssignment(handle.assignmentId ?? '');
      const name = handle.name ?? '';
      const next = submitWork(startAttempt(assignment, name), name, work);
      replaceAssignment(next);
      return toSession(next, name);
    },
  };
}

function toSession(assignment: Assignment, name: string): StudentSession {
  const view = studentView(assignment, name);
  return {
    name: view.name,
    assignmentId: assignment.id,
    experiment: view.experiment,
    closed: view.closed,
    deadline: view.deadline,
    serverTime: view.serverTime,
    submits: view.submits,
    submission: view.submission,
  };
}

/** 作业 → 所属班级 id（发布时由仓库层写入） */
export function assignmentClassId(assignment: Assignment): string {
  return assignment.classId ?? '';
}

// ------------------------------------------------------------------
// 联机仓库（Node 服务端）
// ------------------------------------------------------------------

const TEACHER_KEY = 'netlab.teacher.key';

export function savedTeacherKey(): string | null {
  try {
    return localStorage.getItem(TEACHER_KEY);
  } catch {
    return null;
  }
}

export function rememberTeacherKey(key: string): void {
  try {
    localStorage.setItem(TEACHER_KEY, key);
  } catch {
    /* 无痕模式下不持久化，教师仍可用管理链接访问 */
  }
}

async function call(action: string, key: string, data: unknown = {}): Promise<any> {
  const response = await fetch('/api/' + action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    const message: Record<number, string> = {
      400: '请求内容不合法，请检查输入',
      403: '链接无效或已过期',
      404: '接口不存在',
      409: '作业已有更新，请刷新后重试',
      413: '提交内容过大',
      429: '体验班级数量已达上限',
    };
    throw new Error(message[response.status] ?? '联机服务不可用');
  }
  return response.json();
}

export function createOnlineStore(teacherKey: string): ClassroomStore {
  const teacherCall = (action: string, data: unknown = {}) => call(action, teacherKey, data);
  return {
    kind: 'online',
    label: '联机服务 · 服务端评分',
    teacher: async () => (await teacherCall('read')) as TeacherData,
    saveClass: async (input) => (await teacherCall('class', { action: 'save', ...input })) as TeacherData,
    archiveClass: async (id, archived) =>
      (await teacherCall('class', { action: 'archive', id, archived })) as TeacherData,
    resetClass: async (id) => (await teacherCall('class', { action: 'reset', id })) as TeacherData,
    publish: async (classId, experiment) =>
      (await teacherCall('publish', { classId, experiment })) as PublishResult,
    review: async (assignmentId, name, score, comment) =>
      (await teacherCall('review', { assignmentId, name, score, comment })) as TeacherData,
    regrade: async (assignmentId) => (await teacherCall('regrade', { assignmentId })) as TeacherData,
    close: async (assignmentId) => (await teacherCall('close', { assignmentId })) as TeacherData,
    student: async (handle) => {
      const response = await call('read', handle.key ?? '');
      return response.view as StudentSession;
    },
    submit: async (handle, work, revision) => {
      const response = await call('submit', handle.key ?? '', { ...work, revision });
      return response.view as StudentSession;
    },
  };
}

/** 探测当前页面是否由 Node 服务端托管（决定用联机仓库还是演示仓库） */
export async function detectOnline(): Promise<boolean> {
  if (typeof location === 'undefined' || location.protocol === 'file:') return false;
  try {
    const response = await fetch('/api/health', { cache: 'no-store' });
    if (!response.ok) return false;
    const body = await response.json();
    return body?.ok === true;
  } catch {
    return false;
  }
}

export async function createTeacherWorkspace(): Promise<string> {
  const response = await call('teacher', '');
  rememberTeacherKey(response.teacherKey);
  return response.teacherKey as string;
}
