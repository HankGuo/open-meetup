'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { HOST_PASSWORD, connectSocket, emitWithAck, startServer } = require('./helpers/http-harness.js');

test('a real room keeps work private, recovers a lost seat and requires the original tester for retest', async (t) => {
  const server = await startServer();
  const sockets = [];
  t.after(async () => {
    for (const s of sockets) s.close();
    await server.stop();
  });
  for (let i = 0; i < 5; i++) sockets.push(await connectSocket(server.baseUrl));
  const [host, a, b, c, guest] = sockets;
  const send = async (s, action, data = {}) => {
    const response = await emitWithAck(s, action, data);
    assert.equal(response.success, true, action + JSON.stringify(response.error));
    return response.data;
  };
  const deny = async (s, action, data, code = 'BAD_REQUEST') => {
    const response = await emitWithAck(s, action, data);
    assert.equal(response.success, false, action);
    assert.equal(response.error.code, code);
  };
  const sync = [];
  host.on('state:sync', (data) => sync.push(data));
  await send(host, 'room:create', { userName: 'moderator', title: 'demo', password: HOST_PASSWORD });
  await deny(a, 'lab:view', {}, 'NOT_AUTHENTICATED');
  const ids = [];
  for (const [i, s] of [a, b, c, guest].entries())
    ids.push(await send(s, 'room:join', { userName: 'person' + i }));
  const open = { round: 1, target: 1, brief: 'challenge' };
  const collect = { round: 1, stage: 'collect' },
    trial = { round: 1, stage: 'trial' },
    repair = { round: 1, stage: 'repair' };
  await deny(host, 'lab:open', open);
  await send(host, 'pages:update', {
    pages: [{ id: 'show', theme: 3, kind: 'showcase', title: 'show', submissionMode: 'url' }],
  });
  await send(host, 'control:start-live');
  await deny(a, 'lab:open', open, 'NOT_AUTHORIZED');
  await send(host, 'lab:open', open);
  await deny(host, 'control:return-setup', {});
  await deny(host, 'check-in:open', {});
  await deny(host, 'lab:enroll', collect, 'NOT_AUTHORIZED');
  for (const [i, s] of [a, b, c].entries())
    await send(s, 'lab:enroll', {
      ...collect,
      station: 'private-station' + i,
      goal: 'goal',
      expected: 'outcome',
    });
  await send(host, 'lab:dispatch', collect);
  await deny(host, 'lab:dispatch', collect);
  await deny(a, 'lab:withdraw', collect);
  assert.equal((await send(guest, 'lab:view')).work.length, 0);
  const old = (await send(a, 'lab:view')).work[0];
  a.close();
  await send(guest, 'lab:help', trial);
  const report = (await send(host, 'lab:rescue', trial)).report;
  assert.equal(report.replacements, 1);
  const task = (await send(guest, 'lab:view')).work[0];
  assert.notEqual(task.id, old.id);
  assert.equal(task.mission.number, old.mission.number);
  const owner = [a, b, c][task.mission.number - 1];
  const privateReview = { ...trial, job: task.id, verdict: 'stuck', observation: 'private-issue' };
  await deny(owner, 'lab:record', privateReview);
  await send(guest, 'lab:record', privateReview);
  await deny(guest, 'lab:record', { ...privateReview, verdict: 'done' });
  assert.equal((await send(owner, 'lab:view')).inbox.length, 0);
  const returned = await connectSocket(server.baseUrl);
  sockets.push(returned);
  await send(returned, 'room:join', { ticket: ids[0].ticket, userName: 'person0' });
  await deny(returned, 'lab:record', { ...privateReview, job: old.id });
  await send(host, 'lab:reveal', trial);
  assert.equal((await send(owner, 'lab:view')).inbox[0].trial.observation, 'private-issue');
  const change = { ...repair, job: task.id, change: 'private-change' };
  await deny(guest, 'lab:change', change);
  await send(owner, 'lab:change', change);
  await deny(owner, 'lab:change', change);
  const repeat = { ...repair, job: task.id, verdict: 'done', observation: 'private-retest' };
  await deny(owner, 'lab:repeat', repeat);
  await send(guest, 'lab:repeat', repeat);
  const closed = await send(host, 'lab:close', repair);
  assert.equal(closed.report.rows.filter((r) => r.resolved === 1).length, 1);
  assert.doesNotMatch(JSON.stringify([closed, sync]), /private-|testerLeft/);
  assert.doesNotMatch(
    JSON.stringify(await send(returned, 'lab:view')),
    /private-issue|private-change|private-retest/,
  );
  await deny(guest, 'lab:repeat', repeat);
  await send(host, 'lab:open', { ...open, round: 2, replace: true });
  await deny(owner, 'lab:change', change);
  await send(host, 'room:end');
});
