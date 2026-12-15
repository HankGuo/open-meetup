'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  openLab,
  project,
  coverage,
  hostAction,
  participantAction,
  forgetLabMember,
} = require('../dist/lab.js');
function roster(n, k) {
  const online = new Set(),
    lab = openLab(undefined, { brief: 'demo', round: 1, target: k });
  for (let i = 0; i < n; i++) {
    const id = 'p' + i;
    online.add(id);
    assert.equal(participantAction(lab, id, 'enroll', { station: id, goal: 'test', expected: 'see' }), null);
  }
  return { lab, online };
}
test('one balanced circle: every station gets k distinct other testers, 500 × 3 included', () => {
  for (const [n, k] of [
    [2, 1],
    [7, 2],
    [4, 3],
    [500, 3],
  ]) {
    const { lab, online } = roster(n, k);
    assert.equal(hostAction(lab, 'dispatch', online), null);
    assert.equal(lab.jobs.length, n * k);
    const outgoing = new Map();
    for (const j of lab.jobs) {
      assert.notEqual(j.owner, j.tester);
      const seen = outgoing.get(j.tester) ?? new Set();
      seen.add(j.owner);
      outgoing.set(j.tester, seen);
    }
    for (const id of online) assert.equal(outgoing.get(id).size, k);
    assert.ok(coverage(lab, online).every((r) => r.assigned === k));
    assert.ok(hostAction(lab, 'dispatch', online));
  }
});
test('bounded challenge and no silent shortage at dispatch', () => {
  for (const target of [null, 0, '1', 2.5, 4])
    assert.equal(openLab(undefined, { target, round: 1, brief: 'a' }), null);
  const { lab, online } = roster(2, 2);
  assert.ok(hostAction(lab, 'dispatch', online));
  assert.ok(participantAction(lab, 'q', 'enroll', { station: ' P1 ', goal: 'g', expected: 'e' }));
  assert.ok(participantAction(lab, 'q', 'enroll', { station: 'q', goal: 'g', expected: 'a'.repeat(141) }));
  participantAction(lab, 'q', 'enroll', { station: 'q', goal: 'g', expected: 'e' });
  assert.ok(hostAction(lab, 'dispatch', online));
  assert.equal(lab.jobs.length, 0);
  assert.equal(openLab(lab, { target: 1, round: 2, brief: 'a', replace: true }), null);
});
test('rescue never reallocates completed work or self-assigns; extra work is bounded', () => {
  const { lab, online } = roster(9, 2);
  hostAction(lab, 'dispatch', online);
  const task = lab.jobs.find((j) => j.tester === 'p0');
  participantAction(lab, 'p0', 'record', { job: task.id, verdict: 'done', observation: 'A' });
  for (let i = 0; i < 5; i++) online.delete('p' + i);
  assert.equal(hostAction(lab, 'rescue', online), null);
  assert.equal(task.tester, 'p0');
  assert.equal(task.trial.observation, 'A');
  assert.equal(lab.replacements, 4);
  assert.ok(hostAction(lab, 'rescue', online));
  for (const id of online) assert.equal(lab.jobs.filter((j) => j.tester === id).length, 3);
  for (const id of lab.missions.keys()) {
    const tested = lab.jobs.filter((j) => j.owner === id).map((j) => j.tester);
    assert.equal(new Set(tested).size, 2);
    assert.ok(!tested.includes(id));
  }
});
test('withdrawal redacts private notes and preserves assignment denominator and final counts', () => {
  const { lab, online } = roster(4, 1);
  hostAction(lab, 'dispatch', online);
  const task = lab.jobs[0];
  participantAction(lab, task.tester, 'record', { job: task.id, verdict: 'stuck', observation: 'private' });
  forgetLabMember(lab, task.tester);
  hostAction(lab, 'reveal', online);
  const inbox = project(lab, task.owner, false, online).inbox;
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].testerLeft, true);
  assert.doesNotMatch(JSON.stringify(inbox), /private/);
  assert.ok(participantAction(lab, task.owner, 'change', { job: task.id, change: 'fixed' }));
  const rows = coverage(lab, online);
  assert.equal(rows.length, 4);
  assert.equal(rows.filter((r) => r.withdrawn).length, 1);
  assert.equal(rows.filter((r) => r.blocked === 1).length, 1);
  hostAction(lab, 'close', online);
  forgetLabMember(lab, task.owner);
  assert.deepEqual(coverage(lab, online), rows);
  assert.equal(openLab(lab, { brief: 'b', round: 2, target: 1 }), null);
  assert.ok(openLab(lab, { brief: 'b', round: 2, target: 1, replace: true }));
});
