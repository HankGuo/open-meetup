const test = require('node:test');
const assert = require('node:assert/strict');
const { MemoryStore } = require('../dist/store.js');

function buildRoom() {
  const now = Date.now();
  return {
    id: 'room-1',
    title: 'Demo Room',
    participantLimit: 50,
    hostId: 'host-1',
    participants: new Map([
      [
        'host-1',
        {
          userId: 'host-1',
          userName: 'Host',
          role: 'host',
          joinedAt: now,
          sessionId: 'session-host',
          socketId: 'socket-host',
          online: true,
          lastSeenAt: now,
          ticket: 'HOST-AAAA1111',
        },
      ],
    ]),
    status: 'active',
    phase: 'setup',
    currentStep: 0,
    createdAt: now,
    updatedAt: now,
    pages: [
      {
        id: 'page-1',
        theme: 1,
        kind: 'canvas',
        title: '自由画布 A',
      },
    ],
    pageContents: new Map(),
    outcomes: { joinedSessions: 0, submittingSessions: 0, urlSubmissions: 0, imageSubmissions: 0 },
  };
}

test('MemoryStore save/load/clear lifecycle', () => {
  const store = new MemoryStore();
  const room = buildRoom();

  assert.equal(store.loadRoom(), null);
  store.saveRoom(room);
  assert.equal(store.loadRoom(), room);
  store.clearAll();
  assert.equal(store.loadRoom(), null);
});

test('discarding a room also discards cumulative outcome counters', () => {
  const store = new MemoryStore();
  const room = buildRoom();
  room.outcomes.joinedSessions = 3;
  store.saveRoom(room);
  assert.equal(store.loadRoom().outcomes.joinedSessions, 3);
  store.clearAll();
  store.saveRoom(buildRoom());
  assert.equal(store.loadRoom().outcomes.joinedSessions, 0);
});
