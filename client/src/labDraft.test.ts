// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest';
import { readLabDraft, writeLabDraft } from './labDraft';
import { clearAllLocalStorage } from './context/storage';

afterEach(() => localStorage.clear());

describe('lab drafts', () => {
  it('persists primitive draft values and returns the fallback for malformed data', () => {
    writeLabDraft('user:1:observation', '导出按钮不可见');
    writeLabDraft('user:1:verdict', 'stuck');
    expect(readLabDraft('user:1:observation', '')).toBe('导出按钮不可见');
    expect(readLabDraft('user:1:verdict', '')).toBe('stuck');
    expect(readLabDraft('user:1:missing', 'fallback')).toBe('fallback');

    localStorage.setItem('open-meetup:lab-draft:user:1:observation', '{broken');
    expect(readLabDraft('user:1:observation', 'fallback')).toBe('fallback');
  });

  it('clears drafts with other room-scoped browser credentials', () => {
    writeLabDraft('user:1:observation', 'private note');
    localStorage.setItem('unrelated', 'keep');
    clearAllLocalStorage();
    expect(readLabDraft('user:1:observation', '')).toBe('');
    expect(localStorage.getItem('unrelated')).toBe('keep');
  });
});
