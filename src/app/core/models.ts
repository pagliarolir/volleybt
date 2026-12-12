/** Tipi dei dati che arrivano dal database (vedi supabase/migrations). Importi sempre in centesimi. */

export type Sport = 'beach' | 'indoor';
export type TeamColor = 'red' | 'blue' | 'yellow' | 'green' | 'orange' | 'purple' | 'black' | 'white' | 'sky' | 'pink' | 'teal' | 'gray';

export interface Visibility {
  first_name: boolean; last_name: boolean; nickname: boolean; birth_date: boolean; height_cm: boolean; weight_kg: boolean; avatar: boolean;
}

export interface NotifyPrefs { chat?: boolean; events?: boolean; event_changes?: boolean; plan?: boolean; withdrawal?: boolean }

export interface Profile {
  id: string;
  first_name: string;
  last_name: string | null;
  nickname: string | null;
  birth_date: string | null;
  height_cm: number | null;
  weight_kg: number | null;
  visibility: Visibility;
  role: 'leader' | 'user';
  active: boolean;
  pending: boolean;
  guest: boolean;
  must_change_password: boolean;
  avatar_path: string | null;
  notify_prefs: NotifyPrefs;
  created_at: string;
}

export interface Me {
  profile: Profile;
  /** poteri da Leader: Leader non punito oppure delegato */
  leader_powers: boolean;
  is_leader: boolean;
  founder: boolean;
  leaders: string[];
  delegation_given: { delegate_id: string; until: string | null } | null;
  delegations_received: { leader_id: string; until: string | null }[];
}

export interface Member {
  id: string;
  first_name: string;
  last_name: string | null;
  nickname: string | null;
  birth_date: string | null;
  height_cm: number | null;
  weight_kg: number | null;
  role: 'leader' | 'user';
  active: boolean;
  pending: boolean;
  guest: boolean;
  created_at: string;
  last_seen_at: string | null;
  avatar_path: string | null;
  /** solo per i Leader: c'è un link di invito ancora valido */
  invite_pending: boolean;
}

export interface Punishment { ends_at: string | null; reason: string | null; since: string }

export interface Settings {
  default_sport: Sport;
  default_players_per_team: number;
  default_duration_min: number;
  booking_close_hours: number;
  venue_name: string | null;
  venue_address: string | null;
  venue_url: string | null;
  /** solo per chi ha i poteri da Leader */
  invite_code: string | null;
}

export interface Bootstrap {
  me: Me;
  punishment: Punishment | null;
  yellow_card: { id: number; created_at: string; seen: boolean } | null;
  members: Member[];
  settings: Settings;
}

export interface EventRow {
  id: string;
  sport: Sport;
  title: string | null;
  starts_at: string;
  duration_min: number;
  players_per_team: number;
  status: 'scheduled' | 'cancelled';
  venue_name: string | null;
  bookings_close_at: string;
  booked: number;
  my_status: 'in' | 'out' | null;
  my_position: number | null;
  teams: number;
  games: number;
  games_played: number;
  plan_published_at: string | null;
}

export interface VEvent {
  id: string;
  sport: Sport;
  title: string | null;
  starts_at: string;
  duration_min: number;
  players_per_team: number;
  sets_count: number;
  set_points: 15 | 21 | 25;
  /** null: automatico (2 campi con almeno 4 squadre) */
  courts: 1 | 2 | null;
  bookings_close_at: string;
  status: 'scheduled' | 'cancelled';
  venue_name: string | null;
  venue_address: string | null;
  venue_url: string | null;
  plan_published_at: string | null;
  created_by: string | null;
  created_at: string;
  ends_at: string;
  chat_closes_at: string;
  min_players: number;
  courts_auto: number;
}

export interface Booking {
  user_id: string;
  status: 'in' | 'out';
  sort_key: string;
  placed_by: string | null;
  withdrew_late: boolean;
  updated_at: string;
}

export interface Team { id: string; event_id: string; name: string; color: TeamColor; sort: number; created_at: string }
export interface TeamPlayer { event_id: string; user_id: string; team_id: string; x: number; y: number; sort: number }

export interface Game {
  id: string;
  event_id: string;
  round: number;
  court: 1 | 2;
  team_a: string;
  team_b: string;
  a_points: number[] | null;
  b_points: number[] | null;
  entered_by: string | null;
  entered_at: string | null;
}

export interface Jolly { game_id: string; user_id: string; team_id: string }

export interface Standing {
  team_id: string; name: string; color: TeamColor; played: number; won: number; drawn: number; lost: number; points: number;
  sets_won: number; sets_lost: number; points_won: number; points_lost: number; rank: number;
}

export interface EventBundle {
  event: VEvent;
  bookings: Booking[];
  teams: Team[];
  team_players: TeamPlayer[];
  games: Game[];
  jollies: Jolly[];
  standings: Standing[];
  field_expense: { id: number; amount_cents: number; payer_id: string; my_share: number | null } | null;
}

export interface ChatMessage { id: number; event_id: string; user_id: string; body: string; created_at: string }

export interface Notice {
  id: number; kind: string; title: string; body: string; url: string | null; event_id: string | null;
  created_at: string; read_at: string | null;
}

export interface LeaderProposal {
  id: number; kind: 'punish' | 'demote'; target_id: string; proposed_by: string | null; until: string | null; reason: string | null;
  approvals: string[]; status: string; created_at: string;
}

export interface ActivePunishment { user_id: string; ends_at: string | null; reason: string | null; since: string; created_by: string | null }

export interface PlayerRatings {
  user_id: string; serve: number | null; reception: number | null; setting: number | null; attack: number | null;
  block: number | null; defense: number | null; override: number | null; note: string | null; updated_at: string;
}

/* ---------- Conti ---------- */
export type PayMethod = 'paypal' | 'iban' | 'satispay' | 'cash';
/** un pezzo di un pagamento da fare: quanto e chi stava in mezzo (vuoto = debito diretto) */
export interface PayPart { amount_cents: number; via: string[] }
/** un pagamento da fare: `parts` dice da cosa viene (somma = importo), `pending_cents` quanto è segnato e aspetta conferma */
export interface PayTransfer { from_id: string; to_id: string; amount_cents: number; parts?: PayPart[]; pending_cents?: number }
/** un debito girato: from paga to al posto di chi sta in mezzo (prev gli doveva, lui doveva a next) */
export interface PayRelay { from_id: string; to_id: string; amount_cents: number; prev: string; next: string }
export interface PaySettlement {
  id: number; from_id: string; to_id: string; amount_cents: number; method: PayMethod;
  status: 'pending' | 'confirmed' | 'rejected'; created_by: string | null; created_at: string; decided_by: string | null; decided_at: string | null;
}
export interface PayExpense {
  id: number; title: string; amount_cents: number; payer_id: string; event_id: string | null; created_by: string | null; created_at: string;
  shares: { user_id: string; amount_cents: number }[];
}
export interface PayMethods { user_id: string; paypal: string | null; iban: string | null; holder: string | null; satispay: string | null }
export interface PayOverview {
  me: string; boss: boolean; balance_cents: number; field_debt_cents: number;
  transfers: PayTransfer[]; pending: PaySettlement[]; history: PaySettlement[]; expenses: PayExpense[]; methods: PayMethods[];
  cards: { user_id: string; created_at: string; event_id: string | null }[];
  history_cleared_at: string | null; expenses_cleared_at: string | null;
}

/* ---------- etichette ---------- */
export const SPORT_LABEL: Record<Sport, string> = { beach: 'Beach volley', indoor: 'Pallavolo' };

export const TEAM_COLORS: { key: TeamColor; name: string; hex: string; ink: string }[] = [
  { key: 'red', name: 'Rossi', hex: '#d93a3a', ink: '#ffffff' },
  { key: 'blue', name: 'Blu', hex: '#2f5bd3', ink: '#ffffff' },
  { key: 'yellow', name: 'Gialli', hex: '#f2c200', ink: '#1d1a00' },
  { key: 'green', name: 'Verdi', hex: '#2e9b57', ink: '#ffffff' },
  { key: 'orange', name: 'Arancioni', hex: '#f07a1a', ink: '#1f0e00' },
  { key: 'purple', name: 'Viola', hex: '#7a46c9', ink: '#ffffff' },
  { key: 'black', name: 'Neri', hex: '#1f2128', ink: '#ffffff' },
  { key: 'white', name: 'Bianchi', hex: '#f4f4f6', ink: '#1f2128' },
  { key: 'sky', name: 'Azzurri', hex: '#3aa7e0', ink: '#04202f' },
  { key: 'pink', name: 'Rosa', hex: '#e2589b', ink: '#ffffff' },
  { key: 'teal', name: 'Turchesi', hex: '#14a3a0', ink: '#00201f' },
  { key: 'gray', name: 'Grigi', hex: '#8a8f99', ink: '#ffffff' },
];
export const COLOR = new Map(TEAM_COLORS.map((c) => [c.key, c]));

export const RATING_KEYS: { key: keyof Pick<PlayerRatings, 'serve' | 'reception' | 'setting' | 'attack' | 'block' | 'defense'>; label: string }[] = [
  { key: 'serve', label: 'Battuta' },
  { key: 'reception', label: 'Ricezione' },
  { key: 'setting', label: 'Palleggio' },
  { key: 'attack', label: 'Attacco' },
  { key: 'block', label: 'Muro' },
  { key: 'defense', label: 'Difesa' },
];
