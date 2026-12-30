// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HostSetupBoard, isLoopbackShareAddress } from './HostSetupBoard';
import { buildTemplateZip, readTemplateZip } from '../utils/templateIO';
import { listTemplates, saveTemplate } from '../utils/templateLibrary';
import type { MeetingPageDefinition, PageContent } from '../types';

const meeting = vi.hoisted(() => ({
  pages: [] as MeetingPageDefinition[],
  pageContents: new Map<string, PageContent>(),
  updatePages: vi.fn(),
  importLayoutTemplate: vi.fn(),
  startLive: vi.fn(),
  isConnected: true,
  myTicket: '',
  error: null,
  clearError: vi.fn(),
}));

vi.mock('../context/MeetingContext', () => ({ useMeeting: () => meeting }));
vi.mock('./PageEditor', () => ({ PageEditor: () => null }));
vi.mock('./TemplateImportDialog', () => ({ TemplateImportDialog: () => null }));
vi.mock('./TemplateLibraryDialog', () => ({ TemplateLibraryDialog: () => null }));
vi.mock('../utils/templateIO', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/templateIO')>()),
  buildTemplateZip: vi.fn(),
  readTemplateZip: vi.fn(),
}));
vi.mock('../utils/templateLibrary', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/templateLibrary')>()),
  listTemplates: vi.fn(),
  saveTemplate: vi.fn(),
}));

let root: Root | undefined;

async function renderBoard(element: React.ReactNode) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(element));
}

function button(label: string): HTMLButtonElement {
  const element = Array.from(document.querySelectorAll('button')).find((item) =>
    item.textContent?.includes(label),
  );
  if (!(element instanceof HTMLButtonElement)) throw new Error(`Missing button ${label}`);
  return element;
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
  meeting.pages = [];
  meeting.pageContents = new Map();
  meeting.isConnected = true;
  meeting.error = null;
  meeting.updatePages.mockReset().mockResolvedValue(true);
  meeting.importLayoutTemplate.mockReset().mockResolvedValue(true);
  meeting.startLive.mockReset().mockResolvedValue(true);
  vi.mocked(buildTemplateZip).mockReset();
  vi.mocked(readTemplateZip).mockReset();
  vi.mocked(listTemplates).mockReset().mockResolvedValue([]);
  vi.mocked(saveTemplate).mockReset();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:template'), revokeObjectURL: vi.fn() });
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

describe('HostSetupBoard LAN and dialog recovery', () => {
  it('warns about loopback URLs and exposes a manual address copy fallback', async () => {
    await renderBoard(
      <HostSetupBoard
        shareAddress="http://127.0.0.1:8090"
        shareAddressCopyFailed
        onCopyShareAddress={() => {}}
      />,
    );

    expect(document.body.textContent).toContain('这是 Loopback 本机地址，手机无法通过');
    const manualCopy = document.querySelector('input[aria-label="手动复制访问地址"]');
    if (!(manualCopy instanceof HTMLInputElement)) throw new Error('Missing manual address input');
    expect(manualCopy.value).toBe('http://127.0.0.1:8090');
    expect(manualCopy.selectionEnd).toBe(manualCopy.value.length);
    expect(isLoopbackShareAddress('http://[::1]:8090')).toBe(true);
    expect(isLoopbackShareAddress('http://192.168.1.20:8090')).toBe(false);
  });

  it('uses a named native dialog with initial focus, Escape, and focus restoration', async () => {
    await renderBoard(<HostSetupBoard />);
    const trigger = button('新增互动页');
    trigger.focus();
    await act(async () => {
      trigger.click();
      await Promise.resolve();
    });

    const dialog = document.querySelector('dialog[aria-labelledby="create-showcase-title"]');
    expect(dialog).not.toBeNull();
    expect(document.activeElement).toBe(document.querySelector('input[placeholder="默认：互动页 N"]'));

    await act(async () => {
      dialog!.dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(document.querySelector('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('requires page deletion confirmation and restores the page when saving fails', async () => {
    meeting.pages = [{ id: 'canvas-1', kind: 'canvas', theme: 1, title: '原型画布' }];
    meeting.updatePages.mockResolvedValue(false);
    await renderBoard(<HostSetupBoard />);
    const remove = document.querySelector('button[aria-label="删除页面：原型画布"]');
    if (!(remove instanceof HTMLButtonElement)) throw new Error('Missing named page deletion button');
    await act(async () => remove.click());
    expect(meeting.updatePages).not.toHaveBeenCalled();
    await act(async () => {
      button('确认删除').click();
      await Promise.resolve();
    });
    expect(meeting.updatePages).toHaveBeenCalledWith([]);
    const restoredTitle = document.querySelector('[role="button"] input');
    if (!(restoredTitle instanceof HTMLInputElement)) throw new Error('Missing restored page title');
    expect(restoredTitle.value).toBe('原型画布');
    expect(document.querySelector('dialog')).toBeNull();
  });

  it('creates an image showcase with ranking disabled and starts the saved flow', async () => {
    await renderBoard(<HostSetupBoard />);
    await act(async () => button('新增互动页').click());
    const title = document.querySelector('input[placeholder="默认：互动页 N"]');
    if (!(title instanceof HTMLInputElement)) throw new Error('Missing showcase title');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(title, '手机作品互测');
      title.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => button('图片上传').click());
    const ranking = document.querySelector('input[type="checkbox"]');
    if (!(ranking instanceof HTMLInputElement)) throw new Error('Missing ranking setting');
    await act(async () => ranking.click());
    await act(async () => {
      button('确认新增').click();
      await Promise.resolve();
    });
    expect(meeting.updatePages).toHaveBeenCalledWith([
      expect.objectContaining({
        kind: 'showcase',
        title: '手机作品互测',
        submissionMode: 'image',
        rankingEnabled: false,
      }),
    ]);
    await act(async () => {
      button('开始播放').click();
      await Promise.resolve();
    });
    expect(meeting.startLive).toHaveBeenCalledOnce();
  });

  it('reports a downloaded ZIP separately from template-library persistence failure', async () => {
    meeting.pages = [{ id: 'canvas-1', kind: 'canvas', theme: 1, title: '原型画布' }];
    vi.mocked(buildTemplateZip).mockResolvedValue({ blob: new Blob(['zip']), assetCount: 1 });
    vi.mocked(saveTemplate).mockResolvedValue(null);
    await renderBoard(<HostSetupBoard />);
    await act(async () => button('导出模板').click());
    await act(async () => {
      button('导出 ZIP').click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.body.textContent).toContain('ZIP 已下载，但模板库保存失败');
    expect(document.querySelector('dialog')).toBeNull();
  });

  it('surfaces template-library and ZIP parsing errors', async () => {
    vi.mocked(listTemplates).mockRejectedValue(new Error('indexeddb denied'));
    vi.mocked(readTemplateZip).mockRejectedValue(new Error('模板 ZIP 已损坏'));
    await renderBoard(<HostSetupBoard />);
    await act(async () => {
      button('模板库').click();
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain('模板库读取失败');
    const fileInput = document.querySelector('input[type="file"]');
    if (!(fileInput instanceof HTMLInputElement)) throw new Error('Missing template input');
    Object.defineProperty(fileInput, 'files', {
      configurable: true,
      value: [new File(['broken'], 'broken.zip', { type: 'application/zip' })],
    });
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain('模板 ZIP 已损坏');
  });
});
