const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const url = require('url').pathToFileURL(require('path').resolve(process.argv[2] || 'dist', 'NetLab-AI-v5.html')).href;
(async () => {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' });
  try {
    const p = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    const errors = [];
    p.on('pageerror', e => errors.push(e.message));
    p.setDefaultTimeout(5000);
    await p.context().setOffline(true);
    const click = name => p.getByText(name, { exact: true }).first().click();
    const btn = name => p.getByRole('button', { name, exact: true });
    const home = () => p.locator('.hub-grid').waitFor();
    await p.goto(url);
    await home();
    assert.equal(await p.locator('.hub-grid button').count(), 6);
    for (const label of ['AI 实验室', '学习中心']) {
      await click(label);
      await btn('关闭').click();
    }
    await click('自由实验');
    await click('PC');
    await p.locator('.react-flow__node').first().waitFor();
    await btn('撤销').click();
    await p.locator('.react-flow__node').waitFor({state:'detached'});
    await btn('重做').click();
    await p.locator('.react-flow__node').first().waitFor();
    await p.reload();
    await p.locator('.react-flow__node').first().waitFor();
    await click('首页');
    await home();
    await p.reload();
    await click('自由实验');
    await p.locator('.react-flow__node').first().waitFor();
    await click('首页');
    console.log('home, AI, profile, undo, redo and draft OK');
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
    await click('返回首页');
    console.log('vendor exercises OK');
    await btn('设置').click();
    await p.locator('select').selectOption('250');
    await click('返回首页');
    await click('课程学习');
    await p.locator('.hub-row').first().click();
    await click('发包诊断');
    await click('数据包对比 · 逐跳回放');
    const dialog = p.getByRole('dialog');
    await click('下一跳');
    assert.equal(await dialog.locator('td.changed').count(), 0); // SW1
    await click('下一跳');
    assert.equal(await dialog.locator('td.changed').count(), 3); // R1
    if (process.env.SNAPSHOTS) await p.screenshot({path:'../NetLab-V41-packet.png'});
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
    await click('自由实验');
    await p.locator('.react-flow__node').first().waitFor();
    assert.equal(await p.locator('.react-flow__node').count(), 1);
    await click('首页');
    await click('故障挑战');
    await click('盲排考场');
    await p.getByText(/阶梯提示（每次/).waitFor();
    await click('首页');
    await home();
    // 桌面窗口缩放与分屏档位（V5.1.2 起不再为手机/平板做专项适配）
    for (const width of [640, 768, 1024, 1440, 1920]) {
      await p.setViewportSize({width,height:844});
      assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    assert.deepEqual(errors, []);
    console.log('packet walk, exam and responsive home OK');
  } finally { await browser.close(); }
})();
