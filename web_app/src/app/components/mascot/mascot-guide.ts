import {
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { I18n } from '../../core/i18n';
import { Install } from '../../core/install';
import { Mascot, Topic } from '../../core/mascot';
import { markRulesSeen, rulesSeen } from '../../core/onboarding';
import { PageRoll, PaperRollDirective } from '../../core/page-roll';
import { SheetPages } from '../../core/sheet-pages';
import { Store } from '../../core/store';
import { IosSteps } from '../ios-steps';
import { MascotArt } from './mascot-art';
import { MascotSheet } from './mascot-sheet';

const TYPE_MS = 22;

/**
 * Single mascot assistant floating over the interface:
 * - important dialogs (like the first-visit rules intro) open centered with a backdrop,
 * - unobtrusive offers (like adding to the home screen) slide out as a card above the tabs,
 * - tapping the floating badge opens tips/character settings or lets the user hide the guide.
 */
@Component({
  selector: 'mascot-guide',
  imports: [MascotArt, MascotSheet, IosSteps, PaperRollDirective],
  template: `
    @if (active()) {
      @if (showRulesModal()) {
        <div
          #rulesBackdrop
          class="sheet-backdrop mascot-backdrop"
          tabindex="-1"
          (click)="dismissRulesLater()"
          (keydown.escape)="dismissRulesLater()"
        ></div>
        <section
          #rulesCard
          class="mascot-modal"
          paperRoll
          [paperRollBackdrop]="rulesBackdrop"
          [paperRollOvershoot]="0"
          paperRollSide="pop"
          role="dialog"
          [attr.aria-label]="mascot.name()"
        >
          <div class="mascot-modal-head">
            <mascot-art
              [hero]="mascot.hero()"
              [mood]="mascot.mood()"
              [talking]="typing()"
              [hello]="true"
            />
          </div>
          <span class="mascot-name">{{ mascot.name() }}</span>
          <p class="mascot-modal-text">
            {{ shown() }}<span class="mascot-rest" aria-hidden="true">{{ rest() }}</span>
          </p>
          <p class="small muted mascot-modal-hint">{{ i18n.dict.mascot.rulesLaterHint }}</p>
          <div class="mascot-modal-actions">
            <button class="btn btn-primary wide" (click)="openRules()">
              {{ i18n.dict.mascot.readNow }}
            </button>
            <button class="btn btn-secondary wide" (click)="dismissRulesLater()">
              {{ i18n.dict.mascot.readLater }}
            </button>
          </div>
        </section>
      } @else if (!mascot.hidden()) {
        @if (showInstallToast()) {
          <section
            #toastCard
            class="mascot-toast-card"
            paperRoll
            [paperRollOvershoot]="22"
            paperRollSide="right"
            role="region"
            [attr.aria-label]="i18n.t('installTitle')"
          >
            <div class="mascot-toast-row">
              <div class="mascot-toast-art">
                <mascot-art [hero]="mascot.hero()" [mood]="mascot.mood()" [talking]="typing()" />
              </div>
              <div class="mascot-toast-body">
                <div class="mascot-toast-head">
                  <span class="mascot-name">{{ mascot.name() }}</span>
                  <button
                    class="mascot-close"
                    (click)="closeInstall()"
                    [attr.aria-label]="i18n.t('close')"
                  >
                    ✕
                  </button>
                </div>
                <p class="mascot-toast-text">
                  {{ shown() }}<span class="mascot-rest" aria-hidden="true">{{ rest() }}</span>
                </p>
                @if (install.way() === 'ios') {
                  <p class="small muted">🔔 {{ i18n.t('iosPushWhy') }}</p>
                } @else if (install.way() === 'telegram') {
                  <p class="small muted">{{ i18n.t('installBrowserHint') }}</p>
                } @else if (install.way() === 'manual') {
                  <p class="small muted">{{ i18n.t('installManualHint') }}</p>
                }
              </div>
            </div>
            @if (iosSteps()) {
              <ios-steps />
            }
            <div class="row mascot-toast-actions">
              @if (!iosSteps() && install.way() !== 'manual') {
                <button class="btn btn-primary" (click)="runInstall()">
                  {{ i18n.t(install.way() === 'telegram' ? 'installBrowserBtn' : 'installBtn') }}
                </button>
              }
              <button class="btn btn-ghost" (click)="dismissInstall()">
                {{ i18n.t(iosSteps() || install.way() === 'manual' ? 'installDone' : 'notNow') }}
              </button>
              <button class="btn btn-ghost" (click)="hideGuide()">
                {{ i18n.dict.mascot.hideGuide }}
              </button>
            </div>
          </section>
        } @else if (bubbleOpen()) {
          <section
            #toastCard
            class="mascot-toast-card"
            paperRoll
            [paperRollOvershoot]="22"
            paperRollSide="right"
            role="dialog"
            [attr.aria-label]="mascot.name()"
          >
            <div class="mascot-toast-row">
              <button
                class="mascot-toast-art btn-reset"
                (click)="openSheet()"
                [attr.aria-label]="i18n.dict.mascot.settings"
              >
                <mascot-art [hero]="mascot.hero()" [mood]="mascot.mood()" [talking]="typing()" />
              </button>
              <div class="mascot-toast-body">
                <div class="mascot-toast-head">
                  <span class="mascot-name">{{ mascot.name() }}</span>
                  <button
                    class="mascot-close"
                    (click)="closeBubble()"
                    [attr.aria-label]="i18n.t('close')"
                  >
                    ✕
                  </button>
                </div>
                <button class="mascot-line" (click)="nextTip()">
                  <span class="mascot-text"
                    >{{ shown()
                    }}<span class="mascot-rest" aria-hidden="true">{{ rest() }}</span></span
                  >
                </button>
              </div>
            </div>
            <div class="mascot-guide-actions">
              <button class="btn btn-secondary" (click)="nextTip()">
                {{ i18n.dict.mascot.moreTip }}
              </button>
              <button class="btn btn-secondary" (click)="openSheet()">
                {{ i18n.dict.mascot.changeLook }}
              </button>
              <button class="btn btn-ghost" (click)="hideGuide()">
                {{ i18n.dict.mascot.hideGuide }}
              </button>
            </div>
          </section>
        } @else {
          <button
            class="mascot-fab"
            (click)="openBubble()"
            [attr.aria-label]="i18n.dict.mascot.settings"
          >
            <span class="mascot-fab-clip">
              <mascot-art [hero]="mascot.hero()" [mood]="mascot.mood()" [hello]="true" />
            </span>
          </button>
        }
      }
    }

    @if (mascot.sheetOpen()) {
      <mascot-sheet (closed)="mascot.sheetOpen.set(false)" />
    }
  `,
})
export class MascotGuide {
  protected readonly i18n = inject(I18n);
  protected readonly mascot = inject(Mascot);
  protected readonly install = inject(Install);
  private readonly store = inject(Store);
  private readonly sheets = inject(SheetPages);
  private readonly pageRoll = inject(PageRoll);

  private readonly rulesCard = viewChild<ElementRef<HTMLElement>>('rulesCard');
  private readonly rulesBackdrop = viewChild<ElementRef<HTMLElement>>('rulesBackdrop');
  private readonly toastCard = viewChild<ElementRef<HTMLElement>>('toastCard');
  private closing = false;

  readonly route = input('/');
  readonly active = input(false);

  protected readonly bubbleOpen = signal(false);
  protected readonly installHidden = signal(false);
  protected readonly iosSteps = signal(false);
  private readonly rulesDismissed = signal(rulesSeen());

  protected readonly showRulesModal = computed(
    () =>
      this.active() &&
      this.route() === '/' &&
      !this.rulesDismissed() &&
      this.mascot.ready(),
  );

  protected readonly showInstallToast = computed(
    () =>
      this.active() &&
      this.route() === '/' &&
      !this.showRulesModal() &&
      !this.mascot.hidden() &&
      !this.installHidden() &&
      !!this.install.way() &&
      !this.bubbleOpen() &&
      this.mascot.ready(),
  );

  private readonly line = signal('');
  protected readonly shown = signal('');
  protected readonly rest = signal('');
  protected readonly typing = signal(false);
  private timer?: ReturnType<typeof setInterval>;

  constructor() {
    effect(() => {
      const rules = this.showRulesModal();
      const inst = this.showInstallToast();
      const open = this.bubbleOpen();
      this.mascot.hero();
      this.mascot.mood();
      if (!this.mascot.ready()) return;
      if (rules) untracked(() => this.show(this.mascot.say('teaser')));
      else if (inst) untracked(() => this.show(this.mascot.say('install')));
      else if (open) untracked(() => this.show(this.mascot.say(this.topicForRoute())));
    });
    inject(DestroyRef).onDestroy(() => clearInterval(this.timer));
  }

  private topicForRoute(): Topic {
    const r = this.route();
    if (r === '/new') return 'write';
    if (r === '/rules') return 'rules';
    if (this.store.gift()?.status === 'ready') return 'gift';
    return 'greet';
  }

  protected openBubble(): void {
    this.bubbleOpen.set(true);
  }

  protected nextTip(): void {
    if (this.typing()) return this.finish();
    const more: Topic = this.route() === '/new' ? 'write' : 'tip';
    this.show(this.mascot.say(more));
  }

  protected async openSheet(): Promise<void> {
    if (this.closing) return;
    await this.closeCard();
    this.bubbleOpen.set(false);
    this.mascot.sheetOpen.set(true);
  }

  protected async closeBubble(): Promise<void> {
    if (this.closing) return;
    await this.closeCard();
    this.bubbleOpen.set(false);
  }

  protected async hideGuide(): Promise<void> {
    if (this.closing) return;
    await this.closeCard();
    this.bubbleOpen.set(false);
    this.installHidden.set(true);
    this.mascot.setHidden(true);
    this.store.showToast(this.i18n.dict.mascot.guideHiddenToast);
  }

  protected async openRules(): Promise<void> {
    if (this.closing) return;
    await this.closeRulesCard();
    this.sheets.open('rules');
  }

  protected dismissRulesLater(): void {
    void this.closeRulesCard();
  }

  protected runInstall(): void {
    if (this.install.way() === 'ios') this.iosSteps.set(true);
    else void this.install.install();
  }

  protected async closeInstall(): Promise<void> {
    if (this.closing) return;
    await this.closeCard();
    this.installHidden.set(true);
  }

  protected async dismissInstall(): Promise<void> {
    if (this.closing) return;
    await this.closeCard();
    this.iosSteps.set(false);
    this.install.dismiss();
  }

  private async closeRulesCard(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    try {
      await this.pageRoll.closeElement(
        this.rulesCard()?.nativeElement,
        this.rulesBackdrop()?.nativeElement,
        0,
        'pop',
      );
      markRulesSeen();
      this.rulesDismissed.set(true);
    } finally {
      this.closing = false;
    }
  }

  private async closeCard(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    try {
      await this.pageRoll.closeElement(this.toastCard()?.nativeElement, null, 22, 'right');
    } finally {
      this.closing = false;
    }
  }

  private show(text: string): void {
    clearInterval(this.timer);
    this.line.set(text);
    if (matchMedia?.('(prefers-reduced-motion: reduce)').matches) return this.finish();
    let n = 0;
    this.typing.set(true);
    this.timer = setInterval(() => {
      n += 1;
      this.shown.set(text.slice(0, n));
      this.rest.set(text.slice(n));
      if (n >= text.length) this.finish();
    }, TYPE_MS);
  }

  private finish(): void {
    clearInterval(this.timer);
    this.shown.set(this.line());
    this.rest.set('');
    this.typing.set(false);
  }
}
