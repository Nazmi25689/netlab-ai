/**
 * 采集 V5.1 真实运行截图（联机服务端 + 本机 Edge），输出到 docs/v5.1/screenshots/。
 * 用法：npm run build && node scripts/v51-screenshots.cjs
 */
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');

// 版本化输出目录：默认 v512，可传参（如 docs/v5.1/screenshots/v513）与旧截图并存，方便前后对比
const out = path.resolve(process.argv[2] || 'docs/v5.1/screenshots/v512');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'netlab-shots-'));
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

(async () => {
  fs.mkdirSync(out, { recursive: true });
  await start();
  const browser = await chromium.launch({ channel: 'msedge' });
  try {
    const teacher = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const student = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    for (const page of [teacher, student]) page.setDefaultTimeout(15000);
    const shot = (page, name) => page.screenshot({ path: path.join(out, name), fullPage: false });

    await teacher.goto(host + '/#home');
    await teacher.getByText('今天想学习什么？').waitFor();
    await shot(teacher, '01-首页三入口.png');

    await teacher.goto(host + '/#teacher');
    await teacher.getByText('教师工作台').first().waitFor();
    await teacher.getByRole('button', { name: '班级与课程' }).click();
    await teacher.getByLabel('班级名称').fill('网络工程 · 1 班');
    await teacher.getByLabel('所属课程').fill('计算机网络');
    await teacher.getByLabel(/学生编号/).fill('学生 01，学生 02，学生 03，学生 04');
    await teacher.getByRole('button', { name: '创建班级' }).click();
    await teacher.getByText('班级已创建').waitFor();
    await shot(teacher, '02-班级管理.png');

    await teacher.getByRole('button', { name: '创建实验' }).click();
    await teacher.getByText('预检通过').waitFor();
    await shot(teacher, '03-可视化出题与预检.png');

    // V5.2 教学版：AI 辅助出题（预置示例走同一解析与引擎预检链路）
    await teacher.getByRole('button', { name: /AI 辅助出题/ }).click();
    await teacher.getByRole('button', { name: /大二 OSPF 路由修复，断链绕行，20 分钟/ }).click();
    await teacher.getByText('预置示例 · 未调用任何模型').waitFor();
    await shot(teacher, '03b-AI辅助出题-预置示例与引擎预检.png');
    await teacher.getByRole('button', { name: '应用到编辑器（不发布）' }).click();
    await teacher.getByText('已应用到编辑器').waitFor();
    await teacher.getByRole('heading', { name: /设备参数/ }).scrollIntoViewIfNeeded();
    await shot(teacher, '03c-设备参数编辑与联动预检.png');

    await teacher.getByRole('button', { name: '发布到班级' }).click();
    await teacher.getByText('已发布').first().waitFor();
    await teacher.getByText('教师管理链接').waitFor();
    await shot(teacher, '04-联机发布与专属链接.png');

    const studentLink = await teacher.getByLabel('学生 01 专属链接').inputValue();
    await student.goto(studentLink);
    await student.getByText('实验要求').waitFor();
    await student.locator('[data-id="r2"]').click();
    await shot(student, '05-学生实验与初始故障.png');
    await student.getByLabel('启用 OSPF（区域 0）').check();
    await student.getByPlaceholder(/记录你的排查过程/).fill('断链复测发现备用路径失效，启用 R2 OSPF 后恢复。');
    await shot(student, '06-学生修复配置.png');
    await student.getByRole('button', { name: '提交作业' }).click();
    await student.getByText('最近一次成绩').waitFor();
    await shot(student, '07-学生提交与服务端评分.png');

    await teacher.getByRole('button', { name: '刷新' }).click();
    await teacher.getByText('已刷新').waitFor();
    await teacher.getByRole('button', { name: '教学工作台' }).click();
    await shot(teacher, '08-教师工作台统计.png');
    await teacher.getByRole('heading', { name: '成绩分布' }).scrollIntoViewIfNeeded();
    await shot(teacher, '08b-成绩分布-知识点与教学建议.png');
    await teacher.getByRole('button', { name: '查看批改' }).first().click();
    await teacher.getByText('人工复核').waitFor();
    await teacher.getByLabel('最终成绩').fill('95');
    await teacher.getByLabel('教师评语').fill('排错思路清晰，补充说明断链验证过程。');
    await teacher.getByRole('button', { name: '保存复核' }).click();
    await teacher.getByText('复核已保存').waitFor();
    await shot(teacher, '09-批改复核.png');

    await student.reload();
    await student.getByText(/教师复核 95 分/).waitFor();
    await shot(student, '10-学生查看教师反馈.png');

    await teacher.goto(host + '/#demo');
    await teacher.getByText('90 秒评委自动演示').first().waitFor();
    await shot(teacher, '11-演示-第1步痛点.png');
    await teacher.getByRole('button', { name: '下一步' }).click();
    await teacher.getByText(/第 2 \/ 8 步/).waitFor();
    await shot(teacher, '12-演示-第2步AI出题未调用模型.png');
    await teacher.getByRole('button', { name: '下一步' }).click();
    await teacher.getByText(/第 3 \/ 8 步/).waitFor();
    await shot(teacher, '13-演示-第3步预检发布.png');
    await teacher.getByRole('button', { name: '下一步' }).click();
    await teacher.getByText(/第 4 \/ 8 步/).waitFor();
    await shot(teacher, '14-演示-第4步学生排错.png');
    await teacher.getByRole('button', { name: '下一步' }).click();
    await teacher.getByText(/第 5 \/ 8 步/).waitFor();
    await shot(teacher, '15-演示-第5步断链绕行.png');
    await teacher.getByRole('button', { name: '下一步' }).click();
    await teacher.getByText(/第 6 \/ 8 步/).waitFor();
    await shot(teacher, '16-演示-第6步评分复核.png');
    await teacher.getByRole('button', { name: '下一步' }).click();
    await teacher.getByText(/第 7 \/ 8 步/).waitFor();
    await shot(teacher, '17-演示-第7步学情建议.png');
    await teacher.getByRole('button', { name: '下一步' }).click();
    await teacher.getByText(/第 8 \/ 8 步/).waitFor();
    await shot(teacher, '18-演示-第8步总结.png');

    // 桌面重点分辨率（1280×720 与 1920×1080）
    await teacher.setViewportSize({ width: 1280, height: 720 });
    await teacher.screenshot({ path: path.join(out, '19-教师工作台-1280x720.png') });
    await teacher.setViewportSize({ width: 1920, height: 1080 });
    await teacher.screenshot({ path: path.join(out, '20-教师工作台-1920x1080.png') });

    console.log('截图已保存到 ' + out);
  } finally {
    await browser.close();
    await stop();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
