import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { Handmade } from '../core/handmade';
import { I18n } from '../core/i18n';
import { PageRoll, PaperRollDirective } from '../core/page-roll';
import { SheetPageKind, SheetPages } from '../core/sheet-pages';
import { Store } from '../core/store';
import { HowToPage } from '../pages/how-to';
import { RehearsalPage } from '../pages/rehearsal';
import { SettingsPage } from '../pages/settings';
import { TimezonePicker } from './timezone-picker';

type WarmKind = 'settings' | 'rules';

/**
 * Fullscreen top-rolling overlay host for secondary pages (settings, how-to, timezone change)
 * matching the look and close pin of the decoration shop sheet. Heavy tabs (`settings`, `rules`)
 * are pre-warmed once on idle and kept cached in DOM (`sheet-dormant`) to eliminate reopen lag.
 */
@Component({
  selector: 'app-sheet-host',
  imports: [PaperRollDirective, SettingsPage, HowToPage, TimezonePicker, RehearsalPage],
  template: `
    @let rehearsal = sheets.active() === 'rehearsal' && store.me()?.manage_rehearsal;
    @if (sheets.active() === 'timezone' || rehearsal) {
      <div
        #simpleBackdrop
        class="sheet-backdrop"
        tabindex="-1"
        (click)="backdropClick()"
        (keydown.escape)="close()"
      ></div>
      <div
        #simpleEl
        class="sheet tall"
        paperRoll
        [paperRollBackdrop]="simpleBackdrop"
        [paperRollOvershoot]="0"
        paperRollSide="top"
        role="dialog"
        [attr.aria-label]="rehearsal ? i18n.t('rehearsal') : i18n.t('timezone')"
      >
        @if (rehearsal) {
          @defer (on immediate) {
            <rehearsal-page />
          } @loading {
            <p class="center">{{ i18n.t('loading') }}</p>
          }
        } @else {
          <h1 class="page-title">🌍 {{ i18n.t('timezone') }}</h1>
          <p class="muted">{{ i18n.t('registerText') }}</p>
          @defer {
            <timezone-picker
              [buttonLabel]="i18n.dict.mascot.done"
              (saved)="onTimezoneSaved($event)"
            />
          }
        }
      </div>
      <button
        class="theme-toggle icon-btn pin-tag sheet-close-pin"
        [class.closing]="sheets.closing()"
        (click)="close()"
        [attr.aria-label]="i18n.t('close')"
        [title]="i18n.t('close')"
      >
        ✕
      </button>
    }

    @if (settingsMounted()) {
      @let active = sheets.active() === 'settings';
      @let dormant = !active && !settingsWarming();
      <div
        #settingsBackdrop
        class="sheet-backdrop"
        [class.sheet-dormant]="!active"
        tabindex="-1"
        (click)="backdropClick()"
        (keydown.escape)="close()"
      ></div>
      <div
        #settingsEl
        class="sheet"
        [class.tall]="active || settingsWarming()"
        [class.sheet-dormant]="dormant"
        [class.sheet-warming]="settingsWarming()"
        role="dialog"
        [attr.aria-label]="titleFor('settings')"
        [attr.aria-hidden]="!active"
      >
        @defer (when settingsMounted()) {
          <settings-page [active]="active" />
        }
      </div>
      @if (active) {
        <button
          class="theme-toggle icon-btn pin-tag sheet-close-pin"
          [class.closing]="sheets.closing()"
          (click)="close()"
          [attr.aria-label]="i18n.t('close')"
          [title]="i18n.t('close')"
        >
          ✕
        </button>
      }
    }

    @if (rulesMounted()) {
      @let active = sheets.active() === 'rules';
      @let dormant = !active && !rulesWarming();
      <div
        #rulesBackdrop
        class="sheet-backdrop"
        [class.sheet-dormant]="!active"
        tabindex="-1"
        (click)="backdropClick()"
        (keydown.escape)="close()"
      ></div>
      <div
        #rulesEl
        class="sheet"
        [class.tall]="active || rulesWarming()"
        [class.sheet-dormant]="dormant"
        [class.sheet-warming]="rulesWarming()"
        role="dialog"
        [attr.aria-label]="titleFor('rules')"
        [attr.aria-hidden]="!active"
      >
        @defer (when rulesMounted()) {
          <how-to-page />
        }
      </div>
      @if (active) {
        <button
          class="theme-toggle icon-btn pin-tag sheet-close-pin"
          [class.closing]="sheets.closing()"
          (click)="close()"
          [attr.aria-label]="i18n.t('close')"
          [title]="i18n.t('close')"
        >
          ✕
        </button>
      }
    }
  `,
})
export class SheetHost {
  protected readonly i18n = inject(I18n);
  protected readonly sheets = inject(SheetPages);
  protected readonly store = inject(Store);
  private readonly pageRoll = inject(PageRoll);
  private readonly handmade = inject(Handmade);

  private readonly simpleEl = viewChild<ElementRef<HTMLElement>>('simpleEl');
  private readonly simpleBackdrop = viewChild<ElementRef<HTMLElement>>('simpleBackdrop');
  private readonly settingsEl = viewChild<ElementRef<HTMLElement>>('settingsEl');
  private readonly settingsBackdrop = viewChild<ElementRef<HTMLElement>>('settingsBackdrop');
  private readonly rulesEl = viewChild<ElementRef<HTMLElement>>('rulesEl');
  private readonly rulesBackdrop = viewChild<ElementRef<HTMLElement>>('rulesBackdrop');

  protected readonly settingsMounted = signal(false);
  protected readonly rulesMounted = signal(false);
  protected readonly settingsWarming = signal(false);
  protected readonly rulesWarming = signal(false);

  private shownKind: SheetPageKind | null = null;
  private openSeq = 0;
  private readonly dormantRelease: Record<WarmKind, (() => void) | undefined> = {
    settings: undefined,
    rules: undefined,
  };

  constructor() {
    const unregister = this.sheets.registerCloser(() => this.animateClose());
    const destroyRef = inject(DestroyRef);
    destroyRef.onDestroy(() => {
      unregister();
      this.dormantRelease.settings?.();
      this.dormantRelease.rules?.();
    });

    afterNextRender(() => this.scheduleWarmup(destroyRef));

    effect(() => {
      const kind = this.sheets.active();
      if (kind === this.shownKind) return;
      const prev = this.shownKind;
      this.shownKind = kind;
      if (prev === 'settings' || prev === 'rules') {
        this.parkDormant(prev);
      }
      if (kind === 'settings' || kind === 'rules') {
        void this.presentWarm(kind);
      }
    });
  }

  private refsFor(kind: WarmKind) {
    return kind === 'settings'
      ? {
          mounted: this.settingsMounted,
          warming: this.settingsWarming,
          el: this.settingsEl,
          backdrop: this.settingsBackdrop,
        }
      : {
          mounted: this.rulesMounted,
          warming: this.rulesWarming,
          el: this.rulesEl,
          backdrop: this.rulesBackdrop,
        };
  }

  private scheduleWarmup(destroyRef: DestroyRef): void {
    let cancelled = false;
    let idleId = 0;
    let timerId = 0;
    const warm = (kind: WarmKind) => {
      if (cancelled || !this.store.registered() || this.refsFor(kind).mounted()) return;
      const r = this.refsFor(kind);
      r.warming.set(true);
      r.mounted.set(true);
      const finishWarm = (tries = 0) => {
        if (cancelled || this.sheets.active() === kind) {
          r.warming.set(false);
          return;
        }
        const el = r.el()?.nativeElement;
        if (el && el.offsetHeight > 80) {
          this.handmade.flush();
          el.style.visibility = 'hidden';
          this.dormantRelease[kind] ??= this.handmade.pause(el);
          r.warming.set(false);
          return;
        }
        if (tries < 20) setTimeout(() => finishWarm(tries + 1), 60);
        else r.warming.set(false);
      };
      setTimeout(() => finishWarm(), 60);
    };
    const start = () => {
      warm('settings');
      timerId = window.setTimeout(() => warm('rules'), 350);
    };
    if (typeof requestIdleCallback === 'function') {
      idleId = requestIdleCallback(start, { timeout: 2200 });
    } else {
      timerId = window.setTimeout(start, 1100);
    }
    destroyRef.onDestroy(() => {
      cancelled = true;
      if (idleId && typeof cancelIdleCallback === 'function') cancelIdleCallback(idleId);
      clearTimeout(timerId);
    });
  }

  private async presentWarm(kind: WarmKind): Promise<void> {
    const seq = ++this.openSeq;
    const r = this.refsFor(kind);
    r.warming.set(false);
    r.mounted.set(true);
    this.dormantRelease[kind]?.();
    this.dormantRelease[kind] = undefined;

    for (let i = 0; i < 6 && !r.el()?.nativeElement; i++) {
      await new Promise((res) => setTimeout(res, 0));
      if (seq !== this.openSeq || this.sheets.active() !== kind) return;
    }
    const el = r.el()?.nativeElement;
    const backdrop = r.backdrop()?.nativeElement;
    if (!el || seq !== this.openSeq || this.sheets.active() !== kind) return;

    el.scrollTop = 0;
    this.handmade.flush();
    this.pageRoll.openElement(el, backdrop, 0, 'top');
  }

  private parkDormant(kind: WarmKind): void {
    const el = this.refsFor(kind).el()?.nativeElement;
    if (!el) return;
    this.pageRoll.cancelElement(el);
    el.style.visibility = 'hidden';
    this.dormantRelease[kind] ??= this.handmade.pause(el);
  }

  protected titleFor(kind: WarmKind): string {
    if (kind === 'settings') return this.i18n.t('settings');
    return this.i18n.t('howToPlay');
  }

  protected backdropClick(): void {
    if (this.sheets.recentlyOpened()) return;
    void this.close();
  }

  protected async close(): Promise<void> {
    await this.sheets.close();
  }

  protected async onTimezoneSaved(tz: string): Promise<void> {
    this.store.showToast(this.i18n.t('placeTzChanged').replace('%s', tz));
    await this.close();
  }

  private async animateClose(): Promise<void> {
    const kind = this.sheets.active();
    if (!kind || this.sheets.closing()) return;
    this.sheets.closing.set(true);
    try {
      const warm = kind === 'rules' || kind === 'settings';
      const el = warm ? this.refsFor(kind).el()?.nativeElement : this.simpleEl()?.nativeElement;
      const backdrop = warm
        ? this.refsFor(kind).backdrop()?.nativeElement
        : this.simpleBackdrop()?.nativeElement;
      await this.pageRoll.closeElement(el, backdrop, 0, 'top');
      if (el && warm) el.style.visibility = 'hidden';
      this.sheets.active.set(null);
    } finally {
      this.sheets.closing.set(false);
    }
  }
}
