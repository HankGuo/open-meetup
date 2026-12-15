import type { CheckInChoice, Room } from './types';

export const MAX_CHECK_IN_ROUNDS = 20;

export function isCheckInChoice(value: unknown): value is CheckInChoice {
  return value === 'ready' || value === 'moreTime' || value === 'help';
}

export function getOpenCheckIn(room: Room) {
  const last = room.checkIns[room.checkIns.length - 1];
  return last?.open ? last : undefined;
}
