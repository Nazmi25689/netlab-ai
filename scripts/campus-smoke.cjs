// Run npm run test:campus after npm run offline. Requires installed Edge (or BROWSER_CHANNEL=chrome).
const { chromium } = require('playwright-core'),
  assert = require('node:assert/strict');
(async () => {
  const b = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' });
  try {
    const p = await b.newPage();
    p.setDefaultTimeout(4500);
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    const url = require('url').pathToFileURL(require('path').resolve(process.argv[2] || 'dist', 'NetLab-AI-v5.html')).href;
    await p.context().setOffline(true);
    await p.goto(url + '#canvas');
    await p.getByText('⑩ 思科实训', { exact: true }).waitFor();
    const lab = p.locator('.campus');
    const go = async (hash) =>
      p.evaluate((h) => {
        location.hash = h;
      }, hash);
    await go('#campus');
    await lab.waitFor();
    await p.goBack();
    await lab.waitFor({ state: 'hidden' });
    await p.goForward();
    await lab.waitFor();
    await go('#topo=bad');
    await lab.waitFor({ state: 'hidden' });
    await go('#campus');
    await lab.waitFor();
    await lab.getByText('返回画布').click();
    await lab.waitFor({ state: 'hidden' });
    assert(!p.url().includes('#campus'));
    await p.goto(url + '#campus');
    await lab.waitFor();
    await p.reload();
    await lab.waitFor();
    console.log('navigation OK');
    const click = (t) => lab.getByRole('button', { name: t, exact: true }).first().click();
    const txt = lab.getByLabel('设备配置');
    const find = () => lab.locator('.findings').innerText();
    await click('载入本机参考配置');
    const r3 = await txt.inputValue();
    await click('R1');
    const r1 = (await txt.inputValue()).replace(
      'excluded-address 200.10.10.1',
      'excluded-address 200.10.10.1 200.10.10.100',
    );
    await txt.fill(r1);
    await click('R4');
    await txt.fill(
      (await txt.inputValue()).replace('222.222.222.0 255.255.255.0', '222.222.192.0 255.255.224.0'),
    );
    await click('R5');
    await txt.fill((await txt.inputValue()).replace('0.0.0.0 0.0.0.0', '200.10.0.0 255.255.0.0'));
    await click('全网验收');
    const panel = await lab.locator('.columns').innerText();
    assert.match(panel, /6 \/ 6/);
    assert.match(panel, /200.10.10.101/);
    assert.match(panel, /200.10.10.102/);
    console.log('two summaries + DHCP 6/6 OK');
    await click('思科排错');
    await click('R1');
    await txt.fill(
      r1 + '\n200.10.10.101 0011.2233.4455 Automatic Dec 13 2026 10:00 AM\nFa0/0 200.10.10.1 [up/down]',
    );
    assert.match(await find(), /1 条自动租约/);
    assert.match(await find(), /up\/down/);
    assert.doesNotMatch(await find(), /建议补丁/);
    await click('R3');
    await txt.fill(r3.replace('ip nat outside', '') + '\nhostname R4');
    assert.match(await find(), /多个主机名/);
    assert.doesNotMatch(await find(), /复制补丁/);
    await txt.fill(r3 + '\nenable secret dummyPass');
    assert(!(await txt.inputValue()).includes('dummyPass'));
    const old = await txt.inputValue();
    await txt.fill('x'.repeat(525000));
    await lab.getByRole('alert').waitFor();
    assert.equal(await txt.inputValue(), old);
    console.log('mixed configs + redaction + size guard OK');
    await txt.fill(r3.replace('ip nat outside', ''));
    assert.match(await find(), /复制补丁/);
    await txt.fill(r3);
    assert.doesNotMatch(await find(), /复制补丁/);
    // 桌面窗口缩放与分屏档位（V5.1.2 起不再为手机/平板做专项适配）
    for (const width of [640, 1024, 1440]) {
      await p.setViewportSize({ width, height: 850 });
      for (const t of ['配置练习', '思科排错', '全网验收', '连线与导出']) {
        await click(t);
        assert(await lab.evaluate((e) => e.scrollWidth <= e.clientWidth));
      }
    }
    const download = p.waitForEvent('download');
    await click('下载 9 台配置与连线表');
    console.log((await download).suggestedFilename());
    assert.deepEqual(errors, []);
    console.log('offline OK');
  } finally {
    await b.close();
  }
})();
