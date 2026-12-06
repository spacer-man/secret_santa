import { Component, DestroyRef, ElementRef, inject, viewChild } from '@angular/core';
import { I18n } from '../core/i18n';
import { PageRoll, PaperRollDirective } from '../core/page-roll';
import { SheetPages } from '../core/sheet-pages';
import { Store } from '../core/store';
import { HowToPage } from '../pages/how-to';
import { SettingsPage } from '../pages/settings';
import { TimezonePicker } from './timezone-picker';

/**
 * Fullscreen top-rolling overlay host for secondary pages (settings, how-to, timezone change)
 * matching the look and close pin of the decoration shop sheet.
 */
@Component({
  selector: 'app-sheet-host',
  imports: [PaperRollDirective, SettingsPage, HowToPage, TimezonePicker],
  template: `
    @if (sheets.active(); as kind) {
      @for (k of [kind]; track k) {
        <div
          #backdropEl
          class="sheet-backdrop"
          tabindex="-1"
          (click)="backdropClick()"
          (keydown.escape)="close()"
        ></div>
        <div
          #sheetEl
          class="sheet tall"
          paperRoll
          [paperRollBackdrop]="backdropEl"
          [paperRollOvershoot]="0"
          paperRollSide="top"
          role="dialog"
        [attr.aria-label]="titleFor(kind)"
      >
        @switch (kind) {
          @case ('settings') {
            @defer {
              <settings-page />
            }
          }
          @case ('rules') {
            @defer {
              <how-to-page />
            }
          }
          @case ('timezone') {
            <h1 class="page-title">🌍 {{ i18n.t('timezone') }}</h1>
            <p class="muted">{{ i18n.t('registerText') }}</p>
            @defer {
              <timezone-picker
                [buttonLabel]="i18n.dict.mascot.done"
                (saved)="onTimezoneSaved($event)"
              />
            }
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
    }
  `,
})
export class SheetHost {
  protected readonly i18n = inject(I18n);
  protected readonly sheets = inject(SheetPages);
  private readonly store = inject(Store);
  private readonly pageRoll = inject(PageRoll);

  private readonly sheetEl = viewChild<ElementRef<HTMLElement>>('sheetEl');
  private readonly backdropEl = viewChild<ElementRef<HTMLElement>>('backdropEl');

  constructor() {
    const unregister = this.sheets.registerCloser(() => this.animateClose());
    inject(DestroyRef).onDestroy(unregister);
  }

  protected titleFor(kind: 'settings' | 'rules' | 'timezone'): string {
    if (kind === 'settings') return this.i18n.t('settings');
    if (kind === 'rules') return this.i18n.t('howToPlay');
    return this.i18n.t('timezone');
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
    if (!this.sheets.active() || this.sheets.closing()) return;
    this.sheets.closing.set(true);
    try {
      await this.pageRoll.closeElement(
        this.sheetEl()?.nativeElement,
        this.backdropEl()?.nativeElement,
        0,
        'top',
      );
      this.sheets.active.set(null);
    } finally {
      this.sheets.closing.set(false);
    }
  }
}
