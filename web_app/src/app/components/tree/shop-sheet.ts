import {
  Component,
  ElementRef,
  OnDestroy,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { ShopCategory, ShopItem, ShopSet } from '../../core/api';
import { TabSlotBox, shopTabsSvg } from '../../core/handmade';
import { I18n, Key } from '../../core/i18n';
import { ShopState } from '../../core/shop';
import { Store } from '../../core/store';
import { Telegram } from '../../core/telegram';
import { TUNING } from '../../core/tuning';

interface SnakeRange {
  u0: number;
  u1: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);
const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

const TABS: { key: ShopCategory; label: Key }[] = [
  { key: 'figure', label: 'tabFigure' },
  { key: 'lights', label: 'tabLights' },
  { key: 'weather', label: 'tabWeather' },
];

/** Buyable items first, milestone gifts after them in order of friends needed */
const rank = (it: ShopItem): number => (it.friends ? 1e6 + it.friends : 0);

/** Content of the shop sheet: tabs, item cards and collections */
@Component({
  selector: 'shop-sheet',
  template: `
    <div class="sheet-emoji shop-emoji">🛍</div>
    <h2>{{ i18n.t('shopTitle') }}</h2>
    <p class="shop-balance">{{ f('shopBalance', shop.data()?.balance ?? 0) }}</p>

    <div class="shop-tabs" #tabsRow role="tablist" [style.--tab-ms.ms]="tabMs">
      <!-- Hand-drawn hatch snake & outline across the tabs (animated smoothly without ResizeObserver redraws) -->
      <span class="shop-tab-mark" #tabMark aria-hidden="true"></span>
      @for (tab of tabs; track tab.key; let i = $index) {
        <button
          role="tab"
          class="shop-tab"
          [class.on]="category() === tab.key"
          [attr.aria-selected]="category() === tab.key"
          (click)="selectTab(tab.key)"
        >
          {{ i18n.t(tab.label) }}
        </button>
      }
    </div>

    @if (shop.data()) {
      <!-- Pages of the shop: all tabs stay mounted so switching pages never rebuilds SVG cards -->
      <div class="shop-pages" [class.back]="pageBack()" [style.--page-ms.ms]="pageMs">
        @for (tab of tabs; track tab.key) {
          @if (mounted()[tab.key]) {
            @let cat = tab.key;
            @let pane = byCat()[cat];
            @let off = cat !== category() && cat !== leaving();
            <div
              class="shop-page"
              [class.page-in]="entering() === cat"
              [class.page-out]="leaving() === cat"
              [class.is-off]="off"
              [attr.aria-hidden]="off ? 'true' : null"
            >
              @if (cat === 'figure' && !canPlace()) {
                <p class="small muted">{{ i18n.t('no3dPlace') }}</p>
              }
              <div class="shop-grid">
                @for (it of pane.list; track it.key) {
                  <div class="shop-card" [attr.data-rarity]="it.rarity" [class.owned]="it.owned">
                    <div class="card-icon">
                      @if (shop.image(it.key); as src) {
                        <img [src]="src" alt="" />
                      } @else {
                        {{ shop.icon(it.key) }}
                      }
                    </div>
                    <b class="card-name">{{ shop.name(it.key) }}</b>
                    <span class="rarity">{{ rarityText(it.rarity) }}</span>
                    <div class="card-action">
                      @if (it.owned) {
                        <span class="mark"
                          >{{ i18n.t(it.friends ? 'receivedMark' : 'ownedMark') }}
                          @if (it.count > 1) {
                            ×{{ it.count }}
                          }
                        </span>
                        @if (it.category === 'figure' && canPlace()) {
                          @if (it.pads.length) {
                            <span class="small muted">{{
                              it.count > 1
                                ? f('inYardCount', it.pads.length) + '/' + it.count
                                : i18n.t('inYard')
                            }}</span>
                          }
                          @if (shop.spareCount(it) > 0) {
                            <button class="card-btn" (click)="placeFigure.emit(it.key)">
                              {{ i18n.t('placeFigure') }}
                            </button>
                          } @else if (it.count === 1) {
                            <!-- The only copy stands in the yard: move it or take it off -->
                            <button class="card-btn" (click)="placeFigure.emit(it.key)">
                              {{ i18n.t('moveFigure') }}
                            </button>
                            <button
                              class="card-btn quiet"
                              [disabled]="shop.busy()"
                              (click)="remove(it)"
                            >
                              {{ i18n.t('removeFigure') }}
                            </button>
                          }
                        }
                        @if (it.count < it.max) {
                          <!-- Figures can be bought again: one more copy -->
                          @if (confirming() === it.key) {
                            <span class="confirm-q">{{ f('buyConfirm', it.price) }}</span>
                            <div class="confirm-row">
                              <button
                                class="card-btn primary"
                                [disabled]="shop.busy()"
                                (click)="buy(it)"
                              >
                                {{ i18n.t('buyYes') }}
                              </button>
                              <button class="card-btn quiet" (click)="confirming.set(null)">
                                {{ i18n.t('buyNo') }}
                              </button>
                            </div>
                          } @else {
                            <button
                              class="card-btn price"
                              [disabled]="lack(it) > 0"
                              (click)="ask(it)"
                            >
                              {{ f('buyMore', it.price) }}
                            </button>
                          }
                        }
                      } @else if (it.friends > 0) {
                        <span class="friends-gift">{{ giftText(it.friends) }}</span>
                        <div class="friends-bar">
                          <span [style.width.%]="friendsPercent(it)"></span>
                        </div>
                        <span class="small muted">👥 {{ friends() }}/{{ it.friends }}</span>
                      } @else if (confirming() === it.key) {
                        <span class="confirm-q">{{ f('buyConfirm', it.price) }}</span>
                        <div class="confirm-row">
                          <button
                            class="card-btn primary"
                            [disabled]="shop.busy()"
                            (click)="buy(it)"
                          >
                            {{ i18n.t('buyYes') }}
                          </button>
                          <button class="card-btn quiet" (click)="confirming.set(null)">
                            {{ i18n.t('buyNo') }}
                          </button>
                        </div>
                      } @else {
                        <button class="card-btn price" [disabled]="lack(it) > 0" (click)="ask(it)">
                          {{ f('buyBtn', it.price) }}
                        </button>
                        @if (lack(it) > 0) {
                          <span class="small lack">{{ f('notEnough', lack(it)) }}</span>
                        }
                      }
                    </div>
                  </div>
                }
              </div>

              @for (set of pane.sets; track set.key) {
                <div class="shop-set" [class.done]="set.done">
                  <div class="set-head">
                    <b>{{ setName(set.key) }}</b>
                    <span class="set-count"
                      >{{ ownedInSet(set.items) }}/{{ set.items.length }}</span
                    >
                  </div>
                  <div class="set-icons">
                    @for (key of set.items; track key) {
                      <span [class.have]="shop.item(key)?.owned" [title]="shop.name(key)">
                        @if (shop.image(key); as src) {
                          <img [src]="src" alt="" />
                        } @else {
                          {{ shop.icon(key) }}
                        }
                      </span>
                    }
                  </div>
                  <span class="set-bonus">{{
                    set.done ? i18n.t('setDone') : f('setBonus', set.bonus)
                  }}</span>
                </div>
              }
              <p class="small muted">{{ i18n.t('shopHint') }}</p>
            </div>
          }
        }
      </div>
    } @else {
      <p class="muted">{{ i18n.t('loading') }}</p>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: 0.6rem;
    }
    h2 {
      margin: 0;
    }
    .shop-emoji {
      font-size: 2.4rem;
      line-height: 1;
    }
    .shop-balance {
      margin: 0;
      font-weight: 800;
      color: var(--orange);
    }
    .shop-tabs {
      position: relative;
      display: flex;
      gap: 0.4rem;
      background: var(--paper-3);
      border-radius: 2px;
      padding: 0.25rem;
    }
    .shop-tab {
      position: relative;
      z-index: 1;
      flex: 1;
      min-height: 2.5rem;
      font: inherit;
      font-weight: 700;
      font-size: 0.9rem;
      color: var(--second-text-color);
      background: transparent;
      border: 0;
      border-radius: 2px;
      font-family: var(--slab);
      cursor: pointer;
      transition: color 0.14s ease 0s;
    }
    .shop-tab.on {
      color: var(--paper);
      transition: color calc(var(--tab-ms) * 0.25) ease calc(var(--tab-ms) * 0.45);
    }
    @media (hover: hover) and (pointer: fine) {
      .shop-tab:not(.on):hover {
        color: var(--ink);
        transition-delay: 0s;
      }
      .card-icon img {
        filter: drop-shadow(0 3px 4px rgba(0, 0, 0, 0.3));
      }
    }
    .shop-tab-mark {
      position: absolute;
      inset: 0;
      z-index: 0;
      pointer-events: none;
    }
    .shop-pages {
      position: relative;
      display: grid;
    }
    .shop-page {
      grid-area: 1 / 1;
      display: flex;
      flex-direction: column;
      gap: 0.6rem;
      min-width: 0;
      contain: layout style;
    }
    .shop-page.is-off {
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
      height: 100%;
      overflow: hidden;
      visibility: hidden;
      pointer-events: none;
      z-index: -1;
    }
    /* A swipe between screens, as on a phone: both pages move side by side, flat, with the same
       easing (the sheet clips them at its edges) */
    .page-in,
    .page-out {
      --swipe: calc(100% + 2.5rem);
      animation: page-in var(--page-ms) cubic-bezier(0.25, 0.8, 0.25, 1) both;
    }
    .page-out {
      animation-name: page-out;
      pointer-events: none;
    }
    .back .page-in {
      animation-name: page-in-back;
    }
    .back .page-out {
      animation-name: page-out-back;
    }
    /* Forward (a tab on the right): the content goes to the left, the new one comes from the right */
    @keyframes page-in {
      from {
        transform: translateX(var(--swipe));
      }
    }
    @keyframes page-out {
      to {
        transform: translateX(calc(-1 * var(--swipe)));
      }
    }
    @keyframes page-in-back {
      from {
        transform: translateX(calc(-1 * var(--swipe)));
      }
    }
    @keyframes page-out-back {
      to {
        transform: translateX(var(--swipe));
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .page-in,
      .page-out {
        animation: none;
      }
      .shop-tab-mark {
        transition: none;
      }
    }
    .shop-grid {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 0.6rem;
    }
    .shop-card {
      --accent: var(--rarity-common);
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.25rem;
      padding: 0.8rem 0.5rem 0.6rem;
      /* The frame (in the colour of the rarity) is drawn by hand: core/handmade.ts */
      min-width: 0;
      contain: layout style;
    }
    .shop-card[data-rarity='rare'] {
      --accent: var(--rarity-rare);
    }
    .shop-card[data-rarity='epic'] {
      --accent: var(--rarity-epic);
    }
    .shop-card[data-rarity='legendary'] {
      --accent: var(--rarity-legendary);
    }
    .card-icon {
      font-size: 2.3rem;
      line-height: 1.1;
    }
    .card-icon {
      position: relative;
    }
    .card-icon img {
      position: relative;
      display: block;
      width: 5.2rem;
      height: 5.2rem;
      margin: -0.3rem auto -0.2rem;
    }
    .set-icons img {
      display: block;
      width: 2rem;
      height: 2rem;
    }
    .card-name {
      font-size: 0.92rem;
      line-height: 1.2;
      overflow-wrap: anywhere;
    }
    .rarity {
      font-size: 0.72rem;
      font-weight: 700;
      letter-spacing: 0.03em;
      color: var(--accent);
    }
    .card-action {
      width: 100%;
      margin-top: auto;
      padding-top: 0.35rem;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.3rem;
    }
    .card-btn {
      width: 100%;
      min-height: 2.5rem;
      font: inherit;
      font-weight: 700;
      font-size: 0.88rem;
      font-family: var(--slab);
      color: var(--ink);
      background: transparent;
      border: 1.5px solid var(--rule);
      border-radius: 2px;
      padding: 0.4rem 0.3rem;
      cursor: pointer;
    }
    .card-btn.price,
    .card-btn.primary {
      /* The block of ink is drawn by hand; keep CSS fallback so labels are never blank */
      color: var(--on-stamp);
      background: var(--buy);
      border-color: transparent;
    }
    .card-btn.quiet {
      color: var(--second-text-color);
      border: 1px dashed var(--rule-soft);
    }
    .card-btn:disabled {
      opacity: 0.45;
      cursor: default;
    }
    .confirm-q {
      font-weight: 700;
      font-size: 0.85rem;
      color: var(--orange);
    }
    .confirm-row {
      width: 100%;
      display: grid;
      grid-template-columns: 1.2fr 1fr;
      gap: 0.3rem;
    }
    .lack {
      color: var(--stamp);
    }
    .mark {
      color: var(--green-color);
      font-weight: 700;
      font-size: 0.88rem;
    }
    .friends-gift {
      font-weight: 700;
      font-size: 0.85rem;
      color: var(--gold-color);
    }
    .friends-bar {
      width: 100%;
      height: 0.4rem;
      background: var(--paper-3);
      border-radius: 1rem;
      overflow: hidden;
    }
    .friends-bar span {
      display: block;
      height: 100%;
      background: linear-gradient(90deg, var(--primary-color), var(--gold-color));
    }
    .shop-set {
      display: grid;
      grid-template-columns: 1fr auto;
      align-items: center;
      gap: 0.3rem 0.6rem;
      text-align: left;
      padding: 0.7rem 0.8rem;
      background: rgba(255, 209, 102, 0.06);
      border: 1px dashed rgba(255, 209, 102, 0.4);
      border-radius: 1rem;
    }
    .shop-set.done {
      border-style: solid;
      border-color: var(--green-color);
      background: rgba(6, 214, 160, 0.08);
    }
    .set-head {
      display: flex;
      gap: 0.6rem;
      align-items: baseline;
    }
    .set-count {
      color: var(--second-text-color);
      font-size: 0.85rem;
    }
    .set-icons {
      grid-column: 1;
      display: flex;
      gap: 0.35rem;
      font-size: 1.3rem;
    }
    .set-icons span {
      opacity: 0.3;
      filter: grayscale(1);
    }
    .set-icons span.have {
      opacity: 1;
      filter: none;
    }
    .set-bonus {
      grid-column: 2;
      grid-row: 1 / span 2;
      font-weight: 800;
      color: var(--orange);
      white-space: nowrap;
    }
    .done .set-bonus {
      color: var(--green-color);
    }
  `,
})
export class ShopSheet implements OnDestroy {
  protected readonly i18n = inject(I18n);
  protected readonly shop = inject(ShopState);
  private readonly tg = inject(Telegram);
  private readonly store = inject(Store);

  /** Figures can be placed only in the 3D yard */
  readonly canPlace = input(true);
  /** Something was bought or moved: the tree should be reloaded */
  readonly changed = output<void>();
  /** The user wants to choose a courtyard place for this figure */
  readonly placeFigure = output<string>();

  private readonly tabsRow = viewChild<ElementRef<HTMLElement>>('tabsRow');
  private readonly tabMark = viewChild<ElementRef<HTMLElement>>('tabMark');

  protected readonly tabs = TABS;
  protected readonly tabMs = TUNING.shopTabMs;
  protected readonly pageMs = TUNING.shopPageMs;
  protected readonly category = signal<ShopCategory>('figure');
  protected readonly mounted = signal<Record<ShopCategory, boolean>>({
    figure: true,
    lights: false,
    weather: false,
  });
  protected readonly leaving = signal<ShopCategory | null>(null);
  protected readonly entering = signal<ShopCategory | null>(null);
  private swipeTimer = 0;
  private tabRaf = 0;
  private tabsRo?: ResizeObserver;
  private tabSvg: SVGSVGElement | null = null;
  private tabFills: SVGGElement[] = [];
  private tabEdgeSets: SVGPathElement[][] = [];
  private ranges1: SnakeRange[] = [];
  private ranges2: SnakeRange[] = [];
  private live1: SnakeRange = { u0: 0, u1: 330 };
  private live2: SnakeRange = { u0: 0, u1: 330 };
  private builtSize = '';
  private readonly idleCleanups: (() => void)[] = [];
  /** The page turned back (to a tab on the left) */
  protected readonly pageBack = signal(false);
  private readonly activeIndex = computed(() => TABS.findIndex((t) => t.key === this.category()));
  protected readonly confirming = signal<string | null>(null);

  protected readonly friends = computed(() => this.shop.data()?.friends ?? 0);
  protected readonly byCat = computed<Record<ShopCategory, { list: ShopItem[]; sets: ShopSet[] }>>(
    () => {
      const items = this.shop.items();
      const allSets = this.shop.data()?.sets ?? [];
      const pack = (cat: ShopCategory) => ({
        list: items
          .filter((i) => i.category === cat)
          // Buyable by price first, milestone gifts at the end
          .sort((a, b) => rank(a) - rank(b) || a.price - b.price),
        sets: allSets.filter((s) => s.items.some((key) => this.shop.item(key)?.category === cat)),
      });
      return { figure: pack('figure'), lights: pack('lights'), weather: pack('weather') };
    },
  );

  constructor() {
    this.shop.load();
    this.shop.preloadImages();
    afterNextRender(() => {
      const row = this.tabsRow()?.nativeElement;
      if (!row) return;
      this.setupTabMark();
      this.tabsRo = new ResizeObserver(() => this.setupTabMark());
      this.tabsRo.observe(row);
    });
    const afterIdle = (fn: () => void, ms: number) => {
      if (typeof requestIdleCallback === 'function') {
        const id = requestIdleCallback(fn, { timeout: ms });
        this.idleCleanups.push(() => cancelIdleCallback(id));
      } else {
        const id = window.setTimeout(fn, ms);
        this.idleCleanups.push(() => clearTimeout(id));
      }
    };
    afterIdle(() => {
      this.mounted.update((m) => (m.lights ? m : { ...m, lights: true }));
      afterIdle(() => {
        this.mounted.update((m) => (m.weather ? m : { ...m, weather: true }));
      }, 250);
    }, 200);
  }

  ngOnDestroy(): void {
    window.clearTimeout(this.swipeTimer);
    if (this.tabRaf) cancelAnimationFrame(this.tabRaf);
    this.tabsRo?.disconnect();
    this.idleCleanups.forEach((fn) => fn());
  }

  private setupTabMark(): void {
    const row = this.tabsRow()?.nativeElement;
    const host = this.tabMark()?.nativeElement;
    if (!row || !host) return;
    const w = Math.round(row.clientWidth);
    const h = Math.round(row.clientHeight);
    if (w <= 0 || h <= 0) return;
    const key = `${w}x${h}`;
    if (key === this.builtSize) return;
    const btns = Array.from(row.querySelectorAll<HTMLElement>('.shop-tab'));
    if (btns.length !== TABS.length) return;
    const slots: TabSlotBox[] = btns.map((b) => ({
      x: b.offsetLeft,
      y: b.offsetTop,
      w: b.offsetWidth,
      h: b.offsetHeight,
    }));
    this.builtSize = key;
    host.innerHTML = shopTabsSvg(w, h, slots, 17);
    const svg = host.querySelector<SVGSVGElement>('svg');
    if (!svg) return;
    this.tabSvg = svg;
    this.tabFills = Array.from(svg.querySelectorAll<SVGGElement>('.tab-fill'));
    this.tabEdgeSets = Array.from(svg.querySelectorAll<SVGGElement>('.tab-edges')).map((g) =>
      Array.from(g.querySelectorAll<SVGPathElement>('.tab-edge')),
    );
    const refs = Array.from(svg.querySelectorAll<SVGPathElement>('.tab-snake-ref'));
    this.ranges1 = refs[0] ? this.measureRanges(refs[0], slots.length) : [];
    this.ranges2 = refs[1] ? this.measureRanges(refs[1], slots.length) : this.ranges1;
    this.snapMark(this.activeIndex());
  }

  private measureRanges(pathEl: SVGPathElement, count: number): SnakeRange[] {
    const total = pathEl.getTotalLength();
    const d = pathEl.getAttribute('d') ?? '';
    const starts = (pathEl.dataset['starts'] ?? '').split(',').map(Number);
    const ends = (pathEl.dataset['ends'] ?? '').split(',').map(Number);
    if (!total || starts.length !== count || ends.length !== count) {
      return Array.from({ length: count }, (_, i) => ({
        u0: (i / count) * 1000,
        u1: ((i + 1) / count) * 1000,
      }));
    }
    const probe = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    const lenAt = (idx: number): number => {
      if (idx <= 0) return 0;
      if (idx >= d.length) return 1000;
      probe.setAttribute('d', d.slice(0, idx));
      return (probe.getTotalLength() / total) * 1000;
    };
    return Array.from({ length: count }, (_, i) => ({
      u0: lenAt(starts[i]),
      u1: lenAt(ends[i]),
    }));
  }

  private applySnake(r1: SnakeRange, r2: SnakeRange): void {
    this.live1 = r1;
    this.live2 = r2;
    const svg = this.tabSvg;
    if (!svg) return;
    svg.style.setProperty('--s1-len', Math.max(0, r1.u1 - r1.u0).toFixed(1));
    svg.style.setProperty('--s1-off', (-r1.u0).toFixed(1));
    svg.style.setProperty('--s2-len', Math.max(0, r2.u1 - r2.u0).toFixed(1));
    svg.style.setProperty('--s2-off', (-r2.u0).toFixed(1));
  }

  private setSlotOutline(
    slot: number,
    mode: 'shown' | 'hidden' | 'erasing' | 'drawing',
    p = 1,
  ): void {
    const fill = this.tabFills[slot];
    const edges = this.tabEdgeSets[slot];
    if (!edges) return;
    if (mode === 'shown') {
      if (fill) fill.style.opacity = '0.42';
      edges.forEach((e) => {
        e.style.strokeDasharray = '1 2';
        e.style.strokeDashoffset = '0';
        e.style.opacity = '0.88';
      });
      return;
    }
    if (mode === 'hidden') {
      if (fill) fill.style.opacity = '0';
      edges.forEach((e) => {
        e.style.strokeDasharray = '1 2';
        e.style.strokeDashoffset = '1';
        e.style.opacity = '0';
      });
      return;
    }
    if (mode === 'erasing') {
      if (fill) fill.style.opacity = (0.42 * (1 - p)).toFixed(3);
      edges.forEach((e, idx) => {
        const ep = clamp((p - idx * 0.1) / 0.7, 0, 1);
        e.style.strokeDasharray = '1 2';
        e.style.strokeDashoffset = (-ep).toFixed(3);
        e.style.opacity = ep >= 0.99 ? '0' : '0.88';
      });
      return;
    }
    if (fill) fill.style.opacity = (0.42 * p).toFixed(3);
    edges.forEach((e, idx) => {
      const dp = clamp((p - idx * 0.1) / 0.7, 0, 1);
      e.style.strokeDasharray = '1 2';
      e.style.strokeDashoffset = (1 - dp).toFixed(3);
      e.style.opacity = dp <= 0.01 ? '0' : '0.88';
    });
  }

  private snapMark(idx: number): void {
    const r1 = this.ranges1[idx];
    const r2 = this.ranges2[idx];
    if (r1 && r2) this.applySnake(r1, r2);
    TABS.forEach((_, i) => this.setSlotOutline(i, i === idx ? 'shown' : 'hidden'));
  }

  private crawlMark(fromIdx: number, toIdx: number): void {
    if (this.tabRaf) cancelAnimationFrame(this.tabRaf);
    this.tabRaf = 0;
    if (
      !this.tabSvg ||
      !this.ranges1[toIdx] ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      this.snapMark(toIdx);
      return;
    }

    const start1 = { ...this.live1 };
    const start2 = { ...this.live2 };
    const end1 = this.ranges1[toIdx];
    const end2 = this.ranges2[toIdx];
    const forward = toIdx > fromIdx;
    const t0 = performance.now();

    TABS.forEach((_, i) => {
      if (i !== fromIdx && i !== toIdx) this.setSlotOutline(i, 'hidden');
    });

    const tick = (now: number) => {
      const p = clamp((now - t0) / this.tabMs, 0, 1);
      // 1. Old tab outline erases early while fill fades
      if (p < 0.28) {
        this.setSlotOutline(fromIdx, 'erasing', easeOutCubic(clamp(p / 0.24, 0, 1)));
      } else {
        this.setSlotOutline(fromIdx, 'hidden');
      }

      // 2. Hatch snake extends head-first and retracts tail-behind toward destination
      const q = clamp((p - 0.08) / 0.76, 0, 1);
      const head = easeOutCubic(clamp(q * 1.22, 0, 1));
      const tail = easeInOut(clamp((q - 0.18) / 0.82, 0, 1));
      const k0 = forward ? tail : head;
      const k1 = forward ? head : tail;
      this.applySnake(
        { u0: lerp(start1.u0, end1.u0, k0), u1: lerp(start1.u1, end1.u1, k1) },
        { u0: lerp(start2.u0, end2.u0, k0), u1: lerp(start2.u1, end2.u1, k1) },
      );

      // 3. New tab outline draws onto the paper as the snake arrives
      if (p > 0.72) {
        this.setSlotOutline(toIdx, 'drawing', easeOutCubic(clamp((p - 0.72) / 0.28, 0, 1)));
      } else {
        this.setSlotOutline(toIdx, 'hidden');
      }

      if (p < 1) {
        this.tabRaf = requestAnimationFrame(tick);
      } else {
        this.tabRaf = 0;
        this.snapMark(toIdx);
      }
    };

    this.tabRaf = requestAnimationFrame(tick);
  }

  protected f(key: Key, value: number): string {
    return this.i18n.t(key).replace('%s', String(value));
  }

  protected setName(key: string): string {
    return this.i18n.dict.sets[key] ?? key;
  }

  protected rarityText(rarity: string): string {
    return this.i18n.dict.rarity[rarity] ?? rarity;
  }

  protected giftText(n: number): string {
    return this.f(n === 1 ? 'giftForOne' : 'giftFor', n);
  }

  protected friendsPercent(it: ShopItem): number {
    return Math.min(100, (this.friends() / it.friends) * 100);
  }

  protected lack(it: ShopItem): number {
    return Math.max(0, it.price - (this.shop.data()?.balance ?? 0));
  }

  protected ownedInSet(keys: string[]): number {
    return keys.filter((k) => this.shop.item(k)?.owned).length;
  }

  protected selectTab(tab: ShopCategory): void {
    const from = this.activeIndex();
    const to = TABS.findIndex((t) => t.key === tab);
    if (to === from) return;
    this.tg.haptic('light');
    this.crawlMark(from, to);
    this.mounted.update((m) => (m[tab] ? m : { ...m, [tab]: true }));
    window.clearTimeout(this.swipeTimer);
    this.leaving.set(TABS[from].key);
    this.entering.set(tab);
    this.pageBack.set(to < from);
    this.category.set(tab);
    this.confirming.set(null);
    this.swipeTimer = window.setTimeout(() => {
      this.leaving.set(null);
      this.entering.set(null);
    }, this.pageMs);
  }

  protected ask(it: ShopItem): void {
    this.tg.haptic('light');
    this.confirming.set(it.key);
  }

  protected async buy(it: ShopItem): Promise<void> {
    const result = await this.shop.buy(it.key);
    this.confirming.set(null);
    if (result === 'ok') this.changed.emit();
  }

  protected async remove(it: ShopItem): Promise<void> {
    if (await this.shop.place(it.key, null)) {
      this.store.showToast(this.i18n.t('removedToast'));
      this.changed.emit();
    }
  }
}
