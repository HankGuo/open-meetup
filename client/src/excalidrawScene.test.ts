import { describe, expect, it } from 'vitest';
import { getInitialExcalidrawData } from './excalidrawScene';

describe('getInitialExcalidrawData', () => {
  it('returns an empty scene for missing, non-canvas and malformed content', () => {
    expect(getInitialExcalidrawData(undefined)).toEqual({ elements: [] });
    expect(getInitialExcalidrawData({ type: 'markdown', content: '{}' })).toEqual({ elements: [] });
    expect(getInitialExcalidrawData({ type: 'canvas', content: 'not-json' })).toEqual({ elements: [] });
    expect(getInitialExcalidrawData({ type: 'canvas', content: 'null' })).toEqual({ elements: [] });
    expect(getInitialExcalidrawData({ type: 'canvas', content: '{"elements":{}}' })).toEqual({
      elements: [],
    });
  });

  it('preserves a valid serialized scene without mutating it', () => {
    const scene = { elements: [{ id: 'element-1' }], appState: { viewBackgroundColor: '#fff' } };
    const result = getInitialExcalidrawData({ type: 'canvas', content: JSON.stringify(scene) });
    expect(result).toEqual(scene);
    expect(result).not.toBe(scene);
  });
});
