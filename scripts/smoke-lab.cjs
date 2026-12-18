'use strict';
// Real production bundle, ephemeral server, isolated participants. Synthetic text only.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');
const legacy = require('../server/test/helpers/http-harness.js');
const { HOST_PASSWORD, REPO_ROOT } = legacy;
const nativeBinary = process.env.OPEN_MEETUP_BINARY;

async function startServer(options) {
  if (!nativeBinary) return legacy.startServer(options);
  const port = options.port ?? (await legacy.findFreePort());
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(
    path.resolve(nativeBinary),
    ['serve', `--http=127.0.0.1:${port}`, `--dir=${options.recovery}`],
    {
      env: { ...process.env, HOST_PASSWORD: '', OPEN_MEETUP_LLM_API_KEY: '', OPEN_MEETUP_LLM_BASE_URL: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let spawnError;
  let logs = '';
  child.on('error', (err) => {
    spawnError = err;
  });
  for (const pipe of [child.stdout, child.stderr]) {
    pipe.on('data', (chunk) => {
      logs = (logs + chunk).slice(-12000);
    });
  }
  const exited = new Promise((resolve) => {
    child.once('close', resolve);
  });
  async function stop(signal = 'SIGTERM') {
    if (child.exitCode !== null || child.signalCode !== null || spawnError) return;
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    child.kill(signal);
    try {
      await exited;
    } finally {
      clearTimeout(timer);
    }
  }
  const deadline = Date.now() + 15000;
  try {
    while (Date.now() < deadline) {
      if (spawnError || child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`Go binary exited before ready: ${spawnError || logs}`);
      }
      let res;
      try {
        res = await fetch(baseUrl + '/health', { signal: AbortSignal.timeout(500) });
      } catch {}
      if (res?.ok) {
        const health = await res.json();
        assert.equal(health.engine, 'pocketbase-go');
        assert.equal(health.storageDegraded, false);
        const hostPassword = /Host creation passcode \(keep local\): ([0-9a-f]{32})/.exec(logs)?.[1];
        assert.ok(hostPassword, 'native binary did not generate a per-process host passcode');
        return { baseUrl, port, stop, hostPassword };
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Open Meetup did not become ready: ${logs}`);
  } catch (err) {
    await stop();
    throw err;
  }
}
const click = (p, name) => p.getByRole('button', { name, exact: true }).click();
async function shot(p, name) {
  const panel = p.locator('dialog.lab');
  assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth));
  if (process.env.LAB_SHOTS)
    await panel.screenshot({ path: path.join(process.env.LAB_SHOTS, name + '.png') });
}
async function smoke() {
  const recovery = await fs.mkdtemp(path.join(os.tmpdir(), 'open-meetup-lab-'));
  const serverOptions = {
    recovery,
    clientDistPath: path.join(REPO_ROOT, 'client', 'dist'),
    env: { NODE_ENV: 'production', ROOM_RECOVERY_DIR: recovery },
  };
  let server;
  let browser;
  const errors = [];
  try {
    server = await startServer(serverOptions);
    if (!nativeBinary) {
      const foreignOrigin = { Origin: 'https://example.invalid' };
      const deniedPage = await fetch(server.baseUrl + '/health', { headers: foreignOrigin });
      assert.equal(deniedPage.status, 403);
      const deniedSocket = await fetch(server.baseUrl + '/socket.io/?EIO=4&transport=polling', {
        headers: foreignOrigin,
      });
      assert.equal(deniedSocket.status, 403);
    }
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
    async function open(mobile) {
      const p = await browser.newPage(
        mobile
          ? { viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true }
          : { viewport: { width: 1360, height: 880 } },
      );
      p.setDefaultTimeout(15000);
      p.on('pageerror', (e) => errors.push(e.message));
      p.on('request', (r) => {
        if (/^https?:/.test(r.url()) && !r.url().startsWith(server.baseUrl + '/')) errors.push(r.url());
      });
      await p.goto(server.baseUrl);
      return p;
    }
    const host = await open(false);
    await host.getByPlaceholder('请输入姓名').fill('Host');
    await host.getByPlaceholder('请输入房间标题').fill('Studio');
    await host.getByPlaceholder('请输入授权口令').fill(server.hostPassword ?? HOST_PASSWORD);
    for (const label of [
      '创建房间',
      '我已牢记，继续主持',
      '新增互动页',
      'URL 链接',
      '确认新增',
      '开始播放',
      '验收工坊',
      '开放登记',
    ])
      await click(host, label);
    const students = [];
    for (let i = 0; i < 3; i++) {
      const p = await open(true);
      await p.getByPlaceholder('请输入您的昵称').fill('Student' + i);
      for (const label of ['加入房间', '我已牢记，继续进入', '验收工坊']) await click(p, label);
      await p.getByLabel('展位名称和位置').fill('窗边 ' + (i + 1) + ' 桌');
      await p.getByLabel('交给别人做的一件事').fill('把这张午餐小票转成报销单');
      await p.getByLabel('怎样才算完成').fill('日期与金额都可核对，导出一份 PDF');
      await click(p, '登记互测');
      await p.getByText('已登记 · 等待分配', { exact: false }).waitFor();
      students.push(p);
    }
    await click(host, '冻结任务并分配');
    const [first] = students;
    await first.getByText('独立完成', { exact: true }).waitFor();
    await shot(first, 'trial-mobile');
    const ownerId = Number((await first.locator('.lab article small').textContent()).slice(1, 3)) - 1;
    assert.notEqual(ownerId, 0);
    const owner = students[ownerId];
    await Promise.all(
      students.map(async (p, i) => {
        await click(p, i === 0 ? '卡住了' : '独立完成');
        await p.getByLabel('体验记录').fill(i === 0 ? '按了导出却没有 PDF' : '金额一致，已导出');
        await click(p, '提交初测');
        await p.getByText('初测已交', { exact: false }).waitFor();
        assert.doesNotMatch(await p.locator('dialog.lab').innerText(), /我的反馈/);
      }),
    );
    await host.getByText('3 / 3', { exact: true }).waitFor();
    await click(host, '发回反馈，开始复验');
    await click(host, '确认进入复验');
    await owner.getByLabel('改动和复验方法').fill('已增加保存对话框，再导出一次。');
    await click(owner, '请原体验者复验');
    await first.getByLabel('复验记录').waitFor();
    if (!nativeBinary) {
      const persisted = await fs.readFile(path.join(recovery, 'room.enc'));
      assert.doesNotMatch(persisted.toString('utf8'), /按了导出却没有 PDF|已增加保存对话框|Student0|窗边/);
    }
    await server.stop('SIGKILL');
    const oldHostPassword = server.hostPassword;
    server = await startServer({ ...serverOptions, port: server.port });
    if (nativeBinary) assert.notEqual(server.hostPassword, oldHostPassword);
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
    assert.equal(await owner.getByRole('button', { name: '下载离线交接报告' }).count(), 0);
    const [debrief] = await Promise.all([host.waitForEvent('download'), click(host, '下载离线交接报告')]);
    const file = path.join(recovery, 'debrief.html');
    await debrief.saveAs(file);
    const debriefHtml = await fs.readFile(file, 'utf8');
    assert.doesNotMatch(debriefHtml, /按了导出却没有 PDF|PDF 下载完成|Student0|窗边|TKT-/);
    // A fresh offline browser opens the downloaded file, not the app's still running server.
    const offline = await browser.newContext({ offline: true });
    const reportPage = await offline.newPage();
    const offlineRequests = [];
    reportPage.on('request', (req) => {
      if (/^https?:/.test(req.url())) offlineRequests.push(req.url());
    });
    await reportPage.goto(pathToFileURL(file).href);
    await reportPage.getByRole('heading', { name: '下一场先做什么' }).waitFor();
    assert.match(await reportPage.getByRole('row', { name: '已收到初测 3' }).innerText(), /3/);
    assert.match(await reportPage.getByRole('row', { name: '原体验者复验已报告通过 1' }).innerText(), /1/);
    assert.deepEqual(offlineRequests, []);
    await offline.close();
    const [ownFile] = await Promise.all([owner.waitForEvent('download'), click(owner, '保存个人改进单')]);
    const notes = await fs.readFile(await ownFile.path(), 'utf8');
    assert.match(notes, /按了导出却没有 PDF/);
    assert.match(notes, /PDF 下载完成/);
    assert.doesNotMatch(notes, /金额一致|Student|TKT-/);
    assert.deepEqual(errors, []);
    console.log(
      (nativeBinary ? '[PocketBase Go binary] ' : '[legacy Node runtime] ') +
        'PASS: one host, three isolated mobile browsers, 3/3 first tests, 1 blocker, owner fix & original tester after real server crash/restart, distinct CSV, offline aggregate HTML and personal text exports, 0 external HTTP, 0 page errors.',
    );
  } finally {
    await browser?.close();
    await server?.stop();
    await fs.rm(recovery, { recursive: true, force: true });
  }
}
smoke().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
