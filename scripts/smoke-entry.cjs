'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const { startServer, HOST_PASSWORD } = require('./go-server-harness.cjs');

async function smoke() {
  const shots = process.env.ENTRY_SHOTS;
  if (shots) await fs.mkdir(shots, { recursive: true });
  let server;
  let browser;
  const errors = [];
  const externalRequests = [];

  try {
    server = await startServer();
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });

    async function open() {
      const page = await browser.newPage({
        viewport: { width: 360, height: 640 },
        isMobile: true,
        hasTouch: true,
        reducedMotion: 'reduce',
      });
      page.setDefaultTimeout(15000);
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('request', (request) => {
        if (/^https?:/.test(request.url()) && !request.url().startsWith(server.baseUrl + '/')) {
          externalRequests.push(request.url());
        }
      });
      await page.goto(server.baseUrl);
      return page;
    }
    async function shot(page, name) {
      if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`), animations: 'disabled' });
    }
    async function waitForConnection(page, buttonName) {
      const button = page.getByRole('button', { name: buttonName, exact: true });
      await button.waitFor();
      await page.waitForFunction((name) => {
        const buttons = Array.from(globalThis.document.querySelectorAll('button'));
        const target = buttons.find((item) => item.textContent?.trim() === name);
        return target && !target.disabled;
      }, buttonName);
      return button;
    }

    const host = await open();
    const createButton = await waitForConnection(host, '创建房间');
    const layout = await host.locator('main').evaluate((main) => ({
      clientWidth: main.clientWidth,
      scrollWidth: main.scrollWidth,
      overflowY: globalThis.getComputedStyle(main).overflowY,
    }));
    assert.equal(layout.overflowY, 'auto');
    assert.ok(layout.scrollWidth <= layout.clientWidth);
    await createButton.scrollIntoViewIfNeeded();
    await shot(host, '01-create-mobile');

    await createButton.click();
    await host.getByRole('alert').filter({ hasText: '请输入您的姓名' }).waitFor();
    await host.getByPlaceholder('请输入姓名').fill('主持人');
    await host.getByPlaceholder('请输入房间标题').fill('局域网边界验收');
    await host.getByPlaceholder('请输入授权口令').fill('wrong-secret');
    await host.getByPlaceholder(/默认 50/).fill('1.5');
    await host.getByPlaceholder('请输入授权口令').press('Enter');
    await host.getByRole('alert').filter({ hasText: '人数上限必须是整数' }).waitFor();
    assert.equal((await (await fetch(server.baseUrl + '/api/room/current')).json()).exists, false);

    await host.getByPlaceholder(/默认 50/).fill('1');
    await host.getByPlaceholder('请输入授权口令').press('Enter');
    await host.getByRole('alert').filter({ hasText: '密码错误' }).waitFor();
    assert.equal(await host.getByPlaceholder('请输入授权口令').inputValue(), '');
    await host.getByPlaceholder('请输入授权口令').fill(HOST_PASSWORD);
    await host.getByPlaceholder('请输入授权口令').press('Enter');
    await host.getByRole('button', { name: '我已牢记，继续主持', exact: true }).click();

    const participant = await open();
    const joinButton = await waitForConnection(participant, '加入房间');
    await joinButton.click();
    await participant.getByRole('alert').filter({ hasText: '请输入您的昵称' }).waitFor();
    await participant.getByPlaceholder('请输入您的昵称').fill('主持人');
    await participant.getByPlaceholder('请输入您的昵称').press('Enter');
    await participant.getByRole('alert').filter({ hasText: '该昵称已被使用' }).waitFor();
    await participant.getByPlaceholder('请输入您的昵称').fill('体验者');
    await participant.getByPlaceholder('请输入您的昵称').press('Enter');
    await participant.getByRole('button', { name: '我已牢记，继续进入', exact: true }).click();
    await shot(participant, '02-participant-mobile');

    const ticket = await participant.evaluate(() => localStorage.getItem('open-meetup:ticket'));
    assert.ok(ticket);
    await participant.route('**/api/room/ticket-check', (route) => route.abort('failed'));
    await participant.reload();
    const ticketInput = participant.getByPlaceholder(/例如:/);
    await ticketInput.waitFor();
    assert.equal(await ticketInput.inputValue(), ticket);
    await participant.getByRole('alert').filter({ hasText: 'Ticket 已保留' }).waitFor();
    assert.equal(await participant.evaluate(() => localStorage.getItem('open-meetup:ticket')), ticket);
    await shot(participant, '03-ticket-offline-preserved');
    await participant.unroute('**/api/room/ticket-check');
    await participant.getByRole('button', { name: '加入房间', exact: true }).click();
    await participant.getByText('准备中', { exact: true }).waitFor();

    const latecomer = await open();
    await waitForConnection(latecomer, '加入房间');
    await latecomer.getByPlaceholder('请输入您的昵称').fill('晚到者');
    await latecomer.getByPlaceholder('请输入您的昵称').press('Enter');
    await latecomer.getByRole('alert').filter({ hasText: '房间已满' }).waitFor();

    assert.deepEqual(errors, []);
    assert.deepEqual(externalRequests, []);
    console.log(
      'PASS: mobile scrolling, keyboard submission, required fields, integer limits, wrong password, duplicate nickname, room capacity, offline ticket preservation and recovery; 0 external HTTP, 0 page errors.',
    );
  } finally {
    await browser?.close();
    await server?.stop();
  }
}

smoke().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
