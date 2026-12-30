// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContentViewer } from './ContentViewer';
import { PageEditor } from './PageEditor';

const canvasMocks = vi.hoisted(() => ({ updateScene: vi.fn(), serializeAsJSON: vi.fn() }));
const meeting = vi.hoisted(() => ({
  pageContents: new Map(),
  updatePageContent: vi.fn(),
  myRole: 'host',
}));

vi.mock('../context/MeetingContext', () => ({ useMeeting: () => meeting }));
vi.mock('@excalidraw/excalidraw', () => ({
  Excalidraw: (props: {
    excalidrawAPI: (api: unknown) => void;
    onChange: (elements: unknown, appState: unknown) => void;
  }) => {
    const appState = { scrollX: 3, scrollY: -2, zoom: { value: 2 }, width: 800, height: 600 };
    const elements = [{ id: 'outside', x: 900, y: -20, width: 30, height: 40, isDeleted: false }];
    const api = {
      getAppState: () => appState,
      getSceneElements: () => elements,
      getFiles: () => ({}),
      updateScene: canvasMocks.updateScene,
    };
    props.excalidrawAPI(api);
    props.onChange(elements, appState);
    return <div>Mock canvas</div>;
  },
  serializeAsJSON: canvasMocks.serializeAsJSON,
}));

let root: Root | undefined;

async function render(element: React.ReactNode) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(element));
  await act(async () => Promise.resolve());
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  canvasMocks.updateScene.mockReset();
  canvasMocks.serializeAsJSON.mockReset().mockReturnValue('{"elements":[]}');
  meeting.pageContents = new Map();
  meeting.updatePageContent.mockReset().mockResolvedValue(true);
  meeting.myRole = 'host';
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

describe('ContentViewer', () => {
  it('shows an empty-state message and page position', async () => {
    await render(<ContentViewer pageId="canvas-1" pageIndex={1} pageTitle="任务说明" totalPages={3} />);
    expect(document.body.textContent).toContain('主持人尚未在本页配置内容');
    expect(document.body.textContent).toContain('第 2 / 3 页');
    expect(document.body.textContent).toContain('任务说明');
  });

  it('locks the scene viewport and constrains out-of-bounds elements', async () => {
    meeting.pageContents = new Map([
      ['canvas-1', { type: 'canvas', content: JSON.stringify({ elements: [] }) }],
    ]);
    await render(<ContentViewer pageId="canvas-1" pageIndex={0} pageTitle="任务说明" totalPages={1} />);
    expect(canvasMocks.updateScene).toHaveBeenCalledWith(
      expect.objectContaining({
        appState: expect.objectContaining({ scrollX: 0, scrollY: 0, zoom: { value: 1 } }),
        elements: [expect.objectContaining({ x: 770, y: 0 })],
      }),
    );
  });
});

describe('PageEditor', () => {
  it('serializes and saves the current canvas before closing', async () => {
    const onClose = vi.fn();
    meeting.pageContents = new Map([
      ['canvas-1', { type: 'canvas', content: JSON.stringify({ elements: [] }) }],
    ]);
    await render(<PageEditor pageId="canvas-1" pageIndex={0} onClose={onClose} />);
    const save = Array.from(document.querySelectorAll('button')).find((item) =>
      item.textContent?.includes('保存画布'),
    );
    await act(async () => save?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(meeting.updatePageContent).toHaveBeenCalledWith('canvas-1', {
      type: 'canvas',
      content: '{"elements":[]}',
    });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('clears content and reports missing canvas initialization', async () => {
    const onClose = vi.fn();
    await render(<PageEditor pageId="canvas-1" pageIndex={0} onClose={onClose} />);
    const clear = Array.from(document.querySelectorAll('button')).find((item) =>
      item.textContent?.includes('清空页面'),
    );
    await act(async () => clear?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(meeting.updatePageContent).toHaveBeenCalledWith('canvas-1', null);
  });

  it('renders nothing for a participant', async () => {
    meeting.myRole = 'participant';
    const container = document.createElement('div');
    root = createRoot(container);
    await act(async () => root!.render(<PageEditor pageId="canvas-1" pageIndex={0} />));
    expect(container.textContent).toBe('');
  });
});
