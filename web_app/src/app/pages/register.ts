import { Component, computed, inject } from '@angular/core';
import { Router } from '@angular/router';
import { TimezonePicker } from '../components/timezone-picker';
import { I18n } from '../core/i18n';

@Component({
  selector: 'register-page',
  imports: [TimezonePicker],
  template: `
    <section class="hero">
      <div class="hero-emoji">🌍</div>
      <h1>{{ title() }}</h1>
      <p>{{ i18n.t('registerText') }}</p>
    </section>
    <timezone-picker [buttonLabel]="i18n.t('join')" (saved)="done()" />
  `,
})
export class RegisterPage {
  protected readonly i18n = inject(I18n);
  private readonly router = inject(Router);
  protected readonly title = computed(() => this.i18n.t('registerTitle'));

  protected done(): void {
    void this.router.navigateByUrl('/');
  }
}
