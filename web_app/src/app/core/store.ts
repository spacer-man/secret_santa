import { Injectable, computed, inject, signal } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { Api, ApiError, Config, Delivery, Gift, Me, MyWish, Stats } from './api';
import { Telegram } from './telegram';

const REF_KEY = 'santa.ref';
let earlyHandoff: string | null = null;

/** Extracts and strips `#handoff=...` before Angular Router captures the initial hash */
export function takeHandoffCode(): string | null {
  if (!location.hash) return null;
  const params = new URLSearchParams(location.hash.slice(1));
  const code = params.get('handoff');
  if (!code) return null;
  params.delete('handoff');
  const restHash = params.toString();
  history.replaceState(
    null,
    '',
    location.pathname + location.search + (restHash ? '#' + restHash : ''),
  );
  earlyHandoff = code;
  return code;
}

/** App-wide state */
@Injectable({ providedIn: 'root' })
export class Store {
  private readonly api = inject(Api);
  private readonly tg = inject(Telegram);

  readonly config = signal<Config | null>(null);
  readonly me = signal<Me | null>(null);
  readonly stats = signal<Stats | null>(null);
  readonly gift = signal<Gift | null>(null);
  readonly wishes = signal<MyWish[] | null>(null);
  readonly inbox = signal<Delivery[] | null>(null);
  readonly toast = signal<string | null>(null);

  /** Ticks every second: drives countdowns */
  readonly now = signal(Date.now());

  readonly registered = computed(() => !!this.me()?.registered);

  private loading?: Promise<void>;

  constructor() {
    setInterval(() => this.now.set(Date.now()), 1000);
    // Website referral links: https://site/?ref=r_xxx
    const ref = new URLSearchParams(location.search).get('ref');
    if (ref) this.ref = ref;
  }

  get ref(): string | null {
    if (this.tg.startParam?.startsWith('r_')) return this.tg.startParam;
    try {
      return localStorage.getItem(REF_KEY);
    } catch {
      return null;
    }
  }
  set ref(value: string | null) {
    try {
      if (value) localStorage.setItem(REF_KEY, value);
    } catch {}
  }

  /** Loads everything once; safe to call many times */
  load(force = false): Promise<void> {
    if (!this.loading || force) {
      this.loading = this.doLoad().catch((err) => {
        this.loading = undefined;
        throw err;
      });
    }
    return this.loading;
  }

  private async doLoad(): Promise<void> {
    const [config] = await Promise.all([
      this.api.config(),
      this.refreshStats(),
      this.consumeHandoff(),
    ]);
    this.config.set(config);
    if (this.api.canAuth) {
      try {
        this.me.set(await this.api.me());
      } catch (err) {
        this.me.set(null);
        // Transient network / 5xx errors must not bounce a signed-in user to /login
        if (!(err instanceof ApiError && err.status === 401)) throw err;
      }
      if (this.registered()) {
        await this.refreshGift();
        this.warmSecondary();
      }
    }
  }

  /** Exchanges a one-time handoff code from the Mini App into a browser session */
  private async consumeHandoff(): Promise<void> {
    if (this.tg.isMiniApp) {
      earlyHandoff = null;
      return;
    }
    const code = earlyHandoff ?? takeHandoffCode();
    earlyHandoff = null;
    if (!code) return;
    try {
      await this.api.loginHandoff(code);
    } catch {}
  }

  /** Prefetches secondary tab lists in idle time so tab switches render immediately */
  private warmSecondary(): void {
    const run = () => {
      if (this.wishes() === null) void this.refreshWishes().catch(() => {});
      if (this.inbox() === null) void this.refreshInbox().catch(() => {});
    };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 3000 });
    else setTimeout(run, 1000);
  }

  async refreshStats(): Promise<void> {
    try {
      this.stats.set(await this.api.stats());
    } catch {}
  }

  async refreshGift(): Promise<void> {
    try {
      this.gift.set(await this.api.gift());
    } catch {}
  }

  async refreshWishes(): Promise<MyWish[]> {
    const list = await this.api.wishes();
    this.wishes.set(list);
    return list;
  }

  async refreshInbox(): Promise<Delivery[]> {
    const list = await this.api.inbox();
    this.inbox.set(list);
    return list;
  }

  showToast(text: string): void {
    this.toast.set(text);
    setTimeout(() => this.toast() === text && this.toast.set(null), 2500);
  }
}

/** Route guards: login → registration → app */
export const needsUser: CanActivateFn = async () => {
  const store = inject(Store);
  const router = inject(Router);
  const api = inject(Api);
  try {
    await store.load();
  } catch {
    return true; // Offline / server error: show the page with its own error state
  }
  if (!api.canAuth || !store.me()) return router.parseUrl('/login');
  if (store.me()?.deleted) return router.parseUrl('/deleted');
  if (!store.registered()) return router.parseUrl('/register');
  return true;
};

export const needsLogin: CanActivateFn = async () => {
  const store = inject(Store);
  const router = inject(Router);
  const api = inject(Api);
  await store.load().catch(() => {});
  if (api.canAuth && store.me()) {
    return router.parseUrl(store.registered() ? '/' : '/register');
  }
  return true;
};
