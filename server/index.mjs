/**
 * NetLab AI V5.1 联机服务端（Node.js，零依赖）。
 *
 * - 评分全部由服务端用项目自带的 TypeScript 协议引擎重算，绝不采信学生端传来的分数。
 * - 授权方式是「体验链接即权限」：教师管理链接含教师密钥，每个学生有独立作答密钥。
 *   这不是正式账号体系，正式部署需要接入真正的身份认证（见 docs/v5.1/deployment-guide.md）。
 * - 存储：默认 JSON 文件（临时文件 + 原子替换），NETLAB_MEMORY=1 时退化为内存；
 *   需要跨重新部署持久化时，用 NETLAB_STORE_MODULE 接入外部数据库适配器。
 *   数据目录只允许服务端读写，不会被静态资源托管公开。
 */
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  closeAssignment,
  precheck,
  publishAssignment,
  regradeAssignment,
  reviewSubmission,
  startAttempt,
  studentView,
  submitWork,
  validateRoster,
} from '../src/engine/classroom.ts';

const PORT = Number(process.env.PORT || 5181);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = resolve(process.env.NETLAB_DATA_DIR || '.netlab-data');
const STORE_FILE = resolve(DATA_DIR, 'store.json');
const DISK = process.env.NETLAB_MEMORY !== '1';
const DEMO_TTL = Number(process.env.NETLAB_DEMO_TTL || 86400000);
const ADMIN_TOKEN = process.env.NETLAB_ADMIN_TOKEN || '';
const MAX_BODY = 131072;
const MAX_CLASSES = 30;
const MAX_ASSIGNMENTS = 40;

const emptyStore = () => ({ version: 1, workspaces: [], classes: [], assignments: [] });

function normalizeStore(parsed) {
  if (
    !parsed ||
    !Array.isArray(parsed.workspaces) ||
    !Array.isArray(parsed.classes) ||
    !Array.isArray(parsed.assignments)
  )
    return emptyStore();
  return parsed;
}

/**
 * 存储驱动接口：load() 读整库，save(store) 写整库（可返回 Promise）。
 * 默认提供文件与内存两种实现；需要跨重新部署持久化时，用 NETLAB_STORE_MODULE
 * 指向一个实现同样两个方法的外部数据库适配器（见 docs/v5.1/deployment-guide.md）。
 */
function fileDriver() {
  return {
    name: 'file',
    load() {
      if (!existsSync(STORE_FILE)) return emptyStore();
      try {
        return normalizeStore(JSON.parse(readFileSync(STORE_FILE, 'utf8')));
      } catch {
        console.error('数据文件无法解析，已按空库启动：', STORE_FILE);
        return emptyStore();
      }
    },
    save(next) {
      mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
      writeFileSync(STORE_FILE + '.tmp', JSON.stringify(next), { mode: 0o600 });
      renameSync(STORE_FILE + '.tmp', STORE_FILE);
    },
  };
}

function memoryDriver() {
  return { name: 'memory', load: () => emptyStore(), save() {} };
}

async function createDriver() {
  const external = process.env.NETLAB_STORE_MODULE;
  if (external) {
    const module = await import(pathToFileURL(resolve(external)).href);
    if (typeof module.load !== 'function' || typeof module.save !== 'function')
      throw new Error('NETLAB_STORE_MODULE 必须导出 load() 与 save(store)');
    return {
      name: 'external',
      load: async () => normalizeStore(await module.load()),
      save: (next) => module.save(next),
    };
  }
  return DISK ? fileDriver() : memoryDriver();
}

// 驱动与数据在 boot() 里异步初始化；监听端口之前不会处理任何请求。
let driver = memoryDriver();
let store = emptyStore();

/** 写入串行化：先更新内存，再排队落库；HTTP 响应前会等待队列清空 */
let queue = Promise.resolve();
function commit(next) {
  store = next;
  queue = queue.then(() => driver.save(next)).catch((error) => console.error('保存数据失败：', error));
}
const flush = () => queue;

const newKey = () => randomBytes(18).toString('base64url');
const now = () => Date.now();

function fail(status, message) {
  throw Object.assign(new Error(message || ''), { status });
}

/** 清理过期的体验班级（正式班级不设到期时间） */
function cleanup() {
  const expired = new Set(
    store.workspaces.filter((workspace) => workspace.expiresAt && workspace.expiresAt <= now()).map((w) => w.key),
  );
  if (!expired.size) return;
  commit({
    version: 1,
    workspaces: store.workspaces.filter((workspace) => !expired.has(workspace.key)),
    classes: store.classes.filter((item) => !expired.has(item.teacherKey)),
    assignments: store.assignments.filter((item) => !expired.has(item.teacherKey)),
  });
}

setInterval(() => {
  try {
    cleanup();
  } catch {
    console.error('清理过期体验班级失败');
  }
}, 60000).unref();

const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;

function workspaceOf(key) {
  const workspace = store.workspaces.find((item) => item.key === key);
  if (workspace && workspace.expiresAt && workspace.expiresAt <= now()) return null;
  return workspace ?? null;
}

function studentOf(key) {
  for (const assignment of store.assignments) {
    for (const [name, invite] of Object.entries(assignment.invites)) if (invite === key) return { assignment, name };
  }
  return null;
}

function teacherData(workspace) {
  return {
    role: 'teacher',
    classes: store.classes.filter((item) => item.teacherKey === workspace.key),
    assignments: store.assignments
      .filter((item) => item.teacherKey === workspace.key)
      .map(({ teacherKey, ...rest }) => rest),
    expiresAt: workspace.expiresAt ?? 0,
  };
}

function studentData(assignment, name) {
  return {
    role: 'student',
    view: { ...studentView(assignment, name), assignmentId: assignment.id },
  };
}

function replaceAssignment(next) {
  commit({ ...store, assignments: store.assignments.map((item) => (item.id === next.id ? next : item)) });
}

function api(action, data, key) {
  cleanup();
  if (action === 'teacher') {
    const formal = data.formal === true;
    if (formal && (!ADMIN_TOKEN || data.adminToken !== ADMIN_TOKEN)) fail(403, '未配置正式班级授权');
    const workspace = {
      key: newKey(),
      createdAt: now(),
      demo: !formal,
      expiresAt: formal ? 0 : now() + DEMO_TTL,
    };
    let classes = store.classes;
    let assignments = store.assignments;
    if (data.seed === true) {
      const seeded = seedDemo(workspace.key);
      classes = [...classes, seeded.klass];
      assignments = [...assignments, seeded.assignment];
    }
    commit({ ...store, workspaces: [...store.workspaces, workspace], classes, assignments });
    return { teacherKey: workspace.key, expiresAt: workspace.expiresAt, demo: workspace.demo };
  }

  const workspace = key ? workspaceOf(key) : null;
  const student = key && !workspace ? studentOf(key) : null;
  if (key && !workspace && !student) fail(403, '链接无效或已过期');

  switch (action) {
    case 'read': {
      if (workspace) return teacherData(workspace);
      if (!student) fail(403, '链接无效或已过期');
      const started = startAttempt(student.assignment, student.name);
      if (started !== student.assignment) replaceAssignment(started);
      return studentData(started, student.name);
    }

    case 'class': {
      if (!workspace) fail(403, '只有教师可以管理班级');
      if (data.action === 'save') {
        if (!text(data.name, 60) || !text(data.course, 60)) fail(400, '请填写班级名称与所属课程');
        const roster = Array.isArray(data.roster) ? data.roster.map((name) => String(name).trim()) : [];
        const problem = validateRoster(roster);
        if (problem) fail(400, problem);
        const mine = store.classes.filter((item) => item.teacherKey === workspace.key);
        if (data.id) {
          const target = mine.find((item) => item.id === data.id);
          if (!target) fail(404, '班级不存在');
          commit({
            ...store,
            classes: store.classes.map((item) =>
              item === target ? { ...item, name: data.name.trim(), course: data.course.trim(), roster } : item,
            ),
          });
        } else {
          if (mine.length >= MAX_CLASSES) fail(429, '班级数量已达上限');
          commit({
            ...store,
            classes: [
              ...store.classes,
              {
                id: 'C' + newKey().slice(0, 12),
                teacherKey: workspace.key,
                name: data.name.trim(),
                course: data.course.trim(),
                roster,
                archived: false,
                createdAt: now(),
                demo: workspace.demo,
              },
            ],
          });
        }
        return teacherData(workspace);
      }
      if (data.action === 'archive') {
        const target = store.classes.find((item) => item.id === data.id && item.teacherKey === workspace.key);
        if (!target) fail(404, '班级不存在');
        commit({
          ...store,
          classes: store.classes.map((item) => (item === target ? { ...item, archived: data.archived === true } : item)),
        });
        return teacherData(workspace);
      }
      if (data.action === 'reset') {
        const target = store.classes.find((item) => item.id === data.id && item.teacherKey === workspace.key);
        if (!target) fail(404, '班级不存在');
        commit({
          ...store,
          assignments: store.assignments.filter(
            (item) => !(item.teacherKey === workspace.key && item.classId === target.id),
          ),
        });
        return teacherData(workspace);
      }
      fail(400, '未知的班级操作');
    }

    case 'publish': {
      if (!workspace) fail(403, '只有教师可以发布作业');
      const klass = store.classes.find((item) => item.id === data.classId && item.teacherKey === workspace.key);
      if (!klass) fail(404, '班级不存在');
      if (klass.archived) fail(400, '已归档的班级不能发布作业');
      const mine = store.assignments.filter((item) => item.teacherKey === workspace.key);
      if (mine.length >= MAX_ASSIGNMENTS) fail(429, '作业数量已达上限');
      const experiment = data.experiment;
      if (!experiment || typeof experiment !== 'object') fail(400, '缺少实验内容');
      if (!Array.isArray(experiment.base?.devices) || experiment.base.devices.length > 40) fail(400, '实验拓扑过大');
      if (!Array.isArray(experiment.checks) || experiment.checks.length > 12) fail(400, '评分项过多');
      const report = precheck({ ...experiment, group: klass.name, course: klass.course });
      if (!report.ok) fail(400, '题目预检未通过：' + report.problems.join('；'));
      const assignment = {
        ...publishAssignment({ ...experiment, group: klass.name, course: klass.course }, klass.roster),
        id: 'A' + newKey().slice(0, 12),
        classId: klass.id,
        teacherKey: workspace.key,
        invites: Object.fromEntries(klass.roster.map((name) => [name, newKey()])),
      };
      commit({ ...store, assignments: [assignment, ...store.assignments] });
      return {
        data: teacherData(workspace),
        assignment: (({ teacherKey, ...rest }) => rest)(assignment),
        invites: Object.entries(assignment.invites).map(([name, invite]) => ({ name, key: invite })),
      };
    }

    case 'submit': {
      if (!student) fail(403, '只有学生可以提交作业');
      const previous = student.assignment.submissions.find((item) => item.name === student.name);
      if ((previous?.revision ?? 0) !== data.revision) fail(409, '作业已有更新，请刷新后重试');
      let next;
      try {
        next = submitWork(startAttempt(student.assignment, student.name), student.name, {
          topology: data.topology,
          note: typeof data.note === 'string' ? data.note : '',
          log: Array.isArray(data.log) ? data.log.map(String) : [],
        });
      } catch (error) {
        fail(400, error instanceof Error ? error.message : '提交内容不合法');
      }
      const saved = { ...next, teacherKey: student.assignment.teacherKey, invites: student.assignment.invites };
      replaceAssignment(saved);
      return studentData(saved, student.name);
    }

    case 'review': {
      if (!workspace) fail(403, '只有教师可以复核');
      const assignment = store.assignments.find(
        (item) => item.id === data.assignmentId && item.teacherKey === workspace.key,
      );
      if (!assignment) fail(404, '作业不存在');
      const target = assignment.submissions.find((item) => item.name === data.name);
      if (!target) fail(404, '该学生尚未提交');
      if (data.revision !== undefined && data.revision !== target.revision) fail(409, '作业已有更新，请刷新后重试');
      let next;
      try {
        next = reviewSubmission(assignment, data.name, data.score, String(data.comment ?? ''));
      } catch (error) {
        fail(400, error instanceof Error ? error.message : '复核内容不合法');
      }
      replaceAssignment({ ...next, teacherKey: assignment.teacherKey, invites: assignment.invites });
      return teacherData(workspace);
    }

    case 'regrade': {
      if (!workspace) fail(403, '只有教师可以批量验收');
      const assignment = store.assignments.find(
        (item) => item.id === data.assignmentId && item.teacherKey === workspace.key,
      );
      if (!assignment) fail(404, '作业不存在');
      replaceAssignment({ ...regradeAssignment(assignment), teacherKey: assignment.teacherKey, invites: assignment.invites });
      return teacherData(workspace);
    }

    case 'close': {
      if (!workspace) fail(403, '只有教师可以结束作业');
      const assignment = store.assignments.find(
        (item) => item.id === data.assignmentId && item.teacherKey === workspace.key,
      );
      if (!assignment) fail(404, '作业不存在');
      replaceAssignment({ ...closeAssignment(assignment), teacherKey: assignment.teacherKey, invites: assignment.invites });
      return teacherData(workspace);
    }

    default:
      fail(404, '接口不存在');
  }
}

/** 模拟数据初始化：新建工作区时可选地预置一个演示班级与作业 */
function seedDemo(teacherKey) {
  const roster = ['学生 01', '学生 02', '学生 03', '学生 04'];
  const klass = {
    id: 'C' + newKey().slice(0, 12),
    teacherKey,
    name: '网络工程 · 1 班（演示数据）',
    course: '计算机网络',
    roster,
    archived: false,
    createdAt: now(),
    demo: true,
  };
  const experiment = {
    id: 'tpl-ospf',
    title: 'OSPF 路由恢复与链路切换',
    course: klass.course,
    group: klass.name,
    kind: 'ospf',
    brief: 'PC1 需要与 PC2 双向互通。确认三台路由器都参与 OSPF 动态路由，并保证主链路断开后流量能经 R2 绕行。',
    base: ospfBase(),
    faults: [{ kind: 'ospf-disabled', deviceId: 'r2' }],
    checks: [
      { kind: 'reach', label: '正常通信', points: 30, srcDeviceId: 'pc1', dstIp: '10.0.3.10' },
      { kind: 'ospf', label: 'OSPF 协议配置', points: 30, deviceIds: ['r1', 'r2', 'r3'] },
      {
        kind: 'reach',
        label: '主链路断开后备用路径可用',
        points: 40,
        srcDeviceId: 'pc1',
        dstIp: '10.0.3.10',
        cutLinkIds: ['L3'],
        viaDeviceIds: ['r2'],
        stripStaticOn: ['r1', 'r2', 'r3'],
      },
    ],
    hints: true,
    answer: false,
    maxSubmits: 3,
    minutes: 30,
    demo: true,
  };
  const assignment = {
    ...publishAssignment(experiment, roster),
    id: 'A' + newKey().slice(0, 12),
    classId: klass.id,
    teacherKey,
    invites: Object.fromEntries(roster.map((name) => [name, newKey()])),
  };
  return { klass, assignment };
}

function ospfBase() {
  const host = (id, name, ip, gateway, x) => ({
    id,
    name,
    type: 'pc',
    position: { x, y: 240 },
    interfaces: [{ name: 'G0/0/1', ip, mask: '255.255.255.0', gateway }],
  });
  return {
    devices: [
      host('pc1', 'PC1', '10.0.1.10', '10.0.1.1', 40),
      host('pc2', 'PC2', '10.0.3.10', '10.0.3.1', 900),
      {
        id: 'r1',
        name: 'R1',
        type: 'router',
        position: { x: 300, y: 140 },
        ospfEnabled: true,
        interfaces: [
          { name: 'G0/0/0', ip: '10.0.1.1', mask: '255.255.255.0', mode: 'routed' },
          { name: 'G0/0/1', ip: '10.0.12.1', mask: '255.255.255.0', mode: 'routed' },
          { name: 'G0/0/2', ip: '10.0.13.1', mask: '255.255.255.0', mode: 'routed' },
        ],
      },
      {
        id: 'r2',
        name: 'R2',
        type: 'router',
        position: { x: 620, y: 90 },
        ospfEnabled: true,
        interfaces: [
          { name: 'G0/0/0', ip: '10.0.12.2', mask: '255.255.255.0', mode: 'routed' },
          { name: 'G0/0/1', ip: '10.0.23.2', mask: '255.255.255.0', mode: 'routed' },
        ],
      },
      {
        id: 'r3',
        name: 'R3',
        type: 'router',
        position: { x: 620, y: 360 },
        ospfEnabled: true,
        interfaces: [
          { name: 'G0/0/0', ip: '10.0.13.3', mask: '255.255.255.0', mode: 'routed' },
          { name: 'G0/0/1', ip: '10.0.23.3', mask: '255.255.255.0', mode: 'routed' },
          { name: 'G0/0/2', ip: '10.0.3.1', mask: '255.255.255.0', mode: 'routed' },
        ],
      },
    ],
    links: [
      { id: 'L1', source: { deviceId: 'pc1', port: 'G0/0/1' }, target: { deviceId: 'r1', port: 'G0/0/0' } },
      { id: 'L2', source: { deviceId: 'r1', port: 'G0/0/1' }, target: { deviceId: 'r2', port: 'G0/0/0' } },
      { id: 'L3', source: { deviceId: 'r1', port: 'G0/0/2' }, target: { deviceId: 'r3', port: 'G0/0/0' } },
      { id: 'L4', source: { deviceId: 'r2', port: 'G0/0/1' }, target: { deviceId: 'r3', port: 'G0/0/1' } },
      { id: 'L5', source: { deviceId: 'r3', port: 'G0/0/2' }, target: { deviceId: 'pc2', port: 'G0/0/1' } },
    ],
  };
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const path = (req.url || '/').split('?')[0];
  try {
    if (path === '/api/health' && req.method === 'GET') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ ok: true, storage: driver.name, version: '5.1.1' }));
      return;
    }
    if (path.startsWith('/api/')) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      if (req.method !== 'POST') fail(405, '仅支持 POST');
      const contentType = req.headers['content-type'] || '';
      if (!contentType.startsWith('application/json')) fail(415, '仅支持 JSON');
      let raw = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > MAX_BODY) fail(413, '请求体过大');
      }
      let data;
      try {
        data = JSON.parse(raw || '{}');
      } catch {
        fail(400, 'JSON 解析失败');
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400, '请求体必须是对象');
      const key = /^Bearer ([\w-]{24})$/.exec(req.headers.authorization || '')?.[1] ?? '';
      const payload = api(path.slice(5), data, key);
      await flush();
      res.end(JSON.stringify(payload));
      return;
    }
    const asset = /^\/assets\/[\w.-]+\.(css|js)$/.exec(path);
    if (req.method !== 'GET' || !(path === '/' || path === '/index.html' || asset)) fail(404, '未找到资源');
    res.setHeader(
      'Content-Type',
      (asset ? (asset[1] === 'css' ? 'text/css' : 'text/javascript') : 'text/html') + '; charset=utf-8',
    );
    res.end(readFileSync(asset ? 'dist' + path : 'dist/index.html'));
  } catch (error) {
    const status = error?.status ?? 500;
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: status === 500 ? '服务端内部错误' : String(error.message || '') }));
  }
});

async function boot() {
  driver = await createDriver();
  store = await driver.load();
  server.listen(PORT, HOST, () => {
    console.log('NetLab AI', server.address().port, driver.name);
  });
}

boot().catch((error) => {
  console.error('启动失败：', error);
  process.exit(1);
});
