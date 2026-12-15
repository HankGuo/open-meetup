// In-memory secondary check. This is not a promise about Wi-Fi, sockets or phone latency.
'use strict';
const { RoomManager } = require('../server/dist/roomManager.js');
const { HOST_PASSWORD } = require('../server/dist/config.js');
const { performance } = require('node:perf_hooks');
const assert = require('node:assert/strict');
function ok(r) {
  assert.ok(r.success, r.error?.message);
  return r.data;
}
function identity({ userId, sessionId }) {
  return { userId, sessionId };
}
async function run() {
  const manager = new RoomManager();
  const host = identity(ok(manager.createRoom('Host', 'Demo', HOST_PASSWORD, 'h', 100)));
  ok(await manager.updatePages(host, [{ id: 'demo', kind: 'canvas', title: 'Intro', theme: 1 }]));
  ok(manager.startLive(host));
  const users = Array.from({ length: 100 }, (_, i) => identity(ok(manager.joinRoom('Name' + i, 's' + i))));
  const latencies = [];
  for (let id = 1; id <= 12; id++) {
    ok(manager.hostPeer(host, 'start', { id, draft: { prompt: 'Demo', options: ['A', 'B', 'C'] } }));
    for (const stage of ['first', 'second']) {
      for (const [i, user] of users.entries()) {
        const start = performance.now();
        ok(manager.answerPeer(user, { id, stage, option: i % 3 }));
        latencies.push(performance.now() - start);
      }
      assert.equal(ok(manager.peerStats(host)).current[stage], users.length);
      ok(manager.hostPeer(host, 'advance', { id, stage }));
      if (stage === 'first') ok(manager.hostPeer(host, 'advance', { id, stage: 'discuss' }));
    }
    ok(manager.hostPeer(host, 'stop', { id, stage: 'reveal' }));
  }
  latencies.sort((a, b) => a - b);
  console.log(
    JSON.stringify({
      syntheticSessions: users.length,
      rounds: 12,
      votes: latencies.length,
      p95Ms: latencies[Math.floor(0.95 * latencies.length)],
      scope: 'in-memory RoomManager only',
    }),
  );
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
