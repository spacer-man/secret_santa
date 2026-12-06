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
import { paperRollGraphic } from './handmade';

const ROLL_UP_MS = 210;
const ROLL_DOWN_MS = 260;
const CRUMPLE_IN_MS = 380;
const CRUMPLE_OUT_MS = 270;

export type RollSide = 'top' | 'bottom' | 'left' | 'right' | 'pop';

const easeInOut = (p: number): number =>
  p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;

const easeOutCubic = (p: number): number => 1 - Math.pow(1 - p, 3);

const easeOutBack = (p: number): number => {
  const c1 = 1.6;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2);
};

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
  bottomInset?: number;
  backdrop?: HTMLElement | null;
  onFinish?: () => void;
}

function clipTop(ov: number, bottomPx: number): string {
  return ov > 0
    ? `inset(${-ov}px ${-ov}px ${bottomPx.toFixed(1)}px ${-ov}px)`
    : `inset(0px 0px ${bottomPx.toFixed(1)}px 0px)`;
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

// Clockwise vertices around a crumpled sheet: [crumpledX, crumpledY, flatX, flatY, unfoldDelay]
const CRUMPLE_VERTS: readonly [number, number, number, number, number][] = [
  [21, 26, -12, -12, 0.0], // top-left corner flap opens early
  [44, 34, 32, -12, 0.12], // upper fold valley
  [66, 20, 68, -12, 0.08],
  [82, 29, 112, -12, 0.2], // top-right snaps slightly later
  [68, 49, 112, 36, 0.14], // right waist tucked inward
  [84, 70, 112, 74, 0.06],
  [74, 83, 112, 112, 0.18], // bottom-right corner
  [52, 67, 66, 112, 0.22], // lower fold valley
  [30, 81, 30, 112, 0.1],
  [17, 72, -12, 112, 0.16], // bottom-left corner
  [33, 52, -12, 68, 0.24], // left waist crease
  [16, 39, -12, 28, 0.05],
];

/** Builds a jagged unfolding polygon clip-path at progress `u` (0 = crumpled lump, 1 = flat sheet). */
function crumplePolygon(u: number): string {
  const pts = CRUMPLE_VERTS.map(([cx, cy, fx, fy, delay]) => {
    const local = Math.max(0, Math.min(1, (u - delay) / (1 - delay)));
    // Snap outward along creases without overshooting past flat bounds
    const e = 1 - Math.pow(1 - local, 2.4);
    const x = cx + (fx - cx) * e;
    const y = cy + (fy - cy) * e;
    return `${x.toFixed(1)}% ${y.toFixed(1)}%`;
  });
  return `polygon(${pts.join(',')})`;
}

/** Attaches temporary paper-crease facets & fold lines clipped to the uncrumpling element. */
function createCrumpleFx(host: HTMLElement): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'paper-crumple-fx');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML =
    '<polygon points="0,0 44,45 0,52" fill="rgba(0,0,0,0.34)"/>' +
    '<polygon points="0,0 56,0 44,45" fill="rgba(255,255,255,0.16)"/>' +
    '<polygon points="56,0 100,0 61,40 44,45" fill="rgba(0,0,0,0.28)"/>' +
    '<polygon points="100,0 100,52 61,40" fill="rgba(255,255,255,0.14)"/>' +
    '<polygon points="61,40 100,52 100,100 57,56" fill="rgba(0,0,0,0.36)"/>' +
    '<polygon points="57,56 100,100 46,100 39,62" fill="rgba(255,255,255,0.12)"/>' +
    '<polygon points="0,52 44,45 39,62 0,100" fill="rgba(255,255,255,0.10)"/>' +
    '<polygon points="0,100 39,62 46,100" fill="rgba(0,0,0,0.32)"/>' +
    '<path d="M0,0 L44,45 L100,100 M100,0 L61,40 L39,62 L0,100 M56,0 L44,45 L46,100 M0,52 L44,45 L61,40 L100,52" fill="none" stroke="rgba(0,0,0,0.45)" stroke-width="0.9"/>' +
    '<path d="M0.8,0.8 L44.6,44.4 L100,99.2 M99.2,0.8 L61.6,40.7 L39.7,62.7 L0.8,99.2" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="0.7"/>';
  host.appendChild(svg);
  return svg;
}

/** Runs one synchronized rAF roll animation with a timer fallback. Returns a cancel callback. */
function animateRoll(spec: RollSpec): () => void {
  const { el, roll, dir, side, duration, overshoot, centerX, backdrop, onFinish } = spec;
  let rafId = 0;
  let timerId = 0;
  let done = false;
  let fx: SVGSVGElement | null = null;

  const stop = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (timerId) {
      clearTimeout(timerId);
      timerId = 0;
    }
  };

  const cleanupFx = () => {
    fx?.remove();
    fx = null;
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
    const rect = el.getBoundingClientRect();
    const vh = window.innerHeight || 800;
    const h = rect.height;
    const w = rect.width;
    if (h <= 0 || w <= 0) {
      finish();
      return;
    }

    el.style.willChange = side === 'pop' ? 'transform, clip-path, opacity' : 'clip-path';
    if (backdrop) {
      if (dir === 'in') {
        backdrop.style.opacity = '0';
        void backdrop.offsetHeight;
      }
      backdrop.style.transition = `opacity ${Math.round(duration * 0.8)}ms ease`;
      backdrop.style.opacity = dir === 'in' ? '1' : '0';
      if (dir === 'out') backdrop.style.pointerEvents = 'none';
    }

    let apply: (p: number) => void;
    if (side === 'pop') {
      fx = createCrumpleFx(el);
      apply = (p: number) => {
        const u = dir === 'in' ? easeOutCubic(p) : 1 - easeInOut(p);
        const sBase = 0.28 + 0.72 * (dir === 'in' ? easeOutBack(p) : u);
        // Asymmetric squash & settling rotation as folds snap open and smooth flat
        const wrinkle = Math.sin(u * Math.PI);
        const sx = sBase * (1 + 0.05 * wrinkle * (dir === 'in' ? 1 : -1));
        const sy = sBase * (1 - 0.04 * wrinkle);
        const rot =
          (1 - u) * (dir === 'in' ? -8 : 7) + 1.4 * Math.sin(u * Math.PI * 1.5) * (1 - u);
        const skew = (1 - u) * (dir === 'in' ? 5 : -4.5);
        el.style.clipPath = crumplePolygon(u);
        el.style.transform = `scale(${sx.toFixed(3)}, ${sy.toFixed(3)}) rotate(${rot.toFixed(2)}deg) skewX(${skew.toFixed(2)}deg)`;
        el.style.opacity =
          dir === 'in'
            ? String(Math.min(1, p * 4))
            : String(p > 0.65 ? Math.max(0, 1 - (p - 0.65) / 0.35) : 1);
        if (fx) {
          fx.style.opacity =
            dir === 'in'
              ? String(Math.max(0, 1 - easeOutCubic(Math.max(0, (p - 0.14) / 0.86))))
              : String(Math.min(1, p * 2.2));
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
      syncSideBox(rect);

      const fromRight = side === 'right';
      const clipFn = fromRight ? clipRight : clipLeft;
      apply = (p: number) => {
        const cur = el.getBoundingClientRect();
        const cw = cur.width || w;
        syncSideBox(cur);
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
      syncBottomBox(rect);

      apply = (p: number) => {
        const cur = el.getBoundingClientRect();
        const ch = cur.height || h;
        syncBottomBox(cur);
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
        syncTopBox(rect);
      }

      apply = (p: number) => {
        const cur = centerX ? rect : el.getBoundingClientRect();
        const ch = cur.height || h;
        syncTopBox(cur);
        const topEdge = Math.max(cur.top, 0);
        const botEdge = Math.max(topEdge, Math.min(cur.bottom, vh - (spec.bottomInset ?? 0)));
        const yStart = dir === 'out' ? botEdge : topEdge;
        const yEnd = dir === 'out' ? topEdge : botEdge;
        const e = dir === 'out' ? easeInOut(p) : easeOutCubic(p);
        const y = yStart + (yEnd - yStart) * e;
        const clipBot = Math.max(0, ch - (y - cur.top));
        const scaleY = dir === 'out' ? 0.65 + 0.45 * e : 1.1 - 0.55 * e;
        const rollTop =
          dir === 'out' ? Math.max(yEnd, y - 10 * e) : Math.max(yStart, y - 10 * (1 - e));
        el.style.clipPath =
          p >= 1 && dir === 'out'
            ? clipTop(overshoot, ch + overshoot + 8)
            : clipTop(overshoot, clipBot);
        topRoll.style.transform = `translate3d(${xTx}, ${rollTop.toFixed(1)}px, 0) scaleY(${scaleY.toFixed(2)})`;
        topRoll.style.opacity =
          dir === 'out'
            ? String(0.9 + 0.1 * e)
            : p > 0.8
              ? String(Math.max(0, 1 - (p - 0.8) / 0.2))
              : '1';
      };
    }

    const t0 = performance.now();
    const step = (now: number) => {
      if (done) return;
      const p = Math.min(1, (now - t0) / duration);
      apply(p);
      if (p < 1) {
        rafId = requestAnimationFrame(step);
      } else {
        finish();
      }
    };

    apply(0);
    rafId = requestAnimationFrame(step);
    timerId = window.setTimeout(finish, duration + 140);
  };

  if (dir === 'in') {
    el.style.pointerEvents = '';
    if (side === 'pop') {
      el.style.clipPath = crumplePolygon(0);
      el.style.transform = 'scale(0.28, 0.28) rotate(-8deg) skewX(5deg)';
      el.style.opacity = '0';
    } else {
      el.style.clipPath =
        side === 'right'
          ? clipRight(overshoot, el.offsetWidth + overshoot || 9999)
          : side === 'left'
            ? clipLeft(overshoot, el.offsetWidth + overshoot || 9999)
            : side === 'bottom'
              ? clipBottomSide(overshoot, el.offsetHeight + overshoot || 9999)
              : clipTop(overshoot, el.offsetHeight + overshoot || 9999);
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
  readonly rolling = signal(false);

  private pageEl?: HTMLElement;
  private rollEl?: HTMLElement;
  private cancelPageAnim?: () => void;
  private seq = 0;
  private waitingForIn = false;
  private readonly activeOverlays = new WeakMap<HTMLElement, () => void>();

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
    if (this.reducedMotion()) {
      el.style.clipPath = '';
      el.style.transform = '';
      el.style.opacity = '';
      if (backdrop) backdrop.style.opacity = '';
      return;
    }
    const z = (Number(getComputedStyle(el).zIndex) || 31) + 1;
    const roll = side === 'pop' ? null : createRollDom(z, side);
    let stopped = false;
    const clearStyles = () => {
      el.style.clipPath = '';
      el.style.transform = '';
      el.style.opacity = '';
      el.style.willChange = '';
      el.style.pointerEvents = '';
      if (backdrop) {
        backdrop.style.opacity = '';
        backdrop.style.transition = '';
      }
    };
    const cancel = animateRoll({
      el,
      roll,
      dir: 'in',
      side,
      duration: side === 'pop' ? CRUMPLE_IN_MS : ROLL_DOWN_MS,
      overshoot,
      centerX: false,
      backdrop,
      onFinish: () => {
        if (stopped) return;
        stopped = true;
        this.activeOverlays.delete(el);
        roll?.remove();
        clearStyles();
      },
    });
    this.activeOverlays.set(el, () => {
      if (stopped) return;
      stopped = true;
      cancel();
      roll?.remove();
      clearStyles();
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
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        this.activeOverlays.delete(el);
        roll?.remove();
        el.style.pointerEvents = '';
        el.style.transform = '';
        el.style.opacity = '';
        resolve();
      };
      const cancel = animateRoll({
        el,
        roll,
        dir: 'out',
        side,
        duration: side === 'pop' ? CRUMPLE_OUT_MS : ROLL_UP_MS,
        overshoot,
        centerX: false,
        backdrop,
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
    el.style.pointerEvents = '';
    el.style.clipPath = '';
    el.style.transform = '';
    el.style.opacity = '';
    el.style.willChange = '';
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
    this.rolling.set(true);

    return new Promise<void>((resolve) => {
      let resolved = false;
      const done = () => {
        if (resolved) return;
        resolved = true;
        this.cancelPageAnim = undefined;
        if (id === this.seq) {
          page.style.clipPath = 'inset(0px 0px 100% 0px)';
          page.style.pointerEvents = '';
          roll.style.opacity = '1';
          window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
          this.waitingForIn = true;
        } else {
          page.style.pointerEvents = '';
        }
        resolve();
      };
      const cancel = animateRoll({
        el: page,
        roll,
        dir: 'out',
        side: 'top',
        duration: ROLL_UP_MS,
        overshoot: 0,
        centerX: true,
        bottomInset: tabsH,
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
      duration: ROLL_DOWN_MS,
      overshoot: 0,
      centerX: true,
      bottomInset: tabsH,
      onFinish: () => {
        if (id === this.seq) this.reset();
      },
    });
    this.cancelPageAnim = cancel;
  }

  private reset(): void {
    this.cancelPageAnim?.();
    this.cancelPageAnim = undefined;
    this.rolling.set(false);
    if (this.pageEl) {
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
  return inject(PageRoll).rollOut().then(() => true);
};
