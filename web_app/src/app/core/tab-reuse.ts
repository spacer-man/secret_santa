import { inject, Injectable } from '@angular/core';
import { ActivatedRouteSnapshot, DetachedRouteHandle, RouteReuseStrategy } from '@angular/router';
import { Handmade } from './handmade';
import { Store } from './store';

const REUSED_TABS = new Set(['', 'new', 'wishes', 'inbox']);

interface HandleWithRef extends DetachedRouteHandle {
  componentRef?: {
    location?: { nativeElement?: HTMLElement };
    destroy?: () => void;
  };
}

/** Keeps the main tab views (including Home's 3D WebGL scene) detached in memory on tab switch. */
@Injectable({ providedIn: 'root' })
export class TabReuseStrategy extends RouteReuseStrategy {
  private readonly storeSvc = inject(Store);
  private readonly handmade = inject(Handmade);
  private readonly cache = new Map<string, HandleWithRef>();

  private pathOf(route: ActivatedRouteSnapshot): string | null {
    if (route.routeConfig?.redirectTo || route.children.length) return null;
    const p = route.routeConfig?.path;
    return typeof p === 'string' && REUSED_TABS.has(p) ? p : null;
  }

  shouldDetach(route: ActivatedRouteSnapshot): boolean {
    if (!this.storeSvc.registered() || this.storeSvc.me()?.deleted) return false;
    return this.pathOf(route) !== null;
  }

  store(route: ActivatedRouteSnapshot, handle: DetachedRouteHandle | null): void {
    const key = this.pathOf(route);
    if (key === null) return;
    if (!handle) {
      const curr = this.cache.get(key);
      curr?.componentRef?.location?.nativeElement?.removeAttribute('data-hm-keep');
      this.cache.delete(key);
      return;
    }
    const prev = this.cache.get(key);
    if (prev && prev !== handle) {
      const prevEl = prev.componentRef?.location?.nativeElement;
      if (prevEl) this.handmade.releaseDetachedRoot(prevEl);
      prev.componentRef?.destroy?.();
    }
    const h = handle as HandleWithRef;
    h.componentRef?.location?.nativeElement?.setAttribute('data-hm-keep', '1');
    this.cache.set(key, h);
  }

  shouldAttach(route: ActivatedRouteSnapshot): boolean {
    if (!this.storeSvc.registered() || this.storeSvc.me()?.deleted) return false;
    const key = this.pathOf(route);
    return key !== null && this.cache.has(key);
  }

  retrieve(route: ActivatedRouteSnapshot): DetachedRouteHandle | null {
    const key = this.pathOf(route);
    return key === null ? null : (this.cache.get(key) ?? null);
  }

  shouldReuseRoute(future: ActivatedRouteSnapshot, curr: ActivatedRouteSnapshot): boolean {
    return future.routeConfig === curr.routeConfig;
  }

  clear(): void {
    for (const h of this.cache.values()) {
      const el = h.componentRef?.location?.nativeElement;
      if (el) this.handmade.releaseDetachedRoot(el);
      h.componentRef?.destroy?.();
    }
    this.cache.clear();
  }
}
