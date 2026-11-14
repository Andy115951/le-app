import { createContext, useContext } from 'react';
import type { DraftStorage } from './working-drafts.ts';

export type Appearance = { theme: 'light' | 'dark'; textSize: 'normal' | 'large' | 'largest' };
export const defaultAppearance: Appearance = { theme: 'light', textSize: 'normal' };
export const AppearanceContext = createContext(defaultAppearance);
export const useAppearance = () => useContext(AppearanceContext);

const key = 'diary-appearance';
export function loadAppearance(storage: Pick<DraftStorage, 'get'>): Appearance {
  try {
    const stored = storage.get(key);
    if (!stored) return defaultAppearance;
    const value = JSON.parse(stored) as Partial<Appearance> | null;
    return {
      theme: value?.theme === 'dark' ? 'dark' : 'light',
      textSize: value?.textSize === 'large' || value?.textSize === 'largest' ? value.textSize : 'normal'
    };
  } catch {
    return defaultAppearance;
  }
}

export function saveAppearance(storage: Pick<DraftStorage, 'set'>, value: Appearance) {
  storage.set(key, JSON.stringify(value));
}

export const palettes = {
  light: {
    canvas: '#f7f7f0', surface: '#fffef9', chrome: '#eeefe5', subtle: '#f3f4eb', border: '#daddd0',
    controlBorder: '#82917e', ink: '#264e40', text: '#3d5141', muted: '#596653', brand: '#8a6b35',
    accent: '#264e40', onAccent: '#fffef6', secondary: '#e9ede2', selected: '#dde5d6',
    danger: '#873e2b', dangerSurface: '#f5e8df', success: '#46613b', successSurface: '#e8efde',
    caution: '#6b4d23', cautionSurface: '#eee9d7', scrim: 'rgba(29, 44, 35, 0.38)'
  },
  dark: {
    canvas: '#151b17', surface: '#202923', chrome: '#1b241e', subtle: '#27342b', border: '#3d4d42',
    controlBorder: '#819687', ink: '#d9efde', text: '#dbe6dc', muted: '#afc0b1', brand: '#d2b377',
    accent: '#b9dcbf', onAccent: '#193322', secondary: '#2e3e33', selected: '#374d3d',
    danger: '#ffd3c8', dangerSurface: '#482c27', success: '#d0e9c6', successSurface: '#283e2c',
    caution: '#f3d9a8', cautionSurface: '#403627', scrim: 'rgba(0, 0, 0, 0.62)'
  }
};
export type Palette = typeof palettes.light;

export const textSizes = {
  normal: { label: '标准', font: 17, line: 30 },
  large: { label: '较大', font: 20, line: 35 },
  largest: { label: '大字', font: 23, line: 40 }
} as const;
