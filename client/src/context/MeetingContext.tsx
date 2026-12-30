import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { LabBadge } from '../../../server/src/labProtocol';
import { emitWithAck, initSocket } from '../socket';
import {
  MeetingContextType,
  PeerView,
  LayoutTemplate,
  MeetingPageDefinition,
  MeetingPhase,
  PageContent,
  SessionCredentials,
  User,
  UserRole,
  WorkshopOutcomes,
} from '../types';
import { STORAGE_KEYS, clearAllLocalStorage } from './storage';
import { createDefaultMeetingPages } from '../meetingConfig';

const MeetingContext = createContext<MeetingContextType | null>(null);

interface MeetingProviderProps {
  children: ReactNode;
}

interface SocketError {
  message: string;
  code: string;
}

type SocketResponse<T> = { success: true; data: T } | { success: false; error: SocketError };

interface RoomSyncData {
  roomId?: string;
  roomCode?: string;
  title: string;
  participants: User[];
  hostId: string;
  phase: MeetingPhase;
  currentStep: number;
  pages: MeetingPageDefinition[];
  userId: string;
  userRole: UserRole;
  sessionId: string;
  ticket?: string;
  answeredCheckInRound: number | null;
  answeredPeer: string | null;
  openCheckInRound: number | null;
  lab: LabBadge | null;
  peer: PeerView | null;
  pageContents?: Array<[string, { type: 'canvas' | 'image' | 'url' | 'html' | 'markdown'; content: string }]>;
}

interface LeaveRoomData {
  roomClosed: boolean;
  reason?: string;
}

interface StateSyncEvent {
  openCheckInRound: number | null;
  lab: LabBadge | null;
  peer: PeerView | null;
  participants: User[];
  phase: MeetingPhase;
  currentStep: number;
  hostId: string;
  pages: MeetingPageDefinition[];
}

interface ContentUpdateEvent {
  entries: Array<[string, PageContent | null]>;
}

interface ContentResetEvent {
  pageContents?: Array<[string, PageContent]>;
}

export function MeetingProvider({ children }: MeetingProviderProps) {
  const sessionRef = useRef<SessionCredentials | null>(null);
  const identityEpochRef = useRef(0);
  const reconnectingRef = useRef(false);

  const socket = useMemo(() => initSocket(), []);

  const [myUserId, setMyUserId] = useState('');
  const [myRole, setMyRole] = useState<UserRole>('participant');
  const [myTicket, setMyTicket] = useState('');
  const [lab, setLab] = useState<LabBadge | null>(null);
  const [peer, setPeer] = useState<PeerView | null>(null);
  const [answeredPeer, setAnsweredPeer] = useState<string | null>(null);
  const [openCheckInRound, setOpenCheckInRound] = useState<number | null>(null);
  const [answeredCheckInRound, setAnsweredCheckInRound] = useState<number | null>(null);
  const [roomCode, setRoomCode] = useState('');
  const [title, setTitle] = useState('');
  const [participants, setParticipants] = useState<User[]>([]);
  const [hostId, setHostId] = useState('');
  const [phase, setPhase] = useState<MeetingPhase>('setup');
  const [currentStep, setCurrentStep] = useState(0);
  const [pages, setPages] = useState<MeetingPageDefinition[]>(createDefaultMeetingPages);
  const [isConnected, setIsConnected] = useState(socket.connected);
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pageContents, setPageContents] = useState<Map<string, PageContent>>(new Map());

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const resetRoomState = useCallback(() => {
    setRoomCode('');
    setTitle('');
    setOpenCheckInRound(null);
    setLab(null);
    setPeer(null);
    setAnsweredPeer(null);
    setAnsweredCheckInRound(null);
    setParticipants([]);
    setHostId('');
    setPhase('setup');
    setCurrentStep(0);
    setPages(createDefaultMeetingPages());
    setMyRole('participant');
    setPageContents(new Map());
  }, []);

  const clearSession = useCallback(() => {
    identityEpochRef.current += 1;
    sessionRef.current = null;
    socket.setAuth(null);
    setMyUserId('');
    setMyTicket('');
    setIsReconnecting(false);
  }, [socket]);

  const persistSession = useCallback(
    (credentials: SessionCredentials) => {
      sessionRef.current = credentials;
      socket.setAuth(credentials);
      setMyUserId(credentials.userId);
    },
    [socket],
  );

  const applySyncData = useCallback(
    (data: RoomSyncData, expectedEpoch?: number) => {
      if (expectedEpoch !== undefined && expectedEpoch !== identityEpochRef.current) {
        return false;
      }
      setRoomCode(data.roomCode || '');
      setTitle(data.title);
      setOpenCheckInRound(data.openCheckInRound);
      setLab(data.lab);
      setPeer(data.peer);
      setAnsweredCheckInRound(data.answeredCheckInRound);
      setAnsweredPeer(data.answeredPeer);
      setParticipants(data.participants);
      setHostId(data.hostId);
      setPhase(data.phase);
      setCurrentStep(data.currentStep);
      setPages(data.pages);
      setMyUserId(data.userId);
      setMyRole(data.userRole);
      setMyTicket(data.ticket || '');
      setPageContents(new Map(data.pageContents ?? []));
      persistSession({
        userId: data.userId,
        sessionId: data.sessionId,
      });
      setError(null);
      return true;
    },
    [persistSession],
  );

  const handleSocketFailure = useCallback((errorData: SocketError | undefined, fallback: string) => {
    setError(errorData?.message || fallback);
  }, []);

  const handleReconnectFailure = useCallback(
    (errorData?: SocketError) => {
      const code = errorData?.code;
      if (
        code === 'ROOM_NOT_FOUND' ||
        code === 'SESSION_EXPIRED' ||
        code === 'USER_NOT_FOUND' ||
        code === 'ROOM_CLOSED' ||
        code === 'BAD_REQUEST'
      ) {
        clearSession();
        resetRoomState();
      }
      if (code === 'ROOM_NOT_FOUND') {
        setError(null);
        return;
      }
      setError(errorData?.message || 'Reconnection failed');
    },
    [clearSession, resetRoomState],
  );

  const safeEmit = useCallback(
    async (event: string, payload?: unknown): Promise<SocketResponse<unknown> | null> => {
      try {
        const response = await emitWithAck<SocketResponse<unknown>>(event, payload);
        return response;
      } catch (emitError) {
        const message =
          emitError instanceof Error && emitError.message.includes('timeout')
            ? '请求超时，请检查网络连接后重试'
            : '网络连接异常，请稍后重试';
        setError(message);
        return null;
      }
    },
    [],
  );

  const reconnectWithSession = useCallback(async () => {
    if (reconnectingRef.current) {
      return;
    }

    const currentSession = sessionRef.current;
    if (!currentSession) {
      setIsReconnecting(false);
      return;
    }

    reconnectingRef.current = true;
    setIsReconnecting(true);
    const expectedEpoch = identityEpochRef.current;

    const response = (await safeEmit(
      'room:reconnect',
      currentSession,
    )) as SocketResponse<RoomSyncData> | null;
    if (!response) {
      reconnectingRef.current = false;
      setIsReconnecting(false);
      return;
    }

    if (response.success) {
      applySyncData(response.data, expectedEpoch);
    } else {
      handleReconnectFailure(response.error);
    }

    reconnectingRef.current = false;
    setIsReconnecting(false);
  }, [applySyncData, handleReconnectFailure, safeEmit]);

  const createRoom = useCallback(
    async (userName: string, title: string, password: string, participantLimit: number): Promise<boolean> => {
      if (!isConnected) {
        setError('未连接到服务器，请稍后再试');
        return false;
      }

      const expectedEpoch = identityEpochRef.current;
      const response = (await safeEmit('room:create', {
        userName,
        title,
        password,
        participantLimit,
      })) as SocketResponse<RoomSyncData> | null;
      if (!response) {
        return false;
      }
      if (!response.success) {
        handleSocketFailure(response.error, '创建房间失败');
        return false;
      }

      if (!applySyncData(response.data, expectedEpoch)) {
        return false;
      }
      if (response.data.ticket) {
        try {
          localStorage.setItem(STORAGE_KEYS.ticket, response.data.ticket);
        } catch {}
      }
      return true;
    },
    [applySyncData, handleSocketFailure, isConnected, safeEmit],
  );

  const joinRoom = useCallback(
    async (userName: string, ticket?: string): Promise<boolean> => {
      if (!isConnected) {
        setError('未连接到服务器，请稍后再试');
        return false;
      }

      const expectedEpoch = identityEpochRef.current;
      const response = (await safeEmit('room:join', {
        userName,
        ticket,
      })) as SocketResponse<RoomSyncData> | null;
      if (!response) {
        return false;
      }
      if (!response.success) {
        handleSocketFailure(response.error, '加入房间失败');
        return false;
      }

      if (!applySyncData(response.data, expectedEpoch)) {
        return false;
      }
      if (response.data.ticket) {
        try {
          localStorage.setItem(STORAGE_KEYS.ticket, response.data.ticket);
        } catch {}
      }
      return true;
    },
    [applySyncData, handleSocketFailure, isConnected, safeEmit],
  );

  const leaveRoom = useCallback(async (): Promise<boolean> => {
    const session = sessionRef.current;
    if (!session) {
      clearAllLocalStorage();
      resetRoomState();
      clearSession();
      return true;
    }

    if (!isConnected) {
      clearAllLocalStorage();
      resetRoomState();
      clearSession();
      return true;
    }

    const response = (await safeEmit('room:leave', {})) as SocketResponse<LeaveRoomData> | null;
    if (!response) {
      return false;
    }
    if (!response.success) {
      handleSocketFailure(response.error, '离开房间失败');
      return false;
    }

    if (response.data.roomClosed && response.data.reason) {
      setError(mapRoomClosedReason(response.data.reason));
    } else {
      setError(null);
    }

    clearAllLocalStorage();
    resetRoomState();
    clearSession();
    return true;
  }, [clearSession, handleSocketFailure, isConnected, resetRoomState, safeEmit]);

  const getOutcomes = useCallback(async (): Promise<WorkshopOutcomes | null> => {
    if (!isConnected) return null;
    const response = (await safeEmit('room:outcomes', {})) as SocketResponse<WorkshopOutcomes> | null;
    return response?.success ? response.data : null;
  }, [isConnected, safeEmit]);

  const endRoom = useCallback(async (): Promise<boolean> => {
    const session = sessionRef.current;
    if (!session) {
      clearAllLocalStorage();
      resetRoomState();
      clearSession();
      return true;
    }

    if (!isConnected) {
      clearAllLocalStorage();
      resetRoomState();
      clearSession();
      return true;
    }

    const response = (await safeEmit('room:end', {})) as SocketResponse<{ closed: boolean }> | null;
    if (!response) {
      return false;
    }
    if (!response.success) {
      handleSocketFailure(response.error, '结束房间失败');
      return false;
    }

    clearAllLocalStorage();
    resetRoomState();
    clearSession();
    return true;
  }, [clearSession, handleSocketFailure, isConnected, resetRoomState, safeEmit]);

  const nextStep = useCallback(async (): Promise<boolean> => {
    const response = (await safeEmit('control:next', {})) as SocketResponse<null> | null;
    if (!response) {
      return false;
    }
    if (!response.success) {
      handleSocketFailure(response.error, '切换步骤失败');
      return false;
    }
    return true;
  }, [handleSocketFailure, safeEmit]);

  const startLive = useCallback(async (): Promise<boolean> => {
    const response = (await safeEmit('control:start-live', {})) as SocketResponse<null> | null;
    if (!response) {
      return false;
    }
    if (!response.success) {
      handleSocketFailure(response.error, '开始播放失败');
      return false;
    }
    return true;
  }, [handleSocketFailure, safeEmit]);

  const returnToSetup = useCallback(async (): Promise<boolean> => {
    const response = (await safeEmit('control:return-setup', {})) as SocketResponse<null> | null;
    if (!response) {
      return false;
    }
    if (!response.success) {
      handleSocketFailure(response.error, '返回编辑页失败');
      return false;
    }
    return true;
  }, [handleSocketFailure, safeEmit]);

  const prevStep = useCallback(async (): Promise<boolean> => {
    const response = (await safeEmit('control:prev', {})) as SocketResponse<null> | null;
    if (!response) {
      return false;
    }
    if (!response.success) {
      handleSocketFailure(response.error, '切换步骤失败');
      return false;
    }
    return true;
  }, [handleSocketFailure, safeEmit]);

  const updatePageContent = useCallback(
    async (pageId: string, content: PageContent | null): Promise<boolean> => {
      const response = (await safeEmit('page:update', {
        pageId,
        content,
      })) as SocketResponse<RoomSyncData> | null;
      if (!response) {
        return false;
      }
      if (!response.success) {
        handleSocketFailure(response.error, '更新页面内容失败');
        return false;
      }
      return true;
    },
    [handleSocketFailure, safeEmit],
  );

  const updatePages = useCallback(
    async (nextPages: MeetingPageDefinition[]): Promise<boolean> => {
      const response = (await safeEmit('pages:update', {
        pages: nextPages,
      })) as SocketResponse<RoomSyncData> | null;
      if (!response) {
        return false;
      }
      if (!response.success) {
        handleSocketFailure(response.error, '更新页面顺序失败');
        return false;
      }
      return true;
    },
    [handleSocketFailure, safeEmit],
  );

  const importLayoutTemplate = useCallback(
    async (template: LayoutTemplate): Promise<boolean> => {
      const response = (await safeEmit('layout:import', { template })) as SocketResponse<RoomSyncData> | null;
      if (!response) {
        return false;
      }
      if (!response.success) {
        handleSocketFailure(response.error, '导入编排模板失败');
        return false;
      }
      return true;
    },
    [handleSocketFailure, safeEmit],
  );

  const submitMyWork = useCallback(
    async (pageId: string, url: string, description: string): Promise<boolean> => {
      const response = (await safeEmit('work:submit', {
        pageId,
        url,
        description,
      })) as SocketResponse<RoomSyncData> | null;
      if (!response) {
        return false;
      }
      if (!response.success) {
        handleSocketFailure(response.error, '提交作品失败');
        return false;
      }
      return true;
    },
    [handleSocketFailure, safeEmit],
  );

  const revertUploadedImage = useCallback(
    async (url: string): Promise<void> => {
      const normalizedUrl = typeof url === 'string' ? url.trim() : '';
      if (!normalizedUrl) {
        return;
      }
      const response = (await safeEmit('upload:revert', {
        url: normalizedUrl,
      })) as SocketResponse<{ reverted: boolean }> | null;
      if (!response || !response.success) {
        return;
      }
    },
    [safeEmit],
  );

  const kickParticipant = useCallback(
    async (targetUserId: string): Promise<boolean> => {
      const response = (await safeEmit('room:kick', {
        userId: targetUserId,
      })) as SocketResponse<{ kickedUserId: string }> | null;
      if (!response) {
        return false;
      }
      if (!response.success) {
        handleSocketFailure(response.error, '移出参与者失败');
        return false;
      }
      return true;
    },
    [handleSocketFailure, safeEmit],
  );

  useEffect(() => {
    const onConnect = () => {
      setIsConnected(true);
      if (sessionRef.current) {
        void reconnectWithSession();
      }
    };

    const onDisconnect = () => {
      setIsConnected(false);
    };

    const onStateSync = (data: StateSyncEvent) => {
      setOpenCheckInRound(data.openCheckInRound);
      setLab(data.lab);
      setPeer(data.peer);
      setParticipants(data.participants);
      setHostId(data.hostId);
      setPhase(data.phase);
      setCurrentStep(data.currentStep);
      setPages(data.pages);
    };

    // 内容增量同步：仅应用变更的页面，避免大画布全量重建
    const onContentUpdate = (data: ContentUpdateEvent) => {
      const entries = Array.isArray(data?.entries) ? data.entries : [];
      if (entries.length === 0) {
        return;
      }
      setPageContents((prev) => {
        const next = new Map(prev);
        for (const [pageId, content] of entries) {
          if (!pageId) {
            continue;
          }
          if (content === null) {
            next.delete(pageId);
          } else {
            next.set(pageId, content);
          }
        }
        return next;
      });
    };

    const onContentReset = (data: ContentResetEvent) => {
      setPageContents(new Map(data?.pageContents ?? []));
    };

    let rateLimitedNotifiedAt = 0;
    const onRateLimited = () => {
      const now = Date.now();
      if (now - rateLimitedNotifiedAt < 5_000) {
        return;
      }
      rateLimitedNotifiedAt = now;
      setError('操作过于频繁，请稍后再试');
    };

    const onKicked = () => {
      clearAllLocalStorage();
      resetRoomState();
      clearSession();
      setError('你已被主持人移出房间');
    };

    const onRoomClosed = (data: { reason: string }) => {
      clearAllLocalStorage();
      resetRoomState();
      clearSession();
      setError(mapRoomClosedReason(data.reason));
    };

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('state:sync', onStateSync);
    socket.on('content:update', onContentUpdate);
    socket.on('content:reset', onContentReset);
    socket.on('rate:limited', onRateLimited);
    socket.on('room:kicked', onKicked);
    socket.on('room:closed', onRoomClosed);

    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('state:sync', onStateSync);
      socket.off('content:update', onContentUpdate);
      socket.off('content:reset', onContentReset);
      socket.off('rate:limited', onRateLimited);
      socket.off('room:kicked', onKicked);
      socket.off('room:closed', onRoomClosed);
    };
  }, [clearSession, reconnectWithSession, resetRoomState, socket]);

  useEffect(() => {
    if (isConnected && sessionRef.current) {
      void reconnectWithSession();
    } else if (!sessionRef.current) {
      setIsReconnecting(false);
    }
  }, [isConnected, reconnectWithSession]);

  const value: MeetingContextType = {
    roomCode,
    title,
    participants,
    hostId,
    phase,
    currentStep,
    pages,
    pageContents,
    myUserId,
    myRole,
    myTicket,
    openCheckInRound,
    answeredCheckInRound,
    peer,
    lab,
    answeredPeer,
    recordPeerAnswer: setAnsweredPeer,
    recordCheckInAnswer: setAnsweredCheckInRound,
    isConnected,
    isReconnecting,
    error,
    createRoom,
    joinRoom,
    leaveRoom,
    endRoom,
    getOutcomes,
    startLive,
    returnToSetup,
    prevStep,
    nextStep,
    updatePageContent,
    updatePages,
    importLayoutTemplate,
    submitMyWork,
    revertUploadedImage,
    kickParticipant,
    clearError,
  };

  return <MeetingContext.Provider value={value}>{children}</MeetingContext.Provider>;
}

export function useMeeting(): MeetingContextType {
  const context = useContext(MeetingContext);
  if (!context) {
    throw new Error('useMeeting must be used within a MeetingProvider');
  }
  return context;
}

function mapRoomClosedReason(reason: string): string {
  if (reason === 'HOST_ENDED') {
    return '主持人已结束房间';
  }
  if (reason === 'HOST_LEFT') {
    return '主持人已离开，房间已关闭';
  }
  if (reason === 'HOST_TIMEOUT') {
    return '主持人离线超时，房间已关闭';
  }
  if (reason === 'SERVER_SHUTDOWN') {
    return '服务器已关闭，房间结束';
  }
  return '房间已关闭';
}
