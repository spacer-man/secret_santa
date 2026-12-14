import { Injectable, Signal, effect, inject } from '@angular/core';
import { Meta, Title } from '@angular/platform-browser';
import { I18n } from './i18n';
import type { SheetPageKind } from './sheet-pages';

type SeoKey =
  'home' | 'new' | 'wishes' | 'inbox' | 'login' | 'register' | 'rules' | 'settings' | 'deleted';

const ROUTE_TO_KEY: Record<string, SeoKey> = {
  '/': 'home',
  '/new': 'new',
  '/wishes': 'wishes',
  '/inbox': 'inbox',
  '/login': 'login',
  '/register': 'register',
  '/rules': 'rules',
  '/settings': 'settings',
  '/deleted': 'deleted',
};

const SHEET_TO_KEY: Record<SheetPageKind, { key: SeoKey; path: string }> = {
  settings: { key: 'settings', path: '/settings' },
  rules: { key: 'rules', path: '/rules' },
  timezone: { key: 'register', path: '/register' },
  rehearsal: { key: 'settings', path: '/settings' },
};

/** Keeps `<title>`, description, Open Graph, Twitter, robots, and canonical meta tags in sync. */
@Injectable({ providedIn: 'root' })
export class Seo {
  private readonly title = inject(Title);
  private readonly meta = inject(Meta);
  private readonly i18n = inject(I18n);

  bind(route: Signal<string>, sheet: Signal<SheetPageKind | null>): void {
    effect(() => {
      const overlay = sheet();
      const path = route();
      const entry = overlay ? SHEET_TO_KEY[overlay] : { key: ROUTE_TO_KEY[path] ?? 'home', path };
      this.apply(entry.key, entry.path);
    });
  }

  private apply(key: SeoKey, path: string): void {
    const siteName = this.i18n.t('appName');
    const info = this.i18n.dict.seo[key];
    const robots = key === 'deleted' || key === 'settings' ? 'noindex, nofollow' : 'index, follow';

    this.title.setTitle(info.title);
    this.meta.updateTag({ name: 'application-name', content: siteName });
    this.meta.updateTag({ name: 'apple-mobile-web-app-title', content: siteName });
    this.meta.updateTag({ name: 'description', content: info.description });
    this.meta.updateTag({ name: 'robots', content: robots });

    this.meta.updateTag({ property: 'og:site_name', content: siteName });
    this.meta.updateTag({ property: 'og:title', content: info.title });
    this.meta.updateTag({ property: 'og:description', content: info.description });

    this.meta.updateTag({ name: 'twitter:title', content: info.title });
    this.meta.updateTag({ name: 'twitter:description', content: info.description });

    const canonicalUrl = `${location.origin}${path === '/' ? '/' : path}`;
    let canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!canonical) {
      canonical = document.createElement('link');
      canonical.rel = 'canonical';
      document.head.append(canonical);
    }
    canonical.href = canonicalUrl;
    this.meta.updateTag({ property: 'og:url', content: canonicalUrl });
  }
}
