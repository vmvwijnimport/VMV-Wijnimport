-- ------------------------------------------------------------------
--  032: allocaties (wens van de eigenaar, 8 dec 2026).
--  In de backoffice verdeel je wijnen over restaurants: per restaurant per wijn een aantal flessen.
--  Elk restaurant krijgt een mail in de huisstijl met een eigen tekst (voor iedereen hetzelfde) en
--  zijn eigen allocatie. In het horecaportaal accepteert of weigert het restaurant, vóór de datum
--  die je kiest. Accepteren = meteen een bevestigde bestelling tegen de horecaprijs (zonder korting).
--  Per allocatie kies je of een restaurant ook minder flessen mag nemen, en de foto bovenin de mail
--  (standaard de wijngaard van de homepage, of een foto van een producent).
--  Een restaurant zonder account krijgt in de mail de vraag er een aan te vragen; na jouw
--  goedkeuring ziet het de allocatie in het portaal (gekoppeld via het e-mailadres).
--  Het versturen doet de functie "bestelmail" (eerst opnieuw plakken). Er gaat nooit iets vanzelf.
--  Veilig: voegt tabellen en functies toe; er wordt niets verwijderd.
-- ------------------------------------------------------------------

create table if not exists public.allocaties (
  id            bigint generated always as identity primary key,
  naam          text not null,                     -- alleen voor de backoffice
  onderwerp     text not null default '',          -- onderwerp van de mail
  kop           text not null default '',          -- grote kop in de mail
  tekst         text not null default '',          -- de tekst, voor iedereen hetzelfde
  reageer_voor  timestamptz not null,
  minder_mag    boolean not null default false,    -- restaurant mag minder flessen nemen
  foto          text not null default '',          -- foto bovenin de mail (pad op de site); leeg = de wijngaard
  gesloten      boolean not null default false,    -- daarna kan niemand meer reageren
  aangemaakt_op timestamptz not null default now(),
  verwijderd    boolean not null default false
);

create table if not exists public.allocatie_ontvangers (
  id             bigint generated always as identity primary key,
  allocatie_id   bigint not null references public.allocaties (id) on delete cascade,
  klant_id       uuid references public.klanten (id) on delete set null,   -- leeg = (nog) geen account
  bedrijfsnaam   text not null,
  contactpersoon text not null default '',
  email          text not null,
  status         text not null default 'open' check (status in ('open', 'geaccepteerd', 'geweigerd')),
  gereageerd_op  timestamptz,
  bestelling_id  bigint references public.bestellingen (id) on delete set null,
  gemaild_op     timestamptz,
  mail_reactie_op timestamptz                      -- mail aan VMV met de reactie
);
create index if not exists allocatie_ontvangers_allocatie on public.allocatie_ontvangers (allocatie_id);
create index if not exists allocatie_ontvangers_email on public.allocatie_ontvangers (lower(email));

create table if not exists public.allocatie_regels (
  id           bigint generated always as identity primary key,
  ontvanger_id bigint not null references public.allocatie_ontvangers (id) on delete cascade,
  product_id   bigint not null references public.producten (id) on delete restrict,
  aantal       int not null check (aantal > 0),     -- toegewezen
  genomen      int check (genomen >= 0)             -- na accepteren: het aantal dat het restaurant neemt
);
create index if not exists allocatie_regels_ontvanger on public.allocatie_regels (ontvanger_id);

-- Alleen de beheerder leest de tabellen; klanten gaan via klant_allocaties (hieronder)
alter table public.allocaties enable row level security;
alter table public.allocatie_ontvangers enable row level security;
alter table public.allocatie_regels enable row level security;
revoke all on public.allocaties, public.allocatie_ontvangers, public.allocatie_regels from anon, authenticated;
grant select on public.allocaties, public.allocatie_ontvangers, public.allocatie_regels to authenticated;
drop policy if exists "beheerder leest allocaties" on public.allocaties;
create policy "beheerder leest allocaties" on public.allocaties for select to authenticated using (public.is_beheerder());
drop policy if exists "beheerder leest allocatie_ontvangers" on public.allocatie_ontvangers;
create policy "beheerder leest allocatie_ontvangers" on public.allocatie_ontvangers for select to authenticated using (public.is_beheerder());
drop policy if exists "beheerder leest allocatie_regels" on public.allocatie_regels;
create policy "beheerder leest allocatie_regels" on public.allocatie_regels for select to authenticated using (public.is_beheerder());

-- ---------- Backoffice: een allocatie opslaan ----------
-- {"id", "naam", "onderwerp", "kop", "tekst", "reageer_voor", "minder_mag", "gesloten", "foto",
--  "ontvangers": [{"id", "klant_id", "bedrijfsnaam", "contactpersoon", "email",
--                  "regels": [{"product_id", "aantal"}]}]}
-- Ontvangers die er niet meer in staan, gaan eruit, behalve als ze al gereageerd hebben.
-- Van wie al gereageerd heeft, verandert niets.
create or replace function public.beheer_allocatie(gegevens jsonb)
returns bigint
language plpgsql security definer set search_path = public as $$
declare
  v_id   bigint := nullif(gegevens ->> 'id', '')::bigint;
  o      jsonb;
  r      jsonb;
  o_id   bigint;
  houden bigint[] := '{}';
  k      public.klanten;
  oud    public.allocatie_ontvangers;
  n      int;
begin
  if not public.is_beheerder() then raise exception 'Geen toegang' using errcode = '42501'; end if;
  if coalesce(trim(gegevens ->> 'naam'), '') = '' then raise exception 'Geef de allocatie een naam'; end if;
  if nullif(gegevens ->> 'reageer_voor', '') is null then raise exception 'Vul in tot wanneer restaurants kunnen reageren'; end if;

  if v_id is null then
    insert into public.allocaties (naam, reageer_voor)
    values (left(trim(gegevens ->> 'naam'), 150), (gegevens ->> 'reageer_voor')::timestamptz)
    returning id into v_id;
  elsif not exists (select 1 from public.allocaties where id = v_id and not verwijderd) then
    raise exception 'Deze allocatie bestaat niet (meer)';
  end if;
  update public.allocaties set
    naam = left(trim(gegevens ->> 'naam'), 150),
    onderwerp = left(coalesce(gegevens ->> 'onderwerp', ''), 150),
    kop = left(coalesce(gegevens ->> 'kop', ''), 150),
    tekst = left(coalesce(gegevens ->> 'tekst', ''), 10000),
    reageer_voor = (gegevens ->> 'reageer_voor')::timestamptz,
    minder_mag = coalesce((gegevens ->> 'minder_mag')::boolean, false),
    foto = case when coalesce(gegevens ->> 'foto', '') ~ '^/assets/img/[A-Za-z0-9/_.-]+$' then gegevens ->> 'foto' else '' end,
    gesloten = coalesce((gegevens ->> 'gesloten')::boolean, false)
  where id = v_id;

  for o in select value from jsonb_array_elements(coalesce(gegevens -> 'ontvangers', '[]')) loop
    o_id := nullif(o ->> 'id', '')::bigint;
    if o_id is not null then
      select * into oud from public.allocatie_ontvangers where id = o_id and allocatie_id = v_id;
      if oud.id is null then raise exception 'Een restaurant hoort niet bij deze allocatie'; end if;
      houden := houden || o_id;
      continue when oud.status <> 'open';   -- al gereageerd: niets meer aan veranderen
    end if;

    k := null;
    if nullif(o ->> 'klant_id', '') is not null then
      select * into k from public.klanten where id = (o ->> 'klant_id')::uuid;
      if k.id is null then raise exception 'Een gekozen klant bestaat niet (meer)'; end if;
    end if;
    if k.id is null and (coalesce(trim(o ->> 'bedrijfsnaam'), '') = '' or coalesce(o ->> 'email', '') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then
      raise exception 'Vul bij een restaurant zonder account de naam en een geldig e-mailadres in';
    end if;

    if o_id is null then
      insert into public.allocatie_ontvangers (allocatie_id, klant_id, bedrijfsnaam, contactpersoon, email)
      values (v_id, k.id, coalesce(k.bedrijfsnaam, left(trim(o ->> 'bedrijfsnaam'), 200)),
              coalesce(k.contactpersoon, left(trim(coalesce(o ->> 'contactpersoon', '')), 200)),
              coalesce(k.email, lower(trim(o ->> 'email'))))
      returning id into o_id;
      houden := houden || o_id;
    else
      update public.allocatie_ontvangers set klant_id = k.id,
        bedrijfsnaam = coalesce(k.bedrijfsnaam, left(trim(o ->> 'bedrijfsnaam'), 200)),
        contactpersoon = coalesce(k.contactpersoon, left(trim(coalesce(o ->> 'contactpersoon', '')), 200)),
        email = coalesce(k.email, lower(trim(o ->> 'email')))
      where id = o_id;
    end if;

    delete from public.allocatie_regels where ontvanger_id = o_id;
    n := 0;
    for r in select value from jsonb_array_elements(coalesce(o -> 'regels', '[]')) loop
      continue when coalesce((r ->> 'aantal')::int, 0) <= 0;
      if (r ->> 'aantal')::int > 1200 then raise exception 'Ongeldig aantal'; end if;
      if not exists (select 1 from public.producten where id = (r ->> 'product_id')::bigint and soort = 'wijn') then
        raise exception 'Een gekozen wijn bestaat niet (meer)';
      end if;
      insert into public.allocatie_regels (ontvanger_id, product_id, aantal)
      values (o_id, (r ->> 'product_id')::bigint, (r ->> 'aantal')::int);
      n := n + 1;
    end loop;
    if n = 0 then raise exception 'Geef elk restaurant minstens één fles, of haal het weg'; end if;
  end loop;

  delete from public.allocatie_ontvangers
  where allocatie_id = v_id and status = 'open' and not (id = any (houden));
  return v_id;
end $$;
revoke all on function public.beheer_allocatie(jsonb) from public, anon;
grant execute on function public.beheer_allocatie(jsonb) to authenticated;

create or replace function public.beheer_allocatie_verwijderen(allocatie bigint)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_beheerder() then raise exception 'Geen toegang' using errcode = '42501'; end if;
  -- De bestellingen die eruit kwamen blijven gewoon bestaan
  update public.allocaties set verwijderd = true, gesloten = true where id = allocatie;
end $$;
revoke all on function public.beheer_allocatie_verwijderen(bigint) from public, anon;
grant execute on function public.beheer_allocatie_verwijderen(bigint) to authenticated;

-- ---------- Portaal: de allocaties van de ingelogde klant ----------
-- Op klant_id, of op het e-mailadres (een restaurant dat pas na de allocatie een account kreeg)
create or replace function public.klant_allocaties()
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  k public.klanten;
begin
  select * into k from public.klanten where id = auth.uid() and status = 'goedgekeurd';
  if k.id is null then return '[]'::jsonb; end if;
  -- Koppel ontvangers met hetzelfde e-mailadres aan dit account
  update public.allocatie_ontvangers set klant_id = k.id
  where klant_id is null and lower(email) = lower(k.email);

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', o.id, 'naam', a.naam, 'kop', a.kop, 'tekst', a.tekst, 'reageer_voor', a.reageer_voor,
      'minder_mag', a.minder_mag, 'status', o.status, 'gereageerd_op', o.gereageerd_op,
      'open', o.status = 'open' and not a.gesloten and now() < a.reageer_voor,
      'bestelnummer', (select b.bestelnummer from public.bestellingen b where b.id = o.bestelling_id),
      'wijnen', (select jsonb_agg(jsonb_build_object(
          'regel', r.id, 'producent', p.producent, 'naam', p.naam, 'jaargang', p.jaargang, 'formaat', p.formaat,
          'kleur', p.kleur, 'prijs_ex', p.prijs_ex, 'aantal', r.aantal, 'genomen', r.genomen) order by r.id)
        from public.allocatie_regels r join public.producten p on p.id = r.product_id where r.ontvanger_id = o.id)
    ) order by a.reageer_voor desc)
    from public.allocatie_ontvangers o join public.allocaties a on a.id = o.allocatie_id
    where o.klant_id = k.id and not a.verwijderd and o.gemaild_op is not null
      and (o.status <> 'open' or now() < a.reageer_voor + interval '30 days')
  ), '[]'::jsonb);
end $$;
revoke all on function public.klant_allocaties() from public, anon;
grant execute on function public.klant_allocaties() to authenticated;

-- ---------- Portaal: accepteren of weigeren ----------
-- aantallen: [{"regel": <id>, "aantal": 6}, ...]; alleen nodig als minder mag (anders alles)
create or replace function public.klant_allocatie(ontvanger bigint, akkoord boolean, aantallen jsonb default '[]')
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  o      public.allocatie_ontvangers;
  a      public.allocaties;
  r      public.allocatie_regels;
  p      public.producten;
  n      int;
  totaal numeric := 0;
  flessen int := 0;
  nr     text;
  b_id   bigint;
  oms    text;
begin
  if not public.is_goedgekeurd() then raise exception 'Je account is nog niet goedgekeurd' using errcode = '42501'; end if;
  select * into o from public.allocatie_ontvangers where id = ontvanger and klant_id = auth.uid() for update;
  if o.id is null or o.gemaild_op is null then raise exception 'Deze allocatie is niet voor jou'; end if;
  select * into a from public.allocaties where id = o.allocatie_id;
  if o.status <> 'open' then raise exception 'Je hebt al gereageerd op deze allocatie'; end if;
  if a.verwijderd or a.gesloten or now() >= a.reageer_voor then raise exception 'Deze allocatie is gesloten'; end if;

  if not coalesce(akkoord, false) then
    update public.allocatie_ontvangers set status = 'geweigerd', gereageerd_op = now() where id = o.id;
    perform net.http_post(url := 'https://iemduldvpylppckpttja.supabase.co/functions/v1/bestelmail',
                          body := jsonb_build_object('allocatie_reactie', o.id));
    return jsonb_build_object('status', 'geweigerd');
  end if;

  -- Hoeveel flessen per wijn: alles, of (als minder mag) het gekozen aantal, nooit meer
  for r in select * from public.allocatie_regels where ontvanger_id = o.id loop
    n := r.aantal;
    if a.minder_mag then
      select (x.v ->> 'aantal')::int into n from jsonb_array_elements(coalesce(aantallen, '[]')) as x(v)
      where (x.v ->> 'regel')::bigint = r.id;
      n := coalesce(n, r.aantal);
      if n < 0 or n > r.aantal then raise exception 'Je kunt niet meer flessen nemen dan je allocatie'; end if;
    end if;
    update public.allocatie_regels set genomen = n where id = r.id;
    flessen := flessen + n;
  end loop;
  if flessen = 0 then raise exception 'Kies minstens één fles, of weiger de allocatie'; end if;

  -- Een bevestigde bestelling. De mail met het overzicht (aanvraag) slaan we over: de klant krijgt
  -- meteen de bevestiging (supabase/005, trigger bij een nieuwe bestelling).
  nr := 'H-' || to_char(now() at time zone 'Europe/Amsterdam', 'YYMMDD') || '-' || upper(substr(md5(random()::text), 1, 4));
  insert into public.bestellingen (bestelnummer, klant_id, status, opmerking, totaal_ex, mail_aanvraag_op)
  values (nr, auth.uid(), 'bevestigd', left('Allocatie: ' || a.naam, 1000), 0, now())
  returning id into b_id;
  for r in select * from public.allocatie_regels where ontvanger_id = o.id and genomen > 0 order by id loop
    select * into p from public.producten where id = r.product_id;
    oms := p.producent || ' – ' || p.naam || coalesce(' ' || p.jaargang, '') ||
           case when p.formaat not in ('75 cl', 'per glas') then ' (' || p.formaat || ')' else '' end;
    insert into public.bestelregels (bestelling_id, product_id, omschrijving, aantal, prijs_ex, korting_pct, regel_ex)
    values (b_id, p.id, oms, r.genomen, p.prijs_ex, 0, round(p.prijs_ex * r.genomen, 2));
    totaal := totaal + round(p.prijs_ex * r.genomen, 2);
  end loop;
  update public.bestellingen set totaal_ex = totaal where id = b_id;
  update public.allocatie_ontvangers set status = 'geaccepteerd', gereageerd_op = now(), bestelling_id = b_id where id = o.id;
  perform net.http_post(url := 'https://iemduldvpylppckpttja.supabase.co/functions/v1/bestelmail',
                        body := jsonb_build_object('allocatie_reactie', o.id));
  return jsonb_build_object('status', 'geaccepteerd', 'bestelnummer', nr);
end $$;
revoke all on function public.klant_allocatie(bigint, boolean, jsonb) from public, anon;
grant execute on function public.klant_allocatie(bigint, boolean, jsonb) to authenticated;
