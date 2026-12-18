import { useEffect, useLayoutEffect, useState } from 'react';

export type Theme = 'light' | 'dark';
const THEME_KEY = 'print-quote:theme';

function systemTheme(): Theme {
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function savedTheme(): Theme | null {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === 'light' || v === 'dark' ? v : null;
  } catch {
    return null;
  }
}

/** Light/dark: follows the system until the user picks one with the toggle. */
export function useTheme(): [Theme, () => void] {
  const [chosen, setChosen] = useState<Theme | null>(savedTheme);
  const [system, setSystem] = useState<Theme>(systemTheme);

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return;
    const on = () => setSystem(mq.matches ? 'dark' : 'light');
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);

  const theme = chosen ?? system;
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const toggle = () => {
    const next: Theme = theme === 'dark' ? 'light' : 'dark';
    setChosen(next);
    try {
      // Picking the system's own theme means "follow the system" again.
      if (next === systemTheme()) localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, next);
    } catch {
      /* per-browser convenience only */
    }
  };
  return [theme, toggle];
}

/**
 * Sets the accent colour CSS variables from the shop's brand colour:
 * the colour itself for fills, plus versions that stay readable as text
 * on light and dark backgrounds.
 */
export function useBrandColor(hex: string) {
  useLayoutEffect(() => {
    const vars = brandVars(hex);
    const root = document.documentElement.style;
    for (const [k, v] of Object.entries(vars)) root.setProperty(k, v);
  }, [hex]);
}

const LIGHT_BG = '#ffffff';
const DARK_BG = '#131316';

export function brandVars(hex: string): Record<string, string> {
  const dark = readable(hex, DARK_BG, '#ffffff', 4.5, 0.25);
  return {
    '--brand': hex,
    '--brand-ink': inkFor(hex),
    '--brand-text': readable(hex, LIGHT_BG, '#000000', 4.5),
    '--brand-dark': dark,
    '--brand-dark-ink': inkFor(dark),
  };
}

/** Mix the colour towards `toward` until it reaches `ratio` contrast with `bg`. */
function readable(hex: string, bg: string, toward: string, ratio: number, minMix = 0): string {
  for (let t = minMix; t <= 1; t += 0.05) {
    const c = mix(hex, toward, t);
    if (contrast(c, bg) >= ratio) return c;
  }
  return toward;
}

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mix(a: string, b: string, t: number): string {
  const x = rgb(a);
  const y = rgb(b);
  return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('');
}

function luminance(hex: string): number {
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = rgb(hex);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** White or near-black, whichever reads better on the colour. */
export function inkFor(hex: string): string {
  return contrast(hex, '#ffffff') >= contrast(hex, '#0b0b12') * 0.6 ? '#ffffff' : '#0b0b12';
}
