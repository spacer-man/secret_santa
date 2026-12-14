import { Component, computed, effect, inject, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api } from '../core/api';
import { I18n } from '../core/i18n';
import { SheetPages } from '../core/sheet-pages';
import { Store } from '../core/store';
import { Telegram } from '../core/telegram';
import { localTime, newYearMoment } from '../core/time';
import { Countdown } from '../components/countdown';
import { GiftBox } from '../components/gift-box';
import { Wave } from '../components/wave';
import { TreePanel } from '../components/tree/tree-panel';
import { confetti } from '../components/fx/confetti';

@Component({
  selector: 'home-page',
  imports: [Countdown, GiftBox, Wave, RouterLink, TreePanel],
  template: `
    @let gift = store.gift();
    @if (rehearsal()) {
      <p class="center small">🧪 {{ i18n.t('rehearsal') }}</p>
    }
    @if (gift?.status === 'ready') {
      <section class="card center festive">
        <h2>🎁 {{ i18n.t('giftReady') }}</h2>
        <gift-box (opened)="open()" />
        <p class="muted">{{ i18n.t('giftTap') }}</p>
      </section>
    }

    <tree-panel />

    <section class="card center festive">
      @if (target(); as moment) {
        <countdown [target]="moment" />
      }
      @if (gift?.status === 'opened') {
        <a class="btn btn-primary" routerLink="/inbox">🎁 {{ i18n.t('giftShow') }}</a>
      } @else if (rehearsal()) {
        @if (gift?.status === 'closed') {
          <p class="muted small">{{ i18n.t('rehearsalClosed') }}</p>
        } @else if (gift?.status === 'waiting') {
          <p class="muted small">{{ rehearsalHint() }}</p>
        }
      } @else {
        <p class="muted small">{{ i18n.t('giftWaiting') }}</p>
      }
      <a class="btn btn-primary wide" routerLink="/new">✍️ {{ i18n.t('writeWish') }}</a>
      <button type="button" class="link small" (click)="sheets.open('rules')">
        {{ i18n.t('howToOpen') }}
      </button>
    </section>

    @if (store.stats(); as stats) {
      <section class="stats">
        <div>
          <b>{{ stats.participants }}</b
          ><span>{{ i18n.t('participants') }}</span>
        </div>
        <div>
          <b>{{ stats.wishes }}</b
          ><span>{{ i18n.t('wishesCount') }}</span>
        </div>
        <div>
          <b>{{ zones() }}</b
          ><span>{{ i18n.t('timezonesCount') }}</span>
        </div>
      </section>
    }

    @if (store.me()?.invite_link) {
      <section class="card">
        <h2>🔗 {{ i18n.t('invite') }}</h2>
        <p class="muted">{{ i18n.t('inviteHint') }}</p>
        <div class="row">
          <button class="btn btn-secondary" (click)="share()">{{ i18n.t('invite') }}</button>
          <button class="btn btn-ghost" (click)="copy()" aria-label="Copy">📋</button>
        </div>
        @if (store.me()?.invited) {
          <p class="small">
            {{ i18n.t('invited') }}: <b>{{ store.me()?.invited }}</b> 🎉
          </p>
        }
        @if (store.me()?.invited_pending; as pending) {
          <p class="small muted">{{ i18n.t('invitedPending').replace('%s', '' + pending) }}</p>
        }
      </section>
    }

    @if (!rehearsal()) {
      <wave />
    }

    <section class="card row between">
      <span
        >{{ i18n.t('timezone') }}: <b>{{ store.me()?.timezone }}</b></span
      >
      <button type="button" class="link" (click)="sheets.open('timezone')">
        {{ i18n.t('change') }}
      </button>
    </section>
  `,
})
export class HomePage {
  protected readonly i18n = inject(I18n);
  protected readonly store = inject(Store);
  protected readonly sheets = inject(SheetPages);
  private readonly api = inject(Api);
  private readonly tg = inject(Telegram);
  private readonly router = inject(Router);

  protected readonly rehearsal = computed(() => this.store.config()?.rehearsal);
  protected readonly target = computed(() => {
    if (!this.rehearsal()) {
      return newYearMoment(this.store.me()?.timezone ?? 'UTC+0', this.store.now());
    }
    const gift = this.store.gift();
    return gift?.status === 'waiting' && gift.new_year_at ? Date.parse(gift.new_year_at) : null;
  });
  protected readonly rehearsalHint = computed(() => {
    const target = this.target();
    if (!target) return this.i18n.t('rehearsalIdle');
    if (target <= this.store.now()) return this.i18n.t('rehearsalSending');
    const gift = this.store.gift();
    const tz = this.store.me()?.timezone;
    if (gift?.status === 'waiting' && gift.local_start && tz) {
      return this.i18n.t('rehearsalLocal').replace('%s', localTime(tz, target)) + ' · ' + tz;
    }
    return this.i18n.t('rehearsalReady');
  });
  protected readonly zones = computed(
    () => Object.keys(this.store.stats()?.timezones ?? {}).length,
  );
  private celebrated = false;

  constructor() {
    // A rehearsal can be scheduled or cancelled while the Mini App is open.
    effect((cleanup) => {
      if (!this.rehearsal() || this.store.gift()?.status !== 'waiting') return;
      let stopped = false;
      const poll = async () => {
        await this.store.refreshGift();
        if (!stopped) timer = setTimeout(poll, 5000);
      };
      let timer = setTimeout(poll, 5000);
      cleanup(() => {
        stopped = true;
        clearTimeout(timer);
      });
    });

    // Midnight: fireworks, and the gift appears without reloading
    effect(() => {
      const target = this.target();
      const midnight = this.rehearsal()
        ? this.store.gift()?.status === 'ready'
        : this.store.gift()?.status === 'waiting' && target && target <= this.store.now();
      if (!midnight || this.celebrated) return;
      this.celebrated = true;
      untracked(() => {
        confetti();
        // The bot needs a moment to send gifts
        if (!this.rehearsal()) setTimeout(() => this.store.refreshGift(), 5000);
        this.store.refreshStats();
      });
    });
  }

  async open(): Promise<void> {
    this.tg.haptic('heavy');
    try {
      this.store.gift.set(await this.api.openGift());
      confetti();
      this.tg.haptic('success');
      this.router.navigateByUrl('/inbox');
    } catch {
      this.store.showToast(this.i18n.t('error'));
    }
  }

  share(): void {
    const link = this.store.me()?.invite_link;
    if (!link) return;
    const text = this.i18n.t('inviteText');
    if (!this.tg.isMiniApp && navigator.share) {
      navigator.share({ text, url: link }).catch(() => {});
      return;
    }
    this.tg.openLink(
      `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`,
    );
  }

  async copy(): Promise<void> {
    const link = this.store.me()?.invite_link;
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      this.store.showToast(this.i18n.t('copied'));
      this.tg.haptic('light');
    } catch {
      this.store.showToast(link);
    }
  }
}
