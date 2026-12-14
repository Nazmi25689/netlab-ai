/**
 * 教学端界面冒烟测试（Playwright + 本机 Edge）。
 * 覆盖：教师建班 → 出题 → 发布 → 学生专属链接作答 → 服务端评分 → 教师复核 → 学生看反馈，
 * 以及离线单文件演示模式、90 秒演示与移动端无横向溢出。
 * 用法：npm run build && npm run offline && node scripts/classroom-smoke.cjs
 */
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright-core');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'netlab-classroom-'));
const offline = path.resolve('dist/NetLab-AI-v5.html');
let child;
let host;

async function start() {
  child = spawn(process.execPath, ['dist-ssr/live/index.js'], {
    cwd: process.cwd(),
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', NETLAB_MEMORY: '0', NETLAB_DATA_DIR: dir },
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

async function noOverflow(page, label) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 1, `${label} 出现横向溢出：${overflow}px`);
}

(async () => {
  if (!fs.existsSync(offline)) throw new Error('缺少 dist/NetLab-AI-v5.html，请先运行 npm run offline');
  const browser = await chromium.launch({ channel: 'msedge' });
  try {
    await start();
    const teacher = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const student = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    for (const page of [teacher, student]) {
      page.setDefaultTimeout(15000);
      page.on('pageerror', (error) => console.error('pageerror:', error.message));
    }

    // ---------- 教师：建班 → 出题 → 发布 ----------
    await teacher.goto(host + '/#teacher');
    await teacher.getByText('教师工作台').first().waitFor();
    await teacher.getByRole('button', { name: '班级与课程' }).click();
    await teacher.getByLabel('班级名称').fill('网络工程 · 1 班');
    await teacher.getByLabel('所属课程').fill('计算机网络');
    await teacher.getByLabel(/学生编号/).fill('学生 01，学生 02');
    await teacher.getByRole('button', { name: '创建班级' }).click();
    await teacher.getByText('班级已创建').waitFor();

    await teacher.getByRole('button', { name: '创建实验' }).click();
    await teacher.getByText('OSPF 三角拓扑综合实验').first().waitFor();
    await teacher.getByText('预检通过').waitFor();
    await teacher.getByRole('button', { name: '发布到班级' }).click();
    await teacher.getByText('已发布').first().waitFor();

    const studentLink = await teacher.getByLabel('学生 01 专属链接').inputValue();
    assert.ok(studentLink.includes('#room='), '学生专属链接应包含 room 密钥');

    // ---------- 学生：作答 → 提交 ----------
    await student.goto(studentLink);
    await student.getByText('实验要求').waitFor();
    await student.getByText('评分项').waitFor();
    await noOverflow(student, '学生实验页');
    await student.locator('[data-id="r2"]').click();
    await student.getByLabel('启用 OSPF（区域 0）').check();
    await student.getByPlaceholder(/记录你的排查过程/).fill('断链复测发现备用路径失效，启用 R2 OSPF 后恢复。');
    await student.getByRole('button', { name: '保存进度' }).click();
    await student.getByText(/进度已保存/).waitFor();
    await student.reload();
    assert.match(await student.getByPlaceholder(/记录你的排查过程/).inputValue(), /断链复测/);
    await student.getByRole('button', { name: '提交作业' }).click();
    await student.getByText('已提交，成绩由服务端用同一套引擎重新计算。').waitFor();
    await student.getByText('最近一次成绩').waitFor();
    const score = await student.locator('text=/\\d+ \\/ 100/').first().innerText();
    assert.ok(score.includes('100 / 100'), `修复后应得满分，实际：${score}`);

    // ---------- 教师：查看提交 → 复核 ----------
    await teacher.getByRole('button', { name: '刷新' }).click();
    await teacher.getByText('已刷新').waitFor();
    await teacher.getByRole('button', { name: '教学工作台' }).click();
    await teacher.getByRole('button', { name: '查看批改' }).first().click();
    await teacher.getByText('人工复核').waitFor();
    await teacher.getByLabel('最终成绩').fill('95');
    await teacher.getByLabel('教师评语').fill('排错思路清晰，补充说明断链验证过程。');
    await teacher.getByRole('button', { name: '保存复核' }).click();
    await teacher.getByText('复核已保存').waitFor();

    const downloaded = teacher.waitForEvent('download');
    await teacher.getByRole('button', { name: '导出 CSV' }).click();
    const csv = fs.readFileSync(await (await downloaded).path(), 'utf8');
    assert.match(csv, /学生 01.*100.*95.*排错思路清晰/);
    assert.match(csv, /学生 02/);

    // ---------- 学生：看到教师反馈 ----------
    await student.reload();
    await student.getByText(/教师复核 95 分/).waitFor();

    // ---------- 移动端布局 ----------
    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
    mobile.setDefaultTimeout(15000);
    await mobile.goto(host + '/#teacher');
    await mobile.getByText('教师工作台').first().waitFor();
    await noOverflow(mobile, '教师工作台（390×844）');
    await mobile.goto(studentLink);
    await mobile.getByText('实验要求').waitFor();
    await noOverflow(mobile, '学生实验页（390×844）');
    await mobile.setViewportSize({ width: 768, height: 1024 });
    await noOverflow(mobile, '学生实验页（平板）');
    await mobile.goto(host + '/#student');
    await mobile.getByRole('button', { name: '开始实验' }).click();
    await mobile.getByText(/剩余 \d+:/).first().waitFor();
    await mobile.goto(host + '/#demo');
    await mobile.getByText(/第 1 \/ 6 步/).waitFor();
    await mobile.close();

    // ---------- 离线单文件演示模式 ----------
    const fileUrl = pathToFileURL(offline).href;
    await teacher.goto(fileUrl + '#teacher');
    await teacher.getByText('教师工作台').first().waitFor();
    await teacher.getByText('演示数据 · 仅本标签页有效').waitFor();
    await teacher.getByRole('button', { name: '联机发布' }).click();
    await teacher.getByText('当前是离线演示模式').waitFor();

    await teacher.goto(fileUrl + '#student');
    await teacher.getByText('学生作业').first().waitFor();
    await teacher.getByRole('button', { name: '开始实验' }).click();
    await teacher.getByText('实验要求').waitFor();

    await teacher.clock.install();
    await teacher.goto(fileUrl + '#demo');
    await teacher.getByText('90 秒评委自动演示').first().waitFor();
    await teacher.getByText(/第 1 \/ 6 步/).waitFor();
    await teacher.getByRole('button', { name: '下一步' }).click();
    await teacher.getByText(/第 2 \/ 6 步/).waitFor();
    await teacher.getByRole('button', { name: '暂停' }).click();
    await teacher.getByRole('button', { name: '继续' }).click();
    for (let stage = 3; stage <= 6; stage++) {
      await teacher.clock.runFor(15000);
      await teacher.getByText(new RegExp('第 ' + stage + ' / 6 步')).waitFor();
    }
    await teacher.clock.runFor(15000);
    await teacher.getByText(/演示结束。/).waitFor();
    await teacher.getByRole('button', { name: '退出演示' }).click();
    await teacher.getByText('今天想学习什么？').waitFor();

    // 首页三个快捷入口
    await teacher.getByRole('button', { name: /教师体验/ }).click();
    await teacher.getByText('教师工作台').first().waitFor();

    console.log('classroom smoke: 建班、出题、发布、学生作答、服务端评分、教师复核、离线演示、90 秒演示与移动端布局全部通过');
  } finally {
    await browser.close();
    await stop();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
