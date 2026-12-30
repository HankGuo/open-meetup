import { describe, expect, it } from 'vitest';
import {
  clampNumber,
  constrainElementsToViewport,
  isSupportedEmbeddableUrl,
  lockViewportAppState,
  type SceneAppState,
  type SceneElements,
} from './excalidrawHelpers';

describe('viewport helpers', () => {
  it('allows only HTTP embeddable URLs', () => {
    expect(isSupportedEmbeddableUrl('http://192.168.1.20:8080/result')).toBe(true);
    expect(isSupportedEmbeddableUrl('https://example.test/result')).toBe(true);
    for (const url of ['javascript:alert(1)', 'file:///tmp/a', 'not a url']) {
      expect(isSupportedEmbeddableUrl(url)).toBe(false);
    }
  });

  it('locks scroll and zoom only when needed', () => {
    expect(lockViewportAppState(null)).toBeUndefined();
    const locked = { scrollX: 0, scrollY: 0, zoom: { value: 1 } };
    expect(lockViewportAppState(locked)).toBe(locked);
    expect(lockViewportAppState({ scrollX: 4, scrollY: -2, zoom: { value: 1.2 } })).toEqual({
      scrollX: 0,
      scrollY: 0,
      zoom: { value: 1 },
    });
  });

  it('clamps visible elements to the available viewport and preserves unchanged references', () => {
    const elements = [
      { id: 'outside', x: 900, y: -20, width: 30, height: 40, isDeleted: false },
      { id: 'large', x: Number.NaN, y: 10, width: 2000, height: 1000, isDeleted: false },
      { id: 'deleted', x: 900, y: 900, width: 10, height: 10, isDeleted: true },
    ] as unknown as SceneElements;
    const appState = { width: 800.9, height: 600.9 } as SceneAppState;
    const result = constrainElementsToViewport(elements, appState);
    expect(result).not.toBe(elements);
    expect(result[0]).toMatchObject({ x: 770, y: 0 });
    expect(result[1]).toMatchObject({ x: 0, y: 0 });
    expect(result[2]).toBe(elements[2]);
    expect(constrainElementsToViewport(elements, { ...appState, width: 0 })).toBe(elements);
    expect(constrainElementsToViewport(elements, { ...appState, height: Number.NaN })).toBe(elements);

    const inside = [
      { id: 'inside', x: 1, y: 1, width: 10, height: 10, isDeleted: false },
    ] as unknown as SceneElements;
    expect(constrainElementsToViewport(inside, appState)).toBe(inside);
  });

  it('handles invalid and reversed numeric bounds deterministically', () => {
    expect(clampNumber(Number.NaN, 2, 5)).toBe(2);
    expect(clampNumber(4, 5, 2)).toBe(5);
    expect(clampNumber(-1, 0, 10)).toBe(0);
    expect(clampNumber(11, 0, 10)).toBe(10);
    expect(clampNumber(5, 0, 10)).toBe(5);
  });
});
