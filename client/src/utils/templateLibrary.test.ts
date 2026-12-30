// @vitest-environment jsdom

import 'fake-indexeddb/auto';
import { indexedDB as fakeIndexedDB } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteTemplate, downloadStoredTemplate, listTemplates, saveTemplate } from './templateLibrary';

const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;

beforeEach(() => {
  vi.stubGlobal('indexedDB', fakeIndexedDB);
  Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:template'), revokeObjectURL: vi.fn() });
});

afterEach(() => {
  vi.unstubAllGlobals();
  Object.assign(URL, { createObjectURL: originalCreateObjectURL, revokeObjectURL: originalRevokeObjectURL });
});

describe('templateLibrary', () => {
  it('saves, lists, deletes and downloads templates', async () => {
    const saved = await saveTemplate({
      name: '现场模板',
      pageCount: 2,
      assetCount: 1,
      zip: new Blob(['zip']),
    });
    expect(saved).not.toBeNull();
    expect(await listTemplates()).toHaveLength(1);

    await deleteTemplate(saved!.id);
    expect(await listTemplates()).toHaveLength(0);

    const click = vi.fn();
    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tagName) => {
      const element = originalCreateElement(tagName);
      if (tagName === 'a') {
        element.click = click;
        element.remove = vi.fn();
      }
      return element;
    });
    downloadStoredTemplate(saved!);
    expect(click).toHaveBeenCalledOnce();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:template');
    vi.restoreAllMocks();
  });

  it('keeps only the newest twelve templates using the LRU policy', async () => {
    for (let index = 0; index < 14; index += 1) {
      await saveTemplate({ name: `模板 ${index}`, pageCount: 1, assetCount: 0, zip: new Blob(['x']) });
    }
    const templates = await listTemplates();
    expect(templates).toHaveLength(12);
    expect(templates.some((template) => template.name === '模板 0')).toBe(false);
    expect(templates.some((template) => template.name === '模板 1')).toBe(false);
    expect(templates.some((template) => template.name === '模板 13')).toBe(true);
  });

  it('distinguishes storage failures from an empty library', async () => {
    vi.stubGlobal('indexedDB', {
      open: () => {
        throw new Error('permission denied');
      },
    });
    await expect(
      saveTemplate({ name: 'x', pageCount: 1, assetCount: 0, zip: new Blob() }),
    ).resolves.toBeNull();
    await expect(listTemplates()).rejects.toThrow('模板库读取失败');
  });
});
