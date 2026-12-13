# VolleyBT: istruzioni per chi lavora sul codice

PWA Angular 21 + Supabase per beach volley e pallavolo del gruppo. Leggi `README.md` per l'architettura, la messa in funzione e le regole del gioco.

## Comandi

- `npm ci`, poi `npx ng build` per verificare la compilazione (deve restare senza errori né avvisi).
- `PGHOST=localhost PGPORT=5432 PGUSER=postgres bash supabase/tests/run.sh` esegue migrazioni e scenari su un Postgres 16 locale (uno scenario solo: aggiungi il nome del file).
- Prima di chiudere un lavoro: build pulita e, se hai toccato `supabase/`, test del database verdi.

## Regole del database

- La logica vive in SQL, non nel client. Ogni scrittura passa da una funzione `security definer` con `set search_path = public` che controlla permessi e orari; le tabelle hanno RLS attiva e ad `authenticated` si dà di norma solo `select`.
- Non modificare migrazioni già pubblicate: aggiungi un nuovo file `supabase/migrations/AAAAMMGGhhmmss_descrizione.sql` con `create or replace` o `alter`. Finché il progetto non è in produzione si possono ancora correggere i file esistenti.
- Permessi espliciti: ogni tabella nuova in `public` dichiara subito i suoi grant (`service_role` tutto, `authenticated` solo ciò che serve, niente ad `anon`). Le funzioni partono senza permessi (`revoke execute ... from public, anon, authenticated`, in fondo a `..._security_scheduler.sql`) e quelle che l'app chiama stanno nell'elenco dei `grant execute ... to authenticated`. Le sole aperte senza accesso: `invite_info`.
- pg-safeupdate: dentro le funzioni chiamate dall'app (anche nei trigger) MAI `DELETE` o `UPDATE` senza `WHERE`. Per svuotare: `where true`.
- Errori con codice per l'app: `VBT01` punizione, `VBT02` cartellino giallo, `VBT03` iscrizioni chiuse, `VBT10` calendario con risultati (si rigenera solo con `p_force`). Gli altri errori sono testi in italiano (`P0001`) che l'app mostra così come sono.
- Notifiche: usa `notify(...)`, che accoda in `notifications`; l'invio push parte da solo (trigger → `pg_net` → `push-dispatch`). Un tipo che l'utente deve poter spegnere va in `notify_category` (e nelle voci del Profilo). Chi compie un'azione non va avvisato della propria azione. `notify()` salta i profili senza account.
- Aggiungi uno scenario in `supabase/tests/` per ogni regola nuova o modificata (`ok(...)`, `expect_error(...)`, `as_user('P1')`, `pid('P1')` in `helpers.sql`; `stubs.sql` finge `auth`, `vault`, `cron` e `net`).

### Leader e poteri

- Tre Leader alla pari (`profiles.role = 'leader'`, al massimo tre: `trg_profiles_three_leaders`). Il primo registrato è il fondatore e nomina gli altri due (`can_appoint_leaders`); se il fondatore non è più Leader, nomina qualunque Leader.
- `is_leader()` = Leader vero; `has_leader_powers()` = Leader non punito oppure delegato; `require_leader_powers()` all'inizio di ogni funzione da Leader. `leader_ids()` sono i tre, `staff_ids()` Leader più delegati (per gli avvisi di servizio).
- Ogni Leader può dare i suoi poteri a una persona (`delegate_leadership`, scadenza facoltativa). Il delegato fa tutto come un Leader tranne: punire o togliere un Leader, ridelegare, nominare Leader.
- Un Leader si punisce o si toglie solo con l'accordo degli altri due: `propose_on_leader` (uno propone) e `decide_leader_proposal` (l'altro conferma o respinge; chi ha proposto può ritirare). `punish_member` su un Leader diventa una proposta. Le proposte scadono dopo 7 giorni (`run_scheduler`).
- Punizione (rosso, data dai Leader): ogni funzione con cui un giocatore interviene (iscrizione, chat) chiama `perform assert_not_punished();` all'inizio. I Conti si saldano sempre, anche in punizione.

### Eventi

- Li crea solo chi ha i poteri da Leader; tipo `beach` (predefinito) o `indoor`, e solo i Leader lo cambiano. Formato da 2 a 6 per squadra (predefinito 3), `sets_count` da 1 a 5 (predefinito 1), `set_points` 15/21/25 (predefinito 15), `courts` null = automatico (2 campi con almeno 4 squadre).
- Iscrizioni senza limite, vale l'ordine di iscrizione (`sort_key`). In campo i primi `event_min_players()` (due squadre complete), gli altri sono extra. Le iscrizioni chiudono `booking_close_hours` prima (predefinito 48, calcolato da `trg_events_config`: non calcolare gli orari a mano); dopo si può solo ritirarsi, i Leader aggiungono, tolgono e spostano. Alla chiusura `run_scheduler` avvisa i Leader con i numeri dell'evento.
- Squadre: le fanno i Leader, quante vogliono (`save_teams`, posizioni in campo `x`/`y` da 0 a 1, colori in `team_colors()`). Chi è iscritto e non è in una squadra è un jolly: per ogni partita un Leader sceglie con chi gioca (`set_game_jolly`), e il risultato conta per lui come se fosse della squadra.
- Calendario: tutti contro tutti una volta, solo turni e campi, niente orari (`generate_calendar`, `event_courts`).
- Risultati (solo Leader, `save_game_result`): con 3 o 5 set si gioca al meglio, con 2 o 4 si giocano tutti. Punti FIPAV: vittoria 3; se si arriva al set decisivo 2 a chi vince e 1 a chi perde; set pari (2 o 4 set) 1 a testa. Classifica in `event_standings`.
- `event_bundle` dà in una chiamata tutto quello che serve alla pagina dell'evento: un dato nuovo della pagina va aggiunto lì.

### Nascosto ma conservato (scelta del proprietario)

- Statistiche personali e confronti: i dati restano (`player_stats()`), nell'app non si mostrano.
- Sticker: tabelle e funzioni dei Leader restano (`create_achievement`, `award_achievement`, ...), ma nessuno sticker predefinito e nessuna regola per guadagnarli; nell'app non compaiono.
- Valori dei giocatori (`player_ratings`): li legge e li scrive SOLO chi ha i poteri da Leader. Mai esporli in altre letture, mai nella cache.

### Conti

- Debiti semplificati solo lungo debiti veri (migrazione 8, lo stesso calcolo di calcetto, `pay_plan()`; `pay_transfers()` ne dà gli stessi campi per promemoria, IBAN e cartellini): si parte da quanto si deve ogni coppia (quote meno pagamenti confermati, scalati tra i due), i giri chiusi si annullano, poi si salta chi sta in mezzo, MAI più di una persona (A deve a B e B a C → A paga C). Mai accoppiare i saldi tra persone senza debiti tra loro (il vecchio calcolo: nelle simulazioni il 17% dei pagamenti andava a chi non era creditore). Ogni pagamento da fare ha `parts` (importo e `via`) e `pending_cents`; lo vedono chi paga, chi riceve, chi sta in mezzo («Al posto tuo» nella pagina) e i Leader. Controlli: `supabase/tests/04_conti_piano.sql` (con `pay_plan_check.sql`) e la simulazione con un modello indipendente `supabase/tests/fuzz_conti.py` (da lanciare dopo ogni modifica ai Conti; serve psycopg 3).
- Niente pagamenti doppi: se chi riceve, o un Leader per altri, segna un pagamento mentre c'è già un «Ho pagato» in attesa della stessa persona, si conferma quello (più la differenza se l'importo è più alto); confermare un pagamento già confermato non dà errore.
- Spese divise, metodi PayPal, IBAN (sempre mascherato agli altri, intero solo con `pay_reveal_iban` a chi deve pagare), Satispay (numero normalizzato con `pay_phone_normalize`) e contanti. I soldi non passano dall'app.
- Quota dei campi: spesa con `event_id` (una per evento), anche prima che l'evento finisca. Chi alle 12 del giorno dopo l'evento ha ancora un debito del campo prende il cartellino giallo (`pay_cards_tick`, ogni 5 minuti da `run_scheduler`): blocca le iscrizioni (`VBT02`) e manda un promemoria ogni 24 ore finché non salda con conferma.
- I dati dei Conti non vanno mai in `core/cache.ts`.

### Giocatori senza account e inviti

- I Leader creano giocatori senza account (`profiles.guest`) e mandano un link di invito valido 7 giorni, una volta (`create_guest_invite`, pagina `/invito/:token`). Se chi lo apre ha già un account, i due profili si uniscono (`merge_profiles`).
- Ogni nuova tabella o colonna che fa riferimento a un giocatore va aggiunta in `merge_profiles`. Ogni funzione che richiede un account (ruoli, deleghe, azioni personali) rifiuta i profili `guest`.

## Regole del frontend

- Fonti di design (scelta del proprietario, valida in tutti i suoi progetti):
  - **GSAP** per tutte le animazioni, solo dove spiegano cosa succede, mai al primo disegno, mai con «riduci movimento», al massimo 0,5 s. Niente classi CSS di animazione, niente transizioni di pagina né dissolvenze incrociate. Passa da `core/motion.ts` (`loadMotion`/`motionNow`/`motionOk`, curva `EASE`); GSAP non sta nel pacchetto iniziale, lo scarica `app.ts` quando l'app è libera. L'unica animazione CSS è lo `.spinner`.
  - **Lenis** (`core/smooth-scroll.ts`) per lo scorrimento morbido, guidato dall'orologio di GSAP (`gsap.ticker`), montato su `.app-scroller` e solo con mouse o trackpad (`pointer: fine`). Ciò che scorre per conto suo ha `data-lenis-prevent` (barra delle schede dell'evento, carosello, fogli).
  - **21st.dev** come prima fonte di componenti e idee: si adatta, non si copia (componenti Angular standalone, colori del progetto, testi in italiano, animazioni GSAP, niente dipendenze nuove senza chiedere).
  - Lo stile attuale è quello di riferimento (il «pulito» di Finanze): niente restyle non richiesti.
- Dove si muove qualcosa oggi: la pillola della barra in basso (`app.ts`, solo dopo un tocco), i fogli dal basso (`ui/sheet.ts`), le frecce del carosello (`ui/carousel.ts`), la barra delle schede dell'evento che porta in vista la scheda attiva (`event/event-page.ts`), la «i» delle spiegazioni.
- Componenti standalone, `ChangeDetectionStrategy.OnPush`, signals, niente zone.js. Negli `effect` leggi solo i segnali che devono farlo ripartire; il resto con `untracked`.
- Nelle guardie del router chiama `inject()` prima di qualsiasi `await`.
- Stile: token e classi condivise in `src/styles.scss` (`.page`, `.section`, `.card`, `.rows`/`.row`, `.btn`, `.seg`, `.field`, `.tabs`, `dialog.sheet`, `.badge`, `.skel`...). Riusale prima di creare stili nuovi. Colori sempre dalle variabili (`--bg`, `--fg`, `--card`, `--primary`, `--muted-fg`, `--border`, `--positive`, `--negative`, `--warning`...), mai scritti a mano; testo ≥ 4,5:1. Ogni elemento nuovo va provato nei temi Chiaro, Scuro, Sabbia e Notte.
- Riquadro dell'evento: la propria iscrizione è una riga dentro la fascia in fondo (`.shore` > `.me`: icona o numero, stato in una frase, un solo pulsante piccolo), non una card a parte.
- Sezione dell'evento: l'host prende `.sport-beach` o `.sport-indoor`, che cambiano `--primary` e danno `--sport-sky/-sea/-sand/-ink` e `--court`/`--court-line`/`--court-edge`. Nel riquadro in alto il testo resta sul cielo; mare e sabbia (o la linea del parquet) stanno in fondo, sotto le etichette.
- Campo: `<app-court-half>` e `slotsFor(n)` in `ui/court.ts` (posizioni da 2 a 6, niente ruoli). Due squadre: campo intero con la rete; di più: carosello.
- Spiegazioni: niente sottotitoli fissi sotto titoli e sezioni; si usa `<app-info-tip [lines]>`.
- Pannelli sopra la pagina: `<dialog class="sheet">` con `showModal()`. Per chiudere toccando il velo usa un metodo, non un'espressione inline. Conferme con `Confirm` (`core/confirm.ts`), mai `confirm()`.
- Caricamenti: «mostra subito, poi aggiorna» con `core/cache.ts` (per utente, cancellata all'uscita): bootstrap, elenco eventi, bundle dell'evento. Prima dei dati c'è uno scheletro (`.skel`) con la stessa forma, mai messaggi «vuoto» provvisori. Mai in cache `player_ratings` né i dati dei Conti.
- `EventStore` (`event/event-store.ts`) è unico per l'app: tiene il bundle dell'evento aperto e ascolta in tempo reale iscrizioni, squadre, partite ed evento.
- Foto profilo: sempre con `<app-avatar [userId] [size]>` (link firmati di `Session.avatarUrls`). Il contenitore `avatars` è privato; per cancellare un file usa l'API dello Storage.
- App shell (`app.ts`): colonna alta `100dvh` con `max-height: 100%` e `overflow: clip`; il documento non scorre mai, scorre solo `.app-scroller` (`position: relative`). Per scorrere da codice usa `scrollAppTo` di `core/scroller.ts`. La barra di stato dell'iPhone resta «default» in `index.html`.
- Sicurezza: `vercel.json` impone una CSP senza codice in linea (niente `<script>` nelle pagine né attributi `onload`/`onclick`; il tema lo applica `public/boot.js`; il CSS critico in linea di Angular è spento in `angular.json`). Risorse esterne solo da `*.supabase.co`. Edge Functions: le chiavi si leggono da `_shared/keys.ts` (chiavi nuove `SUPABASE_PUBLISHABLE_KEYS`/`SUPABASE_SECRET_KEYS`, le vecchie solo come riserva) e tutte e tre vanno con `verify_jwt = false`: chi richiede un utente lo controlla da sé con `auth.getUser()`.
- Testi in italiano, tono amichevole e diretto. Date sempre nel fuso Europe/Rome con `core/format.ts`, importi in centesimi con `eur()`.
- Accessibilità: pulsanti di almeno 44 px, etichette per i lettori di schermo.
- Giocatori: `session.activeMembers()` comprende quelli senza account (iscrizioni, squadre, conti); per ciò che richiede un account (deleghe, ruoli) usa `session.accountMembers()`.

## Decisioni confermate dal proprietario

- Tre Leader alla pari, niente Premier; il primo registrato nomina gli altri due.
- Un Leader si punisce solo con l'accordo degli altri due.
- Niente FantaLeader, Punti Leader, migliore in campo, pagelle, finestre di priorità, pagina Info.
- Avviso ai Leader alla chiusura delle iscrizioni, 48 ore prima.
- Rosso = punizione dei Leader; giallo = quota dei campi non pagata entro le 12 del giorno dopo.
- Tutto deve restare gratuito: niente servizi o librerie a pagamento.

## Diagnostica in produzione

Cose che Claude Code non vede da solo: se serve, chiedi al proprietario di eseguire queste query nel SQL Editor di Supabase e di incollare il risultato (mai password, token o chiavi).

- Scheduler attivo: `select jobname, schedule, active from cron.job;` deve mostrare `volleybt-scheduler`.
- Ultime esecuzioni: `select status, start_time, return_message from cron.job_run_details order by start_time desc limit 10;`
- Segreti del vault presenti (solo i nomi): `select name from vault.secrets;` devono esserci `dispatch_url` e `dispatch_secret`.
- Notifiche accodate e non spedite: `select kind, created_at from notifications where push_claimed_at is null order by id;`
- Log delle Edge Functions: dashboard Supabase, *Edge Functions → push-dispatch / quick-action / admin-reset-password → Logs*.

## Stato della produzione (aggiornare quando cambia)

Niente password, token o chiavi.

- Indirizzo dell'app: https://...
- Hosting: Vercel
- Progetto Supabase: ID `...`, regione `...`
- Impostazioni fatte a mano su Supabase: Confirm email disattivato, Site URL e Redirect URL (compreso `/nuova-password`), SMTP, secret delle Edge Functions, segreti del vault, estensioni `pg_cron` e `pg_net`.
- Leader: ...

## Pubblicazione

- Ogni modifica passa da un ramo (`claude/<argomento>`) e da una pull request verso `main`, che il proprietario approva e unisce: mai push diretti su `main` (scelta del proprietario, 13/12/2026). Nella PR: cosa cambia, come è stato provato (build, test del database) e se serve aggiornare il database.
- Le migrazioni si applicano in produzione solo dopo che la PR è stata unita, lanciando il workflow «Aggiorna Supabase» (scheda Actions di GitHub), mai prima.
- Ogni push su `main` (cioè ogni PR unita) ricompila e pubblica su Vercel.
