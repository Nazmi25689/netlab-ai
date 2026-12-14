/**
 * 教学端界面冒烟测试（Playwright + 本机 Edge）。
 * 覆盖：教师建班 → 出题 → 发布 → 学生专属链接作答 → 服务端评分 → 教师复核 → 学生看反馈，
 * 离线单文件演示模式、90 秒演示、桌面多分辨率无横向溢出与演示画布窗口变化后的拓扑重适配。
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

    // ---------- 桌面多分辨率布局（重点适配档位，无横向溢出） ----------
    const desktopViewports = [
      { width: 1280, height: 720 },
      { width: 1366, height: 768 },
      { width: 1440, height: 900 },
      { width: 1536, height: 864 },
      { width: 1920, height: 1080 },
    ];
    for (const viewport of desktopViewports) {
      await teacher.setViewportSize(viewport);
      await noOverflow(teacher, `教师工作台（${viewport.width}×${viewport.height}）`);
    }
    for (const viewport of [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }]) {
      await student.setViewportSize(viewport);
      await student.getByText('实验要求').waitFor();
      await noOverflow(student, `学生实验页（${viewport.width}×${viewport.height}）`);
    }

    // ---------- 90 秒演示：窗口变化后拓扑重新适配，设备不超出画布 ----------
    const demo = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    demo.setDefaultTimeout(15000);
    await demo.goto(host + '/#demo');
    await demo.getByText(/第 1 \/ 6 步/).waitFor();
    await demo.locator('[aria-label="演示拓扑"] .react-flow__node').first().waitFor();
    await demo.waitForTimeout(600);

    const assertNodesInsideCanvas = async (label) => {
      const boxes = await demo.evaluate(() => {
        const canvas = document.querySelector('[aria-label="演示拓扑"]');
        const c = canvas.getBoundingClientRect();
        const nodes = [...canvas.querySelectorAll('.react-flow__node')].map((node) => {
          const r = node.getBoundingClientRect();
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
        });
        return { canvas: { left: c.left, top: c.top, right: c.right, bottom: c.bottom }, nodes };
      });
      assert.ok(boxes.nodes.length >= 4, `${label} 演示画布至少应有 4 台设备，实际 ${boxes.nodes.length}`);
      for (const node of boxes.nodes) {
        assert.ok(
          node.left >= boxes.canvas.left - 1 && node.right <= boxes.canvas.right + 1 &&
            node.top >= boxes.canvas.top - 1 && node.bottom <= boxes.canvas.bottom + 1,
          `${label} 设备超出画布：节点 [${node.left},${node.top},${node.right},${node.bottom}] vs 画布 [${boxes.canvas.left},${boxes.canvas.top},${boxes.canvas.right},${boxes.canvas.bottom}]`,
        );
      }
    };

    await assertNodesInsideCanvas('演示画布 1920×1080');
    for (const viewport of [{ width: 1280, height: 720 }, { width: 1100, height: 650 }]) {
      await demo.setViewportSize(viewport);
      await demo.waitForTimeout(600);
      await assertNodesInsideCanvas(`演示画布 ${viewport.width}×${viewport.height}`);
    }
    await demo.close();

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

    // 首页三个主入口（V5.2.0）
    await teacher.getByRole('button', { name: /教师工作台/ }).click();
    await teacher.getByText('教师工作台').first().waitFor();

    console.log('classroom smoke: 建班、出题、发布、学生作答、服务端评分、教师复核、离线演示、90 秒演示、桌面多分辨率与演示画布重适配全部通过');
  } finally {
    await browser.close();
    await stop();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
