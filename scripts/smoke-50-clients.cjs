#!/usr/bin/env node
/**
 * Live 50-client end-to-end load & clean-shutdown verifier for the Open Meetup
 * PocketBase Go single binary. Zero external npm dependencies (Node 20+ native).
 */

const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const port = opts.port || (await getFreePort());
  const baseUrl = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'open-meetup-load-'));
  const hostPassword = opts.hostPassword || 'load-secret-2026';

  let child = null;
  const activeAbortControllers = new Set();

  try {
    child = spawn(opts.binary, ['serve', `--http=127.0.0.1:${port}`, `--dir=${dataDir}`], {
      env: {
        ...process.env,
        HOST_PASSWORD: hostPassword,
        SOCKET_EVENT_RATE_LIMIT_MAX: '5000',
        TICKET_CHECK_RATE_LIMIT_MAX_REQUESTS: '5000',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderrBuf = '';
    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString();
    });

    await waitForHealth(baseUrl, 15000, () => child.exitCode !== null).catch((error) => {
      throw new Error(`${error.message}${stderrBuf.trim() ? `\n${stderrBuf.trim()}` : ''}`);
    });
    const rssBeforeKb = readProcessRssKb(child.pid);

    // Verify embedded React SPA is served directly from the single binary
    const spaResp = await fetch(`${baseUrl}/`);
    const spaHtml = await spaResp.text();
    if (!spaResp.ok || !spaHtml.includes('<div id="root">')) {
      throw new Error(`Embedded SPA check failed: HTTP ${spaResp.status}`);
    }

    const startMs = Date.now();

    // 1. Host connects SSE, creates room, adds showcase page, starts live
    const hostSse = await connectSSE(baseUrl, 'host-live-0', activeAbortControllers);
    const created = await rpc(baseUrl, 'room:create', 'host-live-0', null, {
      userName: 'StressHost',
      title: '50-Client Single-Binary Live Smoke',
      password: hostPassword,
      participantLimit: Math.max(opts.count + 10, 60),
    });
    if (!created.success) throw new Error(`room:create failed: ${JSON.stringify(created)}`);
    const hostIdent = { userId: created.data.userId, sessionId: created.data.sessionId };
    const roomCode = created.data.roomCode || 'current';

    const pagesRes = await rpc(baseUrl, 'pages:update', 'host-live-0', hostIdent, {
      pages: [
        {
          id: 'showcase-50',
          kind: 'showcase',
          theme: 3,
          title: '50人实时共创墙',
          submissionMode: 'url',
          rankingEnabled: true,
        },
      ],
    });
    if (!pagesRes.success) throw new Error(`pages:update failed: ${JSON.stringify(pagesRes)}`);

    const liveRes = await rpc(baseUrl, 'control:start-live', 'host-live-0', hostIdent, {});
    if (!liveRes.success) throw new Error(`control:start-live failed: ${JSON.stringify(liveRes)}`);

    // 2. Spawn N concurrent virtual clients: SSE -> join -> submit -> disconnect -> reconnect
    const results = await Promise.all(
      Array.from({ length: opts.count }, (_, idx) => runVirtualClient(baseUrl, idx, activeAbortControllers)),
    );

    const failures = results.filter((r) => !r.ok);
    if (failures.length > 0) {
      throw new Error(
        `Load test had ${failures.length}/${opts.count} failures: ${failures
          .slice(0, 5)
          .map((f) => f.error)
          .join(' | ')}`,
      );
    }

    // 3. Trigger CoCreate offline aggregation + export MD & HTML reports
    const aggResp = await fetch(`${baseUrl}/api/cocreate/aggregate`, {
      method: 'POST',
      headers: {
        'X-Open-Meetup-User-Id': hostIdent.userId,
        'X-Open-Meetup-Session-Id': hostIdent.sessionId,
      },
    });
    if (!aggResp.ok) throw new Error(`aggregate HTTP ${aggResp.status}`);
    const agg = await aggResp.json();
    if (agg.mode !== 'offline_fallback' || agg.totalSubmissions !== opts.count) {
      throw new Error(`unexpected aggregate result: mode=${agg.mode}, total=${agg.totalSubmissions}`);
    }

    const mdResp = await fetch(`${baseUrl}/api/rooms/${encodeURIComponent(roomCode)}/report.md`, {
      headers: { 'X-Open-Meetup-Ticket': created.data.ticket },
    });
    const mdText = await mdResp.text();
    if (!mdResp.ok || !mdText.includes(`Client-${String(opts.count).padStart(2, '0')}`)) {
      throw new Error(`report.md check failed: HTTP ${mdResp.status}`);
    }

    const htmlResp = await fetch(`${baseUrl}/api/rooms/${encodeURIComponent(roomCode)}/report.html`, {
      headers: { 'X-Open-Meetup-Ticket': created.data.ticket },
    });
    const htmlText = await htmlResp.text();
    if (
      !htmlResp.ok ||
      !htmlText.startsWith('<!DOCTYPE html>') ||
      htmlText.includes('fonts.googleapis.com') ||
      htmlText.includes('cdn.jsdelivr.net')
    ) {
      throw new Error(`report.html self-contained check failed: HTTP ${htmlResp.status}`);
    }

    const rssAfterKb = readProcessRssKb(child.pid);
    const elapsedMs = Date.now() - startMs;

    // 4. Close all SSE clients and end room cleanly
    for (const c of activeAbortControllers) {
      c.abort();
    }
    activeAbortControllers.clear();
    hostSse.close();

    const endRes = await rpc(baseUrl, 'room:end', 'host-live-0', hostIdent, {});
    if (!endRes.success) throw new Error(`room:end failed: ${JSON.stringify(endRes)}`);

    // 5. Gracefully terminate single binary and verify clean exit + closed port
    await stopChild(child, 5000);
    child = null;

    const portStillOpen = await isPortOpen(port);
    if (portStillOpen) {
      throw new Error(`Port ${port} is still listening after server shutdown!`);
    }

    const metrics = {
      status: 'PASS',
      virtualClients: opts.count,
      joined: results.length,
      submitted: results.length,
      reconnected: results.length,
      elapsedMs,
      rssBeforeMB: Number((rssBeforeKb / 1024).toFixed(2)),
      rssAfterMB: Number((rssAfterKb / 1024).toFixed(2)),
      coCreateMode: agg.mode,
      clusters: agg.clusters.length,
      reportMarkdownBytes: Buffer.byteLength(mdText, 'utf8'),
      reportHtmlBytes: Buffer.byteLength(htmlText, 'utf8'),
      cleanExit: true,
      orphanPort: false,
    };
    console.log(JSON.stringify(metrics, null, 2));
  } finally {
    for (const c of activeAbortControllers) {
      c.abort();
    }
    if (child && child.exitCode === null) {
      await stopChild(child, 3000).catch(() => {
        try {
          child.kill('SIGKILL');
        } catch {}
      });
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

async function runVirtualClient(baseUrl, idx, abortSet) {
  const num = String(idx + 1).padStart(2, '0');
  const userName = `Client-${num}`;
  const cli1 = `smoke-cli-${num}-a`;
  const cli2 = `smoke-cli-${num}-b`;
  let sse1 = null;
  let sse2 = null;

  try {
    sse1 = await connectSSE(baseUrl, cli1, abortSet);
    const joinRes = await rpc(baseUrl, 'room:join', cli1, null, { userName });
    if (!joinRes.success) {
      return { ok: false, error: `${userName} join: ${JSON.stringify(joinRes.error)}` };
    }
    const ident = { userId: joinRes.data.userId, sessionId: joinRes.data.sessionId };

    const tag = ['#agent', '#pocketbase', '#lan', '#workshop', '#offline'][idx % 5];
    const subRes = await rpc(baseUrl, 'work:submit', cli1, ident, {
      pageId: 'showcase-50',
      url: `https://example.com/client-${num}`,
      description: `虚拟客户端 ${num} 共创作品 ${tag}`,
    });
    if (!subRes.success) {
      return { ok: false, error: `${userName} submit: ${JSON.stringify(subRes.error)}` };
    }

    // Disconnect and reconnect
    sse1.close();
    sse1 = null;

    sse2 = await connectSSE(baseUrl, cli2, abortSet);
    const recRes = await rpc(baseUrl, 'room:reconnect', cli2, null, ident);
    if (!recRes.success) {
      return { ok: false, error: `${userName} reconnect: ${JSON.stringify(recRes.error)}` };
    }

    sse2.close();
    sse2 = null;
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `${userName}: ${err.message}` };
  } finally {
    if (sse1) sse1.close();
    if (sse2) sse2.close();
  }
}

async function rpc(baseUrl, action, clientId, ident, payload) {
  const headers = {
    'Content-Type': 'application/json',
    'X-Open-Meetup-Client-Id': clientId,
  };
  if (ident) {
    headers['X-Open-Meetup-User-Id'] = ident.userId;
    headers['X-Open-Meetup-Session-Id'] = ident.sessionId;
  }
  const resp = await fetch(`${baseUrl}/api/rpc/${encodeURIComponent(action)}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload ?? {}),
  });
  if (!resp.ok) {
    throw new Error(`RPC ${action} HTTP ${resp.status}`);
  }
  return resp.json();
}

function connectSSE(baseUrl, clientId, abortSet) {
  const controller = new AbortController();
  abortSet.add(controller);

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      controller.abort();
      abortSet.delete(controller);
      reject(new Error(`SSE connect timeout for ${clientId}`));
    }, 8000);

    const url = new URL(`${baseUrl}/api/realtime/events?clientId=${encodeURIComponent(clientId)}`);
    const req = http.get(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        signal: controller.signal,
      },
      (res) => {
        if (res.statusCode !== 200) {
          clearTimeout(timer);
          res.resume();
          abortSet.delete(controller);
          reject(new Error(`SSE HTTP ${res.statusCode}`));
          return;
        }
        let buf = '';
        let resolved = false;
        const close = () => {
          abortSet.delete(controller);
          try {
            req.destroy();
          } catch {}
          try {
            res.destroy();
          } catch {}
        };
        res.on('data', (chunk) => {
          if (resolved) return;
          buf += chunk.toString('utf8');
          if (buf.includes('event: connected')) {
            resolved = true;
            clearTimeout(timer);
            resolve({ close });
          }
        });
        res.on('error', () => {});
      },
    );
    req.on('error', (err) => {
      clearTimeout(timer);
      abortSet.delete(controller);
      if (err.name !== 'AbortError') {
        reject(err);
      }
    });
  });
}

async function waitForHealth(baseUrl, timeoutMs, isExited) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isExited()) {
      throw new Error('Server process exited prematurely before /health became ready');
    }
    try {
      const resp = await fetch(`${baseUrl}/health`);
      if (resp.ok) {
        return;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Timed out waiting for /health');
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
    srv.on('error', reject);
  });
}

function isPortOpen(port) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host: '127.0.0.1', port });
    sock.once('connect', () => {
      sock.destroy();
      resolve(true);
    });
    sock.once('error', () => {
      sock.destroy();
      resolve(false);
    });
  });
}

function readProcessRssKb(pid) {
  try {
    const out = execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim();
    return Number(out) || 0;
  } catch {
    return 0;
  }
}

function stopChild(child, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (child.exitCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {}
      reject(new Error('Server did not exit cleanly within timeout'));
    }, timeoutMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

function parseArgs(argv) {
  const opts = {
    binary: path.resolve(process.cwd(), 'open-meetup'),
    count: 50,
    port: 0,
    hostPassword: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--binary') opts.binary = argv[++i];
    else if (arg === '--count') opts.count = Number(argv[++i]);
    else if (arg === '--port') opts.port = Number(argv[++i]);
    else if (arg === '--host-password') opts.hostPassword = argv[++i];
  }
  return opts;
}

main().catch((err) => {
  console.error('[smoke-50-clients] FAIL:', err.message);
  process.exit(1);
});
