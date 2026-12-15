import { forgetLabMember, hostAction, labActive, openLab, participantAction, project } from './lab';
import type { LabBadge, LabView } from './labProtocol';
import { advancePeer, currentPeer, peerView, totals, PeerAction, PeerView } from './peer';
import { randomUUID } from 'crypto';
import { getOpenCheckIn, isCheckInChoice, MAX_CHECK_IN_ROUNDS } from './checkIn';
import {
  ErrorResponse,
  MeetingStatus,
  MeetingPageDefinition,
  MeetingPhase,
  PageContent,
  PublicParticipant,
  Room,
  RoomCloseReason,
  RoomParticipant,
  RoomStateSync,
  SocketIdentity,
  SocketResult,
  WorkshopOutcomes,
  CheckInRound,
} from './types';
import {
  DISCONNECT_GRACE_MS,
  verifyHostPassword,
  ROOM_PARTICIPANT_LIMIT_MAX,
  ROOM_PARTICIPANT_LIMIT_MIN,
} from './config';
import { MemoryStore, RoomStore } from './store';
import { createDefaultMeetingPages, MAX_MEETING_PAGES } from './meetingConfig';
import { AssetStorage, createAssetStorage } from './assetStorage';
import {
  getParticipantAudienceCount,
  isPageContentSizeValid,
  isPageContentTypeValid,
  isUserNameTaken,
  normalizeTicket,
  sanitizeHttpWorkUrl,
  sanitizeLayoutTemplateInput,
  sanitizePageId,
  sanitizePagesInput,
  sanitizeParticipantLimit,
  sanitizeTitle,
  sanitizeUserName,
  sanitizeWorkDescription,
} from './roomManager.validation';
import { buildPublicRoomSnapshot, toPublicParticipant, toRoomStateSync } from './roomManager.state';
import {
  applyPagesConfiguration,
  cleanupUploadUrls,
  collectManagedUploadUrlsFromParticipantWorks,
  normalizeManagedUploadUrlForRoom,
  persistImageUpload,
  removeRoomUploads,
} from './roomManager.uploads';

const PARTICIPANT_TICKET_PREFIX = 'TKT-';
const PARTICIPANT_TICKET_RANDOM_LENGTH = 12;
const HOST_TICKET_RANDOM_LENGTH = 12;
/** Ticket 生成时的最大重试次数，防止无限循环 */
const TICKET_GENERATION_MAX_ATTEMPTS = 20;
type AuthContext = { room: Room; participant: RoomParticipant };

type RoomOperationResult = SocketResult<{
  status: MeetingStatus;
  phase: MeetingPhase;
  currentStep: number;
  hostId: string;
  openCheckInRound: number | null;
  peer: PeerView | null;
  lab: LabBadge | null;
  participants: PublicParticipant[];
  pages: MeetingPageDefinition[];
  pageContents: Array<[string, PageContent]>;
}>;

type WorkSubmitResult = SocketResult<RoomStateSync>;

type LeaveResult =
  | {
      ok: true;
      roomClosed: false;
    }
  | {
      ok: true;
      roomClosed: true;
      reason: RoomCloseReason;
    }
  | {
      ok: false;
      error: ErrorResponse;
    };

interface CleanupResult {
  closedRooms: Array<{ reason: RoomCloseReason }>;
  removedParticipants: PublicParticipant[];
}

export class RoomManager {
  private socketToIdentity: Map<string, SocketIdentity> = new Map();
  private readonly store: RoomStore;
  private readonly assetStorage: AssetStorage;

  constructor(store?: RoomStore, assetStorage?: AssetStorage) {
    this.store = store ?? new MemoryStore();
    this.assetStorage = assetStorage ?? createAssetStorage();
  }

  getActiveRoomCount(): number {
    return this.getActiveRoom() ? 1 : 0;
  }

  getActiveRoom(): Room | null {
    return this.store.loadRoom();
  }

  createRoom(
    hostUserName: string,
    title: string,
    password: string,
    socketId: string,
    participantLimitInput?: unknown,
  ): SocketResult<RoomStateSync> {
    const existingRoom = this.getActiveRoom();
    if (existingRoom) {
      return this.fail('已存在一个房间，请先结束当前房间', 'ROOM_EXISTS');
    }

    const userName = sanitizeUserName(hostUserName);
    const roomTitle = sanitizeTitle(title);
    if (!userName) {
      return this.fail('请填写用户名', 'BAD_REQUEST');
    }
    if (!roomTitle) {
      return this.fail('请填写房间标题', 'BAD_REQUEST');
    }
    const participantLimit = sanitizeParticipantLimit(participantLimitInput);
    if (participantLimit == null) {
      return this.fail(
        `参与人数上限须在 ${ROOM_PARTICIPANT_LIMIT_MIN} 到 ${ROOM_PARTICIPANT_LIMIT_MAX} 之间`,
        'BAD_REQUEST',
      );
    }

    if (!verifyHostPassword(password)) {
      return this.fail('密码错误', 'INVALID_PASSWORD');
    }

    this.detachSocket(socketId);

    const now = Date.now();
    const host: RoomParticipant = {
      userId: randomUUID(),
      userName,
      role: 'host',
      joinedAt: now,
      sessionId: randomUUID(),
      socketId,
      online: true,
      lastSeenAt: now,
      ticket: this.generateHostTicket(),
    };

    const activeRoom: Room = {
      id: randomUUID(),
      title: roomTitle,
      participantLimit,
      hostId: host.userId,
      participants: new Map([[host.userId, host]]),
      status: 'active',
      phase: 'setup',
      currentStep: 0,
      createdAt: now,
      updatedAt: now,
      pages: createDefaultMeetingPages(),
      pageContents: new Map(),
      checkIns: [],
      peerRounds: [],
      outcomes: { joinedSessions: 0, submittingSessions: 0, urlSubmissions: 0, imageSubmissions: 0 },
    };

    this.socketToIdentity.set(socketId, {
      userId: host.userId,
      sessionId: host.sessionId,
    });

    this.store.saveRoom(activeRoom);

    return {
      success: true,
      data: toRoomStateSync(activeRoom, host),
    };
  }

  joinRoom(userNameInput: string, socketId: string, ticket?: string): SocketResult<RoomStateSync> {
    const room = this.getActiveRoom();
    if (!room) {
      return this.fail('房间不存在', 'ROOM_NOT_FOUND');
    }
    if (room.status === 'ended') {
      return this.fail('房间已关闭', 'ROOM_CLOSED');
    }

    const requestedTicket = typeof ticket === 'string' ? normalizeTicket(ticket) : '';
    if (ticket != null && !requestedTicket) {
      return this.fail('无效的 Ticket', 'INVALID_TICKET');
    }

    if (requestedTicket) {
      const participant = this.findParticipantByTicket(room, requestedTicket);
      if (!participant) {
        return this.fail('无效的 Ticket', 'INVALID_TICKET');
      }

      // 同一身份已在其他在线连接上使用时拒绝抢占：
      // 否则后开的标签页会静默顶掉先开页面的会话，使其变成收不到任何同步的"幽灵"页面
      if (participant.online && participant.socketId && participant.socketId !== socketId) {
        return this.fail('该身份已在其他标签页或设备上使用，请先关闭后再加入', 'SESSION_ACTIVE');
      }

      if (participant.socketId && participant.socketId !== socketId) {
        this.socketToIdentity.delete(participant.socketId);
      }

      // 校验通过后才剥离旧绑定：失败的加入不应影响该 socket 上的现有会话
      this.detachSocket(socketId);

      const now = Date.now();
      participant.socketId = socketId;
      participant.online = true;
      participant.lastSeenAt = now;
      room.updatedAt = now;

      this.socketToIdentity.set(socketId, {
        userId: participant.userId,
        sessionId: participant.sessionId,
      });

      this.store.saveRoom(room);

      return {
        success: true,
        data: toRoomStateSync(room, participant),
      };
    }

    const userName = sanitizeUserName(userNameInput);
    if (!userName) {
      return this.fail('用户名无效', 'BAD_REQUEST');
    }
    if (isUserNameTaken(room, userName)) {
      return this.fail('该昵称已被使用，请换一个昵称', 'BAD_REQUEST');
    }
    if (getParticipantAudienceCount(room) >= room.participantLimit) {
      return this.fail('房间已满', 'ROOM_FULL');
    }

    // 校验通过后才剥离旧绑定：失败的加入不应影响该 socket 上的现有会话
    this.detachSocket(socketId);

    const now = Date.now();
    const participant: RoomParticipant = {
      userId: randomUUID(),
      userName,
      role: 'participant',
      joinedAt: now,
      sessionId: randomUUID(),
      socketId,
      online: true,
      lastSeenAt: now,
      ticket: this.generateParticipantTicket(room),
    };

    room.participants.set(participant.userId, participant);
    room.outcomes.joinedSessions += 1;
    room.updatedAt = now;
    this.socketToIdentity.set(socketId, {
      userId: participant.userId,
      sessionId: participant.sessionId,
    });

    this.store.saveRoom(room);

    return {
      success: true,
      data: toRoomStateSync(room, participant),
    };
  }

  reconnect(identity: SocketIdentity, socketId: string): SocketResult<RoomStateSync> {
    if (!identity.userId || !identity.sessionId) {
      return this.fail('重连参数无效', 'BAD_REQUEST');
    }

    const room = this.getActiveRoom();
    if (!room) {
      return this.fail('房间不存在', 'ROOM_NOT_FOUND');
    }

    const participant = room.participants.get(identity.userId);
    if (!participant) {
      return this.fail('用户不在房间中', 'USER_NOT_FOUND');
    }
    if (participant.sessionId !== identity.sessionId) {
      return this.fail('会话已过期', 'SESSION_EXPIRED');
    }

    if (participant.socketId && participant.socketId !== socketId) {
      this.socketToIdentity.delete(participant.socketId);
    }

    this.detachSocket(socketId);

    participant.socketId = socketId;
    participant.online = true;
    participant.lastSeenAt = Date.now();
    room.updatedAt = participant.lastSeenAt;

    this.socketToIdentity.set(socketId, {
      userId: participant.userId,
      sessionId: participant.sessionId,
    });

    this.store.saveRoom(room);

    return {
      success: true,
      data: toRoomStateSync(room, participant),
    };
  }

  async leaveRoom(identity: SocketIdentity): Promise<LeaveResult> {
    const auth = this.authorize(identity);
    if (!auth) {
      return { ok: false, error: this.error('未认证', 'NOT_AUTHENTICATED') };
    }

    const { room, participant } = auth;
    const now = Date.now();
    const removedUploadUrls = collectManagedUploadUrlsFromParticipantWorks(participant.works, room.id);

    forgetLabMember(room.lab, participant.userId);
    room.participants.delete(participant.userId);
    room.updatedAt = now;

    if (participant.socketId) {
      this.socketToIdentity.delete(participant.socketId);
    }

    if (participant.role === 'host') {
      await this.closeRoom();
      return {
        ok: true,
        roomClosed: true,
        reason: 'HOST_LEFT',
      };
    }

    await cleanupUploadUrls(this.assetStorage, room, removedUploadUrls);
    this.store.saveRoom(room);

    return {
      ok: true,
      roomClosed: false,
    };
  }

  async kickParticipant(
    identity: SocketIdentity,
    targetUserIdInput: string,
  ): Promise<SocketResult<{ kickedUserId: string; targetSocketId: string | null; snapshot: RoomStateSync }>> {
    const auth = this.authorize(identity);
    if (!auth) {
      return this.fail('未认证', 'NOT_AUTHENTICATED');
    }
    if (auth.participant.role !== 'host') {
      return this.fail('仅主持人可移出参与者', 'NOT_AUTHORIZED');
    }

    const targetUserId = sanitizePageId(targetUserIdInput);
    if (!targetUserId || targetUserId === auth.participant.userId) {
      return this.fail('目标参与者无效', 'BAD_REQUEST');
    }

    const target = auth.room.participants.get(targetUserId);
    if (!target || target.role !== 'participant') {
      return this.fail('参与者不存在', 'USER_NOT_FOUND');
    }

    const now = Date.now();
    const removedUploadUrls = collectManagedUploadUrlsFromParticipantWorks(target.works, auth.room.id);
    const targetSocketId = target.socketId;

    forgetLabMember(auth.room.lab, targetUserId);
    auth.room.participants.delete(targetUserId);
    auth.room.updatedAt = now;
    if (targetSocketId) {
      this.socketToIdentity.delete(targetSocketId);
    }

    await cleanupUploadUrls(this.assetStorage, auth.room, removedUploadUrls);
    this.store.saveRoom(auth.room);

    return {
      success: true,
      data: {
        kickedUserId: targetUserId,
        targetSocketId,
        snapshot: toRoomStateSync(auth.room, auth.participant),
      },
    };
  }

  nextStep(identity: SocketIdentity): RoomOperationResult {
    const auth = this.authorize(identity);
    if (!auth) {
      return this.fail('未认证', 'NOT_AUTHENTICATED');
    }
    if (auth.participant.role !== 'host') {
      return this.fail('仅主持人可执行此操作', 'NOT_AUTHORIZED');
    }
    if (auth.room.phase !== 'live') {
      return this.fail('请先开始播放后再切换页面', 'BAD_REQUEST');
    }

    const maxStepIndex = Math.max(0, auth.room.pages.length - 1);
    if (auth.room.currentStep < maxStepIndex) {
      auth.room.currentStep += 1;
      auth.room.updatedAt = Date.now();
      this.store.saveRoom(auth.room);
    }

    return {
      success: true,
      data: buildPublicRoomSnapshot(auth.room),
    };
  }

  prevStep(identity: SocketIdentity): RoomOperationResult {
    const auth = this.authorize(identity);
    if (!auth) {
      return this.fail('未认证', 'NOT_AUTHENTICATED');
    }
    if (auth.participant.role !== 'host') {
      return this.fail('仅主持人可执行此操作', 'NOT_AUTHORIZED');
    }
    if (auth.room.phase !== 'live') {
      return this.fail('请先开始播放后再切换页面', 'BAD_REQUEST');
    }

    if (auth.room.currentStep > 0) {
      auth.room.currentStep -= 1;
      auth.room.updatedAt = Date.now();
      this.store.saveRoom(auth.room);
    }

    return {
      success: true,
      data: buildPublicRoomSnapshot(auth.room),
    };
  }

  startLive(identity: SocketIdentity): RoomOperationResult {
    const auth = this.authorize(identity);
    if (!auth) {
      return this.fail('未认证', 'NOT_AUTHENTICATED');
    }
    if (auth.participant.role !== 'host') {
      return this.fail('仅主持人可执行此操作', 'NOT_AUTHORIZED');
    }
    if (auth.room.status !== 'active') {
      return this.fail('房间未处于活动状态', 'ROOM_NOT_ACTIVE');
    }
    if (auth.room.pages.length === 0) {
      return this.fail('至少保留一个页面后再开始', 'BAD_REQUEST');
    }

    auth.room.phase = 'live';
    auth.room.currentStep = 0;
    auth.room.updatedAt = Date.now();
    this.store.saveRoom(auth.room);

    return {
      success: true,
      data: buildPublicRoomSnapshot(auth.room),
    };
  }

  returnToSetup(identity: SocketIdentity): RoomOperationResult {
    const auth = this.authorize(identity);
    if (!auth) {
      return this.fail('未认证', 'NOT_AUTHENTICATED');
    }
    if (auth.participant.role !== 'host') {
      return this.fail('仅主持人可执行此操作', 'NOT_AUTHORIZED');
    }
    if (auth.room.status !== 'active') {
      return this.fail('房间未处于活动状态', 'ROOM_NOT_ACTIVE');
    }

    if (labActive(auth.room.lab)) return this.fail('请先结束验收工坊，避免丢失互测进度。', 'BAD_REQUEST');
    auth.room.phase = 'setup';
    const round = getOpenCheckIn(auth.room);
    if (round) round.open = false;
    const peer = currentPeer(auth.room.peerRounds);
    if (peer) peer.closed = true;
    const maxStepIndex = Math.max(0, auth.room.pages.length - 1);
    if (auth.room.currentStep > maxStepIndex) {
      auth.room.currentStep = maxStepIndex;
    }
    auth.room.updatedAt = Date.now();
    this.store.saveRoom(auth.room);

    return {
      success: true,
      data: buildPublicRoomSnapshot(auth.room),
    };
  }

  updatePageContent(
    identity: SocketIdentity,
    pageId: string,
    content: PageContent | null,
  ): SocketResult<RoomStateSync> {
    const auth = this.authorize(identity);
    if (!auth) {
      return this.fail('未认证', 'NOT_AUTHENTICATED');
    }
    if (auth.participant.role !== 'host') {
      return this.fail('仅主持人可执行此操作', 'NOT_AUTHORIZED');
    }
    if (auth.room.phase !== 'setup') {
      return this.fail('播放阶段不允许编辑页面内容', 'BAD_REQUEST');
    }

    const normalizedPageId = sanitizePageId(pageId);
    if (!normalizedPageId) {
      return this.fail('页面 ID 无效', 'BAD_REQUEST');
    }
    if (!auth.room.pages.some((page) => page.id === normalizedPageId)) {
      return this.fail('页面不存在', 'BAD_REQUEST');
    }

    if (content !== null) {
      if (!isPageContentTypeValid(content.type)) {
        return this.fail('内容类型不合法', 'BAD_REQUEST');
      }
      if (!isPageContentSizeValid(content)) {
        return this.fail('内容体积超出限制，请精简后再保存', 'BAD_REQUEST');
      }
    }

    if (content === null) {
      auth.room.pageContents.delete(normalizedPageId);
    } else {
      auth.room.pageContents.set(normalizedPageId, content);
    }
    auth.room.updatedAt = Date.now();
    this.store.saveRoom(auth.room);

    return {
      success: true,
      data: toRoomStateSync(auth.room, auth.participant),
    };
  }

  async updatePages(
    identity: SocketIdentity,
    pagesInput: MeetingPageDefinition[],
  ): Promise<SocketResult<RoomStateSync>> {
    const auth = this.authorize(identity);
    if (!auth) {
      return this.fail('未认证', 'NOT_AUTHENTICATED');
    }
    if (auth.participant.role !== 'host') {
      return this.fail('仅主持人可执行此操作', 'NOT_AUTHORIZED');
    }
    if (auth.room.phase !== 'setup') {
      return this.fail('播放阶段不允许调整页面', 'BAD_REQUEST');
    }

    const normalizedPages = sanitizePagesInput(pagesInput);
    if (!normalizedPages) {
      return this.fail('页面配置不合法', 'BAD_REQUEST');
    }
    if (normalizedPages.length > MAX_MEETING_PAGES) {
      return this.fail(`页面数量不能超过 ${MAX_MEETING_PAGES} 个`, 'BAD_REQUEST');
    }

    await applyPagesConfiguration(this.assetStorage, auth.room, normalizedPages);

    auth.room.updatedAt = Date.now();
    this.store.saveRoom(auth.room);

    return {
      success: true,
      data: toRoomStateSync(auth.room, auth.participant),
    };
  }

  async importLayoutTemplate(
    identity: SocketIdentity,
    templateInput: unknown,
  ): Promise<SocketResult<RoomStateSync>> {
    const auth = this.authorize(identity);
    if (!auth) {
      return this.fail('未认证', 'NOT_AUTHENTICATED');
    }
    if (auth.participant.role !== 'host') {
      return this.fail('仅主持人可执行此操作', 'NOT_AUTHORIZED');
    }
    if (auth.room.phase !== 'setup') {
      return this.fail('播放阶段不允许导入编排模板', 'BAD_REQUEST');
    }

    const normalizedTemplate = sanitizeLayoutTemplateInput(templateInput);
    if (!normalizedTemplate) {
      return this.fail('编排模板格式不合法', 'BAD_REQUEST');
    }

    await applyPagesConfiguration(this.assetStorage, auth.room, normalizedTemplate.pages);

    auth.room.pageContents = normalizedTemplate.pageContents;
    auth.room.updatedAt = Date.now();
    this.store.saveRoom(auth.room);

    return {
      success: true,
      data: toRoomStateSync(auth.room, auth.participant),
    };
  }

  async forceEndRoom(identity: SocketIdentity): Promise<SocketResult<{ closed: boolean }>> {
    const auth = this.authorize(identity);
    if (!auth) {
      return this.fail('未认证', 'NOT_AUTHENTICATED');
    }
    if (auth.participant.role !== 'host') {
      return this.fail('仅主持人可执行此操作', 'NOT_AUTHORIZED');
    }

    await this.closeRoom();

    return {
      success: true,
      data: { closed: true },
    };
  }

  async submitWork(
    identity: SocketIdentity,
    pageIdInput: string,
    workUrlInput: string,
    workDescriptionInput: string,
  ): Promise<WorkSubmitResult> {
    const auth = this.authorize(identity);
    if (!auth) {
      return this.fail('未认证', 'NOT_AUTHENTICATED');
    }
    if (auth.participant.role !== 'participant') {
      return this.fail('仅参与者可提交作品', 'NOT_AUTHORIZED');
    }
    if (auth.room.phase !== 'live') {
      return this.fail('仅播放阶段允许提交互动内容', 'BAD_REQUEST');
    }

    const pageId = sanitizePageId(pageIdInput);
    if (!pageId) {
      return this.fail('页面 ID 无效', 'BAD_REQUEST');
    }

    const targetPage = auth.room.pages.find((page) => page.id === pageId);
    if (!targetPage || targetPage.kind !== 'showcase') {
      return this.fail('当前页面不支持提交内容', 'BAD_REQUEST');
    }

    const workDescription = sanitizeWorkDescription(workDescriptionInput);
    if (!workDescription) {
      return this.fail('请填写一句话作品描述（最多 120 字）', 'BAD_REQUEST');
    }

    const submissionMode = targetPage.submissionMode ?? 'url';
    const workUrl =
      submissionMode === 'image'
        ? normalizeManagedUploadUrlForRoom(workUrlInput, auth.room.id)
        : sanitizeHttpWorkUrl(workUrlInput);
    if (!workUrl) {
      return this.fail(
        submissionMode === 'image' ? '请先上传图片后再提交' : '请填写有效的 http/https 作品链接',
        'BAD_REQUEST',
      );
    }
    const previousSubmission = auth.participant.works?.[pageId];

    const now = Date.now();
    auth.participant.works = auth.participant.works ?? {};
    auth.participant.works[pageId] = {
      url: workUrl,
      description: workDescription,
      updatedAt: now,
    };
    // Count only accepted submissions. Distinct submitters are counted per
    // session, not per page; edits add events, not additional submitters.
    if (!auth.participant.hasSubmitted) {
      auth.participant.hasSubmitted = true;
      auth.room.outcomes.submittingSessions += 1;
    }
    if (submissionMode === 'image') {
      auth.room.outcomes.imageSubmissions += 1;
    } else {
      auth.room.outcomes.urlSubmissions += 1;
    }
    if (previousSubmission && previousSubmission.url !== workUrl) {
      await cleanupUploadUrls(this.assetStorage, auth.room, [previousSubmission.url]);
    }
    auth.room.updatedAt = now;
    this.store.saveRoom(auth.room);

    return {
      success: true,
      data: toRoomStateSync(auth.room, auth.participant),
    };
  }

  async uploadImageByTicket(
    ticketInput: string,
    mimeTypeInput: string,
    bufferInput: Buffer,
    pageIdInput: string,
  ): Promise<SocketResult<{ url: string }>> {
    const room = this.getActiveRoom();
    if (!room) {
      return this.fail('房间不存在', 'ROOM_NOT_FOUND');
    }
    if (room.status !== 'active') {
      return this.fail('房间未处于活动状态', 'ROOM_NOT_ACTIVE');
    }
    if (room.phase !== 'live') {
      return this.fail('仅播放阶段允许上传互动内容', 'BAD_REQUEST');
    }

    const ticket = normalizeTicket(ticketInput);
    if (!ticket) {
      return this.fail('无效的 Ticket', 'INVALID_TICKET');
    }

    const participant = this.findParticipantByTicket(room, ticket);
    if (!participant) {
      return this.fail('无效的 Ticket', 'INVALID_TICKET');
    }
    if (participant.role !== 'participant') {
      return this.fail('仅参与者可上传图片', 'NOT_AUTHORIZED');
    }

    const pageId = sanitizePageId(pageIdInput);
    if (!pageId) {
      return this.fail('页面 ID 无效', 'BAD_REQUEST');
    }

    const targetPage = room.pages.find((page) => page.id === pageId);
    if (!targetPage || targetPage.kind !== 'showcase' || (targetPage.submissionMode ?? 'url') !== 'image') {
      return this.fail('当前页面未开启图片提交', 'BAD_REQUEST');
    }
    const currentPageId = room.pages[room.currentStep]?.id ?? '';
    if (currentPageId !== targetPage.id) {
      return this.fail('仅当前互动页允许上传图片', 'BAD_REQUEST');
    }

    const uploadUrl = await persistImageUpload(this.assetStorage, room, mimeTypeInput, bufferInput);
    if (!uploadUrl) {
      return this.fail('请上传有效图片后再提交', 'BAD_REQUEST');
    }

    return {
      success: true,
      data: { url: uploadUrl },
    };
  }

  async uploadTemplateAsset(
    ticketInput: string,
    mimeTypeInput: string,
    bufferInput: Buffer,
  ): Promise<SocketResult<{ url: string }>> {
    const room = this.getActiveRoom();
    if (!room) {
      return this.fail('房间不存在', 'ROOM_NOT_FOUND');
    }
    if (room.status !== 'active') {
      return this.fail('房间未处于活动状态', 'ROOM_NOT_ACTIVE');
    }
    if (room.phase !== 'setup') {
      return this.fail('仅编排阶段允许上传模板资源', 'BAD_REQUEST');
    }

    const ticket = normalizeTicket(ticketInput);
    if (!ticket) {
      return this.fail('无效的 Ticket', 'INVALID_TICKET');
    }

    const participant = this.findParticipantByTicket(room, ticket);
    if (!participant) {
      return this.fail('无效的 Ticket', 'INVALID_TICKET');
    }
    if (participant.role !== 'host') {
      return this.fail('仅主持人可上传模板资源', 'NOT_AUTHORIZED');
    }

    const uploadUrl = await persistImageUpload(this.assetStorage, room, mimeTypeInput, bufferInput);
    if (!uploadUrl) {
      return this.fail('请上传有效图片后再提交', 'BAD_REQUEST');
    }

    return {
      success: true,
      data: { url: uploadUrl },
    };
  }

  async revertUpload(
    identity: SocketIdentity,
    uploadUrlInput: string,
  ): Promise<SocketResult<{ reverted: boolean }>> {
    const auth = this.authorize(identity);
    if (!auth) {
      return this.fail('未认证', 'NOT_AUTHENTICATED');
    }
    if (auth.participant.role !== 'participant') {
      return this.fail('仅参与者可撤销上传', 'NOT_AUTHORIZED');
    }
    if (auth.room.status !== 'active') {
      return this.fail('房间未处于活动状态', 'ROOM_NOT_ACTIVE');
    }

    const uploadUrl = normalizeManagedUploadUrlForRoom(uploadUrlInput, auth.room.id);
    if (!uploadUrl) {
      return this.fail('上传地址无效', 'BAD_REQUEST');
    }

    await cleanupUploadUrls(this.assetStorage, auth.room, [uploadUrl]);
    auth.room.updatedAt = Date.now();
    this.store.saveRoom(auth.room);

    return {
      success: true,
      data: { reverted: true },
    };
  }

  labRequest(identity: SocketIdentity, action: string, payload: unknown): SocketResult<LabView | null> {
    const auth = this.authorize(identity);
    if (!auth) return this.fail('未认证', 'NOT_AUTHENTICATED');
    const { room, participant } = auth;
    const isHost = participant.role === 'host';
    if (room.phase !== 'live') return this.fail('请进入播放阶段', 'BAD_REQUEST');
    const data = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
    const online = new Set([...room.participants.values()].filter((p) => p.online).map((p) => p.userId));
    if (action !== 'view') {
      const hostCommand = ['open', 'dispatch', 'rescue', 'reveal', 'close'].includes(action);
      if (isHost !== hostCommand) return this.fail('无此权限', 'NOT_AUTHORIZED');
      if (action === 'open') {
        if (currentPeer(room.peerRounds) || getOpenCheckIn(room))
          return this.fail('请先结束投票或进度检查', 'BAD_REQUEST');
        const lab = openLab(room.lab, data);
        if (!lab) return this.fail('请确认目标、轮次及上一轮导出。', 'BAD_REQUEST');
        room.lab = lab;
      } else {
        if (!room.lab || data.round !== room.lab.round || data.stage !== room.lab.stage)
          return this.fail('阶段或任务已更新，请按最新面板操作。', 'BAD_REQUEST');
        const error = isHost
          ? hostAction(room.lab, action, online)
          : participantAction(room.lab, participant.userId, action, data);
        if (error) return this.fail(error, 'BAD_REQUEST');
      }
      room.updatedAt = Date.now();
      this.store.saveRoom(room);
    }
    return { success: true, data: room.lab ? project(room.lab, participant.userId, isHost, online) : null };
  }

  hostPeer(identity: SocketIdentity, action: PeerAction, payload: unknown): SocketResult<{ done: true }> {
    const auth = this.authorize(identity);
    if (!auth) return this.fail('未认证', 'NOT_AUTHENTICATED');
    if (auth.participant.role !== 'host') return this.fail('仅主持人可控制同题再投', 'NOT_AUTHORIZED');
    if (auth.room.phase !== 'live' || getOpenCheckIn(auth.room))
      return this.fail('请先开始播放并结束进度检查', 'BAD_REQUEST');
    if (labActive(auth.room.lab)) return this.fail('请先结束验收工坊', 'BAD_REQUEST');
    const error = advancePeer(auth.room.peerRounds, action, payload);
    if (error) return this.fail(error, 'BAD_REQUEST');
    this.store.saveRoom(auth.room);
    return { success: true, data: { done: true } };
  }

  peerStats(
    identity: SocketIdentity,
  ): SocketResult<{ next: number; current: ReturnType<typeof totals> | null; history: PeerView[] }> {
    const auth = this.authorize(identity);
    if (!auth) return this.fail('未认证', 'NOT_AUTHENTICATED');
    if (auth.participant.role !== 'host') return this.fail('仅主持人可查看汇总', 'NOT_AUTHORIZED');
    const rounds = auth.room.peerRounds;
    const active = currentPeer(rounds);
    return {
      success: true,
      data: {
        next: rounds.length + 1,
        current: active ? totals(active) : null,
        history: rounds.filter((r) => r.stage === 'reveal').map((r) => peerView(r)!),
      },
    };
  }

  answerPeer(identity: SocketIdentity, payload: unknown): SocketResult<{ ballot: string }> {
    const auth = this.authorize(identity);
    if (!auth) return this.fail('未认证', 'NOT_AUTHENTICATED');
    if (auth.participant.role !== 'participant') return this.fail('仅参与者可投票', 'NOT_AUTHORIZED');
    const round = currentPeer(auth.room.peerRounds);
    const data = payload as { id?: unknown; stage?: unknown; option?: unknown } | undefined;
    if (
      !round ||
      auth.room.phase !== 'live' ||
      data?.id !== round.id ||
      data?.stage !== round.stage ||
      (round.stage !== 'first' && round.stage !== 'second')
    )
      return this.fail('本轮投票已关闭', 'BAD_REQUEST');
    const index = data.option;
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= round.options.length)
      return this.fail('选项无效', 'BAD_REQUEST');
    const ballot = round.id + ':' + round.stage;
    // Retry-safe first choice. Never persist the answer on the participant.
    if (auth.participant.answeredPeer !== ballot) {
      round[round.stage][index] += 1;
      auth.participant.answeredPeer = ballot;
      this.store.saveRoom(auth.room);
    }
    return { success: true, data: { ballot } };
  }

  hostCheckIn(
    identity: SocketIdentity,
    action: 'list' | 'open' | 'close',
    roundInput?: unknown,
  ): SocketResult<CheckInRound[]> {
    const auth = this.authorize(identity);
    if (!auth) return this.fail('未认证', 'NOT_AUTHENTICATED');
    if (auth.participant.role !== 'host') return this.fail('仅主持人可管理进度检查', 'NOT_AUTHORIZED');

    const active = getOpenCheckIn(auth.room);
    if (action === 'open') {
      if (labActive(auth.room.lab)) return this.fail('请先结束验收工坊', 'BAD_REQUEST');
      if (currentPeer(auth.room.peerRounds)) return this.fail('请先结束同题再投', 'BAD_REQUEST');
      if (auth.room.phase !== 'live') return this.fail('仅播放阶段可发起进度检查', 'BAD_REQUEST');
      if (!active) {
        if (auth.room.checkIns.length >= MAX_CHECK_IN_ROUNDS) {
          return this.fail('本场进度检查已达到 20 轮上限', 'BAD_REQUEST');
        }
        auth.room.checkIns.push({
          round: auth.room.checkIns.length + 1,
          open: true,
          ready: 0,
          moreTime: 0,
          help: 0,
        });
        this.store.saveRoom(auth.room);
      }
    } else if (action === 'close') {
      if (typeof roundInput !== 'number' || !Number.isInteger(roundInput) || roundInput < 1) {
        return this.fail('进度检查轮次无效', 'BAD_REQUEST');
      }
      const target = auth.room.checkIns[roundInput - 1];
      if (!target) return this.fail('找不到此轮进度检查', 'BAD_REQUEST');
      if (target.open) {
        target.open = false;
        this.store.saveRoom(auth.room);
      }
    }
    return { success: true, data: auth.room.checkIns.map((round) => ({ ...round })) };
  }

  answerCheckIn(
    identity: SocketIdentity,
    roundInput: unknown,
    choiceInput: unknown,
  ): SocketResult<{ round: number }> {
    const auth = this.authorize(identity);
    if (!auth) return this.fail('未认证', 'NOT_AUTHENTICATED');
    if (auth.participant.role !== 'participant') return this.fail('仅参与者可答复进度检查', 'NOT_AUTHORIZED');
    if (!isCheckInChoice(choiceInput)) return this.fail('请选择一项进度', 'BAD_REQUEST');
    if (typeof roundInput !== 'number' || !Number.isInteger(roundInput) || roundInput < 1) {
      return this.fail('进度检查轮次无效', 'BAD_REQUEST');
    }
    // Retrying a lost acknowledgment is safe, even if the host has just closed this round.
    if (auth.participant.answeredCheckInRound === roundInput)
      return { success: true, data: { round: roundInput } };
    const active = getOpenCheckIn(auth.room);
    if (auth.room.phase !== 'live' || !active || roundInput !== active.round) {
      return this.fail('此轮进度检查已结束', 'BAD_REQUEST');
    }
    active[choiceInput] += 1;
    auth.participant.answeredCheckInRound = active.round;
    this.store.saveRoom(auth.room);
    return { success: true, data: { round: active.round } };
  }

  getOutcomes(identity: SocketIdentity): SocketResult<WorkshopOutcomes> {
    const auth = this.authorize(identity);
    if (!auth) {
      return this.fail('未认证', 'NOT_AUTHENTICATED');
    }
    if (auth.participant.role !== 'host') {
      return this.fail('仅主持人可导出统计', 'NOT_AUTHORIZED');
    }
    const { joinedSessions, submittingSessions, urlSubmissions, imageSubmissions } = auth.room.outcomes;
    return { success: true, data: { joinedSessions, submittingSessions, urlSubmissions, imageSubmissions } };
  }

  getStateByIdentity(identity: SocketIdentity): SocketResult<RoomStateSync> {
    const auth = this.authorize(identity);
    if (!auth) {
      return this.fail('未认证', 'NOT_AUTHENTICATED');
    }
    return {
      success: true,
      data: toRoomStateSync(auth.room, auth.participant),
    };
  }

  onSocketDisconnected(socketId: string): boolean {
    const identity = this.socketToIdentity.get(socketId);
    this.socketToIdentity.delete(socketId);

    const room = this.getActiveRoom();
    if (!room || !identity) {
      return false;
    }
    const participant = room.participants.get(identity.userId);
    if (!participant || participant.sessionId !== identity.sessionId) {
      return false;
    }

    participant.socketId = null;
    participant.online = false;
    participant.lastSeenAt = Date.now();
    room.updatedAt = participant.lastSeenAt;
    this.store.saveRoom(room);

    return true;
  }

  async cleanupExpired(now = Date.now()): Promise<CleanupResult> {
    const closedRooms: Array<{ reason: RoomCloseReason }> = [];
    const removedParticipants: PublicParticipant[] = [];
    const removedUploadUrls = new Set<string>();

    const room = this.getActiveRoom();
    if (!room) {
      return { closedRooms, removedParticipants };
    }

    const offlineUsers: RoomParticipant[] = [];
    for (const participant of room.participants.values()) {
      if (!participant.online && now - participant.lastSeenAt > DISCONNECT_GRACE_MS) {
        offlineUsers.push(participant);
      }
    }

    for (const participant of offlineUsers) {
      removedParticipants.push(toPublicParticipant(participant));
      for (const uploadUrl of collectManagedUploadUrlsFromParticipantWorks(participant.works, room.id)) {
        removedUploadUrls.add(uploadUrl);
      }
      forgetLabMember(room.lab, participant.userId);
      room.participants.delete(participant.userId);
    }

    if (offlineUsers.length > 0) {
      await cleanupUploadUrls(this.assetStorage, room, removedUploadUrls);
      room.updatedAt = now;
      this.store.saveRoom(room);
    }

    const hostAlive = room.participants.has(room.hostId);
    if (!hostAlive) {
      closedRooms.push({ reason: 'HOST_TIMEOUT' });
      await this.closeRoom();
    }

    return { closedRooms, removedParticipants };
  }

  getDisconnectGraceMs(): number {
    return DISCONNECT_GRACE_MS;
  }

  getPublicRoomSnapshot(): SocketResult<{
    status: MeetingStatus;
    phase: MeetingPhase;
    currentStep: number;
    hostId: string;
    openCheckInRound: number | null;
    peer: PeerView | null;
    lab: LabBadge | null;
    participants: PublicParticipant[];
    pages: MeetingPageDefinition[];
    pageContents: Array<[string, PageContent]>;
  }> {
    const room = this.getActiveRoom();
    if (!room) {
      return this.fail('房间不存在', 'ROOM_NOT_FOUND');
    }
    return {
      success: true,
      data: buildPublicRoomSnapshot(room),
    };
  }

  checkTicket(ticketInput: string): { valid: boolean } {
    const room = this.getActiveRoom();
    if (!room) {
      return { valid: false };
    }
    const normalizedTicket = normalizeTicket(ticketInput);
    if (!normalizedTicket) {
      return { valid: false };
    }
    const participant = this.findParticipantByTicket(room, normalizedTicket);
    if (!participant) {
      return { valid: false };
    }
    return { valid: true };
  }

  isIdentityAuthorized(identity: SocketIdentity | null | undefined): boolean {
    return this.authorize(identity) != null;
  }

  isSocketIdentityAuthorized(socketId: string, identity: SocketIdentity | null | undefined): boolean {
    return this.authorizeBySocket(socketId, identity) != null;
  }

  private authorize(identity: SocketIdentity | null | undefined): AuthContext | null {
    if (!identity) {
      return null;
    }
    const room = this.getActiveRoom();
    if (!room) {
      return null;
    }
    const participant = room.participants.get(identity.userId);
    if (!participant) {
      return null;
    }
    if (participant.sessionId !== identity.sessionId) {
      return null;
    }
    return { room, participant };
  }

  private authorizeBySocket(
    socketId: string,
    identity: SocketIdentity | null | undefined,
  ): AuthContext | null {
    if (!socketId || !identity) {
      return null;
    }

    const mappedIdentity = this.socketToIdentity.get(socketId);
    if (!mappedIdentity) {
      return null;
    }
    if (mappedIdentity.userId !== identity.userId || mappedIdentity.sessionId !== identity.sessionId) {
      return null;
    }

    const auth = this.authorize(identity);
    if (!auth) {
      return null;
    }
    if (auth.participant.socketId !== socketId || !auth.participant.online) {
      return null;
    }
    return auth;
  }

  private async closeRoom(): Promise<void> {
    const room = this.getActiveRoom();
    for (const [socketId, id] of this.socketToIdentity.entries()) {
      if (room?.participants.has(id.userId)) {
        this.socketToIdentity.delete(socketId);
      }
    }
    await removeRoomUploads(this.assetStorage, room?.id);
    this.store.clearAll();
  }

  private detachSocket(socketId: string): void {
    const oldIdentity = this.socketToIdentity.get(socketId);
    if (!oldIdentity) {
      return;
    }
    this.socketToIdentity.delete(socketId);

    const room = this.getActiveRoom();
    if (!room) {
      return;
    }
    const oldParticipant = room.participants.get(oldIdentity.userId);
    if (!oldParticipant || oldParticipant.sessionId !== oldIdentity.sessionId) {
      return;
    }
    oldParticipant.socketId = null;
    oldParticipant.online = false;
    oldParticipant.lastSeenAt = Date.now();
    room.updatedAt = oldParticipant.lastSeenAt;
    this.store.saveRoom(room);
  }

  private findParticipantByTicket(room: Room, ticket: string): RoomParticipant | null {
    const normalized = normalizeTicket(ticket);
    if (!normalized) {
      return null;
    }

    for (const participant of room.participants.values()) {
      if (normalizeTicket(participant.ticket ?? '') === normalized) {
        return participant;
      }
    }
    return null;
  }

  private generateParticipantTicket(room: Room): string {
    for (let attempt = 0; attempt < TICKET_GENERATION_MAX_ATTEMPTS; attempt += 1) {
      const candidate =
        PARTICIPANT_TICKET_PREFIX +
        randomUUID().replace(/-/g, '').slice(0, PARTICIPANT_TICKET_RANDOM_LENGTH).toUpperCase();
      if (!this.findParticipantByTicket(room, candidate)) {
        return candidate;
      }
    }

    return (
      PARTICIPANT_TICKET_PREFIX +
      `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
        .slice(0, PARTICIPANT_TICKET_RANDOM_LENGTH)
        .toUpperCase()
    );
  }

  private generateHostTicket(): string {
    return 'HOST-' + randomUUID().replace(/-/g, '').slice(0, HOST_TICKET_RANDOM_LENGTH).toUpperCase();
  }

  private fail<T>(message: string, code: ErrorResponse['code']): SocketResult<T> {
    return {
      success: false,
      error: this.error(message, code),
    };
  }

  private error(message: string, code: ErrorResponse['code']): ErrorResponse {
    return { message, code };
  }
}
