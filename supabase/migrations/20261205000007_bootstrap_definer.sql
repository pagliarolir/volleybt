-- bootstrap legge il cartellino giallo (pay_cards) e il codice invito, che gli utenti non leggono direttamente:
-- deve girare con i permessi del proprietario, come le altre funzioni chiamate dall'app.
alter function public.bootstrap() security definer;
