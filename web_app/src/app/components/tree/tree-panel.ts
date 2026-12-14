import {
  Component,
  DestroyRef,
  ElementRef,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { KeyValuePipe } from '@angular/common';
import { NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs';
import { Api, MandarinTx, MyWish, TreeBall, TreeData } from '../../core/api';
import { I18n } from '../../core/i18n';
import { Store } from '../../core/store';
import { Telegram } from '../../core/telegram';
import { confetti } from '../fx/confetti';
import { BallArt, BallDefs } from './ball-art';
import { ShopState } from '../../core/shop';
import { Tree3d } from '../tree3d/tree-3d';
import { LIGHT_SKINS } from '../tree3d/skins';
import { ShopSheet } from './shop-sheet';
import { DebugPanel } from './debug-panel';
import { SceneSwitch } from '../../core/scene-switch';
import { PageRoll, PaperRollDirective, RollSide } from '../../core/page-roll';
import { Handmade } from '../../core/handmade';
import { SheetPages } from '../../core/sheet-pages';
import { Mascot } from '../../core/mascot';
import { City, DAYTIME_MODES, Daytime, DaytimeMode, PHASE_ICONS, Place } from '../../core/daytime';

const SEEN_KEY = 'santa.tree.seen';
const SNOW_KEY = 'santa.snowfall.v2';
const LIGHTS_KEY = 'santa.cabinLights';
/** Shop items that unlock the dense snowfall modes (by mode index) */
const SNOW_ITEMS: Record<number, string> = { 2: 'snow-snowfall', 3: 'snow-blizzard' };

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function readSnow(): number {
  try {
    const v = localStorage.getItem(SNOW_KEY);
    return v === null ? 1 : Math.min(3, Math.max(0, Number(v) || 0));
  } catch {
    return 1;
  }
}

type Sheet =
  | { kind: 'ball'; ball: TreeBall; wish?: MyWish }
  | { kind: 'star' }
  | { kind: 'wallet'; history?: MandarinTx[] }
  | { kind: 'pad'; pad: number; corner: string; item: string | null }
  | { kind: 'snow' }
  | { kind: 'daytime' }
  | { kind: 'lights' }
  | null;

function readSeen(): Record<string, string> | null {
  try {
    return JSON.parse(localStorage.getItem(SEEN_KEY) ?? 'null');
  } catch {
    return null;
  }
}

/** The tree with its HUD: mandarins, festive level, ball/star/wallet sheets */
@Component({
  selector: 'tree-panel',
  imports: [Tree3d, BallArt, BallDefs, KeyValuePipe, ShopSheet, DebugPanel, PaperRollDirective],
  template: `
    @if (tree(); as t) {
      <section class="tree-card">
        @if (debugTools() || store.me()?.manage_rehearsal) {
          @defer (on immediate) {
            <debug-panel [tree]="t" (changed)="debugChanged($event)" />
          }
        }
        <div class="hud">
          <span class="hud-title">🎄 {{ i18n.t('myTree') }}</span>
          <div class="hud-actions">
            <button
              class="mandarin-chip"
              (click)="openShop()"
              [attr.aria-label]="i18n.t('shopTitle')"
            >
              🛍
            </button>
            <button class="mandarin-chip" (click)="openWallet()">🍊 {{ t.mandarins }}</button>
          </div>
        </div>
        <div class="scene-wrap">
          @for (mode of [sceneMode()]; track mode) {
            @if (mode === 'off') {
              <!-- Debug: no scene at all, to see whether the lag comes from it -->
              <div class="scene-off">Сцена выключена (🐞)</div>
            } @else {
              <tree-3d
                #scene3d
                [force2d]="mode === '2d'"
                [tree]="t"
                [decorMode]="decorMode()"
                [preview]="preview()"
                [snowfall]="shownSnow()"
                [daytime]="daytime.sun()"
                [cabinLights]="shownLights()"
                [paused]="
                  !onHome() ||
                  shopOpen() ||
                  sheet()?.kind === 'wallet' ||
                  !!sheets.active() ||
                  mascot.sheetOpen() ||
                  pageRoll.rolling()
                "
                (cabinClick)="openLights()"
                (padClick)="openPad($event)"
                (focused)="cornerFocused.set(true)"
                (focusLost)="cornerFocused.set(false)"
                [newHung]="newHung()"
                [newLit]="newLit()"
                (ballClick)="openBall($event)"
                (addBall)="router.navigateByUrl('/new')"
                (starClick)="openSheet({ kind: 'star' })"
              />
            }
          }
          @if (decorMode()) {
            <p class="drag-hint decor-hint">
              ✨
              {{
                i18n.t(
                  preview() ? 'decorHintConfirm' : cornerFocused() ? 'decorHintPlace' : 'decorHint'
                )
              }}
            </p>
            @if (preview()) {
              <!-- The figure is tried on a place: put it there for real -->
              <button class="decor-btn decor-confirm" (click)="confirmPreview()">
                ✓ {{ i18n.t('padPutHere') }}
              </button>
            }
            @if (cornerFocused()) {
              <!-- Back to the whole yard: choose another heap without leaving the mode -->
              <button class="decor-btn decor-back" (click)="backToYard()">
                ← {{ i18n.t('decorBack') }}
              </button>
            }
            <button class="decor-btn active" (click)="toggleDecor()">
              ✓ {{ i18n.t('decorDone') }}
            </button>
          } @else {
            <p class="drag-hint">↔ {{ i18n.t('dragHint') }}</p>
            <button class="decor-btn" (click)="toggleDecor()">⛄ {{ i18n.t('decorate') }}</button>
          }
          <button class="snow-btn" (click)="openSnow()" [attr.aria-label]="i18n.t('snowfall')">
            {{ snowModes[snowfall()].icon }}
          </button>
          <button
            class="snow-btn daytime-btn"
            (click)="openSheet({ kind: 'daytime' })"
            [attr.aria-label]="i18n.t('daytime')"
          >
            {{ phaseIcons[daytime.phase()] }}
          </button>
        </div>
        <div class="level">
          <div class="row between small">
            <b>✨ {{ i18n.t('festiveLevel') }}: {{ t.level }}/10</b>
            <span class="muted">{{ t.points }}{{ t.level_to ? ' / ' + t.level_to : '' }}</span>
          </div>
          <div class="level-bar"><span [style.width.%]="progress()"></span></div>
          @if (!t.balls.length) {
            <p class="small">{{ i18n.t('emptyTree') }}</p>
          } @else if (!t.level_to) {
            <p class="small">{{ i18n.t('levelMax') }}</p>
          } @else {
            <p class="small muted">{{ i18n.t('levelHint') }}</p>
          }
        </div>
      </section>
    } @else {
      <section class="tree-card tree-skeleton"></section>
    }

    @if (sheet(); as s) {
      @let sheetKey =
        s.kind === 'pad' ? 'pad:' + s.corner : s.kind === 'ball' ? 'ball:' + s.ball.id : s.kind;
      @for (k of [sheetKey]; track k) {
        <div
          #sheetBackdrop
          class="sheet-backdrop"
          [class.clear]="s.kind === 'lights'"
          tabindex="-1"
          (click)="backdropClick()"
          (keydown.escape)="closeSheet()"
        ></div>
        @let tall = isTallSheet(s.kind);
        @let side = sheetSide(s.kind);
        <div
          #sheetEl
          class="sheet"
          [class.compact]="s.kind === 'lights'"
          [class.tall]="tall"
          [class.pop-card]="side === 'pop'"
          paperRoll
          [paperRollBackdrop]="sheetBackdrop"
          [paperRollOvershoot]="tall || side === 'pop' ? 0 : 20"
          [paperRollSide]="side"
          role="dialog"
        >
          @if (!tall) {
            <button
              type="button"
              class="sheet-x"
              (click)="closeSheet()"
              [attr.aria-label]="i18n.t('close')"
              [title]="i18n.t('close')"
            >
              ✕
            </button>
          }
          @switch (s.kind) {
            @case ('ball') {
              @if (s.kind === 'ball') {
                <div class="pop-scroll">
                  <svg viewBox="-40 -40 80 80" class="sheet-ball">
                    <defs ballDefs></defs>
                    <g
                      ballArt
                      [color]="s.ball.color"
                      [pattern]="s.ball.pattern"
                      [state]="s.ball.state"
                    ></g>
                  </svg>
                  <p>{{ stateText(s.ball) }}</p>
                  @if (s.wish) {
                    <p class="wish-text quote">{{ s.wish.text }}</p>
                    @if (s.wish.feedback.recipients) {
                      <div class="feedback">
                        @for (r of s.wish.feedback.reactions | keyvalue; track r.key) {
                          <span class="chip">{{ r.key }} {{ r.value }}</span>
                        }
                      </div>
                      @for (reply of s.wish.feedback.replies; track $index) {
                        <blockquote>💌 {{ reply }}</blockquote>
                      }
                    }
                  }
                </div>
              }
            }
            @case ('star') {
              <div class="sheet-emoji">{{ tree()?.level === 10 ? '🌟' : '⭐' }}</div>
              <p>{{ tree()?.level === 10 ? i18n.t('starOn') : i18n.t('starOff') }}</p>
            }
            @case ('pad') {
              @if (s.kind === 'pad') {
                <div class="sheet-emoji">
                  @if (s.item && shop.image(s.item); as src) {
                    <img class="sheet-figure" [src]="src" alt="" />
                  } @else {
                    {{ s.item ? shop.icon(s.item) : '✨' }}
                  }
                </div>
                <h2>{{ cornerName(s.corner) }}</h2>
                @if (s.item && !padReplacing()) {
                  <p class="muted">
                    <b>{{ shop.name(s.item) }}.</b> {{ i18n.t('padTaken') }}
                  </p>
                  <button class="btn btn-primary wide" (click)="padReplacing.set(true)">
                    {{ i18n.t('padReplace') }}
                  </button>
                  <button
                    class="btn btn-secondary wide"
                    [disabled]="shop.busy()"
                    (click)="padRemove(s.item, s.pad)"
                  >
                    {{ i18n.t('padRemove') }}
                  </button>
                } @else if (shop.spare().length) {
                  <p class="muted">{{ i18n.t('padFree') }}</p>
                  @for (f of shop.spare(); track f.key) {
                    <button
                      class="btn btn-secondary wide pad-pick"
                      [disabled]="shop.busy()"
                      (click)="padPick(s.pad, f.key, !!s.item)"
                    >
                      @if (shop.image(f.key); as src) {
                        <img class="pick-figure" [src]="src" alt="" />
                      } @else {
                        {{ shop.icon(f.key) }}
                      }
                      {{ shop.name(f.key) }}
                      @if (shop.spareCount(f) > 1) {
                        ×{{ shop.spareCount(f) }}
                      }
                      — {{ i18n.t(s.item ? 'padPutHere' : 'padTry') }}
                    </button>
                  }
                  @if (padReplacing()) {
                    <button class="btn btn-ghost wide" (click)="padReplacing.set(false)">
                      {{ i18n.t('padBack') }}
                    </button>
                  }
                } @else {
                  <p class="muted">{{ i18n.t('padFreeEmpty') }}</p>
                  <button class="btn btn-primary wide" (click)="openShop()">
                    🛍 {{ i18n.t('toShop') }}
                  </button>
                }
              }
            }
            @case ('snow') {
              <div class="sheet-emoji">🌨</div>
              <h2>{{ i18n.t('snowfall') }}</h2>
              <div class="snow-modes">
                @for (m of snowModes; track m.key; let i = $index) {
                  <button
                    class="snow-mode"
                    [class.selected]="shownSnow() === i"
                    [class.locked]="!isUnlocked(i)"
                    (click)="pickSnow(i)"
                  >
                    <span class="snow-icon">{{ m.icon }}</span>
                    <span>{{ i18n.dict.snowModes[m.key] }}</span>
                    @if (!isUnlocked(i)) {
                      <small>🔒 {{ snowPriceText(i) }}</small>
                    }
                  </button>
                }
              </div>
              @if (lockedSnow(); as locked) {
                <p class="small muted">
                  {{ i18n.t('snowLocked').replace('%s', '' + locked.price) }}
                </p>
                <button
                  class="btn btn-primary wide"
                  [disabled]="shop.busy() || locked.lack > 0"
                  (click)="buySnow(locked.index)"
                >
                  {{ i18n.t('buyBtnFull').replace('%s', '' + locked.price) }}
                </button>
                @if (locked.lack > 0) {
                  <p class="small lack">
                    {{ i18n.t('notEnough').replace('%s', '' + locked.lack) }}
                  </p>
                }
              }
            }
            @case ('daytime') {
              <div class="sheet-emoji">{{ phaseIcons[daytime.phase()] }}</div>
              <h2>{{ i18n.t('daytime') }}</h2>
              <div class="snow-modes daytime-modes">
                @for (m of daytimeModes; track m) {
                  <button
                    class="snow-mode"
                    [class.selected]="daytime.mode() === m"
                    (click)="daytime.set(m)"
                  >
                    <span class="snow-icon">{{ phaseIcons[m] }}</span>
                    <span>{{ i18n.dict.daytimeModes[m] }}</span>
                  </button>
                }
              </div>
              <p class="small muted">
                @if (daytime.mode() === 'auto') {
                  {{ i18n.t('daytimeNow').replace('%s', daytime.clock()) }}
                  {{ sunText() }}
                } @else {
                  {{ i18n.t('daytimeFixed') }}
                }
              </p>
              @if (daytime.mode() === 'auto') {
                <!-- Where the sun is counted for: the timezone's city, or a place picked here -->
                <div class="place-row">
                  <span>
                    📍 <b>{{ placeName() }}</b> · {{ daytime.placeTimezone() }}
                    <small class="muted">{{
                      i18n.dict.placeSources[daytime.place().source]
                    }}</small>
                  </span>
                  @if (!placeOpen()) {
                    <button class="btn btn-ghost" (click)="placeOpen.set(true)">
                      {{ i18n.t('placeChange') }}
                    </button>
                  }
                </div>
                @if (pendingPlace(); as p) {
                  <div class="place-pick note place-ask">
                    <p class="small">
                      {{
                        i18n
                          .t('placeAsk')
                          .replace('%c', placeTitle(p.place))
                          .replace('%n', p.timezone)
                          .replace('%o', store.me()?.timezone ?? '')
                      }}
                    </p>
                    <button class="btn btn-primary wide" (click)="answerPlace(true)">
                      {{ i18n.t('placeAskYes').replace('%n', p.timezone) }}
                    </button>
                    <button class="btn btn-ghost wide" (click)="answerPlace(false)">
                      {{ i18n.t('placeAskNo').replace('%o', store.me()?.timezone ?? '') }}
                    </button>
                  </div>
                } @else if (placeOpen()) {
                  <div class="place-pick">
                    <input
                      class="textarea place-input"
                      type="search"
                      autocomplete="off"
                      [placeholder]="i18n.t('placeSearch')"
                      (input)="searchCity($any($event.target).value)"
                    />
                    @for (c of cityHits(); track c.en) {
                      <button class="btn btn-secondary wide" (click)="pickCity(c)">
                        {{ lang === 'ru' ? c.ru : c.en }}
                      </button>
                    }
                    @if (cityQuery() && !cityHits().length) {
                      <p class="small muted">{{ i18n.t('placeNotFound') }}</p>
                    }
                    <button
                      class="btn btn-secondary wide"
                      [disabled]="locating()"
                      (click)="geolocate()"
                    >
                      🛰 {{ i18n.t(locating() ? 'placeLocating' : 'placeGeo') }}
                    </button>
                    @if (geoError(); as err) {
                      <p class="small lack">{{ i18n.dict.placeGeoErrors[err] }}</p>
                    }
                    @if (daytime.place().source === 'city' || daytime.place().source === 'geo') {
                      <button class="btn btn-ghost wide" (click)="resetPlace()">
                        {{ i18n.t('placeReset') }}
                      </button>
                    }
                    <p class="small muted">🔒 {{ i18n.t('placePrivate') }}</p>
                  </div>
                }
              }
            }
            @case ('lights') {
              <h3 class="compact-title">🏠 {{ i18n.t('cabinLights') }}</h3>
              <div class="skin-strip">
                <button
                  class="snow-mode"
                  [class.selected]="!shownLights()"
                  (click)="pickLights(null)"
                >
                  <span class="snow-icon">🌑</span>
                  <span>{{ i18n.dict.lightSkins['none'] }}</span>
                </button>
                @for (l of lightSkins; track l) {
                  <button
                    class="snow-mode"
                    [class.selected]="shownLights() === l"
                    [class.locked]="!ownsLights(l)"
                    (click)="pickLights(l)"
                  >
                    <span class="snow-icon">{{ lightIcons[l] }}</span>
                    <span>{{ i18n.dict.lightSkins[l] }}</span>
                    @if (!ownsLights(l)) {
                      <small>🔒 {{ lightsPrice(l) }}</small>
                    }
                  </button>
                }
              </div>
              @if (lockedLights(); as locked) {
                <div class="buy-row">
                  <span class="small muted">{{
                    i18n.t('lightsLocked').replace('%s', '' + locked.price)
                  }}</span>
                  <button
                    class="btn btn-primary"
                    [disabled]="shop.busy() || locked.lack > 0"
                    (click)="buyLights(locked.key)"
                  >
                    {{
                      locked.lack > 0
                        ? i18n.t('notEnough').replace('%s', '' + locked.lack)
                        : i18n.t('buyBtnFull').replace('%s', '' + locked.price)
                    }}
                  </button>
                </div>
              }
            }
            @case ('wallet') {
              <div class="sheet-emoji">🍊</div>
              <h2>{{ i18n.t('mandarins') }}: {{ tree()?.mandarins }}</h2>
              <button class="btn btn-primary wide" (click)="openShop()">
                {{ i18n.t('shopOpen') }}
              </button>
              <h3>{{ i18n.t('howToEarn') }}</h3>
              <ul class="earn">
                @for (r of rewards(); track r.reason) {
                  <li>
                    <span>{{ reasonText(r.reason) }}</span
                    ><b>+{{ r.amount }} 🍊</b>
                  </li>
                }
              </ul>
              @if (s.kind === 'wallet' && s.history?.length) {
                <h3>{{ i18n.t('history') }}</h3>
                <ul class="earn">
                  @for (tx of s.history; track $index) {
                    <li>
                      <span>{{ reasonText(tx.reason) }}</span
                      ><b [class.neg]="tx.amount < 0">{{ signed(tx.amount) }}</b>
                    </li>
                  }
                </ul>
              }
            }
          }
        </div>
        @if (tall) {
          <button
            class="theme-toggle icon-btn pin-tag sheet-close-pin"
            [class.closing]="sheetClosing()"
            (click)="closeSheet()"
            [attr.aria-label]="i18n.t('close')"
            [title]="i18n.t('close')"
          >
            ✕
          </button>
        }
      }
    }

    @if (shopMounted()) {
      @let activeShop = shopOpen();
      @let dormantShop = !activeShop && !shopWarming();
      <div
        #shopBackdrop
        class="sheet-backdrop"
        [class.sheet-dormant]="!activeShop"
        tabindex="-1"
        (click)="shopBackdropClick()"
        (keydown.escape)="closeShop()"
      ></div>
      <div
        #shopEl
        class="sheet"
        [class.tall]="activeShop || shopWarming()"
        [class.sheet-dormant]="dormantShop"
        [class.sheet-warming]="shopWarming()"
        role="dialog"
      >
        @defer (on immediate) {
          <shop-sheet
            [canPlace]="!scene3d()?.is2d()"
            (changed)="load()"
            (placeFigure)="startPlacing($event)"
          />
        }
      </div>
      @if (activeShop) {
        <button
          class="theme-toggle icon-btn pin-tag sheet-close-pin"
          [class.closing]="shopClosing()"
          (click)="closeShop()"
          [attr.aria-label]="i18n.t('close')"
          [title]="i18n.t('close')"
        >
          ✕
        </button>
      }
    }
  `,
})
export class TreePanel {
  protected readonly i18n = inject(I18n);
  protected readonly router = inject(Router);
  private readonly api = inject(Api);
  protected readonly store = inject(Store);
  private readonly tg = inject(Telegram);

  protected readonly tree = signal<TreeData | null>(null);
  protected readonly newHung = signal<string[]>([]);
  protected readonly newLit = signal<string[]>([]);
  protected readonly sheet = signal<Sheet>(null);
  protected readonly sheetClosing = signal(false);
  private readonly sheetEl = viewChild<ElementRef<HTMLElement>>('sheetEl');
  private readonly sheetBackdrop = viewChild<ElementRef<HTMLElement>>('sheetBackdrop');
  /** Development only: the server allows the debug panel (admins with DEBUG_TOOLS=1) */
  protected readonly debugTools = computed(() => !!this.store.me()?.debug);
  private readonly sceneSwitch = inject(SceneSwitch);
  protected readonly pageRoll = inject(PageRoll);
  private readonly handmade = inject(Handmade);
  protected readonly sheets = inject(SheetPages);
  protected readonly mascot = inject(Mascot);
  protected readonly onHome = signal(true);
  protected readonly shopMounted = signal(false);
  protected readonly shopOpen = signal(false);
  protected readonly shopClosing = signal(false);
  protected readonly shopWarming = signal(false);
  private readonly shopEl = viewChild<ElementRef<HTMLElement>>('shopEl');
  private readonly shopBackdrop = viewChild<ElementRef<HTMLElement>>('shopBackdrop');
  private shopOpenedAt = 0;
  private shopDormantRelease?: () => void;
  private shopSeq = 0;
  /** Debug: 3D / 2D / no scene; `?scene=` works for everybody, the stored choice only for admins */
  protected readonly sceneMode = computed(() => {
    const mode = this.sceneSwitch.mode();
    const url = new URLSearchParams(location.search).get('scene');
    return url || this.debugTools() ? mode : '3d';
  });
  protected readonly decorMode = signal(false);
  protected readonly cornerFocused = signal(false);

  protected readonly shop = inject(ShopState);
  /** Figure chosen in the shop to be placed: the next free place tapped tries it on at once */
  protected readonly placing = signal<string | null>(null);
  /** A figure tried on a free place: its translucent preview stands there until confirmed */
  protected readonly preview = signal<{ item: string; pad: number } | null>(null);
  private placeSettling = false;
  protected readonly padReplacing = signal(false);

  /** Keys of owned shop items: from the tree, fresher from the shop once it is loaded */
  private readonly owned = computed(
    () => new Set([...(this.tree()?.owned ?? []), ...this.shop.ownedKeys()]),
  );

  // Time of day: as on the user's clock or picked by hand (free)
  protected readonly daytime = inject(Daytime);
  protected readonly daytimeModes: DaytimeMode[] = DAYTIME_MODES;
  protected readonly phaseIcons = PHASE_ICONS;
  // Where the sun is counted for (stays in this browser)
  protected readonly lang = this.i18n.lang();
  protected readonly placeOpen = signal(false);
  protected readonly cityQuery = signal('');
  protected readonly cityHits = signal<City[]>([]);
  protected readonly locating = signal(false);
  protected readonly geoError = signal<'denied' | 'unavailable' | null>(null);
  /** A place in another timezone waiting for "move the timezone too?" */
  protected readonly pendingPlace = signal<{ place: Place; timezone: string } | null>(null);
  protected readonly placeName = computed(() => {
    const p = this.daytime.place();
    const name = this.lang === 'ru' ? p.ru : p.en;
    return name ?? `${p.lat.toFixed(1)}°, ${p.lon.toFixed(1)}°`;
  });

  protected async searchCity(query: string): Promise<void> {
    this.cityQuery.set(query);
    const hits = await this.daytime.search(query);
    // An answer to an older query must not replace a newer one
    if (this.cityQuery() === query) this.cityHits.set(hits);
  }

  protected pickCity(city: City): Promise<void> {
    return this.offerPlace(this.daytime.placeOfCity(city));
  }

  protected async geolocate(): Promise<void> {
    this.locating.set(true);
    this.geoError.set(null);
    try {
      const { result, place } = await this.daytime.locate();
      if (place) await this.offerPlace(place);
      else if (result !== 'ok') this.geoError.set(result);
    } catch {
      this.store.showToast(this.i18n.t('error'));
    } finally {
      this.locating.set(false);
    }
  }

  /** A place in another timezone: asked first (the gift time moves with it) */
  private async offerPlace(place: Place): Promise<void> {
    const timezone = this.daytime.timezoneFor(place);
    if (timezone) {
      this.pendingPlace.set({ place, timezone });
      return;
    }
    await this.applyPlace(place);
  }

  /** Yes: the city and its timezone. No: nothing changes (they must agree) */
  protected async answerPlace(yes: boolean): Promise<void> {
    const pending = this.pendingPlace();
    this.pendingPlace.set(null);
    if (!pending || !yes) return;
    await this.applyPlace(pending.place);
    this.store.showToast(this.i18n.t('placeTzChanged').replace('%s', pending.timezone));
  }

  private async applyPlace(place: Place): Promise<void> {
    try {
      await this.daytime.setPlace(place);
      this.closePlace();
    } catch {
      this.store.showToast(this.i18n.t('error'));
    }
  }

  protected placeTitle(place: Place): string {
    const name = this.lang === 'ru' ? place.ru : place.en;
    return name ?? `${place.lat.toFixed(1)}°, ${place.lon.toFixed(1)}°`;
  }

  protected resetPlace(): void {
    this.daytime.resetPlace();
    this.closePlace();
  }

  private closePlace(): void {
    this.placeOpen.set(false);
    this.pendingPlace.set(null);
    this.cityQuery.set('');
    this.cityHits.set([]);
    this.geoError.set(null);
  }

  /** Today's sunrise and sunset here, or the polar night / day */
  protected readonly sunText = computed(() => {
    const { rise, set, up } = this.daytime.today();
    if (rise || set)
      return this.i18n
        .t('daytimeSun')
        .replace('%r', rise ?? '—')
        .replace('%s', set ?? '—');
    return this.i18n.t(up ? 'daytimePolarDay' : 'daytimePolarNight');
  });

  // Snowfall strength: dense modes are bought in the shop
  protected readonly snowModes = [
    { key: 'clear', icon: '✨' },
    { key: 'light', icon: '❄️' },
    { key: 'snowfall', icon: '🌨' },
    { key: 'blizzard', icon: '🌬' },
  ];
  private readonly snowChoice = signal(readSnow());
  private readonly unlockedSnow = computed(() =>
    [0, 1, 2, 3].filter((i) => !SNOW_ITEMS[i] || this.owned().has(SNOW_ITEMS[i])),
  );
  /** Chosen mode; a mode that is not owned falls back to light snow */
  protected readonly snowfall = computed(() =>
    this.unlockedSnow().includes(this.snowChoice()) ? this.snowChoice() : 1,
  );
  private readonly previewSnow = signal<number | null>(null);
  protected readonly shownSnow = computed(() => {
    const preview = this.previewSnow();
    return this.sheet()?.kind === 'snow' && preview !== null ? preview : this.snowfall();
  });
  /** A locked mode picked for a try-on */
  protected readonly lockedSnow = computed(() => {
    const index = this.previewSnow();
    if (index === null || this.unlockedSnow().includes(index)) return null;
    const price = this.snowPrice(index) ?? 0;
    return { index, price, lack: this.lack(price) };
  });

  // Fringe lights under the cabin roof: skins from the shop (locked = try-on)
  protected readonly lightSkins = LIGHT_SKINS;
  protected readonly lightIcons: Record<string, string> = {
    multi: '🎨',
    warm: '🤍',
    gold: '✨',
    icy: '🧊',
    candy: '🍭',
    flakes: '❄️',
    rainbow: '🌈',
    stars: '⭐',
    sparks: '💫',
    starbow: '🌠',
    starfall: '🌌',
    meteor: '☄️',
  };
  private readonly storedLights = signal<string | null>(readStored(LIGHTS_KEY));
  private readonly ownLights = computed(() => {
    const key = this.storedLights();
    return key && this.owned().has('lights-' + key) ? key : null;
  });
  private readonly previewLights = signal<string | null | undefined>(undefined);
  protected readonly shownLights = computed(() => {
    const preview = this.previewLights();
    return this.sheet()?.kind === 'lights' && preview !== undefined ? preview : this.ownLights();
  });
  protected readonly lockedLights = computed(() => {
    const key = this.previewLights();
    if (!key || this.ownsLights(key)) return null;
    const price = this.lightsPriceNum(key);
    return { key, price, lack: this.lack(price) };
  });

  protected readonly scene3d = viewChild<Tree3d>('scene3d');

  protected readonly progress = computed(() => {
    const t = this.tree();
    if (!t) return 0;
    if (!t.level_to) return 100;
    // The whole way from level 1 to 10: every new level fills a part of the bar
    const inside = Math.min(
      1,
      Math.max(0, (t.points - t.level_from) / (t.level_to - t.level_from)),
    );
    return ((t.level - 1 + inside) / 9) * 100;
  });

  protected readonly rewards = computed(() =>
    Object.entries(this.store.config()?.rewards ?? {}).map(([reason, amount]) => ({
      reason,
      amount,
    })),
  );

  constructor() {
    this.load();
    this.shop.load();
    const destroyRef = inject(DestroyRef);
    destroyRef.onDestroy(() => this.shopDormantRelease?.());
    this.router.events
      .pipe(
        filter((e): e is NavigationEnd => e instanceof NavigationEnd),
        takeUntilDestroyed(destroyRef),
      )
      .subscribe((e) => {
        const atHome = e.urlAfterRedirects.split(/[?#]/)[0] === '/';
        const wasHome = this.onHome();
        this.onHome.set(atHome);
        if (atHome && !wasHome) void this.load();
      });
    this.warmUpShop(destroyRef);
  }

  /** Prefetches the shop chunk, thumbnails, and mounts a dormant ShopSheet in idle time */
  private warmUpShop(destroyRef: DestroyRef): void {
    let cancelled = false;
    let timerId = 0;
    let idleId = 0;
    const run = () => {
      if (cancelled) return;
      void import('./shop-sheet');
      this.shop.preloadImages();
      if (this.shopMounted()) return;
      this.shopWarming.set(true);
      this.shopMounted.set(true);
      const finishWarm = (tries = 0) => {
        if (cancelled || this.shopOpen()) {
          this.shopWarming.set(false);
          return;
        }
        const el = this.shopEl()?.nativeElement;
        if (el && el.querySelector('shop-sheet') && el.offsetHeight > 80) {
          this.handmade.flush();
          // Give lazy tabs a brief moment to draw SVGs during warmup before parking dormant
          if (tries >= 5 || el.querySelectorAll('.shop-card').length >= 1) {
            el.style.visibility = 'hidden';
            this.shopDormantRelease ??= this.handmade.pause(el);
            this.shopWarming.set(false);
            return;
          }
        }
        if (tries < 20) timerId = window.setTimeout(() => finishWarm(tries + 1), 80);
        else this.shopWarming.set(false);
      };
      timerId = window.setTimeout(() => finishWarm(), 80);
    };
    if (typeof requestIdleCallback === 'function')
      idleId = requestIdleCallback(run, { timeout: 2500 });
    else timerId = window.setTimeout(run, 900);
    destroyRef.onDestroy(() => {
      cancelled = true;
      if (idleId && typeof cancelIdleCallback === 'function') cancelIdleCallback(idleId);
      clearTimeout(timerId);
    });
  }

  async load(): Promise<void> {
    try {
      const tree = await this.api.tree();
      this.animateChanges(tree);
      this.tree.set(tree);
    } catch {}
  }

  /** The debug panel changed the level or the balance: show it, refresh the shop */
  protected debugChanged(tree: TreeData): void {
    this.tree.set(tree);
    this.shop.load();
  }

  /** Balls that were hung / lit since the last visit get an animation */
  private animateChanges(tree: TreeData): void {
    const seen = readSeen();
    const now: Record<string, string> = {};
    tree.balls.forEach((b) => (now[b.id] = b.state));
    try {
      localStorage.setItem(SEEN_KEY, JSON.stringify(now));
    } catch {}
    if (!seen) return; // First visit: nothing is "new"

    const hung = tree.balls.filter(
      (b) => b.state !== 'box' && (!seen[b.id] || seen[b.id] === 'box'),
    );
    const lit = tree.balls.filter((b) => b.state === 'lit' && seen[b.id] !== 'lit');
    this.newHung.set(hung.map((b) => b.id));
    this.newLit.set(lit.map((b) => b.id));
    if (lit.length) {
      setTimeout(() => {
        confetti();
        this.tg.haptic('success');
        this.store.showToast(this.i18n.t('newLit'));
      }, 600);
    } else if (hung.length) {
      setTimeout(() => this.store.showToast(this.i18n.t('newHung')), 900);
    }
  }

  async openBall(ball: TreeBall): Promise<void> {
    this.tg.haptic('light');
    this.openSheet({ kind: 'ball', ball });
    try {
      const wish = (await this.api.wishes()).find((w) => w.id === ball.id);
      const current = this.sheet();
      if (current?.kind === 'ball' && current.ball.id === ball.id)
        this.sheet.set({ kind: 'ball', ball, wish });
    } catch {}
  }

  ownsLights(key: string): boolean {
    return this.owned().has('lights-' + key);
  }

  /** When the current sheet was opened (see backdropClick) */
  private sheetOpenedAt = 0;

  protected isTallSheet(kind: NonNullable<Sheet>['kind']): boolean {
    return kind === 'wallet';
  }

  protected sheetSide(kind: NonNullable<Sheet>['kind']): RollSide {
    if (this.isTallSheet(kind)) return 'top';
    if (kind === 'lights' || kind === 'snow' || kind === 'daytime') return 'bottom';
    return 'pop';
  }

  /**
   * A tap on the scene opens a sheet on pointerup; the browser then sends the `click` of
   * the same tap, and it lands on the backdrop that has just appeared under the finger:
   * the sheet (e.g. cabin lights or star) closed at once. That click is not the user's.
   */
  private sheetSeq = 0;

  protected async openSheet(sheet: NonNullable<Sheet>): Promise<void> {
    const cur = this.sheet();
    if (
      cur &&
      cur.kind === sheet.kind &&
      (sheet.kind !== 'pad' || (cur.kind === 'pad' && cur.corner === sheet.corner)) &&
      (sheet.kind !== 'ball' || (cur.kind === 'ball' && cur.ball.id === sheet.ball.id))
    ) {
      return;
    }
    const seq = ++this.sheetSeq;
    if (this.shopOpen()) await this.closeShop();
    if (cur) await this.closeSheet();
    if (seq !== this.sheetSeq || this.sheet()) return;
    this.sheetClosing.set(false);
    this.sheetOpenedAt = performance.now();
    this.sheet.set(sheet);
  }

  protected backdropClick(): void {
    if (performance.now() - this.sheetOpenedAt < 450) return;
    void this.closeSheet();
  }

  async closeSheet(): Promise<void> {
    const s = this.sheet();
    if (!s || this.sheetClosing()) return;
    this.sheetClosing.set(true);
    try {
      const side = this.sheetSide(s.kind);
      const ov = this.isTallSheet(s.kind) || side === 'pop' ? 0 : 20;
      await this.pageRoll.closeElement(
        this.sheetEl()?.nativeElement,
        this.sheetBackdrop()?.nativeElement,
        ov,
        side,
      );
      if (this.sheet()?.kind === 'lights') this.scene3d()?.clearFocus();
      this.sheet.set(null);
    } finally {
      this.sheetClosing.set(false);
    }
  }

  private lack(price: number): number {
    return Math.max(0, price - (this.shop.data()?.balance ?? this.tree()?.mandarins ?? 0));
  }

  protected lightsPriceNum(key: string): number {
    return this.shop.item('lights-' + key)?.price ?? 0;
  }

  protected lightsPrice(key: string): string {
    const item = this.shop.item('lights-' + key);
    return item ? item.price + ' 🍊' : '';
  }

  protected snowPrice(i: number): number | null {
    return this.shop.item(SNOW_ITEMS[i])?.price ?? null;
  }

  protected snowPriceText(i: number): string {
    const price = this.snowPrice(i);
    return price === null ? '' : price + ' 🍊';
  }

  openLights(): void {
    this.tg.haptic('light');
    this.scene3d()?.focusCabin();
    this.previewLights.set(undefined);
    this.openSheet({ kind: 'lights' });
  }

  pickLights(key: string | null): void {
    this.tg.haptic('light');
    this.previewLights.set(key);
    if (key && !this.ownsLights(key)) return; // try-on: buy button appears
    this.storedLights.set(key);
    try {
      if (key) localStorage.setItem(LIGHTS_KEY, key);
      else localStorage.removeItem(LIGHTS_KEY);
    } catch {}
  }

  async buyLights(key: string): Promise<void> {
    if ((await this.shop.buy('lights-' + key)) !== 'ok') return;
    this.pickLights(key);
    this.load();
  }

  isUnlocked(i: number): boolean {
    return this.unlockedSnow().includes(i);
  }

  openSnow(): void {
    this.tg.haptic('light');
    this.previewSnow.set(null);
    this.openSheet({ kind: 'snow' });
  }

  pickSnow(i: number): void {
    this.tg.haptic('light');
    if (!this.isUnlocked(i)) {
      this.previewSnow.set(i); // try-on: buy button appears
      return;
    }
    this.previewSnow.set(null);
    this.snowChoice.set(i);
    try {
      localStorage.setItem(SNOW_KEY, String(i));
    } catch {}
  }

  async buySnow(i: number): Promise<void> {
    if ((await this.shop.buy(SNOW_ITEMS[i])) !== 'ok') return;
    this.pickSnow(i);
    this.load();
  }

  async openShop(): Promise<void> {
    this.tg.haptic('light');
    if (this.shopOpen() || this.shopClosing()) return;
    const seq = ++this.shopSeq;
    if (this.sheet()) await this.closeSheet();
    if (seq !== this.shopSeq || this.shopOpen()) return;
    this.shopWarming.set(false);
    this.shopMounted.set(true);
    this.shopDormantRelease?.();
    this.shopDormantRelease = undefined;
    this.shopOpenedAt = performance.now();
    this.shopOpen.set(true);
    void this.shop.load();

    for (let i = 0; i < 6 && !this.shopEl()?.nativeElement; i++) {
      await new Promise((res) => setTimeout(res, 0));
      if (seq !== this.shopSeq || !this.shopOpen()) return;
    }
    const el = this.shopEl()?.nativeElement;
    const backdrop = this.shopBackdrop()?.nativeElement;
    if (!el || seq !== this.shopSeq || !this.shopOpen()) return;

    el.scrollTop = 0;
    this.handmade.flush();
    this.pageRoll.openElement(el, backdrop, 0, 'top');
  }

  protected shopBackdropClick(): void {
    if (performance.now() - this.shopOpenedAt < 450) return;
    void this.closeShop();
  }

  async closeShop(): Promise<void> {
    if (!this.shopOpen() || this.shopClosing()) return;
    this.shopSeq++;
    this.shopClosing.set(true);
    try {
      const el = this.shopEl()?.nativeElement;
      const backdrop = this.shopBackdrop()?.nativeElement;
      await this.pageRoll.closeElement(el, backdrop, 0, 'top');
      if (el) {
        el.style.visibility = 'hidden';
        this.shopDormantRelease ??= this.handmade.pause(el);
      }
      this.shopOpen.set(false);
    } finally {
      this.shopClosing.set(false);
    }
  }

  /** From the shop: close it and let the user pick a yard place for the figure */
  startPlacing(item: string): void {
    this.placeSettling = false;
    this.placing.set(item);
    this.preview.set(null);
    this.cornerFocused.set(false);
    this.decorMode.set(true);
    void this.closeShop();
  }

  /** From a corner back to the view of the whole yard (the decorate mode stays on) */
  backToYard(): void {
    this.tg.haptic('light');
    this.scene3d()?.clearFocus();
  }

  toggleDecor(): void {
    this.tg.haptic('light');
    this.placing.set(null);
    this.preview.set(null);
    this.decorMode.update((v) => !v);
    if (!this.decorMode()) this.scene3d()?.clearFocus();
  }

  openPad(e: { pad: number; corner: string; item: string | null }): void {
    this.tg.haptic('light');
    if (!e.item) {
      // The previewed figure itself was tapped: put it there
      if (this.preview()?.pad === e.pad) {
        this.confirmPreview();
        return;
      }
      // A figure came from the shop: try it on this place at once, no list
      const figure = this.placing();
      if (figure) {
        this.preview.set({ item: figure, pad: e.pad });
        return;
      }
    }
    this.padReplacing.set(false);
    // Let the camera fly first, then show the sheet
    setTimeout(() => this.openSheet({ kind: 'pad', ...e }), 650);
  }

  /** The tried-on figure is put on its place for real; the decorate mode goes on */
  protected async confirmPreview(): Promise<void> {
    const p = this.preview();
    if (!p || this.placeSettling) return;
    this.placeSettling = true;
    this.tg.haptic('light');
    try {
      if (await this.shop.place(p.item, p.pad)) {
        await this.load();
        this.store.showToast(this.i18n.t('placedToast'));
        this.preview.set(null);
        this.placing.set(null);
      }
    } finally {
      this.placeSettling = false;
    }
  }

  /** A figure picked from the list: tried on a free place, put at once instead of the figure standing there */
  protected padPick(pad: number, item: string, occupied: boolean): Promise<void> | void {
    if (occupied) return this.padPlace(pad, item);
    this.tg.haptic('light');
    this.preview.set({ item, pad });
    void this.closeSheet();
  }

  async padPlace(pad: number, item: string): Promise<void> {
    if (!(await this.shop.place(item, pad))) return;
    await this.load();
    this.store.showToast(this.i18n.t('placedToast'));
    void this.leavePad();
  }

  /** Takes off the copy of the figure standing on this place */
  async padRemove(item: string, pad: number): Promise<void> {
    if (!(await this.shop.place(item, null, pad))) return;
    await this.load();
    this.store.showToast(this.i18n.t('removedToast'));
    void this.leavePad();
  }

  private async leavePad(): Promise<void> {
    await this.closeSheet();
    if (!this.decorMode()) this.scene3d()?.clearFocus();
  }

  cornerName(key: string): string {
    return this.i18n.dict.corners[key] ?? key;
  }

  async openWallet(): Promise<void> {
    this.tg.haptic('light');
    const req = this.api.mandarins();
    await this.openSheet({ kind: 'wallet' });
    try {
      const { history } = await req;
      if (this.sheet()?.kind === 'wallet') this.sheet.set({ kind: 'wallet', history });
    } catch {}
  }

  stateText(ball: TreeBall): string {
    return this.i18n.t(
      ball.state === 'box' ? 'ballBox' : ball.state === 'lit' ? 'ballLit' : 'ballHung',
    );
  }

  signed(amount: number): string {
    return (amount < 0 ? '−' : '+') + Math.abs(amount);
  }

  reasonText(reason: string): string {
    return this.i18n.dict.reasons[reason] ?? reason;
  }
}
