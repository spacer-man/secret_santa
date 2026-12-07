import {
  Component,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter } from 'rxjs';
import { I18n } from './core/i18n';
import { PageRoll } from './core/page-roll';
import { Seo } from './core/seo';
import { SheetPages } from './core/sheet-pages';
import { Store } from './core/store';
import { Telegram } from './core/telegram';
import { Handmade } from './core/handmade';
import { TabReuseStrategy } from './core/tab-reuse';
import { Theme } from './core/theme';
import { Install } from './core/install';
import { Snow } from './components/fx/snow';
import { MascotGuide } from './components/mascot/mascot-guide';
import { SheetHost } from './components/sheet-host';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, Snow, MascotGuide, SheetHost],
  template: `
    <snow />
    <main #pageEl class="page" [class.with-tabs]="showTabs()">
      <div class="sheet-pins">
        <button
          class="theme-toggle icon-btn pin-tag"
          [attr.aria-label]="i18n.t(themeLabel())"
          [title]="i18n.t(themeLabel())"
          (click)="theme.cycle()"
        >
          {{ themeIcon() }}
        </button>
        @if (store.registered() && !store.me()?.deleted) {
          <button
            type="button"
            class="theme-toggle icon-btn pin-tag"
            [class.active]="sheets.active() === 'settings'"
            [attr.aria-pressed]="sheets.active() === 'settings'"
            [attr.aria-label]="i18n.t('settings')"
            [title]="i18n.t('settings')"
            (click)="toggleSettings()"
          >
            ⚙
          </button>
        }
      </div>
      <router-outlet />
      <footer class="imprint">
        <span class="seal" aria-hidden="true"><i>❄</i></span>
        <span class="imprint-text">{{ i18n.t('appName') }} · {{ i18n.t('imprint') }}</span>
      </footer>
    </main>
    <div #rollEl class="page-roll paper-roll" aria-hidden="true">
      <span class="paper-roll-core"></span>
    </div>

    @if (showTabs()) {
      <nav class="tabs">
        <a routerLink="/" routerLinkActive="active" [routerLinkActiveOptions]="{ exact: true }"
          ><span>🎄</span>{{ i18n.t('navHome') }}</a
        >
        <a routerLink="/new" routerLinkActive="active"><span>✍️</span>{{ i18n.t('navWrite') }}</a>
        <a routerLink="/wishes" routerLinkActive="active"><span>❤️</span>{{ i18n.t('navMine') }}</a>
        <a routerLink="/inbox" routerLinkActive="active">
          <span
            >🎁
            @if (store.gift()?.status === 'ready') {
              <i class="dot"></i>
            }</span
          >{{ i18n.t('navGifts') }}
        </a>
      </nav>
    }

    @if (store.toast(); as toast) {
      <div class="toast" role="status">{{ toast }}</div>
    }

    <mascot-guide [route]="currentRoute()" [active]="showTabs()" />
    <app-sheet-host />
  `,
})
export class App {
  protected readonly i18n = inject(I18n);
  protected readonly store = inject(Store);
  protected readonly sheets = inject(SheetPages);
  private readonly tg = inject(Telegram);
  private readonly router = inject(Router);
  private readonly tabReuse = inject(TabReuseStrategy);
  protected readonly pageRoll = inject(PageRoll);

  private readonly pageEl = viewChild.required<ElementRef<HTMLElement>>('pageEl');
  private readonly rollEl = viewChild.required<ElementRef<HTMLElement>>('rollEl');

  protected readonly theme = inject(Theme);
  protected readonly showTabs = signal(false);
  protected readonly currentRoute = signal('/');
  protected readonly themeIcon = computed(() =>
    this.theme.mode() === 'auto' ? '◐' : this.theme.mode() === 'light' ? '☀' : '☾',
  );
  protected readonly themeLabel = computed(() =>
    this.theme.mode() === 'auto'
      ? 'themeAuto'
      : this.theme.mode() === 'light'
        ? 'themeLight'
        : 'themeDark',
  );
  private hideBack = () => {};

  constructor() {
    this.tg.init();
    this.theme.init();
    inject(Handmade).start();
    inject(Install).init();
    afterNextRender(() =>
      this.pageRoll.attach(this.pageEl().nativeElement, this.rollEl().nativeElement),
    );
    document.documentElement.lang = this.i18n.lang();
    inject(Seo).bind(this.currentRoute, this.sheets.active);

    this.router.events.pipe(filter((e) => e instanceof NavigationEnd)).subscribe((e) => {
      const path = (e as NavigationEnd).urlAfterRedirects.split(/[?#]/)[0];
      this.currentRoute.set(path);
      if (!this.store.registered() || this.store.me()?.deleted) this.tabReuse.clear();
      if (this.sheets.active()) void this.sheets.close(true);
      this.showTabs.set(
        !this.store.me()?.deleted &&
          (!['/login', '/register', '/deleted'].includes(path) || this.store.registered()),
      );
    });

    effect(() => {
      const overlay = this.sheets.active();
      const path = this.currentRoute();
      this.hideBack();
      this.hideBack = overlay
        ? this.tg.backButton(() => void this.sheets.close())
        : path === '/'
          ? () => {}
          : this.tg.backButton(() => this.router.navigateByUrl('/'));
    });

    // Deep link from the bot: t.me/<bot>/<app>?startapp=inbox
    if (this.tg.startParam === 'inbox') this.router.navigateByUrl('/inbox');
  }

  protected toggleSettings(): void {
    if (this.sheets.active() === 'settings') void this.sheets.close();
    else this.sheets.open('settings');
  }
}
