import { Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api } from '../core/api';
import { Daytime } from '../core/daytime';
import { I18n } from '../core/i18n';
import { Store } from '../core/store';
import { Telegram } from '../core/telegram';
import { detectTimezone, localTime } from '../core/time';

/** Reusable timezone selector card used both on onboarding and inside the timezone overlay sheet. */
@Component({
  selector: 'timezone-picker',
  imports: [FormsModule],
  template: `
    <section class="card center">
      <label class="muted" for="tz">{{ i18n.t('timezone') }}</label>
      <select id="tz" class="select" [ngModel]="timezone()" (ngModelChange)="timezone.set($event)">
        @for (tz of timezones(); track tz) {
          <option [value]="tz">{{ tz }}</option>
        }
      </select>
      <p class="clock">
        {{ i18n.t('yourTime') }}: <b>{{ time() }}</b>
      </p>
      @if (cities().length) {
        <p class="muted small">📍 {{ i18n.t('tzCities') }} {{ cities().join(', ') }}</p>
      }
      <button class="btn btn-primary" [disabled]="saving()" (click)="save()">
        {{ buttonLabel() }}
      </button>
      @if (error()) {
        <p class="error">{{ error() }}</p>
      }
    </section>
  `,
})
export class TimezonePicker {
  protected readonly i18n = inject(I18n);
  private readonly api = inject(Api);
  private readonly store = inject(Store);
  private readonly tg = inject(Telegram);
  private readonly daytime = inject(Daytime);

  readonly buttonLabel = input('');
  readonly saved = output<string>();

  protected readonly timezones = computed(() => this.store.config()?.timezones ?? []);
  protected readonly timezone = signal(
    this.store.me()?.timezone ?? detectTimezone(this.store.config()?.timezones ?? ['UTC+0']),
  );
  protected readonly time = computed(() => localTime(this.timezone(), this.store.now()));
  protected readonly saving = signal(false);
  protected readonly cities = signal<string[]>([]);
  protected readonly error = signal('');

  constructor() {
    effect(async () => {
      const tz = this.timezone();
      const found = await this.daytime.citiesOf(tz);
      if (tz === this.timezone()) {
        this.cities.set(found.map((c) => (this.i18n.lang() === 'ru' ? c.ru : c.en)));
      }
    });
  }

  async save(): Promise<void> {
    this.saving.set(true);
    this.error.set('');
    try {
      const tz = this.timezone();
      this.store.me.set(await this.api.saveProfile(tz, this.store.ref, this.i18n.lang()));
      await this.store.refreshGift();
      this.tg.haptic('success');
      this.saved.emit(tz);
    } catch {
      this.error.set(this.i18n.t('error'));
    } finally {
      this.saving.set(false);
    }
  }
}
