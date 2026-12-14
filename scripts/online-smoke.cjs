/**
 * 联机服务端冒烟测试（纯 Node，不依赖浏览器）。
 * 覆盖：服务端评分、越权拒绝、师生隔离、重启恢复、换数据目录、过期清理、静态托管与数据目录保护。
 * 用法：npm run test:online
 */
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'netlab-online-'));
const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'netlab-fresh-'));
let child;
let host;

async function start({ entry = 'dist-ssr/live/index.js', folder = dir, cwd = process.cwd(), env = {} } = {}) {
  child = spawn(process.execPath, [entry], {
    cwd,
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', NETLAB_MEMORY: '0', NETLAB_DATA_DIR: folder, ...env },
  });
  const [line] = await once(child.stdout, 'data');
  host = 'http://127.0.0.1:' + line.toString().split(' ')[2];
}

async function stop() {
  if (!child || child.exitCode !== null) return;
  const done = once(child, 'exit');
  child.kill();
  await done;
}

async function api(action, key, data = {}) {
  return fetch(host + '/api/' + action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) },
    body: JSON.stringify(data),
  });
}

const experiment = {
  id: 'tpl-ospf',
  title: 'OSPF 路由恢复与链路切换',
  course: '计算机网络',
  group: '网络工程 · 1 班',
  kind: 'ospf',
  brief: '确认三台路由器都参与 OSPF，并保证主链路断开后流量能经 R2 绕行。',
  base: {
    devices: [
      { id: 'pc1', name: 'PC1', type: 'pc', position: { x: 40, y: 240 }, interfaces: [{ name: 'G0/0/1', ip: '10.0.1.10', mask: '255.255.255.0', gateway: '10.0.1.1' }] },
      { id: 'pc2', name: 'PC2', type: 'pc', position: { x: 900, y: 240 }, interfaces: [{ name: 'G0/0/1', ip: '10.0.3.10', mask: '255.255.255.0', gateway: '10.0.3.1' }] },
      { id: 'r1', name: 'R1', type: 'router', position: { x: 300, y: 140 }, ospfEnabled: true, interfaces: [
        { name: 'G0/0/0', ip: '10.0.1.1', mask: '255.255.255.0', mode: 'routed' },
        { name: 'G0/0/1', ip: '10.0.12.1', mask: '255.255.255.0', mode: 'routed' },
        { name: 'G0/0/2', ip: '10.0.13.1', mask: '255.255.255.0', mode: 'routed' },
      ] },
      { id: 'r2', name: 'R2', type: 'router', position: { x: 620, y: 90 }, ospfEnabled: true, interfaces: [
        { name: 'G0/0/0', ip: '10.0.12.2', mask: '255.255.255.0', mode: 'routed' },
        { name: 'G0/0/1', ip: '10.0.23.2', mask: '255.255.255.0', mode: 'routed' },
      ] },
      { id: 'r3', name: 'R3', type: 'router', position: { x: 620, y: 360 }, ospfEnabled: true, interfaces: [
        { name: 'G0/0/0', ip: '10.0.13.3', mask: '255.255.255.0', mode: 'routed' },
        { name: 'G0/0/1', ip: '10.0.23.3', mask: '255.255.255.0', mode: 'routed' },
        { name: 'G0/0/2', ip: '10.0.3.1', mask: '255.255.255.0', mode: 'routed' },
      ] },
    ],
    links: [
      { id: 'L1', source: { deviceId: 'pc1', port: 'G0/0/1' }, target: { deviceId: 'r1', port: 'G0/0/0' } },
      { id: 'L2', source: { deviceId: 'r1', port: 'G0/0/1' }, target: { deviceId: 'r2', port: 'G0/0/0' } },
      { id: 'L3', source: { deviceId: 'r1', port: 'G0/0/2' }, target: { deviceId: 'r3', port: 'G0/0/0' } },
      { id: 'L4', source: { deviceId: 'r2', port: 'G0/0/1' }, target: { deviceId: 'r3', port: 'G0/0/1' } },
      { id: 'L5', source: { deviceId: 'r3', port: 'G0/0/2' }, target: { deviceId: 'pc2', port: 'G0/0/1' } },
    ],
  },
  faults: [{ kind: 'ospf-disabled', deviceId: 'r2' }],
  checks: [
    { kind: 'reach', label: '正常通信', points: 30, srcDeviceId: 'pc1', dstIp: '10.0.3.10' },
    { kind: 'ospf', label: 'OSPF 协议配置', points: 30, deviceIds: ['r1', 'r2', 'r3'] },
    { kind: 'reach', label: '主链路断开后备用路径可用', points: 40, srcDeviceId: 'pc1', dstIp: '10.0.3.10', cutLinkIds: ['L3'], viaDeviceIds: ['r2'], stripStaticOn: ['r1', 'r2', 'r3'] },
  ],
  hints: true,
  answer: false,
  maxSubmits: 3,
  minutes: 30,
};

const faulted = () => {
  const topology = JSON.parse(JSON.stringify(experiment.base));
  topology.devices.find((device) => device.id === 'r2').ospfEnabled = false;
  return topology;
};

const fixed = () => {
  const topology = JSON.parse(JSON.stringify(experiment.base));
  topology.devices.find((device) => device.id === 'r2').ospfEnabled = true;
  return topology;
};

(async () => {
  try {
    await start();
    const health = await (await fetch(host + '/api/health')).json();
    assert.equal(health.ok, true);
    assert.equal(health.storage, 'file');

    // 教师工作区
    const teacher = (await (await api('teacher')).json()).teacherKey;
    assert.match(teacher, /^[\w-]{24}$/);
    assert.equal((await api('read', 'bad-key')).status, 403);
    assert.equal((await api('read', '')).status, 403);

    // 班级
    const saved = await (await api('class', teacher, { action: 'save', name: '网络工程 · 1 班', course: '计算机网络', roster: ['学生 01', '学生 02'] })).json();
    const classId = saved.classes[0].id;
    assert.equal(saved.classes[0].roster.length, 2);
    assert.equal((await api('class', teacher, { action: 'save', name: 'x', course: 'y', roster: ['01', '01'] })).status, 400);

    // 发布（服务端重新预检）
    assert.equal((await api('publish', teacher, { classId, experiment: { ...experiment, faults: [] } })).status, 400);
    const published = await (await api('publish', teacher, { classId, experiment })).json();
    const assignmentId = published.assignment.id;
    const studentKey = published.invites.find((item) => item.name === '学生 01').key;
    const otherKey = published.invites.find((item) => item.name === '学生 02').key;
    assert.notEqual(studentKey, otherKey);
    assert.equal(published.assignment.teacherKey, undefined, '教师响应不应回传教师密钥');

    // 学生只能看到自己的作业，且拿不到教师凭证与参考答案
    const view = (await (await api('read', studentKey)).json()).view;
    assert.equal(view.name, '学生 01');
    assert.ok(view.deadline > view.serverTime);
    assert.equal((await (await api('read', studentKey)).json()).view.deadline, view.deadline);
    assert.equal(view.experiment.reference, undefined);
    assert.equal(JSON.stringify(view).includes('ospf-disabled'), false);
    assert.equal(JSON.stringify(view).includes(teacher), false);
    assert.equal((await (await api('read', otherKey)).json()).view.submission, undefined);

    // 服务端评分：伪造的分数被忽略
    const forged = await (await api('submit', studentKey, { topology: faulted(), note: '直接提交', log: [], revision: 0, score: 100, name: '学生 02' })).json();
    assert.equal(forged.view.submission.auto.score, 30);
    assert.equal(forged.view.name, '学生 01');
    assert.equal(forged.view.submission.revision, 1);

    // 越权：学生不能复核、建班、发布、结束作业
    assert.equal((await api('review', studentKey, { assignmentId, name: '学生 01', score: 100, comment: 'x' })).status, 403);
    assert.equal((await api('class', studentKey, { action: 'save', name: 'x', course: 'y', roster: ['01'] })).status, 403);
    assert.equal((await api('publish', studentKey, { classId, experiment })).status, 403);
    assert.equal((await api('close', studentKey, { assignmentId })).status, 403);
    assert.equal((await api('regrade', studentKey, { assignmentId })).status, 403);

    // 提交校验：版本冲突、结构篡改、请求格式
    assert.equal((await api('submit', studentKey, { topology: faulted(), note: '', log: [], revision: 0 })).status, 409);
    const tampered = JSON.parse(JSON.stringify(experiment.base));
    tampered.devices.push({ ...tampered.devices[0], id: 'pc9', name: 'PC9' });
    assert.equal((await api('submit', studentKey, { topology: tampered, note: '', log: [], revision: 1 })).status, 400);
    assert.equal((await fetch(host + '/api/read', { method: 'GET' })).status, 405);
    assert.equal((await fetch(host + '/api/read', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' })).status, 415);
    assert.equal((await fetch(host + '/api/read', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'x'.repeat(200000) })).status, 413);

    // 修复后重交：成绩由服务端重算
    const resubmitted = await (await api('submit', studentKey, { topology: fixed(), note: '启用 R2 OSPF', log: ['断链复测'], revision: 1 })).json();
    assert.equal(resubmitted.view.submission.auto.score, 100);
    assert.equal(resubmitted.view.submits, 2);

    // 教师复核 + 批量验收
    assert.equal((await api('review', teacher, { assignmentId, name: '学生 01', score: 95, comment: '思路清晰', revision: 1 })).status, 409);
    const reviewed = await (await api('review', teacher, { assignmentId, name: '学生 01', score: 95, comment: '思路清晰', revision: 2 })).json();
    assert.equal(reviewed.assignments[0].submissions[0].review.score, 95);
    const regraded = await (await api('regrade', teacher, { assignmentId })).json();
    assert.equal(regraded.assignments[0].submissions[0].auto.score, 100);
    assert.equal((await api('submit', teacher, { topology: fixed(), note: '', log: [], revision: 0 })).status, 403);

    // 学生看到教师反馈，但看不到别人的成绩
    const afterReview = (await (await api('read', studentKey)).json()).view;
    assert.equal(afterReview.submission.review.score, 95);
    assert.equal(JSON.stringify(afterReview).includes('学生 02'), false);

    // 不同教师工作区互相隔离
    const second = (await (await api('teacher')).json()).teacherKey;
    const secondData = await (await api('read', second)).json();
    assert.equal(secondData.classes.length, 0);
    assert.equal(secondData.assignments.length, 0);
    assert.equal((await api('review', second, { assignmentId, name: '学生 01', score: 0, comment: 'x' })).status, 404);

    // 静态托管与数据目录保护
    assert.equal((await fetch(host + '/')).status, 200);
    assert.equal((await fetch(host + '/.netlab-data/store.json')).status, 404);
    assert.equal((await fetch(host + '/assets/../../package.json')).status, 404);

    // 服务重启后数据仍在（同一数据目录）
    await stop();
    await start();
    const restored = await (await api('read', teacher)).json();
    assert.equal(restored.assignments[0].submissions[0].review.score, 95);
    assert.equal(restored.classes.length, 1);
    const resumed = (await (await api('read', studentKey)).json()).view;
    assert.equal(resumed.deadline, view.deadline);
    assert.equal(resumed.submission.previousAttempts[0].score, 30);
    // 仅修改本轮临时目录中的第二名学生截止时间，验证服务端拒收超时作业
    await stop();
    const file = path.join(dir, 'store.json');
    const fixture = JSON.parse(fs.readFileSync(file, 'utf8'));
    fixture.assignments.find(a => a.id === assignmentId).deadlines['学生 02'] = Date.now() - 1000;
    fs.writeFileSync(file, JSON.stringify(fixture));
    await start();
    const late = await api('submit', otherKey, { topology: fixed(), revision: 0, deadline: Date.now() + 60000 });
    assert.equal(late.status, 400);
    assert.match(await late.text(), /实验时间已到/);

    // 换数据目录 = 重新部署：数据不存在
    await stop();
    await start({ folder: fresh });
    assert.equal((await api('read', teacher)).status, 403);
    await stop();

    // 同一数据目录 + 部署包目录也能恢复
    const bundle = path.resolve('dist-ssr/trae');
    if (fs.existsSync(path.join(bundle, 'server.js'))) {
      await start({ entry: 'server.js', cwd: bundle });
      const bundled = await (await api('read', teacher)).json();
      assert.equal(bundled.assignments[0].submissions[0].review.score, 95);
      await stop();
    }

    // 结束作业后学生不能再提交
    await start();
    assert.equal((await api('close', teacher, { assignmentId })).status, 200);
    const closed = (await (await api('read', studentKey)).json()).view;
    assert.equal(closed.closed, true);
    assert.equal((await api('submit', studentKey, { topology: fixed(), note: '', log: [], revision: 2 })).status, 400);
    await stop();

    // 过期体验班级自动失效
    await start({ folder: fresh, env: { NETLAB_DEMO_TTL: '1' } });
    const shortLived = (await (await api('teacher')).json()).teacherKey;
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal((await api('read', shortLived)).status, 403);
    await stop();

    // 内存模式：重启后数据不保留
    await start({ env: { NETLAB_MEMORY: '1' } });
    const memoryTeacher = (await (await api('teacher', '', { seed: true })).json()).teacherKey;
    const seeded = await (await api('read', memoryTeacher)).json();
    assert.equal(seeded.classes[0].name.includes('演示数据'), true);
    assert.equal(seeded.assignments[0].submissions.length, 0);
    await stop();
    await start({ env: { NETLAB_MEMORY: '1' } });
    assert.equal((await api('read', memoryTeacher)).status, 403);
    await stop();

    // 正式班级需要管理员令牌
    await start();
    assert.equal((await api('teacher', '', { formal: true })).status, 403);
    await stop();

    console.log('online smoke: 服务端评分、师生隔离、越权拒绝、重启恢复、换目录、过期清理、静态托管全部通过');
  } finally {
    await stop();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
