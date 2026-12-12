# VolleyBT

PWA per organizzare beach volley e pallavolo del gruppo: eventi con iscrizioni a oltranza, squadre disposte sul campo, calendario tutti contro tutti con risultati e classifica, chat dell'evento e Conti con PayPal, bonifico e Satispay. Notifiche push con pulsanti di risposta rapida.

Tutto gira su servizi gratuiti: **Angular 21** per l'app, **Supabase** (piano Free) per database, accessi, tempo reale e funzioni, **Vercel** per la pubblicazione, **GitHub** per codice e controlli.

## Come è fatta

```
Telefono (PWA Angular)  ──REST/Realtime──▶  Supabase Postgres
   │  service worker                          │  regole RLS + funzioni SQL (tutta la logica)
   │  ◀── Web Push ──┐                        │  pg_cron ogni 5 minuti (scheduler)
   │                 │                        │  coda "notifications" ──pg_net──┐
   └─ pulsanti ──▶ Edge Function             ◀┘                                 │
      notifica      quick-action      Edge Function push-dispatch ◀─────────────┘
```

Le regole stanno nel database, non nell'app: nessuno può aggirarle modificando il client. Ogni scrittura passa da una funzione SQL che controlla permessi, orari e coerenza.

```
src/app/core         sessione, API, cache, tema, GSAP, Lenis, formattazione
src/app/event        pagina dell'evento e schede (iscritti, squadre, calendario, classifica, chat, strumenti)
src/app/pages        home, eventi, conti, avvisi, profilo, gestione, accesso, invito
src/app/ui           fogli, carosello, campo, avatar, icone, conferme
public/sw-custom.js  service worker: motore Angular + pulsanti delle notifiche
public/boot.js       applica il tema prima dell'avvio
supabase/migrations  schema, logica, sicurezza, scheduler
supabase/functions   push-dispatch (invio push), quick-action (risposte dalle notifiche),
                     admin-reset-password (password temporanea data da un Leader)
supabase/templates   email di recupero password in italiano
supabase/tests       scenari di test sul database
scripts              variabili per la build su Vercel, segreti del database
```

## Come funziona

**Leader.** Sono tre, alla pari. Il primo che si registra è il fondatore e nomina gli altri due da *Profilo → Gestione*. Ogni Leader può dare i suoi poteri a una persona, anche con una scadenza: il delegato fa tutto come un Leader, ma non può punire un Leader né ridare i poteri. Un Leader si punisce o perde il ruolo solo se gli altri due sono d'accordo: uno propone, l'altro conferma.

**Eventi.** Li crea un Leader: beach volley (predefinito) o pallavolo, e il tipo cambia sfondo e colori di tutta la sezione dell'evento. Formato da 2 contro 2 a 6 contro 6 (predefinito 3 contro 3), set da 1 a 5, a 15, 21 o 25 punti (predefinito un set a 15). Ci si iscrive senza limite e conta l'ordine: i primi formano due squadre complete, gli altri sono extra. Le iscrizioni si chiudono 48 ore prima: da lì ci si può solo ritirare, e i Leader possono aggiungere, togliere e spostare. Alla chiusura i Leader ricevono un avviso con i numeri dell'evento.

**Squadre e calendario.** I Leader fanno quante squadre vogliono, scegliendo nome e colore e disponendo i giocatori sul campo. Chi è iscritto ma non ha squadra è un jolly: per ogni partita un Leader decide con chi gioca, e il risultato conta anche per lui. Il calendario è tutti contro tutti una volta, a turni, su uno o due campi (due con almeno quattro squadre; i Leader possono forzarlo).

**Risultati.** Li segnano i Leader. Con 3 o 5 set si gioca al meglio, con 2 o 4 si giocano tutti. Punti come nella FIPAV: vittoria 3; se si arriva al set decisivo 2 a chi vince e 1 a chi perde; set pari 1 a testa.

**Conti.** Spese divise con debiti semplificati, ma solo tra chi si deve davvero: se devi a Marco e Marco deve a Luca, paghi direttamente Luca (mai più di una persona in mezzo), e sotto un importo unito si vede da cosa viene. Si salda con Satispay (copia numero e importo e apre l'app), PayPal.me, bonifico o contanti: i soldi non passano dall'app, chi riceve conferma. La quota dei campi si può inserire anche prima della fine dell'evento; chi non la paga entro le 12 del giorno dopo prende il **cartellino giallo**, che blocca le iscrizioni e manda un promemoria ogni 24 ore. Il **rosso** è la punizione data dai Leader.

**Giocatori senza account.** I Leader li aggiungono e possono mandare un link di invito (vale 7 giorni, una volta): chi lo apre collega il suo account e ritrova tutto. Se aveva già un account, i due profili si uniscono.

Nascosti per ora, ma i dati restano: statistiche personali e confronti, sticker. I valori dei giocatori li vedono solo i Leader.

## Messa in funzione

Servono un account GitHub, uno Supabase e uno Vercel, tutti gratuiti. Calcola circa mezz'ora.

**1. Repository.** Il codice sta su GitHub (può essere privato: Vercel pubblica anche da repository privati).

**2. Progetto Supabase.** Crea un progetto, regione europea (es. Francoforte). Da *Project Settings → API* annota l'URL del progetto (senza `/rest/v1/`), l'ID (la parte prima di `.supabase.co`) e la chiave pubblica (*publishable*, `sb_publishable_…`; nei progetti vecchi *anon*). Alla creazione togli la spunta a *Grant API access to new tables automatically*: i permessi li dichiarano le migrazioni.

**3. Accessi.** In *Authentication → Sign In / Providers → Email* disattiva **Confirm email**: il servizio email incluso in Supabase consegna solo agli indirizzi del team del progetto, quindi le conferme non arriverebbero agli amici. In *Authentication → URL Configuration* imposta come Site URL l'indirizzo dell'app su Vercel (es. `https://volleybt.vercel.app`) e aggiungi tra i Redirect URL anche `https://volleybt.vercel.app/nuova-password`.

**3b. Recupero password via email (consigliato).** Senza email il recupero funziona comunque tramite un Leader (vedi più sotto).
- Crea un account presso un servizio SMTP con piano gratuito e verifica l'indirizzo mittente.
- In Supabase, *Authentication → Emails → SMTP Settings*: attiva l'SMTP personalizzato e inserisci i dati del servizio.
- In *Authentication → Emails → Templates → Reset Password* incolla `supabase/templates/recupero-password.html`, con oggetto "Recupera la password di VolleyBT".

**4. Database.** Due strade.
- *Da GitHub (consigliata)*: crea un token in Supabase (*Account → Access Tokens*) con permessi minimi, poi nel repository aggiungi i secret `SUPABASE_ACCESS_TOKEN` e `SUPABASE_DB_PASSWORD` e la variabile `SUPABASE_PROJECT_REF` (*Settings → Secrets and variables → Actions*). Se il progetto è nuovo, il database ha solo IPv6 e GitHub non lo raggiunge: aggiungi anche il secret `SUPABASE_DB_URL` con l'indirizzo del *Session pooler* (pulsante *Connect* in alto nel progetto → *Session pooler* → URI), sostituendo `[YOUR-PASSWORD]` con la password del database. Lancia il workflow **Aggiorna Supabase** dalla scheda *Actions*: applica le migrazioni e pubblica le tre funzioni.
- *A mano*: incolla nel *SQL Editor* i file di `supabase/migrations` uno alla volta, in ordine, e pubblica le funzioni con la Supabase CLI.

Se `create extension pg_cron` o `pg_net` dà errore, abilitale da *Database → Extensions* e rilancia.

**5. Chiavi per le notifiche.** Sul tuo computer:
```
npx web-push generate-vapid-keys
```

**6. Segreti delle funzioni.** In *Edge Functions → Secrets* aggiungi:

| Nome | Valore |
|---|---|
| `VAPID_PUBLIC_KEY` | chiave pubblica del punto 5 |
| `VAPID_PRIVATE_KEY` | chiave privata del punto 5 |
| `VAPID_SUBJECT` | `mailto:` seguito da un tuo indirizzo email |
| `DISPATCH_SECRET` | una stringa casuale lunga |
| `QUICK_ACTION_SECRET` | un'altra stringa casuale lunga |
| `APP_ORIGIN` | l'indirizzo dell'app, es. `https://volleybt.vercel.app` (facoltativo: limita chi può chiamare le funzioni dal browser) |

Se pubblichi le funzioni a mano: tutte e tre vanno con `--no-verify-jwt`. `push-dispatch` e `quick-action` sono protette dai segreti, `admin-reset-password` controlla da sé l'utente collegato (il controllo automatico di Supabase non riconosce le chiavi nuove `sb_publishable_`/`sb_secret_`). `supabase/config.toml` lo dice già alla CLI. Le funzioni leggono le chiavi nuove e, se mancano, quelle vecchie (`supabase/functions/_shared/keys.ts`).

**7. Collegamento database → notifiche.** Apri `scripts/setup-secrets.sql`, sostituisci ID del progetto e `DISPATCH_SECRET`, eseguilo nel *SQL Editor*. Senza questo passo gli avvisi restano solo nella pagina Avvisi.

**8. Pubblicazione su Vercel.** *Add New → Project*, importa il repository. Build e cartella sono già in `vercel.json`. In *Settings → Environment Variables* aggiungi `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `VAPID_PUBLIC_KEY` (e `GOOGLE_LOGIN=true` solo se hai attivato Google tra i provider). Ogni push su `main` ricompila e pubblica.

**9. Primo accesso.** Il primo utente che si registra diventa Leader e fondatore. Da *Profilo → Gestione* nomina gli altri due Leader e, se vuoi, imposta un codice invito: chi si registra senza codice resta in attesa di approvazione.

**10. Sul telefono.** Android: apri il link in Chrome e scegli *Installa app*. iPhone (iOS 16.4 o successivo): Safari, *Condividi → Aggiungi alla schermata Home*, poi apri l'app dall'icona. Infine *Profilo → Notifiche*.

## Recupero password

**Da soli, via email.** Nella pagina di accesso, *Password dimenticata?* manda un link valido un'ora. Il messaggio di conferma è lo stesso che l'email esista o no, così nessuno può scoprire chi è iscritto. Serve l'SMTP del punto 3b.

**Da un Leader, senza email.** In *Gestione* ogni membro ha *Password temporanea*: 12 caratteri senza simboli ambigui, valida 24 ore, da comunicare in privato. Chi la riceve deve sceglierne una sua al primo accesso. Un Leader non può farlo per sé; per un altro Leader può farlo solo un Leader (non un delegato). Chi la riceve viene avvisato, e vengono avvisati anche gli altri Leader.

Chiunque può cambiare la propria password da *Profilo → Cambia password*.

## Sviluppo in locale

```
npm ci
# inserisci URL, chiave pubblica e chiave VAPID in src/environments/environment.ts
npm start
```
Il service worker è attivo solo nella build di produzione: per provare installazione e push usa `npx ng build` e servi `dist/volleybt/browser` in HTTPS o su `localhost`.

Test del database, con un Postgres 16 locale:
```
PGHOST=localhost PGPORT=5432 PGUSER=postgres bash supabase/tests/run.sh
```

## Limiti da conoscere

- **Sospensione Supabase**: i progetti gratuiti si sospendono dopo una settimana senza attività. Il workflow *Tieni sveglio Supabase* fa un ping due volte a settimana (servono le variabili `SUPABASE_URL` e `SUPABASE_ANON_KEY` nel repository).
- **Email**: la registrazione non richiede conferma via email. Il recupero via email sì (punto 3b); finché non lo configuri resta la password temporanea data da un Leader.
- **iPhone**: le push arrivano solo con l'app aggiunta alla schermata Home, e iOS non mostra i pulsanti nella notifica: toccandola si apre l'evento.
- **Satispay**: «Salda» copia numero e importo e prova ad aprire l'app di Satispay. Se sul telefono non si apre, basta aprirla a mano e incollare.
- **Copia di sicurezza**: il workflow *Copia di sicurezza* esporta i dati ogni settimana, cifrati; serve il secret `BACKUP_PASSPHRASE`.
