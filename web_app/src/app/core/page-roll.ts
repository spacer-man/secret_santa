import {
  DestroyRef,
  Directive,
  ElementRef,
  Injectable,
  OnInit,
  afterNextRender,
  inject,
  input,
  signal,
} from '@angular/core';
import {
  CanDeactivateFn,
  NavigationCancel,
  NavigationEnd,
  NavigationError,
  Router,
} from '@angular/router';
import { filter } from 'rxjs';
import { paperRollGraphic, Handmade } from './handmade';
import { CrumpleOverlay, createCrumpleOverlay } from './paper-crumple';

const ROLL_MS = 260;
const CRUMPLE_MS = 370;

export type RollSide = 'top' | 'bottom' | 'left' | 'right' | 'pop';

const easeInOut = (p: number): number => (p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2);

const easeOutCubic = (p: number): number => 1 - Math.pow(1 - p, 3);

function createRollDom(zIndex: number, side: RollSide): HTMLElement {
  const roll = document.createElement('div');
  roll.className = side === 'top' ? 'paper-roll' : `paper-roll side-${side}`;
  roll.setAttribute('aria-hidden', 'true');
  roll.style.zIndex = String(zIndex);
  const core = document.createElement('span');
  core.className = 'paper-roll-core';
  const ink = document.createElement('span');
  ink.className = 'paper-roll-ink';
  roll.append(core, ink);
  document.body.append(roll);
  return roll;
}

function syncRollVisual(roll: HTMLElement, side: RollSide, w: number, h: number): void {
  roll.classList.toggle('side-bottom', side === 'bottom');
  roll.classList.toggle('side-left', side === 'left');
  roll.classList.toggle('side-right', side === 'right');
  const orientation = side === 'left' || side === 'right' ? 'vertical' : 'horizontal';
  const key = `${Math.round(w)}x${Math.round(h)}:${orientation}`;
  if (roll.dataset['gfxKey'] === key) return;
  roll.dataset['gfxKey'] = key;

  const core = roll.querySelector<HTMLElement>('.paper-roll-core');
  let ink = roll.querySelector<HTMLElement>('.paper-roll-ink');
  if (!ink) {
    ink = document.createElement('span');
    ink.className = 'paper-roll-ink';
    roll.append(ink);
  }
  const seed = side === 'right' ? 41 : side === 'left' ? 37 : side === 'bottom' ? 29 : 23;
  const { clipPath, svg } = paperRollGraphic(w, h, orientation, seed);
  if (core) core.style.clipPath = clipPath;
  ink.innerHTML = svg;
}

interface RollSpec {
  el: HTMLElement;
  roll?: HTMLElement | null;
  dir: 'in' | 'out';
  side: RollSide;
  duration: number;
  overshoot: number;
  centerX: boolean;
  fullscreen?: boolean;
  bottomInset?: number;
  backdrop?: HTMLElement | null;
  onBeforeFreeze?: (freezeBg: boolean) => void;
  onFinish?: () => void;
}

function clipTop(ov: number, bottomPx: number): string {
  return ov > 0
    ? `inset(${-ov}px ${-ov}px ${bottomPx.toFixed(1)}px ${-ov}px)`
    : `inset(0px 0px ${bottomPx.toFixed(1)}px 0px)`;
}

function clipTopVis(ov: number, visH: number): string {
  const bot = `calc(100% - ${Math.max(0, visH).toFixed(1)}px)`;
  return ov > 0 ? `inset(${-ov}px ${-ov}px ${bot} ${-ov}px)` : `inset(0px 0px ${bot} 0px)`;
}

function clipBottomSide(ov: number, topPx: number): string {
  return ov > 0
    ? `inset(${topPx.toFixed(1)}px ${-ov}px ${-ov}px ${-ov}px)`
    : `inset(${topPx.toFixed(1)}px 0px 0px 0px)`;
}

function clipLeft(ov: number, rightPx: number): string {
  return ov > 0
    ? `inset(${-ov}px ${rightPx.toFixed(1)}px ${-ov}px ${-ov}px)`
    : `inset(0px ${rightPx.toFixed(1)}px 0px 0px)`;
}

function clipRight(ov: number, leftPx: number): string {
  return ov > 0
    ? `inset(${-ov}px ${-ov}px ${-ov}px ${leftPx.toFixed(1)}px)`
    : `inset(0px 0px 0px ${leftPx.toFixed(1)}px)`;
}

/** Runs one synchronized rAF roll animation with a timer fallback. Returns a cancel callback. */
function animateRoll(spec: RollSpec): () => void {
  const { el, roll, dir, side, duration, overshoot, centerX, backdrop, onFinish } = spec;
  let rafId = 0;
  let timerId = 0;
  let ro: ResizeObserver | undefined;
  let done = false;
  let crumple: CrumpleOverlay | null = null;

  const stop = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (timerId) {
      clearTimeout(timerId);
      timerId = 0;
    }
    if (ro) {
      ro.disconnect();
      ro = undefined;
    }
  };

  const cleanupFx = () => {
    crumple?.root.remove();
    crumple = null;
  };

  const finish = () => {
    if (done) return;
    done = true;
    stop();
    cleanupFx();
    onFinish?.();
  };

  const startLoop = () => {
    if (done) return;
    let cur = el.getBoundingClientRect();
    const vh = window.innerHeight || 800;
    const h = cur.height;
    const w = cur.width;
    if (h <= 0 || w <= 0) {
      finish();
      return;
    }

    let frozenBg = !!spec.fullscreen || h >= vh * 0.75;
    spec.onBeforeFreeze?.(frozenBg);
    cur = el.getBoundingClientRect();
    el.style.willChange = side === 'pop' ? 'transform, opacity' : 'clip-path';
    el.style.pointerEvents = 'none';
    el.classList.add('hm-frozen');
    if (backdrop) {
      if (dir === 'in') {
        backdrop.style.pointerEvents = '';
        backdrop.style.opacity = '0';
        void backdrop.offsetHeight;
      }
      backdrop.style.transition = `opacity ${Math.round(duration * 0.8)}ms ease`;
      backdrop.style.opacity = dir === 'in' ? '1' : '0';
      if (dir === 'out') backdrop.style.pointerEvents = 'none';
    }

    let onResizeBox: ((r: DOMRect) => void) | undefined;
    if (side !== 'pop' && typeof ResizeObserver !== 'undefined') {
      let dirty = false;
      ro = new ResizeObserver(() => {
        if (done || dirty) return;
        dirty = true;
        queueMicrotask(() => {
          dirty = false;
          if (done) return;
          cur = el.getBoundingClientRect();
          if (!frozenBg && cur.height >= vh * 0.75) {
            frozenBg = true;
            spec.onBeforeFreeze?.(true);
          }
          onResizeBox?.(cur);
        });
      });
      ro.observe(el);
    }

    let apply: (p: number) => void;
    if (side === 'pop') {
      const fx = crumple ?? (crumple = createCrumpleOverlay(el));
      let lastPopStep = -1;
      let lastPopOp = '';
      apply = (p: number) => {
        const stepIdx =
          dir === 'in'
            ? Math.min(5, Math.floor(p * 6))
            : Math.max(0, Math.min(5, Math.floor((1 - p) * 6)));
        if (stepIdx !== lastPopStep) {
          lastPopStep = stepIdx;
          fx.applyStep(stepIdx);
        }
        const op =
          dir === 'in' ? '1' : p > 0.85 ? String(Math.max(0, 1 - (p - 0.85) / 0.15)) : '1';
        if (op !== lastPopOp) {
          lastPopOp = op;
          el.style.opacity = op;
        }
      };
    } else if (side === 'left' || side === 'right') {
      const sideRoll = roll!;
      // Top cap protrudes slightly above the card to look three-dimensional, and the coiled bottom
      // sits just below the card border so pencil strokes stay tucked cleanly behind the scroll.
      const topExtra = 8;
      const bottomExtra = 5;
      sideRoll.style.left = '0px';
      sideRoll.style.width = '';
      let lastTop = -1;
      let lastH = -1;
      const rw = sideRoll.getBoundingClientRect().width || 26;
      const syncSideBox = (r: DOMRect) => {
        if (r.height <= 0) return;
        const rTop = r.top - topExtra;
        const rH = r.height + topExtra + bottomExtra;
        if (Math.abs(rTop - lastTop) > 0.4 || Math.abs(rH - lastH) > 0.4) {
          lastTop = rTop;
          lastH = rH;
          sideRoll.style.top = `${rTop.toFixed(1)}px`;
          sideRoll.style.height = `${rH.toFixed(1)}px`;
          syncRollVisual(sideRoll, side, rw, rH);
        }
      };
      syncSideBox(cur);
      onResizeBox = syncSideBox;

      const fromRight = side === 'right';
      const clipFn = fromRight ? clipRight : clipLeft;
      apply = (p: number) => {
        const cw = cur.width || w;
        const xStart = (dir === 'out') === fromRight ? cur.left : cur.right;
        const xEnd = (dir === 'out') === fromRight ? cur.right : cur.left;
        const e = dir === 'out' ? easeInOut(p) : easeOutCubic(p);
        const x = xStart + (xEnd - xStart) * e;
        const clipPx = fromRight ? Math.max(0, x - cur.left) : Math.max(0, cw - (x - cur.left));
        const scaleX = dir === 'out' ? 0.65 + 0.45 * e : 1.1 - 0.55 * e;
        const rollLeft = fromRight
          ? dir === 'out'
            ? Math.min(xEnd - rw * 0.75, x - rw * 0.6 + 4 * e)
            : Math.min(xStart - rw * 0.85, x - rw * 0.6 - 4 * (1 - e))
          : dir === 'out'
            ? Math.max(xEnd - rw * 0.25, x - rw * 0.5 - 6 * e)
            : Math.max(xStart, x - 12 * (1 - e));
        el.style.clipPath =
          p >= 1 && dir === 'out'
            ? clipFn(overshoot, cw + overshoot + 8)
            : clipFn(overshoot, clipPx);
        sideRoll.style.transform = `translate3d(${rollLeft.toFixed(1)}px, 0px, 0) scaleX(${scaleX.toFixed(2)})`;
        sideRoll.style.opacity =
          dir === 'out'
            ? p > 0.85
              ? String(Math.max(0, 1 - (p - 0.85) / 0.15))
              : String(0.9 + 0.1 * e)
            : p > 0.8
              ? String(Math.max(0, 1 - (p - 0.8) / 0.2))
              : '1';
      };
    } else if (side === 'bottom') {
      const sideRoll = roll!;
      sideRoll.style.top = '0px';
      sideRoll.style.height = '';
      let lastLeft = -1;
      let lastW = -1;
      const rh = sideRoll.getBoundingClientRect().height || 26;
      const syncBottomBox = (r: DOMRect) => {
        if (r.width <= 0) return;
        if (Math.abs(r.left - lastLeft) > 0.4 || Math.abs(r.width - lastW) > 0.4) {
          lastLeft = r.left;
          lastW = r.width;
          sideRoll.style.left = `${r.left.toFixed(1)}px`;
          sideRoll.style.width = `${r.width.toFixed(1)}px`;
          syncRollVisual(sideRoll, 'bottom', r.width, rh);
        }
      };
      syncBottomBox(cur);
      onResizeBox = syncBottomBox;

      apply = (p: number) => {
        const ch = cur.height || h;
        const topEdge = Math.max(cur.top, 0);
        const botEdge = Math.max(topEdge, Math.min(cur.bottom, vh - (spec.bottomInset ?? 0)));
        const yStart = dir === 'out' ? topEdge : botEdge;
        const yEnd = dir === 'out' ? botEdge : topEdge;
        const e = dir === 'out' ? easeInOut(p) : easeOutCubic(p);
        const y = yStart + (yEnd - yStart) * e;
        const clipTopPx = Math.max(0, y - cur.top);
        const scaleY = dir === 'out' ? 0.65 + 0.45 * e : 1.1 - 0.55 * e;
        const rollTop =
          dir === 'out'
            ? Math.min(yEnd - rh * 0.65, y - rh * 0.55 + 4 * e)
            : Math.min(yStart - rh * 0.75, y - rh * 0.55 - 4 * (1 - e));
        el.style.clipPath =
          p >= 1 && dir === 'out'
            ? clipBottomSide(overshoot, ch + overshoot + 8)
            : clipBottomSide(overshoot, clipTopPx);
        sideRoll.style.transform = `translate3d(0px, ${rollTop.toFixed(1)}px, 0) scaleY(${scaleY.toFixed(2)})`;
        sideRoll.style.opacity =
          dir === 'out'
            ? p > 0.85
              ? String(Math.max(0, 1 - (p - 0.85) / 0.15))
              : String(0.9 + 0.1 * e)
            : p > 0.8
              ? String(Math.max(0, 1 - (p - 0.8) / 0.2))
              : '1';
      };
    } else {
      const topRoll = roll!;
      const xTx = centerX ? '-50%' : '0px';
      let lastLeft = -1;
      let lastW = -1;
      const rh = topRoll.getBoundingClientRect().height || 26;
      const syncTopBox = (r: DOMRect) => {
        if (centerX || r.width <= 0) return;
        if (Math.abs(r.left - lastLeft) > 0.4 || Math.abs(r.width - lastW) > 0.4) {
          lastLeft = r.left;
          lastW = r.width;
          topRoll.style.left = `${r.left.toFixed(1)}px`;
          topRoll.style.width = `${r.width.toFixed(1)}px`;
          syncRollVisual(topRoll, 'top', r.width, rh);
        }
      };
      if (centerX) {
        const rBox = topRoll.getBoundingClientRect();
        syncRollVisual(topRoll, 'top', rBox.width || w, rBox.height || 26);
      } else {
        topRoll.style.top = '0px';
        topRoll.style.height = '';
        syncTopBox(cur);
      }
      onResizeBox = syncTopBox;

      apply = (p: number) => {
        const topEdge = Math.max(cur.top, 0);
        const botEdge = Math.max(topEdge, Math.min(cur.bottom, vh - (spec.bottomInset ?? 0)));
        const yStart = dir === 'out' ? botEdge : topEdge;
        const yEnd = dir === 'out' ? topEdge : botEdge;
        const e = dir === 'out' ? easeInOut(p) : easeOutCubic(p);
        const y = yStart + (yEnd - yStart) * e;
        const visH = Math.max(0, y - cur.top);
        const scaleY = dir === 'out' ? 0.65 + 0.45 * e : 1.1 - 0.55 * e;
        const rollTop =
          dir === 'out'
            ? Math.max(yEnd, y - 10 * e)
            : Math.max(yStart, y - 8 * (1 - 0.35 * e));
        el.style.clipPath =
          (p >= 1 && dir === 'out') || (p === 0 && dir === 'in' && overshoot <= 0)
            ? 'inset(0px 0px 100% 0px)'
            : clipTopVis(overshoot, visH);
        topRoll.style.transform = `translate3d(${xTx}, ${rollTop.toFixed(1)}px, 0) scaleY(${scaleY.toFixed(2)})`;
        topRoll.style.opacity =
          dir === 'out'
            ? String(0.9 + 0.1 * e)
            : p > 0.8
              ? String(Math.max(0, 1 - (p - 0.8) / 0.2))
              : '1';
      };
    }

    const startedAt = performance.now();
    let lastNow = -1;
    let accMs = 0;
    const step = (now: number) => {
      if (done) return;
      if (lastNow < 0) {
        lastNow = now;
        const firstDt =
          dir === 'in' && now - startedAt > 50 ? 16 : Math.min(Math.max(0, now - startedAt), 42);
        accMs = firstDt;
      } else {
        accMs += Math.min(Math.max(0, now - lastNow), 42);
        lastNow = now;
      }
      const p = Math.min(1, accMs / duration);
      apply(p);
      if (p < 1) {
        rafId = requestAnimationFrame(step);
      } else {
        finish();
      }
    };

    apply(0);
    rafId = requestAnimationFrame(step);
    timerId = window.setTimeout(finish, duration * 5 + 400);
  };

  if (dir === 'in') {
    el.style.pointerEvents = '';
    if (side === 'pop') {
      crumple = createCrumpleOverlay(el);
      crumple.applyStep(0);
      el.style.opacity = '0';
    } else {
      el.style.clipPath =
        side === 'right'
          ? clipRight(overshoot, el.offsetWidth + overshoot || 9999)
          : side === 'left'
            ? clipLeft(overshoot, el.offsetWidth + overshoot || 9999)
            : side === 'bottom'
              ? clipBottomSide(overshoot, el.offsetHeight + overshoot || 9999)
              : overshoot > 0
                ? clipTop(overshoot, el.offsetHeight + overshoot || 9999)
                : 'inset(0px 0px 100% 0px)';
    }
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      startLoop();
    } else {
      if (backdrop) backdrop.style.opacity = '0';
      rafId = requestAnimationFrame(startLoop);
      timerId = window.setTimeout(finish, duration + 220);
    }
  } else {
    el.style.pointerEvents = 'none';
    startLoop();
  }

  return () => {
    done = true;
    stop();
    cleanupFx();
  };
}

/**
 * Animates pages and overlay sheets/cards like a paper scroll rolling up when closing
 * and unrolling back down (or from the left side) when opening.
 */
@Injectable({ providedIn: 'root' })
export class PageRoll {
  private readonly router = inject(Router);
  private readonly handmade = inject(Handmade);
  readonly rolling = signal(false);

  private pageEl?: HTMLElement;
  private rollEl?: HTMLElement;
  private cancelPageAnim?: () => void;
  private seq = 0;
  private activeRolls = 0;
  private releasePageRoll?: () => void;
  private waitingForIn = false;
  private readonly activeOverlays = new WeakMap<HTMLElement, () => void>();

  private trackRoll(el: HTMLElement, freezeBg: boolean): () => void {
    let released = false;
    const resumeHm = this.handmade.pause(freezeBg ? undefined : el);
    if (freezeBg && ++this.activeRolls === 1) {
      this.rolling.set(true);
      document.querySelector('snow')?.classList.add('hm-frozen');
      document.querySelector('mascot-guide')?.classList.add('hm-frozen');
    }
    return () => {
      if (released) return;
      released = true;
      resumeHm();
      if (freezeBg && this.activeRolls > 0 && --this.activeRolls === 0) {
        this.rolling.set(false);
        document.querySelector('snow')?.classList.remove('hm-frozen');
        document.querySelector('mascot-guide')?.classList.remove('hm-frozen');
      }
    };
  }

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

  /** Unrolls a newly mounted sheet/modal/toast card. */
  openElement(
    el: HTMLElement,
    backdrop?: HTMLElement | null,
    overshoot = 0,
    side: RollSide = 'top',
  ): void {
    this.cancelElement(el);
    el.style.pointerEvents = '';
    el.style.visibility = '';
    if (this.reducedMotion()) {
      el.style.clipPath = '';
      el.style.transform = '';
      el.style.opacity = '';
      if (backdrop) backdrop.style.opacity = '';
      return;
    }
    const z = (Number(getComputedStyle(el).zIndex) || 31) + 1;
    const roll = side === 'pop' ? null : createRollDom(z, side);
    let releaseRoll: (() => void) | undefined;
    let stopped = false;
    const clearStyles = () => {
      el.classList.remove('hm-frozen');
      el.style.clipPath = '';
      el.style.transform = '';
      el.style.opacity = '';
      el.style.willChange = '';
      el.style.visibility = '';
      el.style.pointerEvents = '';
      if (backdrop) {
        backdrop.style.opacity = '';
        backdrop.style.transition = '';
        backdrop.style.pointerEvents = '';
      }
    };
    const cancel = animateRoll({
      el,
      roll,
      dir: 'in',
      side,
      duration: side === 'pop' ? CRUMPLE_MS : ROLL_MS,
      overshoot,
      centerX: false,
      backdrop,
      onBeforeFreeze: (freezeBg) => {
        if (stopped) return;
        if (freezeBg && releaseRoll) {
          releaseRoll();
          releaseRoll = undefined;
        }
        releaseRoll ??= this.trackRoll(el, freezeBg);
      },
      onFinish: () => {
        if (stopped) return;
        stopped = true;
        this.activeOverlays.delete(el);
        roll?.remove();
        clearStyles();
        releaseRoll?.();
        releaseRoll = undefined;
      },
    });
    this.activeOverlays.set(el, () => {
      if (stopped) return;
      stopped = true;
      cancel();
      roll?.remove();
      clearStyles();
      releaseRoll?.();
      releaseRoll = undefined;
    });
  }

  /** Rolls an open sheet/modal/toast card closed before removing it from the DOM. */
  closeElement(
    el?: HTMLElement | null,
    backdrop?: HTMLElement | null,
    overshoot = 0,
    side: RollSide = 'top',
  ): Promise<void> {
    if (!el) return Promise.resolve();
    this.cancelElement(el);
    if (this.reducedMotion()) return Promise.resolve();

    const z = (Number(getComputedStyle(el).zIndex) || 31) + 1;
    const roll = side === 'pop' ? null : createRollDom(z, side);
    let releaseRoll: (() => void) | undefined;
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        this.activeOverlays.delete(el);
        roll?.remove();
        el.classList.remove('hm-frozen');
        el.style.pointerEvents = '';
        el.style.clipPath = '';
        el.style.transform = '';
        el.style.opacity = '';
        el.style.willChange = '';
        el.style.visibility = 'hidden';
        releaseRoll?.();
        releaseRoll = undefined;
        resolve();
      };
      const cancel = animateRoll({
        el,
        roll,
        dir: 'out',
        side,
        duration: side === 'pop' ? CRUMPLE_MS : ROLL_MS,
        overshoot,
        centerX: false,
        backdrop,
        onBeforeFreeze: (freezeBg) => {
          if (!settled && !releaseRoll) releaseRoll = this.trackRoll(el, freezeBg);
        },
        onFinish: done,
      });
      this.activeOverlays.set(el, () => {
        cancel();
        done();
      });
    });
  }

  cancelElement(el: HTMLElement): void {
    const cancel = this.activeOverlays.get(el);
    if (cancel) {
      this.activeOverlays.delete(el);
      cancel();
    }
    el.classList.remove('hm-frozen');
    el.style.pointerEvents = '';
    el.style.clipPath = '';
    el.style.transform = '';
    el.style.opacity = '';
    el.style.willChange = '';
    el.style.visibility = '';
  }

  rollOut(): Promise<void> {
    const page = this.pageEl;
    const roll = this.rollEl;
    if (!page || !roll || this.reducedMotion()) return Promise.resolve();

    const id = ++this.seq;
    this.cancelPageAnim?.();
    this.cancelPageAnim = undefined;
    this.waitingForIn = false;

    const tabsH = document.querySelector('.tabs')?.getBoundingClientRect().height ?? 0;

    return new Promise<void>((resolve) => {
      let resolved = false;
      const done = () => {
        if (resolved) return;
        resolved = true;
        this.cancelPageAnim = undefined;
        if (id === this.seq) {
          page.classList.remove('hm-frozen');
          page.style.clipPath = 'inset(0px 0px 100% 0px)';
          page.style.pointerEvents = '';
          roll.style.opacity = '1';
          window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
          this.waitingForIn = true;
        } else {
          page.classList.remove('hm-frozen');
          page.style.pointerEvents = '';
        }
        resolve();
      };
      const cancel = animateRoll({
        el: page,
        roll,
        dir: 'out',
        side: 'top',
        duration: ROLL_MS,
        overshoot: 0,
        centerX: true,
        fullscreen: true,
        bottomInset: tabsH,
        onBeforeFreeze: () => {
          if (id === this.seq) this.releasePageRoll ??= this.trackRoll(page, true);
        },
        onFinish: done,
      });
      this.cancelPageAnim = () => {
        cancel();
        done();
      };
    });
  }

  private rollIn(): void {
    const page = this.pageEl;
    const roll = this.rollEl;
    if (!page || !roll) return;

    const id = this.seq;
    this.cancelPageAnim?.();
    this.cancelPageAnim = undefined;
    page.style.pointerEvents = '';

    const tabsH = document.querySelector('.tabs')?.getBoundingClientRect().height ?? 0;
    const cancel = animateRoll({
      el: page,
      roll,
      dir: 'in',
      side: 'top',
      duration: ROLL_MS,
      overshoot: 0,
      centerX: true,
      fullscreen: true,
      bottomInset: tabsH,
      onBeforeFreeze: () => {
        if (id === this.seq) this.releasePageRoll ??= this.trackRoll(page, true);
      },
      onFinish: () => {
        if (id === this.seq) this.reset();
      },
    });
    this.cancelPageAnim = cancel;
  }

  private reset(): void {
    this.cancelPageAnim?.();
    this.cancelPageAnim = undefined;
    this.releasePageRoll?.();
    this.releasePageRoll = undefined;
    if (this.pageEl) {
      this.pageEl.classList.remove('hm-frozen');
      this.pageEl.style.clipPath = '';
      this.pageEl.style.willChange = '';
      this.pageEl.style.pointerEvents = '';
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

/** Applies the shared paper-scroll unroll animation whenever a dialog/sheet/card mounts. */
@Directive({
  selector: '[paperRoll]',
})
export class PaperRollDirective implements OnInit {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly pageRoll = inject(PageRoll);

  readonly backdrop = input<HTMLElement | null>(null, { alias: 'paperRollBackdrop' });
  readonly overshoot = input(0, { alias: 'paperRollOvershoot' });
  readonly side = input<RollSide>('top', { alias: 'paperRollSide' });

  constructor() {
    afterNextRender(() =>
      this.pageRoll.openElement(this.host, this.backdrop(), this.overshoot(), this.side()),
    );
    inject(DestroyRef).onDestroy(() => this.pageRoll.cancelElement(this.host));
  }

  ngOnInit(): void {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const s = this.side();
    if (s === 'pop') {
      this.host.style.transform = 'scale(0.06)';
      this.host.style.opacity = '0';
      return;
    }
    this.host.style.clipPath =
      s === 'right'
        ? 'inset(0px 0px 0px 100%)'
        : s === 'left'
          ? 'inset(0px 100% 0px 0px)'
          : s === 'bottom'
            ? 'inset(100% 0px 0px 0px)'
            : 'inset(0px 0px 100% 0px)';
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
  return inject(PageRoll)
    .rollOut()
    .then(() => true);
};
