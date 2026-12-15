'use strict';

// Optional Playwright smoke. Runs the actual compiled client and Socket.IO service
// on an ephemeral loopback port; never connects to a running workshop.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { startServer, HOST_PASSWORD, REPO_ROOT } = require('../server/test/helpers/http-harness.js');

const click = (page, name) => page.getByRole('button', { name, exact: true }).click();

async function smoke() {
  const server = await startServer({
    clientDistPath: path.join(REPO_ROOT, 'client', 'dist'),
    env: { NODE_ENV: 'production' },
  });
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
    const host = await browser.newPage({ viewport: { width: 1440, height: 960 }, acceptDownloads: true });
    const participant = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    await host.goto(server.baseUrl);
    await host.getByPlaceholder('请输入姓名').fill('PrivateHost');
    await host.getByPlaceholder('请输入房间标题').fill('PrivateWorkshop');
    await host.getByPlaceholder('请输入授权口令').fill(HOST_PASSWORD);
    await click(host, '创建房间');
    await click(host, '我已牢记，继续主持');
    await click(host, '新增互动页');
    await click(host, 'URL 链接');
    await click(host, '确认新增');
    await click(host, '开始播放');

    await participant.goto(server.baseUrl);
    await participant.getByPlaceholder('请输入您的昵称').fill('PrivateParticipant');
    await click(participant, '加入房间');
    await click(participant, '我已牢记，继续进入');
    await click(host, '进度检查');
    await click(host, '发起进度检查');
    await participant.getByText('当前步骤可以继续了吗？').waitFor();
    const readyButton = participant.getByRole('button', { name: '可以继续', exact: true });
    await readyButton.focus();
    await participant.keyboard.press('Enter');
    await participant.getByText('已记录本轮答复。').waitFor();

    await click(host, '结束本轮');
    await host.getByText('答复 1 份').waitFor();
    await click(host, '返回工作坊');
    await participant.getByText('当前步骤可以继续了吗？').waitFor({ state: 'hidden' });
    await participant.getByLabel('链接地址').fill('https://example.test/work');
    await participant.getByPlaceholder('一句话描述你提交内容的亮点').fill('PrivateWork');
    await click(participant, '提交内容');
    await host.getByText('已提交 1', { exact: true }).waitFor();
    await click(participant, '退出');
    await host.getByText('已提交 0', { exact: true }).waitFor();

    await click(host, '结束房间');
    const [download] = await Promise.all([host.waitForEvent('download'), click(host, '导出匿名统计 CSV')]);
    assert.match(download.suggestedFilename(), /^open-meetup-outcomes-\d+\.csv$/);
    const csv = await fs.readFile(await download.path(), 'utf8');
    assert.equal(csv.split('\r\n')[1], '1,1,100.0%,1,0');
    assert.doesNotMatch(csv, /Private|example\.test|TKT-|HOST-/);
    const [checkInDownload] = await Promise.all([
      host.waitForEvent('download'),
      click(host, '下载进度检查 CSV'),
    ]);
    assert.match(checkInDownload.suggestedFilename(), /^open-meetup-check-in-\d+\.csv$/);
    const roundCsv = await fs.readFile(await checkInDownload.path(), 'utf8');
    assert.equal(roundCsv.split('\r\n')[1], '1,已结束,1,1,0,0');
    assert.doesNotMatch(roundCsv, /Private|TKT-|HOST-/);
    await click(host, '取消');
    await click(host, '退出');
    await click(host, '确认结束');
    await host.getByPlaceholder('请输入姓名').waitFor();
    console.log(
      'PASS: mobile keyboard check-in / host close / private round CSV / submit / early exit / private outcomes CSV / close',
    );
  } finally {
    await browser?.close();
    await server.stop();
  }
}

smoke().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
