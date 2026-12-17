'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { LocalRoomRecovery } = require('../dist/roomRecovery.js');
const { RoomManager } = require('../dist/roomManager.js');
const { HOST_PASSWORD } = require('../dist/config.js');
const { openLab, participantAction } = require('../dist/lab.js');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meetup-recovery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new LocalRoomRecovery(dir);
  const manager = new RoomManager(store);
  const created = manager.createRoom('host-name', 'private-title', HOST_PASSWORD, 'old-host');
  const joined = manager.joinRoom('participant-name', 'old-participant');
  assert.equal(created.success, true);
  assert.equal(joined.success, true);
  const room = manager.getActiveRoom();
  room.lab = openLab(undefined, { brief: 'private-topic', round: 1, target: 1 });
  participantAction(room.lab, joined.data.userId, 'enroll', {
    station: 'private-station',
    goal: 'review-task',
    expected: 'review-outcome',
  });
  store.saveRoom(room);
  return { dir, room, created, joined, snapshot: path.join(dir, 'room.enc') };
}

test('encrypted restart preserves snapshots without granting host controls to a participant', async (t) => {
  const { dir, created, joined, snapshot } = fixture(t);
  assert.doesNotMatch(fs.readFileSync(snapshot).toString(), /private-title|private-topic|participant-name/);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(snapshot).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.join(dir, 'room.key')).mode & 0o777, 0o600);
  }
  const restored = new RoomManager(new LocalRoomRecovery(dir));
  const room = restored.getActiveRoom();
  assert.ok(room.lab.missions.has(joined.data.userId));
  assert.ok([...room.participants.values()].every((p) => !p.online && p.socketId === null));
  assert.equal(
    restored.reconnect({ userId: created.data.userId, sessionId: 'incorrect' }, 'intruder').success,
    false,
  );
  assert.equal(restored.reconnect(joined.data, 'new-participant').success, true);
  assert.equal((await restored.forceEndRoom(joined.data)).success, false);
  assert.equal(restored.reconnect(created.data, 'new-host').success, true);
  assert.equal((await restored.forceEndRoom(created.data)).success, true);
  assert.equal(fs.existsSync(snapshot), false);
  assert.equal(new LocalRoomRecovery(dir).loadRoom(), null);
});

test('stale snapshots expire; tampered snapshots are never restored or silently erased', (t) => {
  const expired = fixture(t);
  const obsolete = new LocalRoomRecovery(expired.dir, Date.now() + 8 * 60 * 60 * 1000 + 1000);
  assert.equal(obsolete.loadRoom(), null);
  assert.equal(obsolete.discardedRoomId, expired.room.id);
  assert.equal(fs.existsSync(expired.snapshot), false);

  const tampered = fixture(t);
  const bytes = fs.readFileSync(tampered.snapshot);
  bytes[bytes.length - 1] ^= 1;
  fs.writeFileSync(tampered.snapshot, bytes);
  assert.throws(() => new LocalRoomRecovery(tampered.dir));
  assert.deepEqual(fs.readFileSync(tampered.snapshot), bytes);
});
