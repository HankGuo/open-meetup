import {
  MeetingPageDefinition,
  MeetingPhase,
  MeetingStatus,
  PageContent,
  PublicParticipant,
  Room,
  RoomParticipant,
  RoomStateSync,
} from './types';
import { badge } from './lab';
import { LabBadge } from './labProtocol';
import { currentPeer, peerView, PeerView } from './peer';
import { getOpenCheckIn } from './checkIn';
import { cloneParticipantWorks } from './roomManager.validation';

export function buildPublicRoomSnapshot(room: Room): {
  title: string;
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
} {
  return {
    title: room.title,
    status: room.status,
    phase: room.phase,
    currentStep: room.currentStep,
    hostId: room.hostId,
    openCheckInRound: getOpenCheckIn(room)?.round ?? null,
    lab: badge(room.lab),
    peer: peerView(currentPeer(room.peerRounds)),
    participants: getPublicParticipants(room),
    pages: room.pages,
    pageContents: Array.from(room.pageContents.entries()),
  };
}

export function toRoomStateSync(room: Room, me: RoomParticipant): RoomStateSync {
  const syncData: RoomStateSync = {
    title: room.title,
    participants: getPublicParticipants(room),
    hostId: room.hostId,
    openCheckInRound: getOpenCheckIn(room)?.round ?? null,
    lab: badge(room.lab),
    peer: peerView(currentPeer(room.peerRounds)),
    status: room.status,
    phase: room.phase,
    currentStep: room.currentStep,
    pages: room.pages,
    userId: me.userId,
    userRole: me.role,
    sessionId: me.sessionId,
    ticket: me.ticket,
    answeredCheckInRound: me.answeredCheckInRound ?? null,
    answeredPeer: me.answeredPeer ?? null,
  };

  if (room.pageContents.size > 0) {
    syncData.pageContents = Array.from(room.pageContents.entries());
  }

  return syncData;
}

function getPublicParticipants(room: Room): PublicParticipant[] {
  return Array.from(room.participants.values())
    .map((participant) => toPublicParticipant(participant))
    .sort((a, b) => {
      if (a.role === b.role) {
        return a.joinedAt - b.joinedAt;
      }
      return a.role === 'host' ? -1 : 1;
    });
}

export function toPublicParticipant(participant: RoomParticipant): PublicParticipant {
  return {
    userId: participant.userId,
    userName: participant.userName,
    role: participant.role,
    joinedAt: participant.joinedAt,
    works: cloneParticipantWorks(participant.works),
  };
}
