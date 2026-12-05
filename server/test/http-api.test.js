'use strict';

/**
 * server/src/index.ts 的 HTTP 层契约测试。
 *
 * 覆盖：健康检查 / 房间状态 / Ticket 校验 / 图片上传 / 模板资源上传 /
 * 上传资产读取 / 静态托管与 SPA fallback / 通用安全响应头。
 *
 * 断言的是真实 HTTP 行为（状态码 + 响应体形状 + 响应头），
 * 房间状态通过真实的 Socket.IO 握手准备，断言本身全部走 HTTP。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  HOST_PASSWORD,
  UPLOAD_ROOT,
  connectSocket,
  emitWithAck,
  httpRequest,
  parseUploadRoomId,
  removeUploadRoomDir,
  startServer,
} = require('./helpers/http-harness.js');

const { DISCONNECT_GRACE_MS, SOCKET_PING_INTERVAL_MS, SOCKET_PING_TIMEOUT_MS } = require('../dist/config.js');

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO2pT5QAAAAASUVORK5CYII=',
  'base64',
);
const NOT_A_PNG = Buffer.from('this is definitely not a png but claims to be one');
const SPA_MARKER = 'open-meetup-spa-fallback-marker';
const SHOWCASE_PAGE_ID = 'page-showcase-img';
const OVERSIZE_BYTES = 5_000_000;

const TMP_ROOT = path.resolve(__dirname, '__tmp__', 'http-api');
const CLIENT_DIST = path.join(TMP_ROOT, 'dist');
const SVG_ROOM_ID = 'http-api-svg-room';

let setupServer;
let liveServer;
let setupHostSocket;
let setupParticipantSocket;
let liveHostSocket;
let liveParticipantSocket;
let setupHostTicket;
let setupParticipantTicket;
let liveHostTicket;
let liveParticipantTicket;
const createdUploadRoomIds = new Set();

async function createClientDist() {
  await fs.promises.mkdir(path.join(CLIENT_DIST, 'assets'), { recursive: true });
  await fs.promises.writeFile(
    path.join(CLIENT_DIST, 'index.html'),
    `<!doctype html><html><head><title>open-meetup</title></head><body>${SPA_MARKER}</body></html>`,
  );
  await fs.promises.writeFile(path.join(CLIENT_DIST, 'assets', 'app.js'), `console.log('${SPA_MARKER}');\n`);
}

async function createRoom(baseUrl) {
  const hostSocket = await connectSocket(baseUrl);
  const created = await emitWithAck(hostSocket, 'room:create', {
    userName: 'Host',
    title: 'HTTP API Room',
    password: HOST_PASSWORD,
  });
  assert.equal(created.success, true, `room:create failed: ${JSON.stringify(created.error)}`);

  const participantSocket = await connectSocket(baseUrl);
  const joined = await emitWithAck(participantSocket, 'room:join', { userName: 'Alice' });
  assert.equal(joined.success, true, `room:join failed: ${JSON.stringify(joined.error)}`);

  return {
    hostSocket,
    participantSocket,
    hostTicket: created.data.ticket,
    participantTicket: joined.data.ticket,
  };
}

test.before(async () => {
  await createClientDist();

  // setup 服务：房间停在编排阶段，用于验证阶段相关的拒绝逻辑
  setupServer = await startServer({ clientDistPath: CLIENT_DIST });
  const setup = await createRoom(setupServer.baseUrl);
  setupHostSocket = setup.hostSocket;
  setupParticipantSocket = setup.participantSocket;
  setupHostTicket = setup.hostTicket;
  setupParticipantTicket = setup.participantTicket;

  // live 服务：进入播放阶段并开放图片提交，用于验证上传成功链路
  liveServer = await startServer();
  const live = await createRoom(liveServer.baseUrl);
  liveHostSocket = live.hostSocket;
  liveParticipantSocket = live.participantSocket;
  liveHostTicket = live.hostTicket;
  liveParticipantTicket = live.participantTicket;

  const pages = await emitWithAck(liveHostSocket, 'pages:update', {
    pages: [
      {
        id: SHOWCASE_PAGE_ID,
        theme: 3,
        kind: 'showcase',
        title: '图片互动页',
        submissionMode: 'image',
        rankingEnabled: true,
      },
    ],
  });
  assert.equal(pages.success, true, `pages:update failed: ${JSON.stringify(pages.error)}`);

  const started = await emitWithAck(liveHostSocket, 'control:start-live', {});
  assert.equal(started.success, true, `control:start-live failed: ${JSON.stringify(started.error)}`);
});

test.after(async () => {
  for (const socket of [setupHostSocket, setupParticipantSocket, liveHostSocket, liveParticipantSocket]) {
    if (socket) {
      socket.close();
    }
  }
  if (setupServer) {
    await setupServer.stop();
  }
  if (liveServer) {
    await liveServer.stop();
  }
  for (const roomId of createdUploadRoomIds) {
    await removeUploadRoomDir(roomId);
  }
  await removeUploadRoomDir(SVG_ROOM_ID);
  await fs.promises.rm(TMP_ROOT, { recursive: true, force: true });
});

function uploadHeaders(ticket, pageId, contentType) {
  const headers = { 'Content-Type': contentType };
  if (ticket !== undefined) {
    headers['x-open-meetup-ticket'] = ticket;
  }
  if (pageId !== undefined) {
    headers['x-open-meetup-page-id'] = pageId;
  }
  return headers;
}

// ---------------------------------------------------------------------------
// 健康检查与通用响应头
// ---------------------------------------------------------------------------

test('GET /health reports status, room count and the configured socket tuning', async () => {
  const response = await httpRequest(setupServer.baseUrl, '/health');

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(response.json.status, 'ok');
  assert.equal(response.json.activeRooms, 1);
  assert.equal(response.json.disconnectGraceMs, DISCONNECT_GRACE_MS);
  assert.equal(response.json.socketPingIntervalMs, SOCKET_PING_INTERVAL_MS);
  assert.equal(response.json.socketPingTimeoutMs, SOCKET_PING_TIMEOUT_MS);
  assert.deepEqual(Object.keys(response.json).sort(), [
    'activeRooms',
    'disconnectGraceMs',
    'socketPingIntervalMs',
    'socketPingTimeoutMs',
    'status',
  ]);
});

test('every response carries the hardening headers and hides x-powered-by', async () => {
  const response = await httpRequest(setupServer.baseUrl, '/health', {
    headers: { Origin: 'http://lan.example' },
  });

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-powered-by'), null);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(response.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.equal(response.headers.get('access-control-allow-origin'), 'http://lan.example');
});

// ---------------------------------------------------------------------------
// 静态托管与 SPA fallback
// ---------------------------------------------------------------------------

test('GET / serves the client bundle', async () => {
  const response = await httpRequest(setupServer.baseUrl, '/');

  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  assert.ok(response.text.includes(SPA_MARKER), 'expected the bundled index.html');
});

test('unknown client-side routes fall back to the SPA bundle', async () => {
  const response = await httpRequest(setupServer.baseUrl, '/deep/spa/route');

  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  assert.ok(response.text.includes(SPA_MARKER), 'expected the SPA fallback to serve index.html');
});

test('static files under the bundle are served with their own content type', async () => {
  const response = await httpRequest(setupServer.baseUrl, '/assets/app.js');

  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /javascript/);
  assert.ok(response.text.includes(SPA_MARKER));
});

test('the SPA fallback never swallows API or health routes', async () => {
  const health = await httpRequest(setupServer.baseUrl, '/health');
  const api = await httpRequest(setupServer.baseUrl, '/api/room/current');

  assert.equal(health.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(api.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.ok(!health.text.includes(SPA_MARKER));
  assert.ok(!api.text.includes(SPA_MARKER));
});

test('unknown /api/* routes return 404 and never the SPA bundle', async () => {
  const response = await httpRequest(setupServer.baseUrl, '/api/definitely-not-a-route');

  assert.equal(response.status, 404);
  assert.ok(!response.text.includes(SPA_MARKER), 'unknown API routes must not serve the SPA HTML');
  // 当前实现走 Express 默认 404：HTML 正文，而不是 JSON
  assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
});

// ---------------------------------------------------------------------------
// 房间状态
// ---------------------------------------------------------------------------

test('GET /api/room/current describes the active room', async () => {
  const response = await httpRequest(setupServer.baseUrl, '/api/room/current');

  assert.equal(response.status, 200);
  assert.equal(response.json.exists, true);
  assert.equal(response.json.title, 'HTTP API Room');
  assert.equal(response.json.status, 'active');
  assert.equal(response.json.phase, 'setup');
  assert.equal(response.json.currentStep, 0);
  assert.equal(response.json.participantLimit, 50);
  assert.equal(typeof response.json.hostId, 'string');
  assert.ok(response.json.hostId.length > 0);
  assert.deepEqual(Object.keys(response.json).sort(), [
    'currentStep',
    'exists',
    'hostId',
    'participantLimit',
    'phase',
    'status',
    'title',
    'totalPages',
  ]);
});

test('GET /api/room/current reports the live phase once the host starts the meeting', async () => {
  const response = await httpRequest(liveServer.baseUrl, '/api/room/current');

  assert.equal(response.status, 200);
  assert.equal(response.json.exists, true);
  assert.equal(response.json.phase, 'live');
  assert.equal(response.json.totalPages, 1);
  assert.equal(response.json.currentStep, 0);
});

// ---------------------------------------------------------------------------
// Ticket 校验
// ---------------------------------------------------------------------------

test('POST /api/room/ticket-check accepts a valid ticket', async () => {
  const response = await httpRequest(setupServer.baseUrl, '/api/room/ticket-check', {
    method: 'POST',
    json: { ticket: setupHostTicket },
  });

  assert.equal(response.status, 200);
  assert.deepEqual(response.json, { valid: true });
});

test('POST /api/room/ticket-check rejects an unknown ticket', async () => {
  const response = await httpRequest(setupServer.baseUrl, '/api/room/ticket-check', {
    method: 'POST',
    json: { ticket: 'TKT-DOES-NOT-EXIST' },
  });

  assert.equal(response.status, 200);
  assert.deepEqual(response.json, { valid: false, error: 'Ticket invalid or room unavailable.' });
});

test('POST /api/room/ticket-check requires a non-empty string ticket', async () => {
  const payloads = [{}, { ticket: '' }, { ticket: '   ' }, { ticket: 123 }, { ticket: null }];

  for (const payload of payloads) {
    const response = await httpRequest(setupServer.baseUrl, '/api/room/ticket-check', {
      method: 'POST',
      json: payload,
    });

    assert.equal(response.status, 400, `payload: ${JSON.stringify(payload)}`);
    assert.deepEqual(response.json, { valid: false, error: 'Ticket is required.' });
  }
});

test('POST /api/room/ticket-check rejects malformed JSON with a 4xx', async () => {
  const response = await httpRequest(setupServer.baseUrl, '/api/room/ticket-check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{not-json',
  });

  assert.equal(response.status, 400);
  assert.notEqual(response.status, 500);
});

test('POST /api/room/ticket-check rejects an oversized JSON body with 413', async () => {
  const response = await httpRequest(setupServer.baseUrl, '/api/room/ticket-check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ticket: 'A'.repeat(300_000) }),
  });

  assert.equal(response.status, 413);
});

// ---------------------------------------------------------------------------
// 图片上传（HTTP 入口校验）
// ---------------------------------------------------------------------------

test('POST /api/uploads/image requires the ticket header', async () => {
  const response = await httpRequest(setupServer.baseUrl, '/api/uploads/image', {
    method: 'POST',
    headers: uploadHeaders(undefined, SHOWCASE_PAGE_ID, 'image/png'),
    body: PNG_1PX,
  });

  assert.equal(response.status, 400);
  assert.deepEqual(response.json, { error: 'Ticket is required.' });
});

test('POST /api/uploads/image requires the page id header', async () => {
  const response = await httpRequest(setupServer.baseUrl, '/api/uploads/image', {
    method: 'POST',
    headers: uploadHeaders(setupHostTicket, undefined, 'image/png'),
    body: PNG_1PX,
  });

  assert.equal(response.status, 400);
  assert.deepEqual(response.json, { error: 'Page ID is required.' });
});

test('POST /api/uploads/image only accepts image content types', async () => {
  const response = await httpRequest(setupServer.baseUrl, '/api/uploads/image', {
    method: 'POST',
    headers: uploadHeaders(setupHostTicket, SHOWCASE_PAGE_ID, 'text/plain'),
    body: PNG_1PX,
  });

  assert.equal(response.status, 400);
  assert.deepEqual(response.json, { error: 'Only image upload is supported.' });
});

test('POST /api/uploads/image rejects an empty payload', async () => {
  const response = await httpRequest(setupServer.baseUrl, '/api/uploads/image', {
    method: 'POST',
    headers: uploadHeaders(setupHostTicket, SHOWCASE_PAGE_ID, 'image/png'),
    body: Buffer.alloc(0),
  });

  assert.equal(response.status, 400);
  assert.deepEqual(response.json, { error: 'Image payload is empty.' });
});

test('POST /api/uploads/image rejects a payload above the upload limit with 413', async () => {
  const response = await httpRequest(setupServer.baseUrl, '/api/uploads/image', {
    method: 'POST',
    headers: uploadHeaders(setupHostTicket, SHOWCASE_PAGE_ID, 'image/png'),
    body: Buffer.alloc(OVERSIZE_BYTES, 0x41),
  });

  assert.equal(response.status, 413);
});

test('POST /api/uploads/image refuses uploads outside the live phase', async () => {
  const response = await httpRequest(setupServer.baseUrl, '/api/uploads/image', {
    method: 'POST',
    headers: uploadHeaders(setupHostTicket, SHOWCASE_PAGE_ID, 'image/png'),
    body: PNG_1PX,
  });

  assert.equal(response.status, 400);
  assert.equal(response.json.code, 'BAD_REQUEST');
  assert.equal(response.json.error, '仅播放阶段允许上传互动内容');
});

test('POST /api/uploads/image rejects an unknown ticket', async () => {
  const response = await httpRequest(liveServer.baseUrl, '/api/uploads/image', {
    method: 'POST',
    headers: uploadHeaders('TKT-NOT-A-REAL-TICKET', SHOWCASE_PAGE_ID, 'image/png'),
    body: PNG_1PX,
  });

  assert.equal(response.status, 400);
  assert.equal(response.json.code, 'INVALID_TICKET');
});

test('POST /api/uploads/image rejects a payload that is not really an image', async () => {
  const response = await httpRequest(liveServer.baseUrl, '/api/uploads/image', {
    method: 'POST',
    headers: uploadHeaders(liveParticipantTicket, SHOWCASE_PAGE_ID, 'image/png'),
    body: NOT_A_PNG,
  });

  assert.equal(response.status, 400);
  assert.equal(response.json.code, 'BAD_REQUEST');
  assert.equal(response.json.error, '请上传有效图片后再提交');
});

test('POST /api/uploads/image rejects a page that does not accept image submissions', async () => {
  const response = await httpRequest(liveServer.baseUrl, '/api/uploads/image', {
    method: 'POST',
    headers: uploadHeaders(liveParticipantTicket, 'page-not-exist', 'image/png'),
    body: PNG_1PX,
  });

  assert.equal(response.status, 400);
  assert.equal(response.json.code, 'BAD_REQUEST');
});

test('POST /api/uploads/image forbids the host from submitting participant content', async () => {
  const response = await httpRequest(liveServer.baseUrl, '/api/uploads/image', {
    method: 'POST',
    headers: uploadHeaders(liveHostTicket, SHOWCASE_PAGE_ID, 'image/png'),
    body: PNG_1PX,
  });

  assert.equal(response.status, 403);
  assert.equal(response.json.code, 'NOT_AUTHORIZED');
  assert.equal(response.json.error, '仅参与者可上传图片');
});

test('POST /api/uploads/image stores a participant image and returns its url', async () => {
  const response = await httpRequest(liveServer.baseUrl, '/api/uploads/image', {
    method: 'POST',
    // Ticket 大小写不敏感：HTTP 层会做归一化
    headers: uploadHeaders(liveParticipantTicket.toLowerCase(), SHOWCASE_PAGE_ID, 'image/png'),
    body: PNG_1PX,
  });

  assert.equal(response.status, 200);
  assert.match(response.json.url, /^\/uploads\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\.png$/);

  const roomId = parseUploadRoomId(response.json.url);
  createdUploadRoomIds.add(roomId);
  const stored = path.join(UPLOAD_ROOT, roomId, path.basename(response.json.url));
  assert.ok(fs.existsSync(stored), 'expected the image to be persisted on disk');
});

// ---------------------------------------------------------------------------
// 模板资源上传
// ---------------------------------------------------------------------------

test('POST /api/uploads/template-asset requires the ticket header', async () => {
  const response = await httpRequest(setupServer.baseUrl, '/api/uploads/template-asset', {
    method: 'POST',
    headers: uploadHeaders(undefined, undefined, 'image/png'),
    body: PNG_1PX,
  });

  assert.equal(response.status, 400);
  assert.deepEqual(response.json, { error: 'Ticket is required.' });
});

test('POST /api/uploads/template-asset only accepts image content types', async () => {
  const response = await httpRequest(setupServer.baseUrl, '/api/uploads/template-asset', {
    method: 'POST',
    headers: uploadHeaders(setupHostTicket, undefined, 'text/plain'),
    body: PNG_1PX,
  });

  assert.equal(response.status, 400);
  assert.deepEqual(response.json, { error: 'Only image upload is supported.' });
});

test('POST /api/uploads/template-asset rejects a JSON content type with a 4xx', async () => {
  // 全局 express.json 先于路由解析 body：二进制内容不是合法 JSON → 400 解析错误，不能是 500
  const response = await httpRequest(setupServer.baseUrl, '/api/uploads/template-asset', {
    method: 'POST',
    headers: uploadHeaders(setupHostTicket, undefined, 'application/json'),
    body: PNG_1PX,
  });

  assert.equal(response.status, 400);
  assert.notEqual(response.status, 500);
});

test('POST /api/uploads/template-asset rejects an empty payload', async () => {
  const response = await httpRequest(setupServer.baseUrl, '/api/uploads/template-asset', {
    method: 'POST',
    headers: uploadHeaders(setupHostTicket, undefined, 'image/png'),
    body: Buffer.alloc(0),
  });

  assert.equal(response.status, 400);
  assert.deepEqual(response.json, { error: 'Image payload is empty.' });
});

test('POST /api/uploads/template-asset rejects a payload above the upload limit with 413', async () => {
  const response = await httpRequest(setupServer.baseUrl, '/api/uploads/template-asset', {
    method: 'POST',
    headers: uploadHeaders(setupHostTicket, undefined, 'image/png'),
    body: Buffer.alloc(OVERSIZE_BYTES, 0x41),
  });

  assert.equal(response.status, 413);
});

test('POST /api/uploads/template-asset lets the host publish an asset during setup', async () => {
  const response = await httpRequest(setupServer.baseUrl, '/api/uploads/template-asset', {
    method: 'POST',
    headers: uploadHeaders(setupHostTicket, undefined, 'image/png'),
    body: PNG_1PX,
  });

  assert.equal(response.status, 200);
  assert.match(response.json.url, /^\/uploads\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\.png$/);

  const roomId = parseUploadRoomId(response.json.url);
  createdUploadRoomIds.add(roomId);
});

test('POST /api/uploads/template-asset forbids participants', async () => {
  const response = await httpRequest(setupServer.baseUrl, '/api/uploads/template-asset', {
    method: 'POST',
    headers: uploadHeaders(setupParticipantTicket, undefined, 'image/png'),
    body: PNG_1PX,
  });

  assert.equal(response.status, 403);
  assert.equal(response.json.code, 'NOT_AUTHORIZED');
  assert.equal(response.json.error, '仅主持人可上传模板资源');
});

test('POST /api/uploads/template-asset refuses uploads outside the setup phase', async () => {
  const response = await httpRequest(liveServer.baseUrl, '/api/uploads/template-asset', {
    method: 'POST',
    headers: uploadHeaders(liveHostTicket, undefined, 'image/png'),
    body: PNG_1PX,
  });

  assert.equal(response.status, 400);
  assert.equal(response.json.code, 'BAD_REQUEST');
  assert.equal(response.json.error, '仅编排阶段允许上传模板资源');
});

// ---------------------------------------------------------------------------
// 上传资产读取
// ---------------------------------------------------------------------------

test('GET /uploads/:roomId/:fileName serves a stored image with hardening headers', async () => {
  const upload = await httpRequest(liveServer.baseUrl, '/api/uploads/image', {
    method: 'POST',
    headers: uploadHeaders(liveParticipantTicket, SHOWCASE_PAGE_ID, 'image/png'),
    body: PNG_1PX,
  });
  assert.equal(upload.status, 200);
  const roomId = parseUploadRoomId(upload.json.url);
  createdUploadRoomIds.add(roomId);

  const response = await httpRequest(liveServer.baseUrl, upload.json.url);

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.equal(response.headers.get('content-security-policy'), 'sandbox');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.deepEqual(response.bytes, PNG_1PX);
});

test('GET /uploads/:roomId/:fileName returns a JSON 404 for unknown or unsafe names', async () => {
  const cases = [
    '/uploads/http-api-missing-room/missing.png',
    '/uploads/bad%20room/missing.png',
    '/uploads/..%2Fescape/missing.png',
    '/uploads/http-api-missing-room/evil.txt',
  ];

  for (const pathname of cases) {
    const response = await httpRequest(setupServer.baseUrl, pathname);

    assert.equal(response.status, 404, `pathname: ${pathname}`);
    if (pathname === '/uploads/..%2Fescape/missing.png') {
      // 编码斜杠会让整条路径无法命中路由，仍是 404，但正文来自 Express 默认处理器
      assert.ok(!response.text.includes('root:'), 'must not leak host files');
      continue;
    }
    assert.deepEqual(response.json, { error: 'Asset not found' }, `pathname: ${pathname}`);
  }
});

test('GET /uploads forces SVG downloads instead of inline rendering', async () => {
  await fs.promises.mkdir(path.join(UPLOAD_ROOT, SVG_ROOM_ID), { recursive: true });
  await fs.promises.writeFile(
    path.join(UPLOAD_ROOT, SVG_ROOM_ID, 'vector.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
  );

  const response = await httpRequest(setupServer.baseUrl, `/uploads/${SVG_ROOM_ID}/vector.svg`);

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/svg+xml');
  assert.equal(response.headers.get('content-disposition'), 'attachment');
  assert.equal(response.headers.get('content-security-policy'), 'sandbox');
});
