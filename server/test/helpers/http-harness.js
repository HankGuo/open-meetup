'use strict';

/**
 * HTTP 测试夹具。
 *
 * server/src/index.ts 没有导出 app 工厂，而是在模块加载时直接 `server.listen()`，
 * 因此这里用「子进程 + 真实 HTTP 端口」的方式拉起真实服务，
 * 保证测到的是线上跑的那份 middleware 装配（限流、静态托管、SPA fallback 等），
 * 而不是测试里复刻一份路由表。
 */

const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const SERVER_ENTRY = path.join(REPO_ROOT, 'server', 'dist', 'index.js');
const UPLOAD_ROOT = path.join(REPO_ROOT, 'server', 'uploads');

const HOST_PASSWORD = 'test-host-password';
const READY_TIMEOUT_MS = 20_000;
const STOP_TIMEOUT_MS = 5_000;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => resolve(address.port));
    });
  });
}

/**
 * 启动一份真实的 open-meetup 服务（子进程），返回 baseUrl 与停止函数。
 * env 里的变量会覆盖默认值；clientDistPath 非空时启用静态托管 + SPA fallback。
 */
async function startServer(options = {}) {
  const { env = {}, clientDistPath = null } = options;
  const port = options.port ?? (await findFreePort());

  const childEnv = {
    ...process.env,
    NODE_ENV: 'test',
    PORT: String(port),
    HOST: '127.0.0.1',
    HOST_PASSWORD,
    CLIENT_DIST_PATH: clientDistPath || '',
    CORS_ALLOW_ORIGIN: '',
    TRUST_PROXY: 'false',
    ROOM_RECOVERY_DIR: '',
    ...env,
  };

  const child = spawn(process.execPath, [SERVER_ENTRY], {
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const logs = [];
  const collect = (chunk) => {
    logs.push(chunk.toString());
    if (logs.length > 200) {
      logs.splice(0, logs.length - 200);
    }
  };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);

  let exited = false;
  child.on('exit', () => {
    exited = true;
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let ready = false;
  while (Date.now() < deadline) {
    if (exited) {
      throw new Error(`server exited before becoming ready:\n${logs.join('')}`);
    }
    try {
      const response = await fetch(`${baseUrl}/health`);
      await response.text();
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      // 还没监听上，继续等
    }
    await delay(50);
  }
  if (!ready) {
    child.kill('SIGKILL');
    throw new Error(`server did not become ready within ${READY_TIMEOUT_MS}ms:\n${logs.join('')}`);
  }

  async function stop(signal = 'SIGTERM') {
    if (exited || child.exitCode !== null) {
      return;
    }
    child.kill(signal);
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, STOP_TIMEOUT_MS);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  return { baseUrl, port, stop, logs };
}

/** 发一个真实 HTTP 请求，返回状态码、响应头、原始文本与（能解析时）JSON。 */
async function httpRequest(baseUrl, pathname, options = {}) {
  const { method = 'GET', headers = {}, body, json } = options;
  const finalHeaders = { ...headers };
  let payload = body;
  if (json !== undefined) {
    payload = JSON.stringify(json);
    if (!Object.keys(finalHeaders).some((key) => key.toLowerCase() === 'content-type')) {
      finalHeaders['Content-Type'] = 'application/json';
    }
  }

  const response = await fetch(baseUrl + pathname, { method, headers: finalHeaders, body: payload });
  const bytes = Buffer.from(await response.arrayBuffer());
  const text = bytes.toString('utf8');
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  return { status: response.status, headers: response.headers, text, bytes, json: parsed };
}

/** 连一个真实的 Socket.IO 客户端（仅用于把房间状态准备好，断言仍走 HTTP）。 */
async function connectSocket(baseUrl) {
  const { io } = require('socket.io-client');
  const socket = io(baseUrl, { transports: ['websocket'], forceNew: true, reconnection: false });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('socket connect timeout'));
    }, 10_000);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once('connect_error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  return socket;
}

function emitWithAck(socket, event, payload) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`socket ack timeout: ${event}`)), 10_000);
    socket.emit(event, payload, (response) => {
      clearTimeout(timer);
      resolve(response);
    });
  });
}

/** 运行时上传目录里的房间目录（server/uploads 被 .gitignore 忽略），测试结束后清理。 */
function removeUploadRoomDir(roomId) {
  if (!roomId) {
    return Promise.resolve();
  }
  return fs.promises.rm(path.join(UPLOAD_ROOT, roomId), { recursive: true, force: true });
}

/** 从上传返回的 URL 里取出 roomId：/uploads/<roomId>/<fileName> */
function parseUploadRoomId(uploadUrl) {
  const segments = String(uploadUrl || '')
    .split('/')
    .filter(Boolean);
  if (segments.length !== 3 || segments[0] !== 'uploads') {
    return '';
  }
  return segments[1];
}

module.exports = {
  findFreePort,
  HOST_PASSWORD,
  REPO_ROOT,
  SERVER_ENTRY,
  UPLOAD_ROOT,
  connectSocket,
  emitWithAck,
  httpRequest,
  parseUploadRoomId,
  removeUploadRoomDir,
  startServer,
};
