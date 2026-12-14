import { Injectable, signal } from '@angular/core';

export type SheetPageKind = 'settings' | 'rules' | 'timezone' | 'rehearsal';

/**
 * Coordinates fullscreen top-unrolling overlay pages (settings, rules, timezone change)
 * rendered over the active screen instead of full route transitions.
 */
@Injectable({ providedIn: 'root' })
export class SheetPages {
  readonly active = signal<SheetPageKind | null>(null);
  readonly closing = signal(false);

  private openedAt = 0;
  private closer: (() => Promise<void>) | null = null;

  registerCloser(fn: () => Promise<void>): () => void {
    this.closer = fn;
    return () => {
      if (this.closer === fn) this.closer = null;
    };
  }

  open(kind: SheetPageKind): void {
    this.closing.set(false);
    this.openedAt = performance.now();
    this.active.set(kind);
  }

  recentlyOpened(): boolean {
    return performance.now() - this.openedAt < 450;
  }

  async close(instant = false): Promise<void> {
    if (!this.active()) return;
    if (instant || !this.closer) {
      this.closing.set(false);
      this.active.set(null);
      return;
    }
    if (this.closing()) return;
    await this.closer();
  }
}
