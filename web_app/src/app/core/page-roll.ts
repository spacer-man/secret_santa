import { Injectable, inject } from '@angular/core';
import { CanDeactivateFn, NavigationCancel, NavigationEnd, NavigationError, Router } from '@angular/router';
import { filter } from 'rxjs';

const ROLL_UP_MS = 230;
const ROLL_DOWN_MS = 280;

/**
 * Animates `<main class="page">` like a sheet of paper rolling up to the top edge
 * on route leave and unrolling back down with the new route, leaving fixed UI
 * elements (bottom tab shelf and mascot guide) untouched above it.
 */
@Injectable({ providedIn: 'root' })
export class PageRoll {
  private readonly router = inject(Router);
  private pageEl?: HTMLElement;
  private rollEl?: HTMLElement;
  private anims: Animation[] = [];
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

  async rollOut(): Promise<void> {
    const page = this.pageEl;
    const roll = this.rollEl;
    if (!page || !roll || this.reducedMotion()) return;

    const id = ++this.seq;
    this.cancelAnims();
    this.waitingForIn = false;

    const rect = page.getBoundingClientRect();
    const vh = window.innerHeight || 800;
    const h = rect.height;
    if (h <= 0) return;

    const tabsH = document.querySelector('.tabs')?.getBoundingClientRect().height ?? 0;
    const topClip = Math.max(0, -rect.top);
    const botClip = Math.max(0, rect.bottom - vh);
    const visTop = Math.max(rect.top, 0);
    const visBottom = Math.min(rect.bottom, vh - tabsH);
    const endClip = Math.max(0, h - topClip);

    roll.style.opacity = '1';
    const pageAnim = page.animate(
      [
        { clipPath: `inset(0px 0px ${botClip}px 0px)` },
        { clipPath: `inset(0px 0px ${endClip}px 0px)` },
      ],
      { duration: ROLL_UP_MS, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'forwards' },
    );
    const rollAnim = roll.animate(
      [
        {
          transform: `translate3d(-50%, ${Math.max(visTop, visBottom - 18)}px, 0) scaleY(0.55)`,
          opacity: 0.9,
        },
        {
          transform: `translate3d(-50%, ${visTop}px, 0) scaleY(1.08)`,
          opacity: 1,
        },
      ],
      { duration: ROLL_UP_MS, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'forwards' },
    );
    this.anims = [pageAnim, rollAnim];

    await Promise.race([
      pageAnim.finished.catch(() => {}),
      new Promise<void>((r) => setTimeout(r, ROLL_UP_MS + 35)),
    ]);
    if (id !== this.seq) return;

    // Hold rolled shut while Angular swaps <router-outlet> and resets scroll to top
    this.cancelAnims();
    page.style.clipPath = 'inset(0px 0px 100% 0px)';
    roll.style.transform = 'translate3d(-50%, 0px, 0) scaleY(1.08)';
    roll.style.opacity = '1';
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    this.waitingForIn = true;
  }

  private rollIn(): void {
    const page = this.pageEl;
    const roll = this.rollEl;
    if (!page || !roll) return;

    const id = this.seq;
    requestAnimationFrame(() => {
      if (id !== this.seq) return;
      const rect = page.getBoundingClientRect();
      const vh = window.innerHeight || 800;
      const tabsH = document.querySelector('.tabs')?.getBoundingClientRect().height ?? 0;
      const visTop = Math.max(rect.top, 0);
      const visBottom = Math.min(rect.bottom, vh - tabsH);
      const botClip = Math.max(0, rect.bottom - vh);

      page.style.clipPath = '';
      roll.style.transform = '';

      const pageAnim = page.animate(
        [
          { clipPath: 'inset(0px 0px 100% 0px)' },
          { clipPath: `inset(0px 0px ${botClip}px 0px)` },
        ],
        { duration: ROLL_DOWN_MS, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
      );
      const rollAnim = roll.animate(
        [
          { transform: `translate3d(-50%, ${visTop}px, 0) scaleY(1.08)`, opacity: 1 },
          {
            transform: `translate3d(-50%, ${Math.max(visTop, visBottom - 14)}px, 0) scaleY(0.5)`,
            opacity: 0.92,
            offset: 0.85,
          },
          { transform: `translate3d(-50%, ${visBottom}px, 0) scaleY(0.22)`, opacity: 0 },
        ],
        { duration: ROLL_DOWN_MS, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
      );
      this.anims = [pageAnim, rollAnim];

      Promise.race([
        pageAnim.finished.catch(() => {}),
        new Promise<void>((r) => setTimeout(r, ROLL_DOWN_MS + 40)),
      ]).then(() => {
        if (id === this.seq) this.reset();
      });
    });
  }

  private cancelAnims(): void {
    for (const a of this.anims) a.cancel();
    this.anims = [];
  }

  private reset(): void {
    this.cancelAnims();
    if (this.pageEl) this.pageEl.style.clipPath = '';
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
