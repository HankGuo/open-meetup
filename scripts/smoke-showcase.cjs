'use strict';

const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { startServer, HOST_PASSWORD } = require('./go-server-harness.cjs');

const click = (page, name) => page.getByRole('button', { name, exact: true }).click();
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

async function smoke() {
  let server;
  let browser;
  const errors = [];
  const externalRequests = [];
  try {
    server = await startServer();
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
    const host = await browser.newPage({ viewport: { width: 1360, height: 880 }, acceptDownloads: true });
    const participant = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      acceptDownloads: true,
    });
    for (const page of [host, participant]) {
      page.setDefaultTimeout(15000);
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('request', (request) => {
        if (/^https?:/.test(request.url()) && !request.url().startsWith(server.baseUrl + '/')) {
          externalRequests.push(request.url());
        }
      });
    }

    await host.goto(server.baseUrl);
    await host.getByPlaceholder('请输入姓名').fill('Host');
    await host.getByPlaceholder('请输入房间标题').fill('Showcase assets');
    await host.getByPlaceholder('请输入授权口令').fill(HOST_PASSWORD);
    await click(host, '创建房间');
    await click(host, '我已牢记，继续主持');
    await click(host, '新增互动页');
    await click(host, '图片上传');
    await click(host, '确认新增');

    await click(host, '导出模板');
    await host.getByLabel('模板名称').fill('现场素材回归');
    const [templateDownload] = await Promise.all([host.waitForEvent('download'), click(host, '导出 ZIP')]);
    const templatePath = await templateDownload.path();
    assert.ok(templatePath);
    await host.getByText(/已导出并保存到模板库/).waitFor();
    await click(host, '模板库');
    await host.getByText('现场素材回归', { exact: true }).waitFor();
    await click(host, '关闭模板库');

    const templateInput = host.locator('input[type="file"][accept=".zip,application/zip"]');
    await templateInput.setInputFiles({
      name: 'broken.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from('broken'),
    });
    await host.getByText(/无法读取模板文件/).waitFor();
    await templateInput.setInputFiles(templatePath);
    await host.getByText('选择导入方式', { exact: true }).waitFor();
    await click(host, '确认合并');
    await host.getByText('已合并 1 个页面到当前编排。', { exact: true }).waitFor();
    await host.getByText('已编排 2 页', { exact: true }).waitFor();
    await click(host, '开始播放');

    await participant.goto(server.baseUrl);
    await participant.getByPlaceholder('请输入您的昵称').fill('Image participant');
    await click(participant, '加入房间');
    await click(participant, '我已牢记，继续进入');
    const fileInput = participant.locator('input[type="file"]');
    const description = participant.getByPlaceholder('一句话描述你提交内容的亮点');
    const submit = participant.getByRole('button', { name: '提交内容', exact: true });

    await submit.click();
    await participant.getByRole('alert').filter({ hasText: '请填写一句话描述' }).waitFor();
    await description.fill('第一张现场作品');
    await submit.click();
    await participant.getByRole('alert').filter({ hasText: '请先上传图片后再提交' }).waitFor();
    await fileInput.setInputFiles({
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('not an image'),
    });
    await participant.getByRole('alert').filter({ hasText: '仅支持 PNG' }).waitFor();
    await fileInput.setInputFiles({
      name: 'vector.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from('<svg/>'),
    });
    await participant.getByRole('alert').filter({ hasText: '仅支持 PNG' }).waitFor();
    await fileInput.setInputFiles({
      name: 'large.png',
      mimeType: 'image/png',
      buffer: Buffer.alloc(4_000_001, 1),
    });
    await participant.getByRole('alert').filter({ hasText: '图片体积不能超过 4MB' }).waitFor();
    await fileInput.setInputFiles({
      name: 'fake.png',
      mimeType: 'image/png',
      buffer: Buffer.from('not a png'),
    });
    await submit.click();
    await participant.getByRole('alert').filter({ hasText: '图片上传失败' }).waitFor();

    let uploadAttempts = 0;
    participant.on('request', (request) => {
      if (request.url().includes('/api/uploads/image')) uploadAttempts += 1;
    });
    await participant.route('**/api/uploads/image', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      await route.continue();
    });
    await fileInput.setInputFiles({ name: 'first.png', mimeType: 'image/png', buffer: png });
    const firstUploadResponse = participant.waitForResponse((response) =>
      response.url().includes('/api/uploads/image'),
    );
    await submit.evaluate((button) => {
      button.dispatchEvent(new globalThis.MouseEvent('click', { bubbles: true }));
      button.dispatchEvent(new globalThis.MouseEvent('click', { bubbles: true }));
    });
    const firstUpload = await firstUploadResponse;
    assert.equal((await firstUpload.json()).url.startsWith('/uploads/'), true);
    await host.getByText('已提交 1', { exact: true }).waitFor();
    assert.equal(uploadAttempts, 1);
    await participant.unroute('**/api/uploads/image');
    const firstUrl = (await firstUpload.json()).url;
    await participant.locator('img[alt="Image participant"]').first().waitFor();
    await participant.locator('button.showcase-work-card--submitted').click();
    await click(participant, '关闭作品预览');

    await fileInput.setInputFiles({ name: 'second.png', mimeType: 'image/png', buffer: png });
    await description.fill('替换后的第二张作品');
    const secondUploadResponse = participant.waitForResponse((response) =>
      response.url().includes('/api/uploads/image'),
    );
    await submit.click();
    const secondUpload = await secondUploadResponse;
    const secondUrl = (await secondUpload.json()).url;
    await participant.getByText('替换后的第二张作品', { exact: true }).first().waitFor();
    await host.getByText('已提交 1', { exact: true }).waitFor();
    assert.notEqual(secondUrl, firstUrl);
    assert.equal((await fetch(server.baseUrl + firstUrl)).status, 404);

    await participant.route('**/api/rpc/work%3Asubmit', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, error: { message: 'forced failure', code: 'BAD_REQUEST' } }),
      }),
    );
    await fileInput.setInputFiles({ name: 'rollback.png', mimeType: 'image/png', buffer: png });
    await description.fill('提交失败后必须回滚');
    const thirdUploadResponse = participant.waitForResponse((response) =>
      response.url().includes('/api/uploads/image'),
    );
    const revertResponse = participant.waitForResponse((response) =>
      response.url().includes('/api/rpc/upload%3Arevert'),
    );
    await submit.click();
    const thirdUpload = await thirdUploadResponse;
    const thirdUrl = (await thirdUpload.json()).url;
    await revertResponse;
    await participant.getByRole('alert').filter({ hasText: '提交失败' }).waitFor();
    assert.equal((await fetch(server.baseUrl + thirdUrl)).status, 404);
    await participant.unroute('**/api/rpc/work%3Asubmit');
    assert.deepEqual(errors, []);
    assert.deepEqual(externalRequests, []);
    console.log(
      'PASS: ZIP export/library/invalid import/merge, image validation, single-flight upload, replacement cleanup, accessible preview and failed-submit upload rollback; 0 external HTTP, 0 page errors.',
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
