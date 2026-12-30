'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const HOST_PASSWORD = 'e2e-secret-2026';

async function startServer(options = {}) {
  const port = options.port || (await getFreePort());
  const dataDir = options.dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'open-meetup-go-e2e-'));
  const binary = options.binary || path.join(REPO_ROOT, 'open-meetup');
  const child = spawn(binary, ['serve', `--http=127.0.0.1:${port}`, `--dir=${dataDir}`], {
    env: {
      ...process.env,
      HOST_PASSWORD: options.hostPassword || HOST_PASSWORD,
      RPC_EVENT_RATE_LIMIT_MAX: '5000',
      SOCKET_EVENT_RATE_LIMIT_MAX: '5000',
      TICKET_CHECK_RATE_LIMIT_MAX_REQUESTS: '5000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  let output = '';
  let exitPromise = null;
  const capture = (chunk) => {
    output = (output + chunk.toString()).slice(-32768);
  };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);

  const stop = (signal = 'SIGTERM') =>
    (exitPromise ||= new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
      }, 5000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill(signal);
    }));

  try {
    await waitForHealth(baseUrl, child, () => output);
  } catch (error) {
    await stop('SIGKILL');
    throw error;
  }

  return { baseUrl, port, dataDir, stop };
}

async function waitForHealth(baseUrl, child, getOutput) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Go server exited before becoming ready:\n${getOutput()}`);
    }
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for Go server:\n${getOutput()}`);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
    server.on('error', reject);
  });
}

module.exports = { startServer, HOST_PASSWORD, REPO_ROOT };
