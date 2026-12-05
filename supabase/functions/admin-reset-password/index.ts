// Un Leader (o chi ne ha i poteri) assegna una password temporanea a chi l'ha dimenticata.
// Funziona senza email: la password va comunicata in privato e va cambiata al primo accesso.
import { createClient } from "npm:@supabase/supabase-js@2.116.0";
import { corsHeaders } from "../_shared/cors.ts";
import { publicKey, secretKey, supabaseUrl } from "../_shared/keys.ts";

// 12 caratteri senza simboli ambigui (niente 0/o, 1/l/i), in tre gruppi: facile da dettare
function tempPassword(): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint32Array(12));
  const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]);
  return [chars.slice(0, 4), chars.slice(4, 8), chars.slice(8)].map((g) => g.join("")).join("-");
}

Deno.serve(async (req) => {
  const cors = corsHeaders(req, "authorization, x-client-info, apikey, content-type");
  const reply = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: cors });
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return reply(405, { message: "Metodo non consentito" });

  const url = supabaseUrl();
  const authHeader = req.headers.get("Authorization") ?? "";

  // il login lo controlla la funzione (getUser chiede a Supabase se il token è valido): il controllo automatico
  // della piattaforma (verify_jwt) è spento perché non riconosce i token dei progetti con le chiavi nuove.
  // Il controllo dei permessi gira con l'identità di chi chiama
  const asCaller = createClient(url, publicKey(), {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  });
  const { data: { user } } = await asCaller.auth.getUser();
  if (!user) return reply(401, { message: "Accesso richiesto" });

  const { user_id } = await req.json().catch(() => ({ user_id: null }));
  if (typeof user_id !== "string") return reply(400, { message: "Giocatore mancante" });

  const { data: allowed, error: permError } = await asCaller.rpc("can_reset_password", { p_target: user_id });
  if (permError || allowed !== true) {
    return reply(403, { message: "Non puoi reimpostare la password di questo giocatore." });
  }

  const admin = createClient(url, secretKey(), { auth: { persistSession: false } });
  const temp = tempPassword();
  const { error: updError } = await admin.auth.admin.updateUserById(user_id, { password: temp });
  if (updError) {
    console.error("admin-reset-password: updateUserById", updError.message);
    return reply(500, { message: "Reimpostazione non riuscita. Riprova tra poco." });
  }

  const { error: markError } = await admin.rpc("mark_password_reset", { p_target: user_id, p_actor: user.id });
  if (markError) {
    console.error("admin-reset-password: mark_password_reset", markError.message);
    return reply(500, { message: "Password cambiata, ma l'avviso non è partito: comunicala tu all'interessato." });
  }

  return reply(200, { temp_password: temp });
});
