import { Routes } from '@angular/router';
import { rollPage } from './core/page-roll';
import { needsLogin, needsUser } from './core/store';
import { HomePage } from './pages/home';

const pageRoutes: Routes = [
  { path: '', component: HomePage, canActivate: [needsUser] },
  {
    path: 'login',
    loadComponent: () => import('./pages/login').then((m) => m.LoginPage),
    canActivate: [needsLogin],
  },
  { path: 'register', loadComponent: () => import('./pages/register').then((m) => m.RegisterPage) },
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
    canActivate: [needsUser],
  },
  {
    path: 'deleted',
    loadComponent: () => import('./pages/deleted').then((m) => m.DeletedPage),
  },
  {
    path: 'rules',
    loadComponent: () => import('./pages/how-to').then((m) => m.HowToPage),
  },
];

export const routes: Routes = [
  ...pageRoutes.map((r) => ({ ...r, canDeactivate: [rollPage] })),
  { path: '**', redirectTo: '' },
];
