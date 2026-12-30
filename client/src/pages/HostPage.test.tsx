// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HostPage } from './HostPage';
import { STORAGE_KEYS } from '../context/storage';

const meeting = vi.hoisted(() => ({
  leaveRoom: vi.fn(),
  endRoom: vi.fn(),
  isConnected: true,
  getOutcomes: vi.fn(),
  phase: 'live',
  returnToSetup: vi.fn(),
  pages: [],
  currentStep: 0,
  myTicket: '',
  roomCode: 'ROOM1',
  title: 'LAN 工作坊',
}));

vi.mock('../context/MeetingContext', () => ({ useMeeting: () => meeting }));
vi.mock('../components/TrialLab', () => ({ TrialLab: () => null }));
vi.mock('../components/PeerInstruction', () => ({ PeerLauncher: () => null }));
vi.mock('../components/MeetingStage', () => ({
  MeetingStage: ({ topActions }: { topActions: React.ReactNode }) => <div>{topActions}</div>,
}));
vi.mock('../components/WorkshopCheckIn', () => ({
  HostCheckIn: () => null,
  CheckInExportButton: () => null,
}));
vi.mock('../components/HostControls', () => ({ HostControls: () => null }));
vi.mock('../components/CoCreateReportDialog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../components/CoCreateReportDialog')>()),
  CoCreateReportDialog: () => null,
}));
vi.mock('../components/HostSetupBoard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../components/HostSetupBoard')>()),
  HostSetupBoard: ({ shareAddress }: { shareAddress?: string }) => (
    <div data-testid="share-address">{shareAddress}</div>
  ),
}));

let root: Root | undefined;
let clipboardDescriptor: PropertyDescriptor | undefined;

async function renderHostPage(element: React.ReactNode = <HostPage />) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(element));
  await act(async () => Promise.resolve());
}

function button(label: string): HTMLButtonElement {
  const element = Array.from(document.querySelectorAll('button')).find((item) =>
    item.textContent?.includes(label),
  );
  if (!(element instanceof HTMLButtonElement)) throw new Error(`Missing button ${label}`);
  return element;
}

function buttonByAria(label: string): HTMLButtonElement {
  const element = document.querySelector(`button[aria-label="${label}"]`);
  if (!(element instanceof HTMLButtonElement)) throw new Error(`Missing button ${label}`);
  return element;
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
}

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
  meeting.leaveRoom.mockReset().mockResolvedValue(true);
  meeting.endRoom.mockReset().mockResolvedValue(true);
  meeting.getOutcomes.mockReset();
  meeting.returnToSetup.mockReset();
  meeting.phase = 'live';
  meeting.myTicket = '';
  meeting.isConnected = true;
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

describe('HostPage focused recovery paths', () => {
  it('offers a selected manual Ticket copy when Clipboard API is unavailable', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    meeting.myTicket = 'TKT-HOST-123';
    await renderHostPage();

    const dialog = document.querySelector('dialog[aria-labelledby="host-ticket-title"]');
    expect(dialog).not.toBeNull();
    await click(button('复制 Ticket'));

    const manualCopy = document.querySelector('input[aria-label="手动复制 Ticket"]');
    if (!(manualCopy instanceof HTMLInputElement)) throw new Error('Missing manual copy input');
    expect(manualCopy.value).toBe('TKT-HOST-123');
    expect(manualCopy.selectionStart).toBe(0);
    expect(manualCopy.selectionEnd).toBe(manualCopy.value.length);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('浏览器未允许自动复制');

    await act(async () => {
      dialog!.dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(document.querySelector('dialog')).toBeNull();
    expect(localStorage.getItem(STORAGE_KEYS.ticketAcknowledged)).toBe('TKT-HOST-123');
  });

  it('allows the host to leave a busy close confirmation and restores focus', async () => {
    let finishEnd: ((success: boolean) => void) | undefined;
    meeting.endRoom.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          finishEnd = resolve;
        }),
    );
    await renderHostPage();
    const trigger = buttonByAria('结束房间');
    trigger.focus();
    await click(trigger);

    const dialog = document.querySelector('dialog[aria-labelledby="close-room-title"]');
    expect(dialog).not.toBeNull();
    expect(document.activeElement).toBe(button('返回房间'));
    expect(button('确认结束').disabled).toBe(true);
    const savedConfirmation = document.querySelector('input[type="checkbox"]');
    if (!(savedConfirmation instanceof HTMLInputElement))
      throw new Error('Missing saved-outcome confirmation');
    await click(savedConfirmation);
    expect(button('确认结束').disabled).toBe(false);
    await click(button('确认结束'));
    expect(button('结束中').disabled).toBe(true);
    expect(button('返回房间').disabled).toBe(false);

    await click(button('返回房间'));
    expect(document.querySelector('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    await act(async () => {
      finishEnd?.(true);
      await Promise.resolve();
    });
  });

  it('prefers an injected LAN URL over loopback share addresses', async () => {
    meeting.phase = 'setup';
    await renderHostPage(<HostPage lanUrls={['http://localhost:8090', 'http://192.168.1.20:8090']} />);

    expect(document.querySelector('[data-testid="share-address"]')?.textContent).toBe(
      'http://192.168.1.20:8090',
    );
  });
});
