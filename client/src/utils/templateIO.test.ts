// @vitest-environment jsdom

import JSZip from 'jszip';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LayoutTemplate, MeetingPageDefinition, PageContent } from '../types';
import {
  buildTemplateZip,
  formatBytes,
  mergeTemplateWithCurrent,
  readTemplateZip,
  resolveTemplateAssets,
  TemplateReadError,
  MAX_TEMPLATE_ARCHIVE_BYTES,
  MAX_TEMPLATE_UNCOMPRESSED_BYTES,
  TEMPLATE_ENTRY,
} from './templateIO';

const canvasPage: MeetingPageDefinition = { id: 'canvas-1', kind: 'canvas', theme: 1, title: '画布' };
const imagePage: MeetingPageDefinition = {
  id: 'image-1',
  kind: 'showcase',
  theme: 3,
  title: '图片墙',
  submissionMode: 'image',
};

function asFile(blob: Blob, name = 'workshop.zip'): File {
  return Object.assign(blob, { name }) as File;
}

async function zipWithTemplate(template: unknown, assets?: Record<string, Uint8Array>): Promise<JSZip> {
  const zip = new JSZip();
  zip.file(TEMPLATE_ENTRY, typeof template === 'string' ? template : JSON.stringify(template));
  for (const [name, data] of Object.entries(assets ?? {})) zip.file(`assets/${name}`, data);
  return zip;
}

afterEach(() => vi.unstubAllGlobals());

describe('template ZIP round trip', () => {
  it('extracts inline canvas assets and restores them without a network', async () => {
    const canvas = JSON.stringify({
      elements: [],
      files: {
        file1: { id: 'file1', mimeType: 'image/png', dataURL: 'data:image/png;base64,AQID' },
        external: { id: 'external', mimeType: 'image/png', dataURL: 'https://example.test/a.png' },
      },
    });
    const built = await buildTemplateZip(
      '  邻桌验收模板  ',
      [canvasPage],
      [
        ['canvas-1', { type: 'canvas', content: canvas }],
        ['removed-page', { type: 'markdown', content: 'exclude me' }],
      ],
    );
    expect(built.assetCount).toBe(1);

    const parsed = await readTemplateZip(asFile(built.blob));
    expect(parsed.preview).toMatchObject({
      name: '邻桌验收模板',
      version: 1,
      pageCount: 1,
      canvasCount: 1,
      showcaseCount: 0,
      assetCount: 1,
    });
    expect(parsed.preview.exportedAt).toEqual(expect.any(String));
    const exportedCanvas = parsed.template.pageContents?.[0]?.[1].content ?? '';
    expect(exportedCanvas).toContain('assets/exc-file1.png');
    expect(exportedCanvas).toContain('https://example.test/a.png');
    expect(exportedCanvas).not.toContain('exclude me');

    const progress: Array<{ done: number; total: number }> = [];
    const restored = await resolveTemplateAssets(parsed.zip, parsed.template, 'HOST-TEST', (value) =>
      progress.push(value),
    );
    expect(progress).toEqual([{ done: 0, total: 0 }]);
    const restoredCanvas = restored.pageContents?.[0]?.[1].content ?? '';
    expect(restoredCanvas).toContain('data:image/png;base64,AQID');
    expect(restoredCanvas).not.toContain('assets/exc-file1.png');
  });

  it('packages a managed image and uploads it once during asset resolution', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ url: '/uploads/room-1/restored.png' }),
      });
    vi.stubGlobal('fetch', fetcher);

    const contents: Array<[string, PageContent]> = [
      ['image-1', { type: 'image', content: '/uploads/room-1/original.png' }],
    ];
    const built = await buildTemplateZip('图片模板', [imagePage], contents);
    const parsed = await readTemplateZip(asFile(built.blob));
    expect(parsed.template.pageContents?.[0]?.[1].content).toBe('assets/img-0.png');

    const progress: Array<{ done: number; total: number }> = [];
    const resolved = await resolveTemplateAssets(parsed.zip, parsed.template, 'HOST-TEST', (value) =>
      progress.push(value),
    );
    expect(resolved.pageContents?.[0]?.[1].content).toBe('/uploads/room-1/restored.png');
    expect(progress).toEqual([
      { done: 0, total: 1 },
      { done: 1, total: 1 },
    ]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1]?.[1]).toMatchObject({
      method: 'POST',
      headers: { 'Content-Type': 'image/png', 'X-Open-Meetup-Ticket': 'HOST-TEST' },
    });
  });

  it('rejects unreadable, incomplete and unsupported ZIP files', async () => {
    await expect(readTemplateZip(asFile(new Blob(['not-a-zip'])))).rejects.toBeInstanceOf(TemplateReadError);
    await expect(readTemplateZip(asFile(await new JSZip().generateAsync({ type: 'blob' })))).rejects.toThrow(
      '缺少 template.json',
    );
    await expect(
      readTemplateZip(asFile(await (await zipWithTemplate('not-json')).generateAsync({ type: 'blob' }))),
    ).rejects.toThrow('解析失败');
    for (const template of [
      null,
      { version: 2, pages: [canvasPage] },
      { version: 1, pages: {} },
      { version: 1, pages: [] },
    ]) {
      const zip = await zipWithTemplate(template);
      await expect(readTemplateZip(asFile(await zip.generateAsync({ type: 'blob' })))).rejects.toBeInstanceOf(
        TemplateReadError,
      );
    }
  });

  it('enforces archive, entry and cumulative decompression budgets', async () => {
    const oversized = asFile(new Blob(['zip']));
    Object.defineProperty(oversized, 'size', { value: MAX_TEMPLATE_ARCHIVE_BYTES + 1 });
    await expect(readTemplateZip(oversized)).rejects.toThrow('64 MiB');

    const tooManyEntries = await zipWithTemplate({ version: 1, pages: [canvasPage] });
    for (let index = 0; index < 128; index += 1) {
      tooManyEntries.file(`assets/${index}.png`, new Uint8Array());
    }
    await expect(
      readTemplateZip(asFile(await tooManyEntries.generateAsync({ type: 'blob' }))),
    ).rejects.toThrow('128 个');

    const fakeZip = {
      folder: () => ({
        forEach: (callback: (path: string, entry: object) => void) => {
          callback('large.png', {
            dir: false,
            async: async () => ({ byteLength: MAX_TEMPLATE_UNCOMPRESSED_BYTES + 1 }),
          });
        },
      }),
    } as unknown as JSZip;
    const template: LayoutTemplate = {
      version: 1,
      pages: [imagePage],
      pageContents: [['image-1', { type: 'image', content: 'assets/large.png' }]],
    };
    await expect(resolveTemplateAssets(fakeZip, template, 'HOST-TEST')).rejects.toThrow('128 MiB');
  });

  it('aborts asset resolution on rate limits and missing referenced files', async () => {
    const template: LayoutTemplate = {
      version: 1,
      pages: [imagePage],
      pageContents: [['image-1', { type: 'image', content: 'assets/missing.png' }]],
    };
    const zip = await zipWithTemplate(template, { 'other.png': new Uint8Array([1]) });
    await expect(resolveTemplateAssets(zip, template, 'HOST-TEST')).rejects.toThrow('上传不完整');

    const limitedZip = await zipWithTemplate(
      { ...template, pageContents: [['image-1', { type: 'image', content: 'assets/present.png' }]] },
      { 'present.png': new Uint8Array([1, 2, 3]) },
    );
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('limited', { status: 429 })));
    await expect(
      resolveTemplateAssets(
        limitedZip,
        { ...template, pageContents: [['image-1', { type: 'image', content: 'assets/present.png' }]] },
        'HOST-TEST',
      ),
    ).rejects.toThrow('过于频繁');
  });
});

describe('template merge and formatting', () => {
  it('remaps imported IDs and drops orphaned content', () => {
    const currentPages: MeetingPageDefinition[] = [{ ...canvasPage, id: 'current' }];
    const resolved: LayoutTemplate = {
      version: 1,
      name: 'imported',
      pages: [{ ...canvasPage, id: 'old' }],
      pageContents: [
        ['old', { type: 'markdown', content: 'keep imported' }],
        ['orphan', { type: 'markdown', content: 'drop imported' }],
      ],
    };
    const merged = mergeTemplateWithCurrent(
      currentPages,
      [
        ['current', { type: 'markdown', content: 'keep current' }],
        ['removed', { type: 'markdown', content: 'drop current' }],
      ],
      resolved,
    );
    expect(merged.pages.map((page) => page.id)).toHaveLength(2);
    expect(merged.pages[1]?.id).not.toBe('old');
    expect(merged.pageContents?.map(([, content]) => content.content)).toEqual([
      'keep current',
      'keep imported',
    ]);
  });

  it('formats byte sizes and handles invalid values', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(-1)).toBe('0 B');
    expect(formatBytes(Number.NaN)).toBe('0 B');
    expect(formatBytes(999)).toBe('999 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(1024 ** 2)).toBe('1.0 MB');
    expect(formatBytes(1024 ** 4)).toBe('1024.0 GB');
  });
});
