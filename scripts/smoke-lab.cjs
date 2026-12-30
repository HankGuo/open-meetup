'use strict';
// Real production bundle, ephemeral server, isolated participants. Synthetic text only.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { startServer, HOST_PASSWORD } = require('./go-server-harness.cjs');

const click = (page, name) => page.getByRole('button', { name, exact: true }).click();
async function shot(page, name) {
  const panel = page.locator('dialog.lab');
  assert.ok(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth));
  if (process.env.LAB_SHOTS)
    await panel.screenshot({ path: path.join(process.env.LAB_SHOTS, name + '.png') });
}

async function smoke() {
  const recovery = await fs.mkdtemp(path.join(os.tmpdir(), 'open-meetup-lab-'));
  const serverOptions = { dataDir: recovery, binary: process.env.OPEN_MEETUP_BINARY || undefined };
  let server;
  let browser;
  const errors = [];
  try {
    server = await startServer(serverOptions);
    const health = await fetch(server.baseUrl + '/health');
    assert.equal(health.status, 200);
    const healthStatus = await health.json();
    assert.equal(healthStatus.engine, 'pocketbase-go');
    assert.equal(healthStatus.storageDegraded, false);
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
    async function open(mobile) {
      const page = await browser.newPage(
        mobile
          ? { viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true }
          : { viewport: { width: 1360, height: 880 } },
      );
      page.setDefaultTimeout(15000);
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('request', (request) => {
        if (/^https?:/.test(request.url()) && !request.url().startsWith(server.baseUrl + '/'))
          errors.push(request.url());
      });
      await page.goto(server.baseUrl);
      return page;
    }
    const host = await open(false);
    await host.getByPlaceholder('请输入姓名').fill('Host');
    await host.getByPlaceholder('请输入房间标题').fill('Studio');
    await host.getByPlaceholder('请输入授权口令').fill(HOST_PASSWORD);
    for (const label of [
      '创建房间',
      '我已牢记，继续主持',
      '新增互动页',
      'URL 链接',
      '确认新增',
      '开始播放',
      '验收工坊',
      '开放登记',
    ]) {
      await click(host, label);
    }
    const students = [];
    for (let index = 0; index < 3; index += 1) {
      const page = await open(true);
      await page.getByPlaceholder('请输入您的昵称').fill('Student' + index);
      for (const label of ['加入房间', '我已牢记，继续进入', '验收工坊']) await click(page, label);
      await page.getByLabel('展位名称和位置').fill('窗边 ' + (index + 1) + ' 桌');
      await page.getByLabel('交给别人做的一件事').fill('把这张午餐小票转成报销单');
      await page.getByLabel('怎样才算完成').fill('日期与金额都可核对，导出一份 PDF');
      await click(page, '登记互测');
      await page.getByText('已登记 · 等待分配', { exact: false }).waitFor();
      students.push(page);
    }
    await click(host, '冻结任务并分配');
    const [first] = students;
    await first.getByText('独立完成', { exact: true }).waitFor();
    await shot(first, 'trial-mobile');
    const ownerId = Number((await first.locator('.lab article small').textContent()).slice(1, 3)) - 1;
    assert.notEqual(ownerId, 0);
    const owner = students[ownerId];
    await Promise.all(
      students.map(async (page, index) => {
        await click(page, index === 0 ? '卡住了' : '独立完成');
        await page.getByLabel('体验记录').fill(index === 0 ? '按了导出却没有 PDF' : '金额一致，已导出');
        await click(page, '提交初测');
        await page.getByText('初测已交', { exact: false }).waitFor();
        assert.doesNotMatch(await page.locator('dialog.lab').innerText(), /我的反馈/);
      }),
    );
    await host.getByText('3 / 3', { exact: true }).waitFor();
    await click(host, '发回反馈，开始复验');
    await click(host, '确认进入复验');
    await owner.getByLabel('改动和复验方法').fill('已增加保存对话框，再导出一次。');
    await click(owner, '请原体验者复验');
    await first.getByLabel('复验记录').waitFor();
    assert.ok(await fs.stat(path.join(recovery, 'data.db')));
    await server.stop('SIGKILL');
    server = await startServer({ ...serverOptions, port: server.port });
    await first.reload();
    await click(first, '验收工坊');
    await first.getByLabel('复验记录').waitFor();
    await click(first, '独立完成');
    await first.getByLabel('复验记录').fill('PDF 下载完成');
    await click(first, '提交复验');
    await owner.getByText('原体验者复验 · 已完成', { exact: false }).waitFor();
    await host.getByText('1 / 1', { exact: true }).waitFor();
    await shot(host, 'trial-host');
    await shot(owner, 'trial-owner');
    await click(host, '结束互测');
    await click(host, '确认结束本轮');
    const [hostFile] = await Promise.all([host.waitForEvent('download'), click(host, '下载汇总 CSV')]);
    const csv = await fs.readFile(await hostFile.path(), 'utf8');
    assert.equal(csv.trim().split('\r\n').length, 4);
    assert.doesNotMatch(csv, /按了导出却没有 PDF|已增加保存对话框|Student0|窗边/);
    assert.match(csv, /1,\d,0,1,1,0,1,1,1,1,0/);

    assert.equal(await owner.getByRole('button', { name: '下载离线交接报告', exact: true }).count(), 0);
    const [debrief] = await Promise.all([host.waitForEvent('download'), click(host, '下载离线交接报告')]);
    const debriefPath = path.join(recovery, 'debrief.html');
    await debrief.saveAs(debriefPath);
    const debriefHtml = await fs.readFile(debriefPath, 'utf8');
    assert.doesNotMatch(debriefHtml, /按了导出却没有 PDF|PDF 下载完成|Student0|窗边|TKT-/);
    const offline = await browser.newContext({ offline: true });
    const reportPage = await offline.newPage();
    const offlineRequests = [];
    reportPage.on('request', (request) => {
      if (/^https?:/.test(request.url())) offlineRequests.push(request.url());
    });
    await reportPage.goto(pathToFileURL(debriefPath).href);
    await reportPage.getByRole('heading', { name: '下一场先做什么' }).waitFor();
    assert.match(await reportPage.getByRole('row', { name: '已收到初测 3' }).innerText(), /3/);
    assert.match(await reportPage.getByRole('row', { name: '原体验者复验已报告通过 1' }).innerText(), /1/);
    assert.deepEqual(offlineRequests, []);
    await offline.close();

    await click(host, '返回现场');
    await click(host, '进度检查');
    await click(host, '发起进度检查');
    if ((await owner.locator('dialog.lab').count()) === 0) await click(owner, '验收工坊');
    const [ownFile] = await Promise.all([owner.waitForEvent('download'), click(owner, '保存个人改进单')]);
    await click(host, '结束本轮');
    await click(host, '返回工作坊');
    const notes = await fs.readFile(await ownFile.path(), 'utf8');
    assert.match(notes, /按了导出却没有 PDF/);
    assert.match(notes, /PDF 下载完成/);
    assert.doesNotMatch(notes, /金额一致|Student|TKT-/);
    assert.deepEqual(errors, []);
    console.log(
      'PASS: native Go process crash/restart, original-tester retest, private draft recovery, distinct CSV, offline aggregate HTML and personal exports, 0 external HTTP, 0 page errors.',
    );
  } finally {
    await browser?.close();
    await server?.stop();
    await fs.rm(recovery, { recursive: true, force: true });
  }
}

smoke().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
