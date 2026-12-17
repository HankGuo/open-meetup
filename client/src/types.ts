import type { LabBadge } from '../../server/src/labProtocol';
export type UserRole = 'host' | 'participant';
export type MeetingPhase = 'setup' | 'live';

export interface ParticipantWorkSubmission {
  url: string;
  description: string;
  updatedAt: number;
}

export type ParticipantWorks = Record<string, ParticipantWorkSubmission>;

export interface PageContent {
  type: 'canvas' | 'image' | 'url' | 'html' | 'markdown';
  content: string;
}

export type MeetingPageTheme = 1 | 3;
export type PageSubmissionMode = 'url' | 'image';
export type MeetingPageKind = 'canvas' | 'showcase';

export interface MeetingPageDefinition {
  id: string;
  theme: MeetingPageTheme;
  kind: MeetingPageKind;
  title: string;
  submissionMode?: PageSubmissionMode;
  rankingEnabled?: boolean;
}

export interface LayoutTemplate {
  version: number;
  pages: MeetingPageDefinition[];
  pageContents?: Array<[string, PageContent]>;
  exportedAt?: string;
  /** 以下为模板元数据：服务端会忽略，仅用于模板库展示 */
  name?: string;
  app?: string;
}

export interface User {
  userId: string;
  userName: string;
  role: UserRole;
  joinedAt: number;
  works?: ParticipantWorks;
}

export interface RoomState {
  roomCode: string;
  title: string;
  participants: User[];
  hostId: string;
  phase: MeetingPhase;
  currentStep: number;
  pages: MeetingPageDefinition[];
  pageContents: Map<string, PageContent>;
}

export interface SessionCredentials {
  userId: string;
  sessionId: string;
}

export interface PeerView {
  id: number;
  prompt: string;
  options: string[];
  stage: 'first' | 'discuss' | 'second' | 'reveal';
  comparison?: { first: number[]; second: number[] } | null;
}

export interface MeetingContextType extends RoomState {
  myUserId: string;
  myRole: UserRole;
  myTicket: string;
  openCheckInRound: number | null;
  lab: LabBadge | null;
  peer: PeerView | null;
  answeredPeer: string | null;
  recordPeerAnswer: (ballot: string) => void;
  answeredCheckInRound: number | null;
  recordCheckInAnswer: (round: number) => void;
  isConnected: boolean;
  isReconnecting: boolean;
  error: string | null;

  createRoom: (
    userName: string,
    title: string,
    password: string,
    participantLimit: number,
  ) => Promise<boolean>;
  joinRoom: (userName: string, ticket?: string) => Promise<boolean>;
  leaveRoom: () => Promise<boolean>;
  endRoom: () => Promise<boolean>;
  getOutcomes: () => Promise<WorkshopOutcomes | null>;
  startLive: () => Promise<boolean>;
  returnToSetup: () => Promise<boolean>;
  nextStep: () => Promise<boolean>;
  prevStep: () => Promise<boolean>;
  updatePageContent: (pageId: string, content: PageContent | null) => Promise<boolean>;
  updatePages: (pages: MeetingPageDefinition[]) => Promise<boolean>;
  importLayoutTemplate: (template: LayoutTemplate) => Promise<boolean>;
  submitMyWork: (pageId: string, url: string, description: string) => Promise<boolean>;
  revertUploadedImage: (url: string) => Promise<void>;
  kickParticipant: (targetUserId: string) => Promise<boolean>;
  clearError: () => void;
}

/** Room-lifetime counters, never participant identifiers or user-provided text. */
export interface WorkshopOutcomes {
  joinedSessions: number;
  submittingSessions: number;
  urlSubmissions: number;
  imageSubmissions: number;
}

export type CheckInChoice = 'ready' | 'moreTime' | 'help';

export interface CheckInRound {
  round: number;
  open: boolean;
  ready: number;
  moreTime: number;
  help: number;
}

export interface CoCreateConfigStatus {
  configured: boolean;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
}

export interface CoCreateSubmissionItem {
  pageId: string;
  pageTitle: string;
  userName: string;
  url: string;
  description: string;
  updatedAt: number;
}

export interface CoCreateCluster {
  title: string;
  keywords: string[];
  summary: string;
  count: number;
  items: CoCreateSubmissionItem[];
}

export interface CoCreateSummary {
  mode: 'llm_streaming' | 'offline_fallback';
  model?: string;
  fallbackReason?: string;
  generatedAt: number;
  totalSubmissions: number;
  summary: string;
  highlights: string[];
  tags: Array<{ tag: string; count: number }>;
  clusters: CoCreateCluster[];
}
