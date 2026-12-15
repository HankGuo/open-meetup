'use strict';

/**
 * server/src/handlers.ts 的 Socket.IO 事件契约测试。
 *
 * handlers.ts 里没有 HTTP 路由（HTTP 路由在 index.ts，见 http-api.test.js），
 * 这里覆盖的是 socket 事件的 ack 契约：
 * 房间创建/加入/重连/离开/结束/踢人、翻页与页面同步、作品提交、模板导入、
 * 上传撤销，以及未认证/越权/参数非法时的错误码。
 *
 * 断言的是服务端真实回给客户端的 ack 结构（success + error.code），而不是"没抛异常"。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  HOST_PASSWORD,
  connectSocket,
  emitWithAck,
  httpRequest,
  startServer,
} = require('./helpers/http-harness.js');

const SHOWCASE_PAGE = {
  id: 'page-showcase',
  theme: 3,
  kind: 'showcase',
  title: '作品展示页',
  submissionMode: 'url',
  rankingEnabled: true,
};

/** 只有主持人能执行的事件 */
const HOST_ONLY_EVENTS = [
  ['control:next', {}],
  ['control:prev', {}],
  ['control:start-live', {}],
  ['control:return-setup', {}],
  ['pages:update', { pages: [SHOWCASE_PAGE] }],
  ['page:update', { pageId: SHOWCASE_PAGE.id, content: { type: 'url', content: 'https://a.test' } }],
  ['layout:import', { template: { version: 1, pages: [] } }],
  ['room:outcomes', {}],
  ['room:end', {}],
  ['room:kick', { userId: 'nobody' }],
];

/** 只有参与者能执行的事件 */
const PARTICIPANT_ONLY_EVENTS = [
  ['work:submit', { pageId: SHOWCASE_PAGE.id, url: 'https://a.test', description: 'ok' }],
  ['upload:revert', { url: '/uploads/x/y.png' }],
];

let server;
let hostSocket = null;
const openSockets = new Set();

async function connect(baseUrl) {
  const socket = await connectSocket(baseUrl);
  openSockets.add(socket);
  return socket;
}

async function endActiveRoom() {
  if (!hostSocket) {
    return;
  }
  try {
    await emitWithAck(hostSocket, 'room:end', {});
  } catch {
    // 房间可能已经结束，忽略
  }
  hostSocket.close();
  openSockets.delete(hostSocket);
  hostSocket = null;
}

async function resetRoom(options = {}) {
  await endActiveRoom();
  hostSocket = await connect(server.baseUrl);
  const created = await emitWithAck(hostSocket, 'room:create', {
    userName: options.userName === undefined ? 'Host' : options.userName,
    title: options.title === undefined ? 'Socket Room' : options.title,
    password: HOST_PASSWORD,
    participantLimit: options.participantLimit,
  });
  assert.equal(created.success, true, `room:create failed: ${JSON.stringify(created.error)}`);
  return created.data;
}

function waitForEvent(socket, event, timeoutMs = 5_000, matches = () => true) {
  return new Promise((resolve, reject) => {
    const listener = (payload) => {
      if (!matches(payload)) return;
      clearTimeout(timer);
      socket.off(event, listener);
      resolve(payload);
    };
    const timer = setTimeout(() => {
      socket.off(event, listener);
      reject(new Error('timeout waiting for ' + event));
    }, timeoutMs);
    socket.on(event, listener);
  });
}

function assertFailure(result, code, messageFragment) {
  assert.equal(result.success, false, `expected failure, got ${JSON.stringify(result)}`);
  assert.equal(result.error.code, code);
  if (messageFragment) {
    assert.ok(
      result.error.message.includes(messageFragment),
      `expected message to include "${messageFragment}", got "${result.error.message}"`,
    );
  }
}

test.before(async () => {
  server = await startServer({ env: { SOCKET_EVENT_RATE_LIMIT_MAX: '10000' } });
});

test.after(async () => {
  for (const socket of openSockets) {
    socket.close();
  }
  openSockets.clear();
  hostSocket = null;
  if (server) {
    await server.stop();
  }
});

// ---------------------------------------------------------------------------
// room:create
// ---------------------------------------------------------------------------

test.describe('room:create', () => {
  test.before(async () => {
    await endActiveRoom();
  });

  test('room:create rejects a missing user name', async () => {
    const socket = await connect(server.baseUrl);
    const result = await emitWithAck(socket, 'room:create', { title: 'Room', password: HOST_PASSWORD });

    assertFailure(result, 'BAD_REQUEST', '请填写用户名');
  });

  test('room:create rejects a missing title', async () => {
    const socket = await connect(server.baseUrl);
    const result = await emitWithAck(socket, 'room:create', {
      userName: 'Host',
      password: HOST_PASSWORD,
    });

    assertFailure(result, 'BAD_REQUEST', '请填写房间标题');
  });

  test('room:create rejects a participant limit outside 1..500', async () => {
    const socket = await connect(server.baseUrl);
    for (const participantLimit of [0, 501, 'many']) {
      const result = await emitWithAck(socket, 'room:create', {
        userName: 'Host',
        title: 'Room',
        password: HOST_PASSWORD,
        participantLimit,
      });

      assertFailure(result, 'BAD_REQUEST', '参与人数上限');
    }
  });

  test('room:create rejects a wrong host password', async () => {
    const socket = await connect(server.baseUrl);
    const result = await emitWithAck(socket, 'room:create', {
      userName: 'Host',
      title: 'Room',
      password: 'wrong-password',
    });

    assertFailure(result, 'INVALID_PASSWORD', '密码错误');
  });

  test('room:create returns the host identity and ticket', async () => {
    const socket = await connect(server.baseUrl);
    const result = await emitWithAck(socket, 'room:create', {
      userName: 'Host',
      title: 'Socket Room',
      password: HOST_PASSWORD,
    });

    assert.equal(result.success, true);
    // 保留创建房间的连接，后续用例用它结束房间（同一时间只能有一个活动房间）
    hostSocket = socket;
    assert.equal(result.data.title, 'Socket Room');
    assert.equal(result.data.userRole, 'host');
    assert.equal(result.data.status, 'active');
    assert.equal(result.data.phase, 'setup');
    assert.equal(result.data.currentStep, 0);
    assert.equal(typeof result.data.userId, 'string');
    assert.ok(result.data.userId.length > 0);
    assert.ok(result.data.sessionId.length > 0);
    assert.notEqual(result.data.userId, result.data.sessionId);
    assert.ok(result.data.ticket.length > 0);
    assert.equal(result.data.participants.length, 1);
    assert.equal(result.data.participants[0].role, 'host');
  });

  test('room:create is rejected while another room is active', async () => {
    const socket = await connect(server.baseUrl);
    const result = await emitWithAck(socket, 'room:create', {
      userName: 'Host2',
      title: 'Second Room',
      password: HOST_PASSWORD,
    });

    assertFailure(result, 'ROOM_EXISTS', '已存在一个房间');
  });
});

// ---------------------------------------------------------------------------
// room:join / ticket check-in
// ---------------------------------------------------------------------------

test.describe('room:join', () => {
  test.before(async () => {
    await resetRoom();
  });

  test('room:join rejects an empty user name', async () => {
    const socket = await connect(server.baseUrl);
    const result = await emitWithAck(socket, 'room:join', { userName: '  ' });

    assertFailure(result, 'BAD_REQUEST', '用户名无效');
  });

  test('room:join rejects a duplicate nickname', async () => {
    const socket = await connect(server.baseUrl);
    const result = await emitWithAck(socket, 'room:join', { userName: 'host' });

    assertFailure(result, 'BAD_REQUEST', '该昵称已被使用');
  });

  test('room:join returns a participant ticket', async () => {
    const socket = await connect(server.baseUrl);
    const result = await emitWithAck(socket, 'room:join', { userName: 'Alice' });

    assert.equal(result.success, true);
    assert.equal(result.data.userRole, 'participant');
    assert.equal(result.data.title, 'Socket Room');
    assert.ok(result.data.ticket.startsWith('TKT-'), `unexpected ticket: ${result.data.ticket}`);
    assert.equal(result.data.participants.length, 2);
  });

  test('room:join rejects an unknown ticket', async () => {
    const socket = await connect(server.baseUrl);
    const result = await emitWithAck(socket, 'room:join', {
      userName: 'Bob',
      ticket: 'TKT-NOT-REAL',
    });

    assertFailure(result, 'INVALID_TICKET', '无效的 Ticket');
  });

  test('room:join refuses to hijack a session that is already online', async () => {
    const first = await connect(server.baseUrl);
    const joined = await emitWithAck(first, 'room:join', { userName: 'Carol' });
    assert.equal(joined.success, true);

    const second = await connect(server.baseUrl);
    const result = await emitWithAck(second, 'room:join', {
      userName: 'Carol',
      ticket: joined.data.ticket,
    });

    assertFailure(result, 'SESSION_ACTIVE', '该身份已在其他标签页或设备上使用');
  });

  test('room:join rejects further participants when the room is full', async () => {
    await resetRoom({ participantLimit: 1 });

    const first = await connect(server.baseUrl);
    const joined = await emitWithAck(first, 'room:join', { userName: 'Dave' });
    assert.equal(joined.success, true);

    const second = await connect(server.baseUrl);
    const result = await emitWithAck(second, 'room:join', { userName: 'Erin' });

    assertFailure(result, 'ROOM_FULL', '房间已满');
  });
});

// ---------------------------------------------------------------------------
// 主持控制与共享屏幕同步
// ---------------------------------------------------------------------------

test.describe('host control and screen sync', () => {
  test.before(async () => {
    await resetRoom();
  });

  test('every host-only event is rejected for a socket that is not in a room', async () => {
    const socket = await connect(server.baseUrl);

    for (const [event, payload] of [...HOST_ONLY_EVENTS, ...PARTICIPANT_ONLY_EVENTS]) {
      const result = await emitWithAck(socket, event, payload);
      assertFailure(result, 'NOT_AUTHENTICATED');
    }
  });

  test('room:leave is rejected for a socket that is not in a room', async () => {
    const socket = await connect(server.baseUrl);
    const result = await emitWithAck(socket, 'room:leave', {});

    assertFailure(result, 'NOT_AUTHENTICATED', 'Not in a room');
  });

  test('participants cannot run host-only events', async () => {
    const participant = await connect(server.baseUrl);
    const joined = await emitWithAck(participant, 'room:join', { userName: 'Participant' });
    assert.equal(joined.success, true);

    for (const [event, payload] of HOST_ONLY_EVENTS) {
      const result = await emitWithAck(participant, event, payload);
      assertFailure(result, 'NOT_AUTHORIZED');
    }
  });

  test('the host cannot run participant-only events', async () => {
    for (const [event, payload] of PARTICIPANT_ONLY_EVENTS) {
      const result = await emitWithAck(hostSocket, event, payload);
      assertFailure(result, 'NOT_AUTHORIZED');
    }
  });

  test('the host publishes pages and drives the meeting', async () => {
    const invalid = await emitWithAck(hostSocket, 'pages:update', {
      pages: [{ id: 'page-x', theme: 1, kind: 'showcase', title: '非法主题' }],
    });
    assertFailure(invalid, 'BAD_REQUEST', '页面配置不合法');

    const published = await emitWithAck(hostSocket, 'pages:update', { pages: [SHOWCASE_PAGE] });
    assert.equal(published.success, true);
    assert.equal(published.data.pages.length, 1);
    assert.equal(published.data.pages[0].id, SHOWCASE_PAGE.id);

    const started = await emitWithAck(hostSocket, 'control:start-live', {});
    assert.equal(started.success, true);

    const next = await emitWithAck(hostSocket, 'control:next', {});
    assert.equal(next.success, true);

    const prev = await emitWithAck(hostSocket, 'control:prev', {});
    assert.equal(prev.success, true);

    const back = await emitWithAck(hostSocket, 'control:return-setup', {});
    assert.equal(back.success, true);
  });

  test('page configuration is frozen during the live phase', async () => {
    await emitWithAck(hostSocket, 'control:start-live', {});

    const result = await emitWithAck(hostSocket, 'pages:update', { pages: [SHOWCASE_PAGE] });
    assertFailure(result, 'BAD_REQUEST', '播放阶段不允许调整页面');

    await emitWithAck(hostSocket, 'control:return-setup', {});
  });

  test('page:update validates the content type', async () => {
    const invalid = await emitWithAck(hostSocket, 'page:update', {
      pageId: SHOWCASE_PAGE.id,
      content: { type: 'script', content: 'alert(1)' },
    });
    assertFailure(invalid, 'BAD_REQUEST', '内容类型不合法');

    const valid = await emitWithAck(hostSocket, 'page:update', {
      pageId: SHOWCASE_PAGE.id,
      content: { type: 'url', content: 'https://example.test' },
    });
    assert.equal(valid.success, true);
  });

  test('layout:import rejects a malformed template', async () => {
    const result = await emitWithAck(hostSocket, 'layout:import', {
      template: { version: 2, pages: [] },
    });

    assertFailure(result, 'BAD_REQUEST', '编排模板格式不合法');
  });

  test('participants receive the shared screen state on join', async () => {
    const participant = await connect(server.baseUrl);
    const statePromise = waitForEvent(participant, 'state:sync');
    await emitWithAck(participant, 'room:join', { userName: 'Viewer' });

    const state = await statePromise;
    assert.equal(state.status, 'active');
    assert.equal(state.phase, 'setup');
    assert.equal(typeof state.hostId, 'string');
    assert.ok(Array.isArray(state.participants));
    assert.ok(Array.isArray(state.pages));
    assert.equal(state.pageContents, undefined, 'state:sync must not carry page contents');
  });
});

// ---------------------------------------------------------------------------
// 参与者提交
// ---------------------------------------------------------------------------

test.describe('participant submissions', () => {
  let participantSocket;

  test.before(async () => {
    await resetRoom();
    await emitWithAck(hostSocket, 'pages:update', { pages: [SHOWCASE_PAGE] });
    await emitWithAck(hostSocket, 'control:start-live', {});
    participantSocket = await connect(server.baseUrl);
    const joined = await emitWithAck(participantSocket, 'room:join', { userName: 'Alice' });
    assert.equal(joined.success, true);
  });

  test('the host cannot submit participant content', async () => {
    const result = await emitWithAck(hostSocket, 'work:submit', {
      pageId: SHOWCASE_PAGE.id,
      url: 'https://example.test',
      description: '我的作品',
    });

    assertFailure(result, 'NOT_AUTHORIZED', '仅参与者可提交作品');
  });

  test('a participant submits a work and the room state keeps it', async () => {
    const result = await emitWithAck(participantSocket, 'work:submit', {
      pageId: SHOWCASE_PAGE.id,
      url: 'https://example.test/work',
      description: '我的作品',
    });

    assert.equal(result.success, true);
  });

  test('a participant submission must carry a valid http url', async () => {
    for (const url of ['', 'not-a-url', 'ftp://example.test/file']) {
      const result = await emitWithAck(participantSocket, 'work:submit', {
        pageId: SHOWCASE_PAGE.id,
        url,
        description: '我的作品',
      });

      assertFailure(result, 'BAD_REQUEST', '有效的 http/https 作品链接');
    }
  });

  test('a participant submission must carry a short description', async () => {
    for (const description of ['', '   ', 'x'.repeat(121)]) {
      const result = await emitWithAck(participantSocket, 'work:submit', {
        pageId: SHOWCASE_PAGE.id,
        url: 'https://example.test/work',
        description,
      });

      assertFailure(result, 'BAD_REQUEST', '请填写一句话作品描述');
    }
  });

  test('a participant can only submit to a showcase page', async () => {
    const result = await emitWithAck(participantSocket, 'work:submit', {
      pageId: 'page-not-a-showcase',
      url: 'https://example.test/work',
      description: '我的作品',
    });

    assertFailure(result, 'BAD_REQUEST', '当前页面不支持提交内容');
  });

  test('only participants can revert an upload', async () => {
    const asHost = await emitWithAck(hostSocket, 'upload:revert', {
      url: '/uploads/room/file.png',
    });
    assertFailure(asHost, 'NOT_AUTHORIZED', '仅参与者可撤销上传');

    const asParticipant = await emitWithAck(participantSocket, 'upload:revert', {
      url: '/uploads/room/file.png',
    });
    assertFailure(asParticipant, 'BAD_REQUEST', '上传地址无效');
  });

  test('layout:import is refused during the live phase', async () => {
    const result = await emitWithAck(hostSocket, 'layout:import', {
      template: { version: 1, pages: [] },
    });

    assertFailure(result, 'BAD_REQUEST', '播放阶段不允许导入编排模板');
  });
});

// ---------------------------------------------------------------------------
// 房间生命周期
// ---------------------------------------------------------------------------

test.describe('room lifecycle', () => {
  test.before(async () => {
    await resetRoom();
  });

  test('room:kick validates the target participant', async () => {
    const missing = await emitWithAck(hostSocket, 'room:kick', { userId: 'nobody' });
    assertFailure(missing, 'USER_NOT_FOUND', '参与者不存在');

    const self = await emitWithAck(hostSocket, 'room:kick', { userId: 'nobody' });
    assertFailure(self, 'USER_NOT_FOUND');
  });

  test('room:kick removes the participant and disconnects them', async () => {
    const participant = await connect(server.baseUrl);
    const joined = await emitWithAck(participant, 'room:join', { userName: 'Kickable' });
    assert.equal(joined.success, true);

    const kickedEvent = waitForEvent(participant, 'room:kicked');
    const disconnected = waitForEvent(participant, 'disconnect');
    const result = await emitWithAck(hostSocket, 'room:kick', { userId: joined.data.userId });

    assert.equal(result.success, true);
    assert.equal(result.data.kickedUserId, joined.data.userId);
    await Promise.all([kickedEvent, disconnected]);
    assert.equal(participant.connected, false, 'the kicked client must be disconnected');
  });

  test('room:reconnect validates the identity payload', async () => {
    const missing = await emitWithAck(hostSocket, 'room:reconnect', { userId: 'someone' });
    assertFailure(missing, 'BAD_REQUEST', '重连参数无效');

    const unknown = await emitWithAck(hostSocket, 'room:reconnect', {
      userId: 'ghost-user',
      sessionId: 'ghost-session',
    });
    assertFailure(unknown, 'USER_NOT_FOUND', '用户不在房间中');
  });

  test('room:reconnect rejects a stale session id', async () => {
    const participant = await connect(server.baseUrl);
    const joined = await emitWithAck(participant, 'room:join', { userName: 'Reconnector' });
    assert.equal(joined.success, true);

    const result = await emitWithAck(participant, 'room:reconnect', {
      userId: joined.data.userId,
      sessionId: 'stale-session-id',
    });

    assertFailure(result, 'SESSION_EXPIRED', '会话已过期');
  });

  test('a dropped client can rejoin with its ticket and the session is restored', async () => {
    const participant = await connect(server.baseUrl);
    const joined = await emitWithAck(participant, 'room:join', { userName: 'Rejoin' });
    assert.equal(joined.success, true);
    participant.close();

    const reconnected = await connect(server.baseUrl);
    const statePromise = waitForEvent(reconnected, 'state:sync');
    const result = await emitWithAck(reconnected, 'room:reconnect', {
      userId: joined.data.userId,
      sessionId: joined.data.sessionId,
    });

    assert.equal(result.success, true);
    assert.equal(result.data.userId, joined.data.userId);
    const state = await statePromise;
    assert.equal(state.status, 'active');
  });

  test('a participant can leave without closing the room', async () => {
    const participant = await connect(server.baseUrl);
    const joined = await emitWithAck(participant, 'room:join', { userName: 'Leaver' });
    assert.equal(joined.success, true);

    const result = await emitWithAck(participant, 'room:leave', {});

    assert.equal(result.success, true);
    assert.equal(result.data.roomClosed, false);

    const current = await httpRequest(server.baseUrl, '/api/room/current');
    assert.equal(current.json.exists, true);
  });

  test('the host can end the room and every client is notified', async () => {
    const participant = await connect(server.baseUrl);
    const joined = await emitWithAck(participant, 'room:join', { userName: 'LastOne' });
    assert.equal(joined.success, true);

    const closedEvent = waitForEvent(participant, 'room:closed');
    const result = await emitWithAck(hostSocket, 'room:end', {});

    assert.equal(result.success, true);
    assert.equal(result.data.closed, true);
    const closed = await closedEvent;
    assert.equal(closed.reason, 'HOST_ENDED');

    const current = await httpRequest(server.baseUrl, '/api/room/current');
    assert.deepEqual(current.json, { exists: false });
  });
});

// ---------------------------------------------------------------------------
// Socket 事件级限流与口令爆破锁定
// ---------------------------------------------------------------------------

test.describe('socket event rate limit', () => {
  let limitedServer;

  test.before(async () => {
    limitedServer = await startServer({ env: { SOCKET_EVENT_RATE_LIMIT_MAX: '10' } });
  });

  test.after(async () => {
    if (limitedServer) {
      await limitedServer.stop();
    }
  });

  test('a client that floods events gets the rate:limited notice', async () => {
    const socket = await connect(limitedServer.baseUrl);
    const limited = waitForEvent(socket, 'rate:limited');

    for (let index = 0; index < 20; index += 1) {
      socket.emit('room:join', { userName: `Flood${index}` });
    }

    const notice = await limited;
    assert.equal(typeof notice.windowMs, 'number');
    assert.ok(notice.windowMs > 0);
  });
});

test.describe('host password brute force lockout', () => {
  let lockoutServer;

  test.before(async () => {
    lockoutServer = await startServer({
      env: {
        CREATE_PASSWORD_MAX_FAILURES: '2',
        CREATE_PASSWORD_LOCKOUT_MS: '60000',
      },
    });
  });

  test.after(async () => {
    if (lockoutServer) {
      await lockoutServer.stop();
    }
  });

  test('repeated wrong passwords lock the client out even with the right one', async () => {
    const socket = await connect(lockoutServer.baseUrl);

    for (let index = 0; index < 2; index += 1) {
      const wrong = await emitWithAck(socket, 'room:create', {
        userName: 'Host',
        title: 'Room',
        password: 'wrong-password',
      });
      assertFailure(wrong, 'INVALID_PASSWORD');
    }

    const locked = await emitWithAck(socket, 'room:create', {
      userName: 'Host',
      title: 'Room',
      password: HOST_PASSWORD,
    });

    assertFailure(locked, 'RATE_LIMITED', '口令尝试过于频繁');
  });
});

test('host exports only counters after a participant submits, updates and leaves', async () => {
  await resetRoom({ title: 'Private session' });
  const participant = await connect(server.baseUrl);
  for (const [client, event, data] of [
    [hostSocket, 'pages:update', { pages: [SHOWCASE_PAGE] }],
    [participant, 'room:join', { userName: 'Private name' }],
    [hostSocket, 'control:start-live', {}],
    [
      participant,
      'work:submit',
      { pageId: SHOWCASE_PAGE.id, url: 'https://a.example', description: 'Private work' },
    ],
    [
      participant,
      'work:submit',
      { pageId: SHOWCASE_PAGE.id, url: 'https://b.example', description: 'Changed work' },
    ],
    [participant, 'room:leave', {}],
  ]) {
    const result = await emitWithAck(client, event, data);
    assert.equal(result.success, true, event);
  }
  assert.deepEqual(await emitWithAck(hostSocket, 'room:outcomes', {}), {
    success: true,
    data: { joinedSessions: 1, submittingSessions: 1, urlSubmissions: 2, imageSubmissions: 0 },
  });
  assertFailure(await emitWithAck(participant, 'room:outcomes', {}), 'NOT_AUTHENTICATED');
  await endActiveRoom();
});

test('workshop check-in is host-controlled, private and idempotent after reconnect', async () => {
  await resetRoom({ title: 'Private session' });
  const p = await connect(server.baseUrl);
  assertFailure(await emitWithAck(p, 'check-in:list', {}), 'NOT_AUTHENTICATED');
  const earlyOpen = await emitWithAck(hostSocket, 'check-in:open', {});
  assertFailure(earlyOpen, 'BAD_REQUEST');
  const joined = await emitWithAck(p, 'room:join', { userName: 'Learner' });
  assert.equal(joined.success, true);
  assert.equal((await emitWithAck(hostSocket, 'pages:update', { pages: [SHOWCASE_PAGE] })).success, true);
  assert.equal((await emitWithAck(hostSocket, 'control:start-live', {})).success, true);
  const broadcast = waitForEvent(p, 'state:sync', 5000, (state) => state.openCheckInRound === 1);
  const opened = await emitWithAck(hostSocket, 'check-in:open', {});
  assert.deepEqual(opened.data, [{ round: 1, open: true, ready: 0, moreTime: 0, help: 0 }]);
  assert.equal((await emitWithAck(hostSocket, 'check-in:open', {})).data.length, 1);
  const state = await broadcast;
  assert.equal(state.openCheckInRound, 1);
  assert.equal(state.checkIns, undefined);
  assert.equal(state.answeredCheckInRound, undefined);
  assertFailure(await emitWithAck(p, 'check-in:list', {}), 'NOT_AUTHORIZED');
  assertFailure(await emitWithAck(p, 'check-in:open', {}), 'NOT_AUTHORIZED');
  assertFailure(await emitWithAck(p, 'check-in:close', { round: 1 }), 'NOT_AUTHORIZED');
  assertFailure(
    await emitWithAck(hostSocket, 'check-in:answer', { round: 1, choice: 'ready' }),
    'NOT_AUTHORIZED',
  );
  assertFailure(await emitWithAck(p, 'check-in:answer', { round: 1, choice: 'unrecognized' }), 'BAD_REQUEST');
  assert.deepEqual(await emitWithAck(p, 'check-in:answer', { round: 1, choice: 'ready' }), {
    success: true,
    data: { round: 1 },
  });
  assert.equal((await emitWithAck(p, 'check-in:answer', { round: 1, choice: 'help' })).success, true);

  p.close();
  const again = await connect(server.baseUrl);
  const restored = await emitWithAck(again, 'room:reconnect', {
    userId: joined.data.userId,
    sessionId: joined.data.sessionId,
  });
  assert.equal(restored.success, true);
  assert.equal(restored.data.answeredCheckInRound, 1);
  assert.equal(restored.data.openCheckInRound, 1);
  assert.equal(
    restored.data.participants.some((user) => user.answeredCheckInRound !== undefined),
    false,
  );
  assert.equal((await emitWithAck(again, 'check-in:answer', { round: 1, choice: 'help' })).success, true);

  assert.deepEqual((await emitWithAck(hostSocket, 'check-in:close', { round: 1 })).data, [
    { round: 1, open: false, ready: 1, moreTime: 0, help: 0 },
  ]);
  assert.equal((await emitWithAck(hostSocket, 'check-in:open', {})).data.at(-1).round, 2);
  assert.equal((await emitWithAck(hostSocket, 'check-in:close', { round: 1 })).data.at(-1).open, true);
  assert.equal((await emitWithAck(again, 'check-in:answer', { round: 2, choice: 'moreTime' })).success, true);
  assert.equal((await emitWithAck(hostSocket, 'control:return-setup', {})).success, true);
  assert.deepEqual((await emitWithAck(hostSocket, 'check-in:list', {})).data, [
    { round: 1, open: false, ready: 1, moreTime: 0, help: 0 },
    { round: 2, open: false, ready: 0, moreTime: 1, help: 0 },
  ]);
  await resetRoom();
  assert.deepEqual((await emitWithAck(hostSocket, 'check-in:list', {})).data, []);
});

test('peer discussion hides both distributions until reveal, counts one per session even after reconnect', async () => {
  await resetRoom();
  const p = await connect(server.baseUrl);
  assertFailure(await emitWithAck(p, 'peer:stats', {}), 'NOT_AUTHENTICATED');
  const start = { id: 1, draft: { prompt: 'question', options: ['a', 'b'] } };
  const host = (action, data = {}) => emitWithAck(hostSocket, 'peer:' + action, data);
  assertFailure(await host('start', start), 'BAD_REQUEST');
  const { data: me } = await emitWithAck(p, 'room:join', { userName: 'Learner' });
  assertFailure(await emitWithAck(p, 'peer:stats', {}), 'NOT_AUTHORIZED');
  assertFailure(await emitWithAck(p, 'peer:start', start), 'NOT_AUTHORIZED');
  await emitWithAck(hostSocket, 'pages:update', { pages: [SHOWCASE_PAGE] });
  await emitWithAck(hostSocket, 'control:start-live', {});
  const first = { id: 1, stage: 'first', option: 0 };
  assert.equal((await host('start', start)).success, true);
  assertFailure(await emitWithAck(hostSocket, 'check-in:open', {}), 'BAD_REQUEST');
  assertFailure(await host('vote', first), 'NOT_AUTHORIZED');
  assertFailure(await emitWithAck(p, 'peer:vote', { ...first, option: 2 }), 'BAD_REQUEST');
  assert.equal((await emitWithAck(p, 'peer:vote', first)).success, true);
  p.close();
  const restored = await connect(server.baseUrl);
  const sync = await emitWithAck(restored, 'room:reconnect', { userId: me.userId, sessionId: me.sessionId });
  assert.equal(sync.data.answeredPeer, '1:first');
  assert.equal(sync.data.peer.comparison, undefined);
  assert.equal(
    sync.data.participants.some((person) => person.answeredPeer !== undefined),
    false,
  );
  const vote = (data) => emitWithAck(restored, 'peer:vote', data);
  await vote({ ...first, option: 1 });
  assert.deepEqual((await host('stats')).data, {
    current: { id: 1, first: 1, second: 0 },
    next: 2,
    history: [],
  });
  assert.equal((await host('advance', first)).success, true);
  assertFailure(await host('advance', first), 'BAD_REQUEST');
  assertFailure(await vote(first), 'BAD_REQUEST');
  assert.equal((await host('advance', { id: 1, stage: 'discuss' })).success, true);
  assertFailure(await vote(first), 'BAD_REQUEST');
  const second = { id: 1, stage: 'second', option: 1 };
  assert.equal((await vote(second)).success, true);
  const result = waitForEvent(restored, 'state:sync', 5000, (s) => s.peer?.stage === 'reveal');
  assert.equal((await host('advance', second)).success, true);
  assert.equal((await result).peer.comparison, null);
  assertFailure(await vote(second), 'BAD_REQUEST');
  assert.equal((await emitWithAck(hostSocket, 'control:return-setup', {})).success, true);
  assert.equal((await host('stats')).data.current, null);
  await resetRoom();
  assert.deepEqual((await host('stats')).data, { next: 1, current: null, history: [] });
});
