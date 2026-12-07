import { Injectable, computed, inject, signal } from '@angular/core';
import { Telegram } from './telegram';

export type ThemeMode = 'auto' | 'light' | 'dark';

const KEY = 'santa.theme';
/** Backdrop behind the paper sheet (for the Telegram header and the browser bar) */
const BACKDROP = { light: '#dcdad4', dark: '#0c0d12' };

function readStoredMode(): ThemeMode {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' || v === 'auto' ? v : 'dark';
  } catch {
    return 'dark';
  }
}

/** Applies the stored theme immediately at startup before async scripts load to avoid a bright flash. */
export function applyEarlyTheme(): void {
  const mode = readStoredMode();
  const dark =
    mode === 'dark' ||
    (mode === 'auto' && !window.matchMedia?.('(prefers-color-scheme: light)').matches);
  const name = dark ? 'dark' : 'light';
  document.documentElement.dataset['theme'] = name;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', BACKDROP[name]);
}

/**
 * Paper theme: light (a printed calendar sheet) or dark (the same sheet at night).
 * Defaults to dark when not yet chosen; "auto" follows Telegram or the system.
 */
@Injectable({ providedIn: 'root' })
export class Theme {
  private readonly tg = inject(Telegram);
  private readonly system = signal(this.detect());

  readonly mode = signal<ThemeMode>(readStoredMode());
  readonly dark = computed(() =>
    this.mode() === 'auto' ? this.system() === 'dark' : this.mode() === 'dark',
  );

  init(): void {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    media?.addEventListener('change', () => this.system.set(this.detect()));
    this.tg.onThemeChanged(() => this.system.set(this.detect()));
    this.apply();
  }

  /** dark → light → auto → dark */
  cycle(): void {
    const next: ThemeMode =
      this.mode() === 'dark' ? 'light' : this.mode() === 'light' ? 'auto' : 'dark';
    this.mode.set(next);
    try {
      localStorage.setItem(KEY, next);
    } catch {}
    this.apply();
  }

  apply(): void {
    const name = this.dark() ? 'dark' : 'light';
    document.documentElement.dataset['theme'] = name;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', BACKDROP[name]);
    this.tg.setColors(BACKDROP[name]);
  }

  private detect(): 'light' | 'dark' {
    const tg = this.tg.colorScheme;
    if (tg) return tg;
    return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
}
