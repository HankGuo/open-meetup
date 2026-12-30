// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TemplateImportDialog } from './TemplateImportDialog';
import { TemplateLibraryDialog } from './TemplateLibraryDialog';

let root: Root | undefined;

async function render(element: React.ReactNode) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(element));
}

async function click(label: string) {
  const button = Array.from(document.querySelectorAll('button')).find(
    (item) => item.textContent?.includes(label) || item.getAttribute('aria-label')?.includes(label),
  );
  if (!(button instanceof HTMLButtonElement)) throw new Error(`Missing button ${label}`);
  await act(async () => button.click());
}

beforeEach(() => Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }));
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

describe('TemplateLibraryDialog', () => {
  it('shows the empty state and loading indicator', async () => {
    await render(
      <TemplateLibraryDialog
        templates={[]}
        loading={false}
        onApply={vi.fn()}
        onDownload={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(document.body.textContent).toContain('模板库还是空的');
    await act(async () =>
      root!.render(
        <TemplateLibraryDialog
          templates={[]}
          loading={true}
          onApply={vi.fn()}
          onDownload={vi.fn()}
          onDelete={vi.fn()}
          onClose={vi.fn()}
        />,
      ),
    );
    expect(document.body.textContent).toContain('读取中...');
  });

  it('applies, downloads, deletes and closes a stored template', async () => {
    const callbacks = { onApply: vi.fn(), onDownload: vi.fn(), onDelete: vi.fn(), onClose: vi.fn() };
    const template = {
      id: 'tpl-1',
      name: '现场模板',
      pageCount: 2,
      assetCount: 1,
      sizeBytes: 2048,
      savedAt: 1,
      zip: new Blob(),
    };
    await render(<TemplateLibraryDialog templates={[template]} loading={false} {...callbacks} />);
    await click('应用');
    expect(callbacks.onApply).toHaveBeenCalledWith(template);
    await click('下载 现场模板');
    expect(callbacks.onDownload).toHaveBeenCalledWith(template);
    await click('删除 现场模板');
    expect(callbacks.onDelete).toHaveBeenCalledWith(template);
    await click('关闭模板库');
    expect(callbacks.onClose).toHaveBeenCalledOnce();
  });
});

describe('TemplateImportDialog', () => {
  const preview = {
    name: '合并模板',
    version: 1,
    pageCount: 2,
    canvasCount: 1,
    showcaseCount: 1,
    assetCount: 1,
    exportedAt: null,
  };

  it('confirms merge and replace modes and cancels', async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    await render(
      <TemplateImportDialog
        fileName="template.zip"
        preview={preview}
        currentPageCount={2}
        progress={null}
        error={null}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );
    await click('确认合并');
    expect(onConfirm).toHaveBeenCalledWith('merge');
    await click('替换当前编排');
    await click('确认替换');
    expect(onConfirm).toHaveBeenCalledWith('replace');
    await click('取消');
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('shows progress and an error while keeping actions disabled', async () => {
    await render(
      <TemplateImportDialog
        fileName="template.zip"
        preview={preview}
        currentPageCount={0}
        progress={{ done: 1, total: 2 }}
        error="上传失败"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(document.body.textContent).toContain('1/2');
    expect(document.body.textContent).toContain('上传失败');
    expect(document.querySelector('.h-full.rounded-full')?.getAttribute('style')).toContain('50%');
    for (const button of Array.from(document.querySelectorAll('button'))) expect(button.disabled).toBe(true);
  });
});
