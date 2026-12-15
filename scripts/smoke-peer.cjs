'use strict';
// Run npm run build first. Uses an ephemeral loopback port and synthetic sessions.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { startServer, HOST_PASSWORD, REPO_ROOT } = require('../server/test/helpers/http-harness.js');
const click = (p, name) => p.getByRole('button', { name, exact: true }).click();
async function smoke() {
  const server = await startServer({
    clientDistPath: path.join(REPO_ROOT, 'client', 'dist'),
    env: { NODE_ENV: 'production' },
  });
  let browser;
  const errors = [];
  try {
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
    async function page(mobile) {
      const p = await browser.newPage(
        mobile
          ? { viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true }
          : { viewport: { width: 1360, height: 880 }, acceptDownloads: true },
      );
      p.setDefaultTimeout(12000);
      p.on('pageerror', (e) => errors.push(e.message));
      p.on('request', (r) => {
        if (/^https?:/.test(r.url()) && !r.url().startsWith(server.baseUrl + '/')) errors.push(r.url());
      });
      await p.goto(server.baseUrl);
      return p;
    }
    const host = await page(false);
    await host.getByPlaceholder('请输入姓名').fill('Host');
    await host.getByPlaceholder('请输入房间标题').fill('Demo');
    await host.getByPlaceholder('请输入授权口令').fill(HOST_PASSWORD);
    for (const label of ['创建房间', '我已牢记，继续主持', '新增互动页', 'URL 链接', '确认新增', '开始播放'])
      await click(host, label);
    const students = [];
    for (let i = 0; i < 3; i++) {
      const p = await page(true);
      await p.getByPlaceholder('请输入您的昵称').fill('Student' + i);
      await click(p, '加入房间');
      await click(p, '我已牢记，继续进入');
      students.push(p);
    }
    await click(host, '同题再投');
    await click(host, '填入工作坊示例');
    await host.getByLabel('题目', { exact: true }).fill('带有外部链接的邮件，下一步怎么做？');
    await click(host, '开始独立投票');
    const [p] = students;
    await p.locator('.peer-vote').waitFor();
    assert.equal(await p.locator('.peer-vote').evaluate((el) => el.scrollWidth <= el.clientWidth), true);
    if (process.env.PEER_SHOTS)
      await p.locator('.peer-vote').screenshot({ path: path.join(process.env.PEER_SHOTS, 'peer-vote.png') });
    const vote = async (p, i) => {
      const button = p.locator('button.peer-item').nth(i);
      await button.focus();
      await button.press('Enter');
      await p.getByText('本轮已投。', { exact: false }).waitFor();
    };
    await Promise.all(students.map((p, i) => vote(p, i)));
    await host.getByText('本轮已收 3 票', { exact: false }).waitFor();
    assert.equal(await host.locator('.peer-line').count(), 0);
    await click(host, '锁票，开始讨论');
    await p.getByText('先和邻座', { exact: false }).waitFor();
    assert.equal(await p.locator('button.peer-item').count(), 0);
    await click(host, '开启复投');
    await Promise.all(students.map((p) => vote(p, 1)));
    await host.getByText('本轮已收 3 票', { exact: false }).waitFor();
    await click(host, '公布对照');
    for (const current of [host, p]) {
      await current.getByText('+66.7 个百分点', { exact: true }).waitFor();
      assert.equal(
        await current.locator('.peer-comparison').evaluate((el) => el.scrollWidth <= el.clientWidth),
        true,
      );
    }
    if (process.env.PEER_SHOTS)
      await host
        .locator('dialog.peer-host')
        .screenshot({ path: path.join(process.env.PEER_SHOTS, 'peer-results.png') });
    await click(host, '结束本题');
    const [file] = await Promise.all([host.waitForEvent('download'), click(host, '下载对照 CSV（1 题）')]);
    const csv = await fs.readFile(await file.path(), 'utf8');
    assert.deepEqual(csv.split('\r\n').slice(1), [
      '1,A,1,3,0,3,-33.3',
      '1,B,1,3,3,3,66.7',
      '1,C,1,3,0,3,-33.3',
      '',
    ]);
    assert.doesNotMatch(csv, /Student|Host|邮件|客户|TKT-/);
    assert.deepEqual(errors, []);
    console.log(
      'PASS: 1 host + 3 independent mobile sessions, hidden ballots, lock, revote, comparison, CSV, no external HTTP requests.',
    );
  } finally {
    await browser?.close();
    await server.stop();
  }
}
smoke().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
