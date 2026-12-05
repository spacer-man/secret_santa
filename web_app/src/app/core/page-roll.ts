import {
  DestroyRef,
  Directive,
  ElementRef,
  Injectable,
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

const ROLL_UP_MS = 210;
const ROLL_DOWN_MS = 260;

const easeInOut = (p: number): number =>
  p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;

const easeOutCubic = (p: number): number => 1 - Math.pow(1 - p, 3);

function createRollDom(zIndex: number): HTMLElement {
  const roll = document.createElement('div');
  roll.className = 'paper-roll';
  roll.setAttribute('aria-hidden', 'true');
  roll.style.zIndex = String(zIndex);
  const core = document.createElement('span');
  core.className = 'paper-roll-core';
  roll.append(core);
  document.body.append(roll);
  return roll;
}

interface RollSpec {
  el: HTMLElement;
  roll: HTMLElement;
  dir: 'in' | 'out';
  duration: number;
  overshoot: number;
  centerX: boolean;
  bottomInset?: number;
  backdrop?: HTMLElement | null;
  onFrameStart?: () => void;
  onFinish?: () => void;
}

function clipStr(ov: number, bottomPx: number): string {
  return ov > 0
    ? `inset(${-ov}px ${-ov}px ${bottomPx.toFixed(1)}px ${-ov}px)`
    : `inset(0px 0px ${bottomPx.toFixed(1)}px 0px)`;
}

/** Runs one synchronized rAF roll animation with a timer fallback. Returns a cancel callback. */
function animateRoll(spec: RollSpec): () => void {
  const { el, roll, dir, duration, overshoot, centerX, backdrop, onFinish } = spec;
  let rafId = 0;
  let timerId = 0;
  let done = false;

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

  const finish = () => {
    if (done) return;
    done = true;
    stop();
    onFinish?.();
  };

  const startLoop = () => {
    if (done) return;
    const rect = el.getBoundingClientRect();
    const vh = window.innerHeight || 800;
    const h = rect.height;
    if (h <= 0) {
      finish();
      return;
    }

    const topEdge = Math.max(rect.top, 0);
    const botEdge = Math.max(topEdge, Math.min(rect.bottom, vh - (spec.bottomInset ?? 0)));
    const yStart = dir === 'out' ? botEdge : topEdge;
    const yEnd = dir === 'out' ? topEdge : botEdge;
    const xTx = centerX ? '-50%' : '0px';
    if (!centerX) {
      roll.style.left = `${rect.left.toFixed(1)}px`;
      roll.style.width = `${rect.width.toFixed(1)}px`;
    }

    el.style.willChange = 'clip-path';
    if (backdrop) {
      backdrop.style.transition = `opacity ${Math.round(duration * 0.8)}ms ease`;
      backdrop.style.opacity = dir === 'in' ? '1' : '0';
      if (dir === 'out') backdrop.style.pointerEvents = 'none';
    }

    const t0 = performance.now();
    const apply = (p: number) => {
      const e = dir === 'out' ? easeInOut(p) : easeOutCubic(p);
      const y = yStart + (yEnd - yStart) * e;
      const clipBot = Math.max(0, h - (y - rect.top));
      const scaleY = dir === 'out' ? 0.65 + 0.45 * e : 1.1 - 0.55 * e;
      const rollTop =
        dir === 'out' ? Math.max(yEnd, y - 10 * e) : Math.max(yStart, y - 10 * (1 - e));
      el.style.clipPath = clipStr(overshoot, p >= 1 && dir === 'out' ? h + overshoot + 8 : clipBot);
      roll.style.transform = `translate3d(${xTx}, ${rollTop.toFixed(1)}px, 0) scaleY(${scaleY.toFixed(2)})`;
      roll.style.opacity =
        dir === 'out'
          ? String(0.9 + 0.1 * e)
          : p > 0.8
            ? String(Math.max(0, 1 - (p - 0.8) / 0.2))
            : '1';
    };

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
    spec.onFrameStart?.();
    rafId = requestAnimationFrame(step);
    timerId = window.setTimeout(finish, duration + 140);
  };

  if (dir === 'in') {
    // Wait one frame so newly inserted templates finish layout before reading bounds
    el.style.clipPath = 'inset(0px 0px 100% 0px)';
    if (backdrop) backdrop.style.opacity = '0';
    rafId = requestAnimationFrame(startLoop);
    timerId = window.setTimeout(finish, duration + 220);
  } else {
    el.style.pointerEvents = 'none';
    startLoop();
  }

  return () => {
    done = true;
    stop();
  };
}

/**
 * Animates pages and overlay sheets/cards like a paper scroll rolling up when closing
 * and unrolling back down when opening. The cylinder and clip-path update in a single rAF.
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

  /** Unrolls a newly mounted sheet/modal/toast card top-to-bottom. */
  openElement(el: HTMLElement, backdrop?: HTMLElement | null, overshoot = 0): void {
    this.cancelElement(el);
    if (this.reducedMotion()) return;
    const z = (Number(getComputedStyle(el).zIndex) || 31) + 1;
    const roll = createRollDom(z);
    let stopped = false;
    const cancel = animateRoll({
      el,
      roll,
      dir: 'in',
      duration: ROLL_DOWN_MS,
      overshoot,
      centerX: false,
      backdrop,
      onFinish: () => {
        if (stopped) return;
        stopped = true;
        this.activeOverlays.delete(el);
        roll.remove();
        el.style.clipPath = '';
        el.style.willChange = '';
        if (backdrop) {
          backdrop.style.opacity = '';
          backdrop.style.transition = '';
        }
      },
    });
    this.activeOverlays.set(el, () => {
      if (stopped) return;
      stopped = true;
      cancel();
      roll.remove();
    });
  }

  /** Rolls an open sheet/modal/toast card bottom-to-top before removing it from the DOM. */
  closeElement(el?: HTMLElement | null, backdrop?: HTMLElement | null, overshoot = 0): Promise<void> {
    if (!el) return Promise.resolve();
    this.cancelElement(el);
    if (this.reducedMotion()) return Promise.resolve();

    const z = (Number(getComputedStyle(el).zIndex) || 31) + 1;
    const roll = createRollDom(z);
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        this.activeOverlays.delete(el);
        roll.remove();
        resolve();
      };
      const cancel = animateRoll({
        el,
        roll,
        dir: 'out',
        duration: ROLL_UP_MS,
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
          roll.style.opacity = '1';
          window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
          this.waitingForIn = true;
        }
        resolve();
      };
      const cancel = animateRoll({
        el: page,
        roll,
        dir: 'out',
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

    const tabsH = document.querySelector('.tabs')?.getBoundingClientRect().height ?? 0;
    const cancel = animateRoll({
      el: page,
      roll,
      dir: 'in',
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
export class PaperRollDirective {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly pageRoll = inject(PageRoll);

  readonly backdrop = input<HTMLElement | null>(null, { alias: 'paperRollBackdrop' });
  readonly overshoot = input(0, { alias: 'paperRollOvershoot' });

  constructor() {
    if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      this.host.style.clipPath = 'inset(0px 0px 100% 0px)';
    }
    afterNextRender(() =>
      this.pageRoll.openElement(this.host, this.backdrop(), this.overshoot()),
    );
    inject(DestroyRef).onDestroy(() => this.pageRoll.cancelElement(this.host));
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
