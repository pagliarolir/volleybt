import { Routes } from '@angular/router';
import { authGuard, guestGuard, leaderGuard } from './core/guards';

export const routes: Routes = [
  // il link di invito si apre anche senza account: la pagina porta all'accesso o alla registrazione
  { path: 'invito/:token', title: 'Invito · VolleyBT', loadComponent: () => import('./pages/invite').then((m) => m.InvitePage) },
  { path: 'accesso', title: 'Accedi · VolleyBT', canActivate: [guestGuard], loadComponent: () => import('./pages/login').then((m) => m.LoginPage) },
  { path: 'nuova-password', title: 'Nuova password · VolleyBT', loadComponent: () => import('./pages/new-password').then((m) => m.NewPasswordPage) },
  { path: 'in-attesa', title: 'In attesa · VolleyBT', loadComponent: () => import('./pages/pending').then((m) => m.PendingPage) },
  {
    path: '',
    canActivate: [authGuard],
    children: [
      { path: '', pathMatch: 'full', title: 'VolleyBT', loadComponent: () => import('./pages/home').then((m) => m.HomePage) },
      { path: 'eventi', title: 'Eventi · VolleyBT', loadComponent: () => import('./pages/events').then((m) => m.EventsPage) },
      {
        path: 'evento/:id',
        title: 'Evento · VolleyBT',
        loadComponent: () => import('./event/event-page').then((m) => m.EventPage),
        children: [
          { path: '', loadComponent: () => import('./event/people-tab').then((m) => m.PeopleTab) },
          { path: 'squadre', loadComponent: () => import('./event/teams-tab').then((m) => m.TeamsTab) },
          { path: 'calendario', loadComponent: () => import('./event/schedule-tab').then((m) => m.ScheduleTab) },
          { path: 'classifica', loadComponent: () => import('./event/standings-tab').then((m) => m.StandingsTab) },
          { path: 'chat', loadComponent: () => import('./event/chat-tab').then((m) => m.ChatTab) },
          { path: 'strumenti', canActivate: [leaderGuard], loadComponent: () => import('./event/tools-tab').then((m) => m.ToolsTab) },
          { path: '**', redirectTo: '' },
        ],
      },
      { path: 'conti', title: 'Conti · VolleyBT', loadComponent: () => import('./pages/payments').then((m) => m.PaymentsPage) },
      { path: 'avvisi', title: 'Avvisi · VolleyBT', loadComponent: () => import('./pages/inbox').then((m) => m.InboxPage) },
      { path: 'profilo', title: 'Profilo · VolleyBT', loadComponent: () => import('./pages/profile').then((m) => m.ProfilePage) },
      { path: 'gestione', title: 'Gestione · VolleyBT', canActivate: [leaderGuard], loadComponent: () => import('./pages/admin').then((m) => m.AdminPage) },
    ],
  },
  { path: '**', redirectTo: '' },
];
