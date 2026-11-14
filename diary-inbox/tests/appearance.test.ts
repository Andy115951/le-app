import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultAppearance, loadAppearance, palettes, saveAppearance } from '../src/appearance.ts';

function luminance(color: string) {
  const channels = [1, 3, 5].map(index => {
    const component = Number.parseInt(color.slice(index, index + 2), 16) / 255;
    return component <= 0.04045 ? component / 12.92 : ((component + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

function contrast(foreground: string, background: string) {
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

test('the diary themes retain text and control contrast', () => {
  for (const [theme, colors] of Object.entries(palettes)) {
    const textPairs = [
      ['text', 'canvas'], ['text', 'surface'], ['text', 'chrome'], ['text', 'subtle'], ['text', 'cautionSurface'],
      ['ink', 'surface'], ['ink', 'secondary'], ['ink', 'selected'], ['onAccent', 'accent'],
      ['muted', 'surface'], ['muted', 'canvas'], ['muted', 'chrome'],
      ['danger', 'dangerSurface'], ['success', 'successSurface'], ['caution', 'cautionSurface']
    ] as const;
    for (const [text, background] of textPairs) {
      assert.ok(contrast(colors[text], colors[background]) >= 4.5, `${theme} ${text} on ${background}`);
    }
    assert.ok(contrast(colors.controlBorder, colors.surface) >= 3, `${theme} input boundary`);
  }
});

test('appearance is persisted locally and falls back on unreadable preferences', () => {
  let stored: string | null = null;
  const storage = { get: () => stored, set: (_key: string, value: string) => { stored = value; } };
  assert.deepEqual(loadAppearance(storage), defaultAppearance);
  saveAppearance(storage, { theme: 'dark', textSize: 'largest' });
  assert.deepEqual(loadAppearance(storage), { theme: 'dark', textSize: 'largest' });
  stored = '{"theme":"dark","textSize":"unknown"}';
  assert.deepEqual(loadAppearance(storage), { theme: 'dark', textSize: 'normal' });
  stored = 'invalid';
  assert.deepEqual(loadAppearance(storage), defaultAppearance);
});
