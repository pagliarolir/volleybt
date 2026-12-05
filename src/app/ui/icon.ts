import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/** Icone a tratto, disegnate per l'app. */
const PATHS: Record<string, string> = {
  pitch: 'M3 5h18v14H3z M12 5v14 M12 12m-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0 M3 9h3v6H3 M21 9h-3v6h3',
  compare: 'M4 8h14 M14 4l4 4-4 4 M20 16H6 M10 12l-4 4 4 4',
  table: 'M4 5h16 M4 10h16 M4 15h16 M4 20h16 M9 5v15',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z M10 20a2 2 0 0 0 4 0',
  user: 'M12 12a4 4 0 1 0 0-8a4 4 0 0 0 0 8z M4 21c1-4 4.5-6 8-6s7 2 8 6',
  whistle: 'M3 11a5 5 0 1 0 10 0V9h8V6H8a5 5 0 0 0-5 5z M8 11h.01',
  back: 'M15 5l-7 7l7 7',
  chevron: 'M9 5l7 7l-7 7',
  send: 'M4 12l16-8l-6 16l-3-7z',
  check: 'M5 12l5 5l9-10',
  x: 'M6 6l12 12 M18 6L6 18',
  plus: 'M12 5v14 M5 12h14',
  minus: 'M5 12h14',
  calendar: 'M4 6h16v14H4z M4 10h16 M8 3v4 M16 3v4',
  list: 'M8 6h12 M8 12h12 M8 18h12 M4 6h.01 M4 12h.01 M4 18h.01',
  shirt: 'M8 3l-5 3l2 4l3-1v12h8V9l3 1l2-4l-5-3a4 4 0 0 1-8 0z',
  score: 'M4 5h16v14H4z M12 5v14 M8 10v4 M15 10h2v4h-2',
  megaphone: 'M3 10v4h3l6 4V6L6 10z M15.5 9.5a3.5 3.5 0 0 1 0 5 M18 7a7 7 0 0 1 0 10',
  star: 'M12 3l2.7 5.6l6.1.9l-4.4 4.3l1 6.1L12 17l-5.4 2.9l1-6.1L3.2 9.5l6.1-.9z',
  chat: 'M4 5h16v11H9l-5 4z',
  clock: 'M12 12m-8 0a8 8 0 1 0 16 0a8 8 0 1 0 -16 0 M12 8v4l3 2',
  logout: 'M15 4h4v16h-4 M10 8l-4 4l4 4 M6 12h10',
  trash: 'M5 7h14 M10 7V4h4v3 M7 7l1 13h8l1-13',
  tools: 'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z',
  copy: 'M9 9h11v11H9z M5 15H4V4h11v1',
  share: 'M12 3v12 M7 8l5-5l5 5 M5 14v6h14v-6',
  type: 'M4 7V5h16v2 M12 5v14 M9 19h6',
  /* due A di grandezza diversa: dimensione del testo */
  'text-size': 'M3 19l5-13l5 13 M4.8 14.5h6.4 M14 19l3.5-9l3.5 9 M15.2 16h4.6',
  /* freccia che torna indietro: ripristina */
  undo: 'M9 14L4 9l5-5 M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  spacing: 'M4 6h16 M4 12h16 M4 18h16 M2 9l2 3-2 3 M22 9l-2 3 2 3',
  sort: 'M7 4v16 M3 8l4-4 4 4 M17 20V4 M13 16l4 4 4-4',
  sparkle: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z',
  palette: 'M12 3a9 9 0 1 0 0 18c1.5 0 2-1 2-2s-1-1.5-1-2.5 1-1.5 2-1.5h2a4 4 0 0 0 4-4c0-4.4-4-8-9-8z M7.5 11h.01 M10 7h.01 M15 7.5h.01',
  sun: 'M12 8a4 4 0 1 0 0 8a4 4 0 0 0 0-8z M12 2v2 M12 20v2 M2 12h2 M20 12h2 M4.9 4.9l1.4 1.4 M17.7 17.7l1.4 1.4 M4.9 19.1l1.4-1.4 M17.7 6.3l1.4-1.4',
  moon: 'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z',
  'eye-off': 'M3 3l18 18 M10.6 5.1A9.7 9.7 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3 3.8 M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7c1.8 0 3.4-.5 4.8-1.3 M9.9 9.9a3 3 0 0 0 4.2 4.2',
  more: 'M5 12h.01 M12 12h.01 M19 12h.01',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z M12 9a3 3 0 1 0 0 6a3 3 0 0 0 0-6z',
  stats: 'M4 20V10 M10 20V4 M16 20v-7 M22 20H2',
  bank: 'M3 10l9-6l9 6z M5 10v8 M9.5 10v8 M14.5 10v8 M19 10v8 M3 20h18',
  cash: 'M3 7h18v10H3z M12 12m-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0 M6.5 10v4 M17.5 10v4',
  wallet: 'M4 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a1 1 0 0 1-1-1V7z M4 7V6a2 2 0 0 1 2-2h10v3 M15 13.5h2',
  trophy: 'M8 21h8 M12 17v4 M7 4h10v5a5 5 0 0 1-10 0V4z M17 6h3v1.5a3.5 3.5 0 0 1-3.5 3.5 M7 6H4v1.5A3.5 3.5 0 0 0 7.5 11',
  info: 'M12 21a9 9 0 1 0 0-18a9 9 0 0 0 0 18z M12 11v5.5 M12 7.6v.1',
  alert: 'M12 3.5L2.8 19.5h18.4z M12 9.5v4.5 M12 16.9v.1',
  'wifi-off': 'M2 8.8a15 15 0 0 1 6-3.2 M14.5 5.5a15 15 0 0 1 7.5 3.3 M5.5 12.3a10 10 0 0 1 4-2.2 M16.5 11a10 10 0 0 1 2 1.3 M9 15.8a5 5 0 0 1 6 0 M12 19.5v.1 M3 3l18 18',
  key: 'M8 15m-4 0a4 4 0 1 0 8 0a4 4 0 1 0 -8 0 M11 12l9-9 M17 6l3 3 M15 8l2 2',
  pin: 'M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z M12 9.5m-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0',
  map: 'M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2z M9 4v14 M15 6v14',
  lock: 'M7 11V8a5 5 0 0 1 10 0v3 M5 11h14v10H5z M12 15v2',
  /* lucchetto aperto: mercato aperto */
  unlock: 'M7 11V8a5 5 0 0 1 9.6-2 M5 11h14v10H5z M12 15v2',
  search: 'M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14z M16 16l4.5 4.5',
  /* frecce piene piccole: quota salita o scesa */
  up: 'M12 6l6 8H6z',
  down: 'M12 18l-6-8h12z',
  camera: 'M4 8h3l2-3h6l2 3h3v11H4z M12 16.5a3.5 3.5 0 1 0 0-7a3.5 3.5 0 0 0 0 7z',
  pencil: 'M4 20h4L19 9l-4-4L4 16z M13.5 6.5l4 4',
  euro: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z M15 8.6a4 4 0 1 0 0 6.8 M7.5 11h5.5 M7.5 13.2h5.5',
  /* pallone da pallavolo */
  ball: 'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z M12 3c-2.2 3-2.4 6.2 0 9 M12 12c3.4.2 6.3-1.2 8.6-3.6 M12 12c-1.3 3.1-3.7 5.4-7.1 6.6',
  home: 'M3 11l9-7l9 7 M5 9.5V20h5v-6h4v6h5V9.5',
  users: 'M9 11a3.5 3.5 0 1 0 0-7a3.5 3.5 0 0 0 0 7z M2.5 20c.8-3.5 3.5-5.5 6.5-5.5s5.7 2 6.5 5.5 M16 4.3a3.5 3.5 0 0 1 0 6.4 M18 14.8c1.8.8 3 2.6 3.5 5.2',
  /* campo visto dall'alto, con la rete in mezzo */
  court: 'M3 6h18v12H3z M12 4v16 M8.5 6v12 M15.5 6v12',
  wave: 'M2 14c2 0 2-2 4-2s2 2 4 2s2-2 4-2s2 2 4 2s2-2 4-2 M2 19c2 0 2-2 4-2s2 2 4 2s2-2 4-2s2 2 4 2s2-2 4-2 M17 8a3 3 0 1 0-6 0',
  phone: 'M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z M11 18h2',
  swap: 'M7 4L3 8l4 4 M3 8h14 M17 12l4 4l-4 4 M21 16H7',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1 M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9c-4.5-1-8-4-8-9V6z',
  card: 'M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z',
  refresh: 'M20 11a8 8 0 0 0-14.9-3 M4 4v4h4 M4 13a8 8 0 0 0 14.9 3 M20 20v-4h-4',
  settings: 'M12 15a3 3 0 1 0 0-6a3 3 0 0 0 0 6z M4 12h2 M18 12h2 M12 4v2 M12 18v2 M6.3 6.3l1.4 1.4 M16.3 16.3l1.4 1.4 M6.3 17.7l1.4-1.4 M16.3 7.7l1.4-1.4',
  'arrow-up': 'M12 19V5 M6 11l6-6l6 6',
  'arrow-down': 'M12 5v14 M6 13l6 6l6-6',
  'chevron-left': 'M15 5l-7 7l7 7',
  'chevron-down': 'M5 9l7 7l7-7',
  external: 'M14 4h6v6 M20 4l-9 9 M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
};

@Component({
  selector: 'app-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg [attr.width]="size()" [attr.height]="size()" viewBox="0 0 24 24" fill="none" stroke="currentColor"
         stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path [attr.d]="d()" />
    </svg>
  `,
  styles: [':host{display:inline-flex;flex:none}'],
})
export class Icon {
  readonly name = input.required<string>();
  readonly size = input(22);
  protected readonly d = computed(() => PATHS[this.name()] ?? '');
}
