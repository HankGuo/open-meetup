// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShowcasePage } from './ShowcasePage';
import type { MeetingPageDefinition, User } from '../types';

const meeting = vi.hoisted(() => ({
  participants: [] as User[],
  myRole: 'participant',
  myUserId: 'participant-1',
  myTicket: 'TKT-ABC12345',
  submitMyWork: vi.fn(),
  revertUploadedImage: vi.fn(),
  isConnected: true,
  pages: [] as MeetingPageDefinition[],
  currentStep: 0,
}));

vi.mock('../context/MeetingContext', () => ({ useMeeting: () => meeting }));

const urlPage: MeetingPageDefinition = {
  id: 'url-page',
  kind: 'showcase',
  theme: 3,
  title: '链接作品',
  submissionMode: 'url',
  rankingEnabled: true,
};
const imagePage: MeetingPageDefinition = {
  ...urlPage,
  id: 'image-page',
  title: '图片作品',
  submissionMode: 'image',
};
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;
let root: Root | undefined;

async function renderShowcase() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<ShowcasePage />));
}

function button(label: string): HTMLButtonElement {
  const element = Array.from(document.querySelectorAll('button')).find((item) =>
    item.textContent?.includes(label),
  );
  if (!(element instanceof HTMLButtonElement)) throw new Error(`Missing button ${label}`);
  return element;
}

async function click(label: string) {
  const element = button(label);
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
}

async function changeDescription(value: string) {
  const textarea = document.querySelector('textarea');
  if (!(textarea instanceof HTMLTextAreaElement)) throw new Error('Missing description');
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(textarea, value);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function changeURL(value: string) {
  const input = document.querySelector('#work-url-input');
  if (!(input instanceof HTMLInputElement)) throw new Error('Missing URL input');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function setFile(file: File) {
  const input = document.querySelector('input[type="file"]');
  if (!(input instanceof HTMLInputElement)) throw new Error('Missing file input');
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(URL, {
    createObjectURL: vi.fn(() => 'blob:preview-1'),
    revokeObjectURL: vi.fn(),
  });
  meeting.participants = [
    {
      userId: 'participant-1',
      userName: '体验者',
      role: 'participant',
      joinedAt: 1,
    },
  ];
  meeting.myRole = 'participant';
  meeting.myUserId = 'participant-1';
  meeting.myTicket = 'TKT-ABC12345';
  meeting.submitMyWork.mockReset().mockResolvedValue(true);
  meeting.revertUploadedImage.mockReset().mockResolvedValue(undefined);
  meeting.isConnected = true;
  meeting.pages = [urlPage];
  meeting.currentStep = 0;
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  Object.assign(URL, { createObjectURL: originalCreateObjectURL, revokeObjectURL: originalRevokeObjectURL });
});

describe('ShowcasePage', () => {
  it('renders a read-only host view and an empty gallery', async () => {
    meeting.myRole = 'host';
    await renderShowcase();
    expect(button('仅参与者可提交').disabled).toBe(true);
    expect(document.body.textContent).toContain('暂时没人上传');
    expect((document.querySelector('#work-url-input') as HTMLInputElement).disabled).toBe(true);
  });

  it('validates descriptions and HTTP URLs, then submits and resets on page changes', async () => {
    meeting.pages = [urlPage, { ...urlPage, id: 'second-page' }];
    await renderShowcase();
    await click('提交内容');
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('请填写一句话描述');
    await changeDescription('本地示例');
    await changeURL('javascript:alert(1)');
    await click('提交内容');
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('请输入有效的 http/https 链接');
    await changeURL(' http://192.168.1.20:8080/demo-work.html ');
    await click('提交内容');
    expect(meeting.submitMyWork).toHaveBeenCalledWith(
      'url-page',
      'http://192.168.1.20:8080/demo-work.html',
      '本地示例',
    );

    meeting.currentStep = 1;
    await act(async () => root!.render(<ShowcasePage />));
    expect(document.querySelector('textarea')?.textContent).toBe('');
    expect((document.querySelector('#work-url-input') as HTMLInputElement).value).toBe('');
  });

  it('rejects invalid image types, SVG and oversized files before uploading', async () => {
    meeting.pages = [imagePage];
    await renderShowcase();
    await changeDescription('图片作品');
    await setFile(new File(['text'], 'notes.txt', { type: 'text/plain' }));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('仅支持 PNG');
    await setFile(new File(['<svg/>'], 'vector.svg', { type: 'image/svg+xml' }));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('仅支持 PNG');
    await setFile(new File([new Uint8Array(4_000_001)], 'large.png', { type: 'image/png' }));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('图片体积不能超过 4MB');
    await click('提交内容');
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('请先上传图片后再提交');
    expect(meeting.submitMyWork).not.toHaveBeenCalled();
  });

  it('allows only one in-flight upload and revokes the previous object URL on replacement', async () => {
    meeting.pages = [imagePage];
    let resolveUpload: ((value: { ok: boolean; json: () => Promise<{ url: string }> }) => void) | undefined;
    const fetcher = vi.fn().mockImplementation(
      () =>
        new Promise<{ ok: boolean; json: () => Promise<{ url: string }> }>((resolve) => {
          resolveUpload = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetcher);
    await renderShowcase();
    await changeDescription('去重上传');
    const first = new File(['first'], 'first.png', { type: 'image/png' });
    await setFile(first);
    expect(document.querySelector('img[alt="待提交图片预览"]')).not.toBeNull();

    const submit = button('提交内容');
    await act(async () => {
      submit.click();
      submit.click();
      await Promise.resolve();
    });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(submit.disabled).toBe(true);
    expect((document.querySelector('textarea') as HTMLTextAreaElement).disabled).toBe(true);
    expect((document.querySelector('input[type="file"]') as HTMLInputElement).disabled).toBe(true);
    await act(async () => {
      resolveUpload?.({ ok: true, json: async () => ({ url: '/uploads/room-1/first.png' }) });
      await Promise.resolve();
    });
    expect(meeting.submitMyWork).toHaveBeenCalledOnce();

    await setFile(new File(['second'], 'second.png', { type: 'image/png' }));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview-1');
  });

  it('cancels and reverts a stale upload when the current page changes', async () => {
    meeting.pages = [imagePage, { ...imagePage, id: 'other-page' }];
    let resolveUpload: ((value: { ok: boolean; json: () => Promise<{ url: string }> }) => void) | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(
        () =>
          new Promise<{ ok: boolean; json: () => Promise<{ url: string }> }>((resolve) => {
            resolveUpload = resolve;
          }),
      ),
    );
    await renderShowcase();
    await changeDescription('过期上传');
    await setFile(new File(['image'], 'old.png', { type: 'image/png' }));
    await click('提交内容');
    meeting.currentStep = 1;
    await act(async () => root!.render(<ShowcasePage />));
    await act(async () => {
      resolveUpload?.({ ok: true, json: async () => ({ url: '/uploads/room-1/old.png' }) });
      await Promise.resolve();
    });

    expect(meeting.revertUploadedImage).toHaveBeenCalledWith('/uploads/room-1/old.png');
    expect(meeting.submitMyWork).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('页面已切换，本次上传已取消');
  });

  it('surfaces an upload failure without submitting work', async () => {
    meeting.pages = [imagePage];
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) }));
    await renderShowcase();
    await changeDescription('失败上传');
    await setFile(new File(['fake'], 'fake.png', { type: 'image/png' }));
    await click('提交内容');
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('图片上传失败，请稍后重试');
    expect(meeting.submitMyWork).not.toHaveBeenCalled();
  });

  it('reverts a newly uploaded asset when the final work submission fails', async () => {
    meeting.pages = [imagePage];
    meeting.submitMyWork.mockResolvedValue(false);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ url: '/uploads/room-1/new.png' }) }),
    );
    await renderShowcase();
    await changeDescription('必须回滚');
    await setFile(new File(['image'], 'new.png', { type: 'image/png' }));
    await click('提交内容');
    expect(meeting.revertUploadedImage).toHaveBeenCalledWith('/uploads/room-1/new.png');
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('提交失败，请稍后重试');
  });

  it('opens and closes an accessible image preview', async () => {
    meeting.pages = [imagePage];
    meeting.participants = [
      {
        userId: 'participant-1',
        userName: '体验者',
        role: 'participant',
        joinedAt: 1,
        works: {
          'image-page': { url: '/uploads/room-1/work.png', description: '已提交作品', updatedAt: 1 },
        },
      },
    ];
    await renderShowcase();
    expect(document.querySelector('button.showcase-work-card--submitted')).not.toBeNull();
    await act(async () => {
      document
        .querySelector('button.showcase-work-card--submitted')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(document.body.textContent).toContain('体验者 的提交内容');
    await act(async () => {
      document
        .querySelector('button[aria-label="关闭作品预览"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(document.body.textContent).not.toContain('体验者 的提交内容');
  });
});
