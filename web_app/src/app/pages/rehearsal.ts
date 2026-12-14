import { Component, DestroyRef, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api, ApiError, RehearsalStart, RehearsalStatus } from '../core/api';
import { I18n } from '../core/i18n';
import { Store } from '../core/store';

@Component({
  selector: 'rehearsal-page',
  imports: [FormsModule],
  template: `
    <h1 class="page-title">{{ t.title }}</h1>
    <p class="audience">{{ t.audience }}</p>
    @if (status(); as s) {
      <div class="summary">
        <div>
          <b>{{ s.participants }}</b
          >{{ t.participants }}
        </div>
        <div>
          <b>{{ s.boxes }}</b
          >{{ t.boxes }}
        </div>
        <div>
          <b>{{ s.opened }}</b
          >{{ t.opened }}
        </div>
      </div>
      @if (s.state === 'idle') {
        @if (s.participants < 2) {
          <p class="small muted">{{ t.solo }}</p>
        }
        @if (confirmNow()) {
          <p>{{ t.confirm }}</p>
          <button
            type="button"
            class="btn btn-primary"
            [disabled]="busy()"
            (click)="change({ mode: 'now' })"
          >
            {{ t.send }}
          </button>
          <button class="btn btn-ghost" [disabled]="busy()" (click)="confirmNow.set(false)">
            {{ t.back }}
          </button>
        } @else {
          <div class="modes">
            <button type="button" [attr.aria-pressed]="local()" (click)="local.set(true)">
              {{ t.local }}
            </button>
            <button type="button" [attr.aria-pressed]="!local()" (click)="local.set(false)">
              {{ t.together }}
            </button>
          </div>
          <p class="hint small">{{ local() ? t.localHint : t.togetherHint }}</p>
          <div class="fields">
            <label>{{ t.date }}<input type="date" [(ngModel)]="day" required /></label>
            <label>{{ t.time }}<input type="time" [(ngModel)]="time" required /></label>
          </div>
          @if (!local()) {
            <label
              >{{ i18n.t('timezone') }}
              <select [(ngModel)]="zone">
                @for (tz of store.config()?.timezones; track tz) {
                  <option [value]="tz">{{ tz }}</option>
                }
              </select>
            </label>
          }
          <button class="btn btn-primary" [disabled]="busy() || !day || !time" (click)="schedule()">
            {{ t.schedule }}
          </button>
          <button
            class="btn btn-secondary"
            [disabled]="busy()"
            (click)="confirmNow.set(true); error.set('')"
          >
            {{ t.now }}
          </button>
        }
      } @else {
        <section class="plan" aria-live="polite">
          <b>{{ t[s.state] }}</b>
          @if (s.local_time) {
            <strong>{{ display(s.local_time) }}</strong>
            <span>{{ s.timezone === 'local' ? t.local : t.together + ' · ' + s.timezone }}</span>
          }
          @if (s.next_at) {
            <p class="small">{{ t.next }} · {{ s.next_zone }}<br />{{ display(s.next_at) }} UTC</p>
          }
        </section>
        @if (s.state === 'scheduled') {
          <button class="btn btn-secondary" [disabled]="busy()" (click)="change('cancel')">
            {{ t.cancel }}
          </button>
        } @else {
          <p class="small muted">{{ t.repeat }}</p>
        }
      }
    } @else if (!error()) {
      <p class="center">{{ i18n.t('loading') }}</p>
    }
    @if (error()) {
      <p role="alert" class="error">{{ error() }}</p>
    }
    @if (status()?.state !== 'idle' || error()) {
      <button class="link" [disabled]="busy()" (click)="refresh()">↻ {{ t.retry }}</button>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: 0.85rem;
      padding: 0.5rem 0;
      text-align: center;
    }
    p,
    h1 {
      margin-block: 0;
    }
    .audience {
      justify-self: center;
      padding: 0.28rem 0.7rem;
      border: 3px double var(--stamp);
      color: var(--stamp);
      font: 700 0.8rem var(--slab);
      transform: rotate(-2deg);
    }
    .summary,
    .modes,
    .fields {
      display: grid;
    }
    .summary {
      grid-template-columns: repeat(3, 1fr);
      border-block: 1px solid var(--rule-soft);
      padding-block: 0.6rem;
      color: var(--ink-2);
      font-size: 0.8rem;
    }
    .summary > div + div {
      border-left: 1px solid var(--rule-soft);
    }
    .summary b {
      display: block;
      font: 700 1.65rem var(--slab);
      color: var(--ink);
    }
    .modes {
      grid-template-columns: 1fr 1.25fr;
      background: var(--paper-2);
      border: 1px solid var(--rule-soft);
    }
    .modes button {
      font: 600 0.91rem var(--slab);
      color: var(--ink);
      background: transparent;
      min-height: 46px;
      padding: 0.25rem;
      border: none;
      cursor: pointer;
    }
    .modes [aria-pressed='true'] {
      color: var(--stamp);
      background: var(--stamp-soft);
      box-shadow: inset 0 -3px var(--stamp);
    }
    .hint {
      margin-top: -0.25rem;
    }
    .fields {
      grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
      gap: 0.7rem;
    }
    label {
      display: grid;
      gap: 0.3rem;
      text-align: left;
      font-weight: 600;
    }
    input,
    select {
      width: 100%;
      min-width: 0;
      height: 46px;
      font: 1rem var(--slab);
      padding: 0.4rem;
      border: 1px solid var(--rule-soft);
      color: var(--ink);
      background: var(--paper-2);
    }
    .plan {
      display: grid;
      gap: 0.5rem;
      padding: 1rem 0;
    }
    .plan b {
      color: var(--green);
    }
    .plan strong {
      font: 600 1.3rem var(--slab);
    }
    .plan p {
      margin-top: 0.5rem;
    }
    .link {
      min-height: 44px;
    }
  `,
})
export class RehearsalPage {
  private readonly api = inject(Api);
  protected readonly i18n = inject(I18n);
  protected readonly store = inject(Store);
  protected readonly t = this.i18n.dict.rehearsalPanel;
  protected readonly status = signal<RehearsalStatus | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly confirmNow = signal(false);
  protected readonly local = signal(true);
  protected zone = this.store.me()?.timezone ?? 'UTC+0';
  protected day = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  protected time = '19:30';
  private revision = 0;

  constructor() {
    void this.refresh();
    const timer = setInterval(() => {
      if (!document.hidden && !this.busy() && this.status()?.state !== 'finished') {
        void this.refresh(true);
      }
    }, 10000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected display(value: string): string {
    // Preserve the wall time sent by the server, independent of the phone's clock.
    return new Intl.DateTimeFormat(this.i18n.lang(), {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'UTC',
      hour12: false,
    }).format(new Date(value.endsWith('Z') ? value : value + 'Z'));
  }

  protected async refresh(silent = false): Promise<void> {
    const revision = ++this.revision;
    if (!silent) this.error.set('');
    try {
      const current = await this.api.rehearsalStatus();
      if (revision !== this.revision) return;
      this.status.set(current);
      if (current.state !== 'idle') this.confirmNow.set(false);
    } catch {
      if (revision === this.revision) this.error.set(this.i18n.t('error'));
    }
  }

  protected schedule(): void {
    void this.change({
      mode: 'scheduled',
      local_time: this.day + 'T' + this.time,
      timezone: this.local() ? 'local' : this.zone,
    });
  }

  protected async change(action: RehearsalStart | 'cancel'): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.revision++;
    this.error.set('');
    try {
      this.status.set(
        await (action === 'cancel' ? this.api.cancelRehearsal() : this.api.startRehearsal(action)),
      );
      this.confirmNow.set(false);
      await this.store.refreshGift();
    } catch (err) {
      if (err instanceof ApiError && err.status === 422) {
        this.error.set(
          err.message.startsWith('past:')
            ? this.t.past.replace('%s', err.message.slice(5))
            : this.t.invalid,
        );
      } else {
        this.error.set(
          err instanceof ApiError && err.status === 409 ? this.t.changed : this.i18n.t('error'),
        );
        await this.refresh(true);
      }
    } finally {
      this.busy.set(false);
    }
  }
}
