import { Injectable, signal } from '@angular/core';

export type ThemeChoice = 'auto' | 'light' | 'dark' | 'sabbia' | 'notte';
export type ThemeName = Exclude<ThemeChoice, 'auto'>;

export const THEMES: { key: ThemeChoice; label: string; swatch: [string, string] }[] = [
  { key: 'auto', label: 'Automatico', swatch: ['#f7f7fb', '#14151c'] },
  { key: 'light', label: 'Chiaro', swatch: ['#f7f7fb', '#4f46e5'] },
  { key: 'dark', label: 'Scuro', swatch: ['#14151c', '#a5a8f5'] },
  { key: 'sabbia', label: 'Sabbia', swatch: ['#f8f4ec', '#1f7c86'] },
  { key: 'notte', label: 'Notte', swatch: ['#11182a', '#f2a65a'] },
];

/** colore della barra del telefono per ogni tema (uguale a --bar in styles.scss e in public/boot.js) */
const BAR: Record<ThemeName, string> = { light: '#f7f7fb', dark: '#14151c', sabbia: '#f8f4ec', notte: '#11182a' };
const KEY = 'vbt-theme';

/** Tema scelto nel Profilo → Aspetto. Il primo disegno lo applica già public/boot.js, senza lampi. */
@Injectable({ providedIn: 'root' })
export class Theme {
  readonly choice = signal<ThemeChoice>(this.read());
  private readonly dark = matchMedia('(prefers-color-scheme: dark)');

  constructor() {
    this.dark.addEventListener('change', () => { if (this.choice() === 'auto') this.apply(); });
    this.apply();
  }

  set(c: ThemeChoice): void {
    this.choice.set(c);
    try { localStorage.setItem(KEY, c); } catch { /* niente memoria */ }
    this.apply();
  }

  private read(): ThemeChoice {
    try {
      const v = localStorage.getItem(KEY) as ThemeChoice | null;
      return v && THEMES.some((t) => t.key === v) ? v : 'auto';
    } catch {
      return 'auto';
    }
  }

  private apply(): void {
    const c = this.choice();
    const t: ThemeName = c === 'auto' ? (this.dark.matches ? 'dark' : 'light') : c;
    document.documentElement.setAttribute('data-theme', t);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', BAR[t]);
  }
}
