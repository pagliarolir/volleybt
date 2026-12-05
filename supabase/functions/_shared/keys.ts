// Chiavi del progetto per le Edge Functions.
// I progetti nuovi hanno le chiavi "publishable" e "secret", che Supabase passa alle funzioni come JSON
// (SUPABASE_PUBLISHABLE_KEYS, SUPABASE_SECRET_KEYS, una chiave per nome; si usa "default").
// Le variabili vecchie (SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY) restano solo come riserva.
function pick(bundle: string, legacy: string): string {
  const raw = Deno.env.get(bundle);
  if (raw) {
    try {
      const keys = JSON.parse(raw) as Record<string, string>;
      const key = keys["default"] ?? Object.values(keys)[0];
      if (key) return key;
    } catch {
      // formato inatteso: si prova la variabile vecchia
    }
  }
  const key = Deno.env.get(legacy);
  if (!key) throw new Error(`Chiave mancante: né ${bundle} né ${legacy}`);
  return key;
}

export const supabaseUrl = () => Deno.env.get("SUPABASE_URL")!;
/** chiave pubblica: per agire con l'identità di chi chiama */
export const publicKey = () => pick("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY");
/** chiave segreta: accesso completo, solo lato server */
export const secretKey = () => pick("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY");
