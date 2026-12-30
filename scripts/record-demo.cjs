'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { startServer, HOST_PASSWORD, REPO_ROOT } = require('./go-server-harness.cjs');

const click = async (page, name) => {
  await page.getByRole('button', { name, exact: true }).click();
  await page.waitForTimeout(350);
};

async function record() {
  const output = path.join(REPO_ROOT, 'docs', 'media');
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'open-meetup-demo-'));
  const dataDir = path.join(temporary, 'data');
  const videoDir = path.join(temporary, 'video');
  await fs.mkdir(output, { recursive: true });
  await fs.mkdir(dataDir, { recursive: true });
  let server;
  let browser;
  let hostContext;
  let participantContext;
  const errors = [];
  const externalRequests = [];

  try {
    server = await startServer({ dataDir });
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
    hostContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      acceptDownloads: true,
      reducedMotion: 'reduce',
      recordVideo: { dir: path.join(videoDir, 'host'), size: { width: 1440, height: 900 } },
    });
    participantContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: 'reduce',
      recordVideo: { dir: path.join(videoDir, 'participant'), size: { width: 390, height: 844 } },
    });
    const host = await hostContext.newPage();
    const participant = await participantContext.newPage();
    const hostVideo = host.video();
    const participantVideo = participant.video();

    function watch(page) {
      page.setDefaultTimeout(15000);
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('request', (request) => {
        if (/^https?:/.test(request.url()) && !request.url().startsWith(server.baseUrl + '/')) {
          externalRequests.push(request.url());
        }
      });
    }
    async function shot(page, name, selector) {
      const target = selector ? page.locator(selector) : page;
      await target.screenshot({ path: path.join(output, `${name}.png`), animations: 'disabled' });
      await page.waitForTimeout(600);
    }
    async function openHidden() {
      const page = await browser.newPage({
        viewport: { width: 360, height: 800 },
        isMobile: true,
        hasTouch: true,
        reducedMotion: 'reduce',
      });
      watch(page);
      await page.goto(server.baseUrl);
      return page;
    }
    [host, participant].forEach(watch);
    await Promise.all([host.goto(server.baseUrl), participant.goto(server.baseUrl)]);
    await host.getByRole('button', { name: '创建房间', exact: true }).waitFor();
    await shot(host, '01-lobby');

    await host.getByPlaceholder('请输入姓名').fill('主持人小林');
    await host.getByPlaceholder('请输入房间标题').fill('邻桌产品验收工作坊');
    await host.getByPlaceholder('请输入授权口令').fill(HOST_PASSWORD);
    await click(host, '创建房间');
    await click(host, '我已牢记，继续主持');
    await click(host, '新增互动页');
    await click(host, 'URL 链接');
    await click(host, '确认新增');
    await shot(host, '02-host-setup');

    await participant.goto(server.baseUrl);
    await participant.getByPlaceholder('请输入您的昵称').waitFor();
    await shot(participant, '03-join-mobile');
    await participant.getByPlaceholder('请输入您的昵称').fill('体验者阿岚');
    await click(participant, '加入房间');
    await click(participant, '我已牢记，继续进入');
    await click(host, '开始播放');
    await participant.getByLabel('链接地址').waitFor();
    await participant.getByLabel('链接地址').fill(`${server.baseUrl}/demo-work.html`);
    await participant
      .getByPlaceholder('一句话描述你提交内容的亮点')
      .fill('把午餐小票变成可核对的报销单，支持现场复验');
    await click(participant, '提交内容');
    await participant.getByText('已提交', { exact: false }).first().waitFor();
    await shot(participant, '04-participant-live');
    await host.getByText('已提交 1', { exact: true }).waitFor();
    await shot(host, '05-host-live');

    const students = [participant];
    for (let index = 1; index < 3; index += 1) {
      const page = await openHidden();
      await page.getByPlaceholder('请输入您的昵称').fill(`体验者${index + 1}`);
      await click(page, '加入房间');
      await click(page, '我已牢记，继续进入');
      students.push(page);
    }

    await click(host, '验收工坊');
    await click(host, '开放登记');
    for (let index = 0; index < students.length; index += 1) {
      const page = students[index];
      await click(page, '验收工坊');
      await page.getByLabel('展位名称和位置').fill(`窗边 ${index + 1} 桌`);
      await page.getByLabel('交给别人做的一件事').fill('把这张午餐小票转成报销单');
      await page.getByLabel('怎样才算完成').fill('日期与金额都可核对，导出一份 PDF');
      await click(page, '登记互测');
      await page.getByText('已登记 · 等待分配', { exact: false }).waitFor();
    }
    await click(host, '冻结任务并分配');
    await participant.getByText('独立完成', { exact: true }).waitFor();
    await shot(participant, '06-trial-mobile', 'dialog.lab');
    const ownerId = Number((await participant.locator('.lab article small').textContent()).slice(1, 3)) - 1;
    assert.notEqual(ownerId, 0);
    const owner = students[ownerId];
    await Promise.all(
      students.map(async (page, index) => {
        await click(page, index === 0 ? '卡住了' : '独立完成');
        await page.getByLabel('体验记录').fill(index === 0 ? '按了导出却没有 PDF' : '金额一致，已导出');
        await click(page, '提交初测');
        await page.getByText('初测已交', { exact: false }).waitFor();
      }),
    );
    await host.getByText('3 / 3', { exact: true }).waitFor();
    await click(host, '发回反馈，开始复验');
    await click(host, '确认进入复验');
    await owner.getByLabel('改动和复验方法').fill('已增加保存对话框，再导出一次。');
    await click(owner, '请原体验者复验');
    await participant.getByLabel('复验记录').waitFor();

    await server.stop('SIGKILL');
    server = await startServer({ dataDir, port: server.port });
    await participant.reload();
    await click(participant, '验收工坊');
    await participant.getByLabel('复验记录').waitFor();
    await click(participant, '独立完成');
    await participant.getByLabel('复验记录').fill('PDF 下载完成，日期与金额一致');
    await click(participant, '提交复验');
    await owner.getByText('原体验者复验 · 已完成', { exact: false }).waitFor();
    await host.getByText('1 / 1', { exact: true }).waitFor();
    await shot(host, '07-trial-host', 'dialog.lab');
    await shot(owner, '08-trial-owner', 'dialog.lab');
    await click(host, '结束互测');
    await click(host, '确认结束本轮');
    const [summary] = await Promise.all([host.waitForEvent('download'), click(host, '下载汇总 CSV')]);
    assert.ok((await summary.path()) !== null);
    const [notes] = await Promise.all([owner.waitForEvent('download'), click(owner, '保存个人改进单')]);
    assert.ok((await notes.path()) !== null);
    await click(host, '返回现场');

    await click(host, '结束房间');
    await host.getByRole('button', { name: '导出匿名统计 CSV', exact: true }).waitFor();
    await shot(host, '09-export');
    const [outcomes] = await Promise.all([host.waitForEvent('download'), click(host, '导出匿名统计 CSV')]);
    assert.match(outcomes.suggestedFilename(), /^open-meetup-outcomes-\d+\.csv$/);
    const [report] = await Promise.all([host.waitForEvent('download'), click(host, '保存完整成果 (HTML)')]);
    assert.match(report.suggestedFilename(), /\.html$/);
    await host.getByRole('checkbox', { name: /我已保存需要保留的报告与反馈/ }).check();
    await click(host, '确认结束');
    await host.getByPlaceholder('请输入姓名').waitFor();
    await host.waitForTimeout(1500);

    assert.deepEqual(errors, []);
    assert.deepEqual(externalRequests, []);
    await participantContext.close();
    await hostContext.close();
    participantContext = undefined;
    hostContext = undefined;
    const [hostPath, participantPath] = await Promise.all([hostVideo.path(), participantVideo.path()]);
    const labelPath = path.join(temporary, 'labels.png');
    await createLabelOverlay(browser, labelPath);
    await composeVideo(
      hostPath,
      participantPath,
      labelPath,
      path.join(output, 'open-meetup-walkthrough.mp4'),
    );
    console.log(
      `PASS: recorded ${path.relative(REPO_ROOT, output)} with 9 screenshots and a synchronized host/participant MP4.`,
    );
  } finally {
    await participantContext?.close();
    await hostContext?.close();
    await browser?.close();
    await server?.stop();
    await fs.rm(temporary, { recursive: true, force: true });
  }
}

async function createLabelOverlay(browser, labelPath) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await page.setContent(`<!doctype html><style>
    * { box-sizing: border-box; }
    body { margin: 0; background: transparent; font-family: Arial, sans-serif; }
    .label { position: absolute; top: 40px; height: 64px; display: flex; align-items: center; padding: 0 20px; background: #163a36; color: white; font-size: 24px; font-weight: 700; letter-spacing: .04em; }
    .host { left: 40px; width: 1400px; }
    .participant { left: 1490px; width: 390px; }
  </style><div class="label host">HOST / SETUP + LIVE</div><div class="label participant">PARTICIPANT</div>`);
  await page.screenshot({ path: labelPath, omitBackground: true });
  await page.close();
}

async function composeVideo(hostPath, participantPath, labelPath, outputPath) {
  const duration = Math.max(probeDuration(hostPath), probeDuration(participantPath));
  const filter = [
    `[0:v]setpts=PTS-STARTPTS,scale=1400:875[host]`,
    `[1:v]setpts=PTS-STARTPTS,scale=390:844[mobile]`,
    `color=c=0xf3f7f5:s=1920x1080:d=${duration.toFixed(3)}[base]`,
    `[base][host]overlay=40:140[withHost]`,
    `[withHost][mobile]overlay=1490:140[withMobile]`,
    `[withMobile][2:v]overlay=0:0[out]`,
  ].join(';');
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-i',
      hostPath,
      '-i',
      participantPath,
      '-i',
      labelPath,
      '-filter_complex',
      filter,
      '-map',
      '[out]',
      '-t',
      duration.toFixed(3),
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-crf',
      '22',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      '-an',
      outputPath,
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
}

function probeDuration(filePath) {
  const raw = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      filePath,
    ],
    { encoding: 'utf8' },
  );
  return Number(raw.trim());
}

record().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
