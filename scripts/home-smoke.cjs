const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const url = require('url').pathToFileURL(require('path').resolve(process.argv[2] || 'dist', 'NetLab-AI-v5.html')).href;
(async () => {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' });
  try {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    p.on('pageerror', e => errors.push(e.message));
    p.setDefaultTimeout(8000);
    await p.context().setOffline(true);
    const click = name => p.getByText(name, { exact: true }).first().click();
    const btn = name => p.getByRole('button', { name, exact: true });
    const home = () => p.locator('.hub-entry').waitFor();
    await p.goto(url);
    await home();
    // V5.2.0 首页：三个主入口 + 突出的 90 秒演示按钮
    assert.equal(await p.locator('.hub-entry button').count(), 3);
    assert.equal(await p.locator('.hub-demo').count(), 1);
    for (const label of ['教师工作台', '学生学习', '自由实验', '90 秒自动演示']) await p.getByText(label, { exact: true }).first().waitFor();
    await click('自由实验');
    await click('PC');
    await p.locator('.react-flow__node').first().waitFor();
    await click('首页');
    await home();
    // 首页顶部工具：错题画像
    await btn('我的错题画像').click();
    await p.getByRole('dialog', { name: '错题画像' }).waitFor();
    await p.getByRole('dialog', { name: '错题画像' }).getByLabel('关闭').click();
    console.log('home, 3 entries + demo + profile OK');
    // 自由实验：画布、撤销重做、草稿
    await click('自由实验');
    await p.locator('.react-flow__node').first().waitFor();
    const before = await p.locator('.react-flow__node').count();
    await click('PC');
    await p.waitForFunction((n) => document.querySelectorAll('.react-flow__node').length === n + 1, before);
    const newNodeId = await p.locator('.react-flow__node').last().getAttribute('data-id');
    await btn('撤销').click();
    await p.locator(`[data-id="${newNodeId}"]`).waitFor({ state: 'detached' });
    await btn('重做').click();
    await p.locator(`[data-id="${newNodeId}"]`).waitFor();
    await p.reload();
    await p.locator('.react-flow__node').first().waitFor();
    console.log('free canvas, undo, redo and draft OK');
    // 自由实验收纳的高级工具：校园网实训（原路返回画布）
    await click('校园网实训');
    await p.getByText('返回画布').waitFor();
    await click('返回画布');
    await p.locator('.react-flow__node').first().waitFor();
    // Packet Tracer 命令练习（back=canvas 原路返回画布）
    await click('Packet Tracer');
    await p.getByText('思科 IOS · 静态路由', { exact: true }).waitFor();
    await click('返回画布');
    await p.locator('.react-flow__node').first().waitFor();
    // AI 幻觉猎手弹窗（高级工具）
    await click('AI 幻觉猎手');
    const hunter = p.getByRole('dialog', { name: 'AI 建网验真' });
    await hunter.waitFor();
    await hunter.getByText(/AI 幻觉猎手/).first().waitFor();
    await hunter.getByLabel('关闭').click();
    // 60 秒体验降为操作教程
    await btn('60 秒操作教程').waitFor();
    await click('首页');
    await home();
    console.log('advanced tools on free canvas OK');
    // 学生学习：学习导航整合课程/厂商/故障/学习中心
    await click('学生学习');
    await p.getByText('学生作业').first().waitFor();
    for (const label of ['课程学习', '厂商实训', '故障挑战', '学习中心 · 错题与成绩']) await p.getByText(label, { exact: true }).waitFor();
    await click('厂商实训');
    for (const title of ['华为 eNSP · VRP 命令练习', '思科 Packet Tracer · IOS 命令练习']) {
      await click(title);
      await click('模拟验收');
      await p.getByText(/^未通过 ·/).waitFor();
      await p.locator('summary').click();
      const input = p.getByLabel('CLI 命令输入');
      for (const cmd of (await p.locator('pre').innerText()).split('\n')) {
        await input.fill(cmd);
        await input.press('Enter');
      }
      await click('模拟验收');
      await p.getByText(/^通过 · PC1/).waitFor();
      await click('重置练习');
      await click('模拟验收');
      await p.getByText(/^未通过 ·/).waitFor();
      await click('返回厂商实训');
    }
    await click('思科 · 校园网综合实训');
    await click('返回厂商实训');
    // 从学生学习进入的课程/厂商实训/故障挑战：返回应回到学生学习
    await click('返回学生学习');
    await p.getByText('学生作业').first().waitFor();
    await click('课程学习');
    await click('返回学生学习');
    await p.getByText('学生作业').first().waitFor();
    await click('故障挑战');
    await click('返回学生学习');
    await p.getByText('学生作业').first().waitFor();
    console.log('student hub + vendor exercises + back-to-student OK');
    // 课程学习：从学生学习导航进入，发包诊断与数据包对比逐跳回放
    await click('课程学习');
    await p.locator('.hub-row').first().click();
    await click('发包诊断');
    await click('数据包对比 · 逐跳回放');
    const dialog = p.getByRole('dialog');
    await click('下一跳');
    assert.equal(await dialog.locator('td.changed').count(), 0); // SW1
    await click('下一跳');
    assert.equal(await dialog.locator('td.changed').count(), 3); // R1
    if (process.env.SNAPSHOTS) await p.screenshot({ path: '../NetLab-V513-packet.png' });
    await click('投屏放大');
    await click('还原窗口');
    await click('播放');
    await click('暂停');
    await dialog.getByText('回 1 · PC3').click();
    assert.equal(await dialog.locator('td.changed').count(), 0);
    await btn('关闭回放').click();
    await click('访问 PC3');
    await p.getByText(/^答对了/).waitFor();
    await click('首页');
    await home();
    console.log('packet walk OK');
    // 故障挑战：盲排考场仍可用
    await click('学生学习');
    await click('故障挑战');
    await click('盲排考场');
    await p.getByText(/阶梯提示（每次/).waitFor();
    await click('首页');
    await home();
    // 学习中心：错题与成绩画像
    await click('学生学习');
    await click('学习中心 · 错题与成绩');
    await p.getByRole('dialog', { name: '错题画像' }).waitFor();
    await p.getByRole('dialog', { name: '错题画像' }).getByLabel('关闭').click();
    await click('首页');
    await home();
    console.log('challenge and profile OK');
    // 旧链接可用且返回合理（无死入口）
    for (const [hash, heading] of [
      ['#courses', '课程学习'], ['#vendors', '厂商实训'], ['#challenge', '故障挑战'], ['#help', '快速上手'],
    ]) {
      await p.goto(url + hash);
      await p.getByRole('heading', { name: heading }).waitFor();
      await click('返回首页');
      await home();
    }
    await p.goto(url + '#settings');
    await p.locator('select').selectOption('250');
    await click('返回首页');
    await home();
    console.log('legacy links and back OK');
    // 桌面窗口缩放与分屏档位（PC 优先，含窄窗口单列布局）
    for (const width of [1024, 1280, 1440, 1920]) {
      await p.setViewportSize({ width, height: 844 });
      assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    assert.deepEqual(errors, []);
    console.log('desktop zoom and home responsive OK');
  } finally { await browser.close(); }
})();
