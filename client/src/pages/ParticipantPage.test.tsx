// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ParticipantPage } from './ParticipantPage';
import { STORAGE_KEYS } from '../context/storage';

const meeting = vi.hoisted(() => ({
  leaveRoom: vi.fn(),
  phase: 'setup',
  title: 'LAN 工作坊',
  myTicket: 'TKT-PARTICIPANT-123',
  peer: null,
  openCheckInRound: null,
}));

vi.mock('../context/MeetingContext', () => ({ useMeeting: () => meeting }));
vi.mock('../components/TrialLab', () => ({ TrialLab: () => null }));
vi.mock('../components/PeerInstruction', () => ({ ParticipantPeer: () => null }));
vi.mock('../components/MeetingStage', () => ({ MeetingStage: () => null }));
vi.mock('../components/WorkshopCheckIn', () => ({ ParticipantCheckIn: () => null }));

let root: Root | undefined;
let clipboardDescriptor: PropertyDescriptor | undefined;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(HTMLDialogElement.prototype, {
    showModal: vi.fn(function (this: HTMLDialogElement) {
      this.open = true;
    }),
    close: vi.fn(function (this: HTMLDialogElement) {
      this.open = false;
    }),
  });
  localStorage.clear();
  clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
  localStorage.clear();
  if (clipboardDescriptor) {
    Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
  } else {
    Reflect.deleteProperty(navigator, 'clipboard');
  }
});

describe('ParticipantPage ticket recovery', () => {
  it('shows manual copy after clipboard rejection and dismisses accessibly with Escape', async () => {
    const writeText = vi.fn().mockRejectedValue(new DOMException('Denied', 'NotAllowedError'));
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root!.render(<ParticipantPage />));

    const dialog = document.querySelector('dialog[aria-labelledby="participant-ticket-title"]');
    expect(dialog).not.toBeNull();
    const copy = Array.from(document.querySelectorAll('button')).find((item) =>
      item.textContent?.includes('复制 Ticket'),
    );
    if (!(copy instanceof HTMLButtonElement)) throw new Error('Missing copy button');
    await act(async () => {
      copy.click();
      await Promise.resolve();
    });

    expect(writeText).toHaveBeenCalledWith('TKT-PARTICIPANT-123');
    const manualCopy = document.querySelector('input[aria-label="手动复制 Ticket"]');
    if (!(manualCopy instanceof HTMLInputElement)) throw new Error('Missing manual copy input');
    expect(manualCopy.value).toBe('TKT-PARTICIPANT-123');
    expect(manualCopy.selectionEnd).toBe(manualCopy.value.length);

    await act(async () => {
      dialog!.dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(document.querySelector('dialog')).toBeNull();
    expect(localStorage.getItem(STORAGE_KEYS.ticketAcknowledged)).toBe('TKT-PARTICIPANT-123');
  });
});
