import { Component, ElementRef, inject, output, signal, viewChild } from '@angular/core';
import { I18n } from '../../core/i18n';
import { HEROES, Hero, MOODS, Mascot, Mood } from '../../core/mascot';
import { PageRoll, PaperRollDirective } from '../../core/page-roll';
import { MascotArt } from './mascot-art';

/** Choice of the mascot: who he is and what character he has, with a sample line */
@Component({
  selector: 'mascot-sheet',
  imports: [MascotArt, PaperRollDirective],
  template: `
    @let d = i18n.dict.mascot;
    <div
      #backdropEl
      class="sheet-backdrop"
      tabindex="-1"
      (click)="backdropClick()"
      (keydown.escape)="close()"
    ></div>
    <div
      #sheetEl
      class="sheet mascot-sheet"
      paperRoll
      [paperRollBackdrop]="backdropEl"
      [paperRollOvershoot]="20"
      paperRollSide="bottom"
      role="dialog"
      [attr.aria-label]="d.settings"
    >
      <button
        type="button"
        class="sheet-x"
        (click)="close()"
        [attr.aria-label]="i18n.t('close')"
        [title]="i18n.t('close')"
      >
        ✕
      </button>
      <h2>{{ d.settings }}</h2>
      <div class="mascot-preview">
        <mascot-art [hero]="hero()" [mood]="mood()" />
        <p class="quote">{{ mascot.sample('greet', mood(), hero()) }}</p>
      </div>

      <h3>{{ d.who }}</h3>
      <div class="mascot-opts two">
        @for (h of heroes; track h) {
          <button class="mascot-opt" [class.selected]="h === hero()" (click)="hero.set(h)">
            <mascot-art [hero]="h" [mood]="mood()" />
            <b>{{ d.heroes[h] }}</b>
          </button>
        }
      </div>

      <h3>{{ d.character }}</h3>
      <div class="mascot-opts">
        @for (m of moods; track m) {
          <button class="mascot-opt" [class.selected]="m === mood()" (click)="mood.set(m)">
            <b>{{ d.moods[m] }}</b>
            <small>{{ d.moodHints[m] }}</small>
          </button>
        }
      </div>

      <button class="btn btn-primary wide" (click)="save()">{{ d.done }}</button>
    </div>
  `,
})
export class MascotSheet {
  protected readonly i18n = inject(I18n);
  protected readonly mascot = inject(Mascot);
  private readonly pageRoll = inject(PageRoll);
  readonly closed = output();

  private readonly sheetEl = viewChild<ElementRef<HTMLElement>>('sheetEl');
  private readonly backdropEl = viewChild<ElementRef<HTMLElement>>('backdropEl');
  private readonly openedAt = performance.now();
  private closing = false;

  protected readonly heroes = HEROES;
  protected readonly moods = MOODS;
  protected readonly hero = signal<Hero>(this.mascot.hero());
  protected readonly mood = signal<Mood>(this.mascot.mood());

  protected backdropClick(): void {
    if (performance.now() - this.openedAt < 350) return;
    void this.close();
  }

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    try {
      await this.pageRoll.closeElement(
        this.sheetEl()?.nativeElement,
        this.backdropEl()?.nativeElement,
        20,
        'bottom',
      );
      this.closed.emit();
    } finally {
      this.closing = false;
    }
  }

  save(): void {
    this.mascot.set(this.hero(), this.mood());
    void this.close();
  }
}
