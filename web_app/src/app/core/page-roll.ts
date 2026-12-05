import { Injectable, inject, signal } from '@angular/core';
import {
  CanDeactivateFn,
  NavigationCancel,
  NavigationEnd,
  NavigationError,
  Router,
} from '@angular/router';
import { filter } from 'rxjs';

const ROLL_UP_MS = 210;
const ROLL_DOWN_MS = 260;

const easeInOut = (p: number): number =>
  p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;

const easeOutCubic = (p: number): number => 1 - Math.pow(1 - p, 3);

/**
 * Animates `<main class="page">` like a paper sheet rolling up to the top edge
 * on route leave and unrolling back down with the new route. Both the page clip
 * and the paper cylinder are updated together inside the same `requestAnimationFrame`
 * so the cylinder can never outrun `.page` on slower mobile GPUs.
 */
@Injectable({ providedIn: 'root' })
export class PageRoll {
  private readonly router = inject(Router);
  readonly rolling = signal(false);

  private pageEl?: HTMLElement;
  private rollEl?: HTMLElement;
  private rafId = 0;
  private timerId = 0;
  private seq = 0;
  private waitingForIn = false;

  constructor() {
    this.router.events
      .pipe(
        filter(
          (e) =>
            e instanceof NavigationEnd ||
            e instanceof NavigationCancel ||
            e instanceof NavigationError,
        ),
      )
      .subscribe((e) => {
        if (!this.waitingForIn) return;
        this.waitingForIn = false;
        if (e instanceof NavigationEnd) this.rollIn();
        else this.reset();
      });
  }

  attach(pageEl: HTMLElement, rollEl: HTMLElement): void {
    this.pageEl = pageEl;
    this.rollEl = rollEl;
  }

  rollOut(): Promise<void> {
    const page = this.pageEl;
    const roll = this.rollEl;
    if (!page || !roll || this.reducedMotion()) return Promise.resolve();

    const id = ++this.seq;
    this.stopTimers();
    this.waitingForIn = false;

    const rect = page.getBoundingClientRect();
    const vh = window.innerHeight || 800;
    const h = rect.height;
    if (h <= 0) return Promise.resolve();

    const tabsH = document.querySelector('.tabs')?.getBoundingClientRect().height ?? 0;
    const yEnd = Math.max(rect.top, 0);
    const yStart = Math.max(yEnd, Math.min(rect.bottom, vh - tabsH));

    this.rolling.set(true);
    page.style.willChange = 'clip-path';

    return new Promise<void>((resolve) => {
      const start = performance.now();
      let settled = false;
      const apply = (p: number) => {
        const e = easeInOut(p);
        const y = yStart + (yEnd - yStart) * e;
        const clipBot = Math.max(0, h - (y - rect.top));
        const scaleY = 0.65 + 0.45 * e;
        const rollTop = Math.max(yEnd, y - 10 * e);
        page.style.clipPath = `inset(0px 0px ${clipBot.toFixed(1)}px 0px)`;
        roll.style.transform = `translate3d(-50%, ${rollTop.toFixed(1)}px, 0) scaleY(${scaleY.toFixed(2)})`;
        roll.style.opacity = String(0.9 + 0.1 * e);
      };

      const finish = () => {
        if (settled) return;
        settled = true;
        this.stopTimers();
        if (id !== this.seq) {
          resolve();
          return;
        }
        page.style.clipPath = 'inset(0px 0px 100% 0px)';
        roll.style.transform = `translate3d(-50%, ${yEnd.toFixed(1)}px, 0) scaleY(1.1)`;
        roll.style.opacity = '1';
        window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
        this.waitingForIn = true;
        resolve();
      };

      const step = (now: number) => {
        if (id !== this.seq) {
          finish();
          return;
        }
        const p = Math.min(1, (now - start) / ROLL_UP_MS);
        apply(p);
        if (p < 1) {
          this.rafId = requestAnimationFrame(step);
          return;
        }
        finish();
      };

      apply(0);
      this.rafId = requestAnimationFrame(step);
      this.timerId = window.setTimeout(finish, ROLL_UP_MS + 140);
    });
  }

  private rollIn(): void {
    const page = this.pageEl;
    const roll = this.rollEl;
    if (!page || !roll) return;

    const id = this.seq;
    this.stopTimers();
    this.timerId = window.setTimeout(() => {
      if (id === this.seq) this.reset();
    }, ROLL_DOWN_MS + 220);
    this.rafId = requestAnimationFrame(() => {
      if (id !== this.seq) return;
      this.stopTimers();
      this.timerId = window.setTimeout(() => {
        if (id === this.seq) this.reset();
      }, ROLL_DOWN_MS + 140);
      const rect = page.getBoundingClientRect();
      const vh = window.innerHeight || 800;
      const h = rect.height;
      if (h <= 0) {
        this.reset();
        return;
      }

      const tabsH = document.querySelector('.tabs')?.getBoundingClientRect().height ?? 0;
      const yStart = Math.max(rect.top, 0);
      const yEnd = Math.max(yStart, Math.min(rect.bottom, vh - tabsH));
      const start = performance.now();

      const apply = (p: number) => {
        const e = easeOutCubic(p);
        const y = yStart + (yEnd - yStart) * e;
        const clipBot = Math.max(0, h - (y - rect.top));
        const scaleY = 1.1 - 0.55 * e;
        const rollTop = Math.max(yStart, y - 10 * (1 - e));
        page.style.clipPath = `inset(0px 0px ${clipBot.toFixed(1)}px 0px)`;
        roll.style.transform = `translate3d(-50%, ${rollTop.toFixed(1)}px, 0) scaleY(${scaleY.toFixed(2)})`;
        roll.style.opacity = p > 0.8 ? String(Math.max(0, 1 - (p - 0.8) / 0.2)) : '1';
      };

      const step = (now: number) => {
        if (id !== this.seq) return;
        const p = Math.min(1, (now - start) / ROLL_DOWN_MS);
        apply(p);
        if (p < 1) {
          this.rafId = requestAnimationFrame(step);
        } else {
          this.reset();
        }
      };

      apply(0);
      this.rafId = requestAnimationFrame(step);
    });
  }

  private stopTimers(): void {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    if (this.timerId) {
      clearTimeout(this.timerId);
      this.timerId = 0;
    }
  }

  private reset(): void {
    this.stopTimers();
    this.rolling.set(false);
    if (this.pageEl) {
      this.pageEl.style.clipPath = '';
      this.pageEl.style.willChange = '';
    }
    if (this.rollEl) {
      this.rollEl.style.opacity = '0';
      this.rollEl.style.transform = '';
    }
  }

  private reducedMotion(): boolean {
    return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  }
}

/** Route deactivate guard that rolls up the current sheet before switching tabs/pages */
export const rollPage: CanDeactivateFn<unknown> = (
  _component,
  _currentRoute,
  currentState,
  nextState,
) => {
  const from = currentState.url.split(/[?#]/)[0];
  const to = nextState.url.split(/[?#]/)[0];
  if (from === to) return true;
  return inject(PageRoll).rollOut().then(() => true);
};
