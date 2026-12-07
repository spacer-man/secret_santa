import { inject } from '@angular/core';
import { CanActivateFn, Router, Routes } from '@angular/router';
import { rollPage } from './core/page-roll';
import { SheetPageKind, SheetPages } from './core/sheet-pages';
import { Store, needsLogin, needsUser } from './core/store';
import { HomePage } from './pages/home';

/** Redirects direct visits to /settings, /rules or registered /register into the top overlay sheet. */
const openOverlay =
  (kind: SheetPageKind, allowUnregistered = false): CanActivateFn =>
  () => {
    const store = inject(Store);
    if (!store.registered() && allowUnregistered) return true;
    const sheets = inject(SheetPages);
    const router = inject(Router);
    if (!store.registered()) return router.parseUrl('/login');
    sheets.open(kind);
    return router.parseUrl('/');
  };

const pageRoutes: Routes = [
  { path: '', component: HomePage, canActivate: [needsUser] },
  {
    path: 'login',
    loadComponent: () => import('./pages/login').then((m) => m.LoginPage),
    canActivate: [needsLogin],
  },
  {
    path: 'register',
    loadComponent: () => import('./pages/register').then((m) => m.RegisterPage),
    canActivate: [openOverlay('timezone', true)],
  },
  {
    path: 'new',
    loadComponent: () => import('./pages/new-wish').then((m) => m.NewWishPage),
    canActivate: [needsUser],
  },
  {
    path: 'wishes',
    loadComponent: () => import('./pages/my-wishes').then((m) => m.MyWishesPage),
    canActivate: [needsUser],
  },
  {
    path: 'inbox',
    loadComponent: () => import('./pages/inbox').then((m) => m.InboxPage),
    canActivate: [needsUser],
  },
  {
    path: 'settings',
    loadComponent: () => import('./pages/settings').then((m) => m.SettingsPage),
    canActivate: [needsUser, openOverlay('settings')],
  },
  {
    path: 'deleted',
    loadComponent: () => import('./pages/deleted').then((m) => m.DeletedPage),
  },
  {
    path: 'rules',
    loadComponent: () => import('./pages/how-to').then((m) => m.HowToPage),
    canActivate: [openOverlay('rules', true)],
  },
];

export const routes: Routes = [
  ...pageRoutes.map((r) => ({ ...r, canDeactivate: [rollPage] })),
  { path: '**', redirectTo: '' },
];
