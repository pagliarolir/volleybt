-- Da eseguire UNA volta nel SQL Editor di Supabase dopo le migrazioni.
-- Sostituisci i due valori tra < >. Il segreto deve essere identico a DISPATCH_SECRET delle Edge Functions.
-- Senza questi due valori gli avvisi restano solo dentro l'app (pagina Avvisi), senza notifiche push.
select vault.create_secret('https://<ID-PROGETTO>.supabase.co/functions/v1/push-dispatch', 'dispatch_url');
select vault.create_secret('<STESSO-VALORE-DI-DISPATCH_SECRET>', 'dispatch_secret');

-- Il codice invito (per entrare senza approvazione) si imposta dall'app: Profilo > Gestione > Impostazioni.
