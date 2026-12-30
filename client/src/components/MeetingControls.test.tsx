// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HostControls } from './HostControls';
import { MeetingStage } from './MeetingStage';

const meeting = vi.hoisted(() => ({
  currentStep: 0,
  prevStep: vi.fn(),
  nextStep: vi.fn(),
  isConnected: true,
  pages: [
    { id: 'canvas-1', kind: 'canvas', theme: 1, title: '' },
    { id: 'showcase-1', kind: 'showcase', theme: 3, title: '作品墙', submissionMode: 'url' },
  ],
}));

vi.mock('../context/MeetingContext', () => ({ useMeeting: () => meeting }));
vi.mock('./ParticipantRosterBar', () => ({
  ParticipantRosterBar: ({ topActions }: { topActions?: React.ReactNode }) => <div>{topActions}</div>,
}));
vi.mock('./ContentViewer', () => ({
  ContentViewer: ({ pageTitle, totalPages }: { pageTitle: string; totalPages: number }) => (
    <div>{`${pageTitle} / ${totalPages}`}</div>
  ),
}));
vi.mock('./ShowcasePage', () => ({ ShowcasePage: () => <div>Showcase content</div> }));

let root: Root | undefined;

async function render(element: React.ReactNode) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(element));
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  meeting.currentStep = 0;
  meeting.isConnected = true;
  meeting.prevStep.mockReset();
  meeting.nextStep.mockReset();
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

describe('HostControls', () => {
  it('enforces page boundaries and invokes navigation', async () => {
    await render(<HostControls />);
    expect(document.querySelector('button[aria-label="上一页"]')?.hasAttribute('disabled')).toBe(true);
    expect(document.querySelector('button[aria-label="下一页"]')?.hasAttribute('disabled')).toBe(false);
    await act(async () =>
      document
        .querySelector('button[aria-label="下一页"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true })),
    );
    expect(meeting.nextStep).toHaveBeenCalledOnce();

    meeting.currentStep = 1;
    await act(async () => root!.render(<HostControls />));
    expect(document.querySelector('button[aria-label="上一页"]')?.hasAttribute('disabled')).toBe(false);
    expect(document.querySelector('button[aria-label="下一页"]')?.hasAttribute('disabled')).toBe(true);
    await act(async () =>
      document
        .querySelector('button[aria-label="上一页"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true })),
    );
    expect(meeting.prevStep).toHaveBeenCalledOnce();
  });

  it('disables navigation while disconnected', async () => {
    meeting.isConnected = false;
    await render(<HostControls />);
    expect(document.querySelector('button[aria-label="上一页"]')?.hasAttribute('disabled')).toBe(true);
    expect(document.querySelector('button[aria-label="下一页"]')?.hasAttribute('disabled')).toBe(true);
  });
});

describe('MeetingStage', () => {
  it('renders canvas with a default title and injected actions', async () => {
    await render(
      <MeetingStage topActions={<button>Host action</button>} beforeContent={<div>Before</div>} />,
    );
    expect(document.body.textContent).toContain('Host action');
    expect(document.body.textContent).toContain('Before');
    expect(document.body.textContent).toContain('自由画布 / 2');
  });

  it('renders showcase content and a loading state for missing pages', async () => {
    meeting.currentStep = 1;
    await render(<MeetingStage />);
    expect(document.body.textContent).toContain('Showcase content');
    meeting.currentStep = 9;
    await act(async () => root!.render(<MeetingStage />));
    expect(document.body.textContent).toContain('内容加载中...');
  });
});
