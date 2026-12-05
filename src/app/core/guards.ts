import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { Session } from './session';

/** Si entra solo da membri attivi; chi aspetta l'approvazione o deve cambiare la password va alla sua pagina. */
export const authGuard: CanActivateFn = async () => {
  const s = inject(Session);
  const router = inject(Router);   // prima dell'attesa: dopo, inject() non è più consentito (NG0203)
  await s.whenReady();
  if (!s.auth()) return router.parseUrl('/accesso');
  const p = s.profile();
  if (p && (!p.active || p.pending)) return router.parseUrl('/in-attesa');
  if (p?.must_change_password) return router.parseUrl('/nuova-password');
  return true;
};

export const guestGuard: CanActivateFn = async () => {
  const s = inject(Session);
  const router = inject(Router);
  await s.whenReady();
  return s.auth() ? router.parseUrl('/') : true;
};

/** Gestione: chi ha i poteri da Leader (anche delegati) e i tre Leader, anche se in punizione (vedono le proposte). */
export const leaderGuard: CanActivateFn = async () => {
  const s = inject(Session);
  const router = inject(Router);
  await s.whenReady();
  return s.isLeader() || s.isTrueLeader() ? true : router.parseUrl('/profilo');
};
