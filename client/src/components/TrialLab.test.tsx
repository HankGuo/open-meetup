// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TrialLab } from './TrialLab';
import { request } from '../checkIn';
import type { LabView } from '../../../server/src/labProtocol';

const meeting = vi.hoisted(() => ({
  myUserId: 'participant-1',
  myRole: 'participant',
  lab: null as LabView | null,
  openCheckInRound: 2 as number | null,
  peer: { id: 1, stage: 'first', prompt: '', options: [], comparison: null } as {
    id: number;
    stage: string;
    prompt: string;
    options: string[];
    comparison: null;
  } | null,
  isConnected: true,
}));

vi.mock('../context/MeetingContext', () => ({ useMeeting: () => meeting }));
vi.mock('../checkIn', () => ({ request: vi.fn() }));

const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;
const originalCreateElement = document.createElement.bind(document);
const baseView: LabView = {
  round: 1,
  stage: 'trial',
  brief: '让邻桌独立完成报销单',
  target: 1,
  own: { number: 1, station: '窗边 1 桌', goal: '做报销单', expected: '金额可核对' },
  work: [
    {
      id: 7,
      mission: { number: 2, station: '窗边 2 桌', goal: '导出 PDF', expected: '日期正确' },
    },
  ],
};
let root: Root | undefined;

async function renderLab() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<TrialLab />));
}

async function click(label: string) {
  const button = Array.from(document.querySelectorAll('button')).find(
    (item) => item.textContent?.includes(label) || item.getAttribute('aria-label')?.includes(label),
  );
  if (!(button instanceof HTMLButtonElement)) throw new Error(`Missing button ${label}`);
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
}

async function fillLabel(labelText: string, value: string) {
  const label = Array.from(document.querySelectorAll('label')).find((item) =>
    item.textContent?.includes(labelText),
  );
  const control = label?.querySelector('input, textarea');
  if (!(control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement)) {
    throw new Error(`Missing control ${labelText}`);
  }
  const prototype =
    control instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  await act(async () => {
    setter?.call(control, value);
    control.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(HTMLDialogElement.prototype, { showModal: vi.fn(), close: vi.fn() });
  Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:lab-notes'), revokeObjectURL: vi.fn() });
  vi.spyOn(document, 'createElement').mockImplementation((tagName) => {
    const element = originalCreateElement(tagName);
    if (tagName === 'a') {
      element.click = vi.fn();
      element.remove = vi.fn();
    }
    return element;
  });
  localStorage.clear();
  meeting.myRole = 'participant';
  meeting.lab = baseView;
  meeting.openCheckInRound = 2;
  meeting.isConnected = true;
  vi.mocked(request).mockReset();
  vi.mocked(request).mockResolvedValue(baseView);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
  localStorage.clear();
  Object.assign(URL, { createObjectURL: originalCreateObjectURL, revokeObjectURL: originalRevokeObjectURL });
  vi.restoreAllMocks();
});

describe('TrialLab', () => {
  it('keeps a closed lab available during another activity and allows personal export', async () => {
    const closedView: LabView = {
      ...baseView,
      stage: 'closed',
      inbox: [
        {
          id: 7,
          trial: { verdict: 'stuck', observation: '导出失败' },
          change: '增加保存对话框',
          retest: { verdict: 'done', observation: '已导出' },
        },
      ],
    };
    meeting.lab = closedView;
    vi.mocked(request).mockResolvedValue(closedView);
    await renderLab();
    await click('验收工坊');
    expect(document.body.textContent).toContain('我的反馈 · 1 / 1');
    await click('保存个人改进单');
    expect(request).toHaveBeenCalledWith('lab:view');
  });

  it('restores an unsubmitted observation after closing and reopening the panel', async () => {
    await renderLab();
    await click('验收工坊');
    const textarea = document.querySelector('textarea');
    if (!(textarea instanceof HTMLTextAreaElement)) throw new Error('Missing observation textarea');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(textarea, '金额无法核对');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('返回现场');
    await click('验收工坊');
    expect(document.querySelector('textarea')?.value).toBe('金额无法核对');
  });

  it('submits enrollment details for a new station', async () => {
    const collectView: LabView = { ...baseView, stage: 'collect', own: undefined, work: [] };
    meeting.lab = collectView;
    vi.mocked(request).mockResolvedValue(collectView);
    await renderLab();
    await click('验收工坊');
    await fillLabel('展位名称和位置', '窗边 3 桌');
    await fillLabel('交给别人做的一件事', '导出报销单');
    await fillLabel('怎样才算完成', '日期与金额一致');
    await click('登记互测');
    expect(request).toHaveBeenCalledWith('lab:enroll', {
      round: 1,
      stage: 'collect',
      station: '窗边 3 桌',
      goal: '导出报销单',
      expected: '日期与金额一致',
    });
  });

  it('records a blocked first trial with its observation', async () => {
    await renderLab();
    await click('验收工坊');
    await click('卡住了');
    await fillLabel('体验记录', '导出失败');
    await click('提交初测');
    expect(request).toHaveBeenCalledWith('lab:record', {
      round: 1,
      stage: 'trial',
      job: 7,
      verdict: 'stuck',
      observation: '导出失败',
    });
  });

  it('records an owner change and asks the original tester to retest', async () => {
    const repairView: LabView = {
      ...baseView,
      stage: 'repair',
      inbox: [{ id: 7, trial: { verdict: 'stuck', observation: '导出失败' } }],
    };
    meeting.lab = repairView;
    vi.mocked(request).mockResolvedValue(repairView);
    await renderLab();
    await click('验收工坊');
    await fillLabel('改动和复验方法', '增加保存对话框，再导出一次');
    await click('请原体验者复验');
    expect(request).toHaveBeenCalledWith('lab:change', {
      round: 1,
      stage: 'repair',
      job: 7,
      change: '增加保存对话框，再导出一次',
    });
  });

  it('opens registration from the host control panel', async () => {
    meeting.myRole = 'host';
    meeting.lab = null;
    meeting.peer = null;
    meeting.openCheckInRound = null;
    vi.mocked(request).mockResolvedValueOnce(null).mockResolvedValue(baseView);
    await renderLab();
    await click('验收工坊');
    await click('开放登记');
    expect(request).toHaveBeenCalledWith('lab:open', {
      round: 1,
      brief: '把你的原型交给邻桌，让他们独立完成一件事。',
      target: 1,
      replace: false,
    });
  });

  it('hides the participant entry before any lab exists', async () => {
    meeting.lab = null;
    await renderLab();
    expect(document.querySelector('.lab-bar')).toBeNull();
  });
});
