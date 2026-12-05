'use strict';

/**
 * server/src/index.ts 里 HTTP 限流的接线测试（限流器本身在 rateLimit.ts 已有单测）。
 *
 * 这里验证的是「HTTP 入口 → 限流器 → 429 响应」这一层：
 *  - 超过阈值后返回 429，且响应体是约定的 JSON
 *  - 未超过阈值时正常放行（业务错误照常返回 4xx）
 *  - 新的限流 Key 不会被牵连
 *  - 在限流判定之前就被拒掉的请求不计入配额
 *
 * 为了能拿到彼此隔离的限流 Key，服务以 TRUST_PROXY=true 启动，
 * 用 X-Forwarded-For 模拟不同来源 IP（req.ip 即限流 Key）。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { httpRequest, startServer } = require('./helpers/http-harness.js');

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO2pT5QAAAAASUVORK5CYII=',
  'base64',
);

let server;

test.before(async () => {
  server = await startServer({
    env: {
      TRUST_PROXY: 'true',
      TICKET_CHECK_RATE_LIMIT_MAX_REQUESTS: '2',
      IMAGE_UPLOAD_RATE_LIMIT_MAX_REQUESTS: '2',
    },
  });
});

test.after(async () => {
  if (server) {
    await server.stop();
  }
});

function ticketCheck(forwardedFor) {
  return httpRequest(server.baseUrl, '/api/room/ticket-check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': forwardedFor },
    json: { ticket: 'TKT-ANY-VALUE' },
  });
}

function imageUpload(forwardedFor, ticket) {
  const headers = { 'Content-Type': 'image/png', 'X-Forwarded-For': forwardedFor };
  if (ticket !== undefined) {
    headers['x-open-meetup-ticket'] = ticket;
  }
  headers['x-open-meetup-page-id'] = 'page-1';
  return httpRequest(server.baseUrl, '/api/uploads/image', {
    method: 'POST',
    headers,
    body: PNG_1PX,
  });
}

function templateAssetUpload(forwardedFor, ticket) {
  const headers = { 'Content-Type': 'image/png', 'X-Forwarded-For': forwardedFor };
  if (ticket !== undefined) {
    headers['x-open-meetup-ticket'] = ticket;
  }
  return httpRequest(server.baseUrl, '/api/uploads/template-asset', {
    method: 'POST',
    headers,
    body: PNG_1PX,
  });
}

test('GET /api/room/current reports that no room is active', async () => {
  const response = await httpRequest(server.baseUrl, '/api/room/current');

  assert.equal(response.status, 200);
  assert.deepEqual(response.json, { exists: false });
});

test('without CLIENT_DIST_PATH the server serves no client bundle', async () => {
  const response = await httpRequest(server.baseUrl, '/');

  assert.equal(response.status, 404);
  // 开发模式不托管前端：命中 Express 默认 404，而不是返回 index.html
  assert.ok(response.text.includes('Cannot GET /'), `unexpected body: ${response.text.slice(0, 120)}`);
});

test('POST /api/room/ticket-check answers 429 once the request limit is exceeded', async () => {
  const first = await ticketCheck('203.0.113.10');
  const second = await ticketCheck('203.0.113.10');

  assert.equal(first.status, 200);
  assert.deepEqual(first.json, { valid: false, error: 'Ticket invalid or room unavailable.' });
  assert.equal(second.status, 200);

  const third = await ticketCheck('203.0.113.10');

  assert.equal(third.status, 429);
  assert.deepEqual(third.json, { valid: false, error: 'Too many requests. Please retry later.' });
});

test('a fresh client key is not throttled', async () => {
  const response = await ticketCheck('203.0.113.11');

  assert.equal(response.status, 200);
  assert.deepEqual(response.json, { valid: false, error: 'Ticket invalid or room unavailable.' });
});

test('POST /api/uploads/image answers 429 once the upload limit is exceeded', async () => {
  const first = await imageUpload('203.0.113.20', 'TKT-RL-IMAGE');
  const second = await imageUpload('203.0.113.20', 'TKT-RL-IMAGE');

  assert.equal(first.status, 400);
  assert.equal(first.json.code, 'ROOM_NOT_FOUND');
  assert.equal(second.status, 400);

  const third = await imageUpload('203.0.113.20', 'TKT-RL-IMAGE');

  assert.equal(third.status, 429);
  assert.deepEqual(third.json, { error: 'Too many image uploads. Please retry later.' });
});

test('a fresh ticket key is not throttled by the exhausted upload limit', async () => {
  const response = await imageUpload('203.0.113.20', 'TKT-RL-FRESH');

  assert.equal(response.status, 400);
  assert.equal(response.json.code, 'ROOM_NOT_FOUND');
});

test('requests rejected before the limiter do not consume the quota', async () => {
  const response = await imageUpload('203.0.113.20', undefined);

  assert.equal(response.status, 400);
  assert.deepEqual(response.json, { error: 'Ticket is required.' });
});

test('template asset uploads and image uploads keep separate limiters', async () => {
  await imageUpload('203.0.113.21', 'TKT-RL-SHARED');
  await imageUpload('203.0.113.21', 'TKT-RL-SHARED');
  const imageThird = await imageUpload('203.0.113.21', 'TKT-RL-SHARED');
  assert.equal(imageThird.status, 429);

  const template = await templateAssetUpload('203.0.113.21', 'TKT-RL-SHARED');

  assert.notEqual(template.status, 429, 'the template limiter must not inherit the image limiter');
  assert.equal(template.status, 400);
  assert.equal(template.json.code, 'ROOM_NOT_FOUND');
});

test('POST /api/uploads/template-asset answers 429 once its own limit is exceeded', async () => {
  const first = await templateAssetUpload('203.0.113.22', 'TKT-RL-TEMPLATE');
  const second = await templateAssetUpload('203.0.113.22', 'TKT-RL-TEMPLATE');

  assert.equal(first.status, 400);
  assert.equal(second.status, 400);

  const third = await templateAssetUpload('203.0.113.22', 'TKT-RL-TEMPLATE');

  assert.equal(third.status, 429);
  assert.deepEqual(third.json, { error: 'Too many template asset uploads. Please retry later.' });
});
