-- ------------------------------------------------------------------
--  034: accounts voor particulieren (wens van de eigenaar, 8 dec 2026).
--  Een particulier vraagt op /account/ een account aan (naam, e-mail, telefoon, adres, wachtwoord) en
--  bevestigt zijn e-mailadres. De eigenaar keurt hem goed in de backoffice (Klanten → Particulieren).
--  Daarna ziet hij op /account/ zijn bestellingen uit de webwinkel en zijn allocaties, ook van vóór het
--  account (gekoppeld op het bevestigde e-mailadres), en staan zijn gegevens klaar bij het afrekenen.
--  Een particulier ziet nooit horecaprijzen: is_goedgekeurd() kijkt alleen naar horecaklanten.
--  Mails (aanvraag aan VMV, welkom na goedkeuring) gaan via de functie bestelmail (opnieuw plakken).
--  Ook: bij een allocatie kun je een eigen foto uploaden (beheer_allocatie, onderaan).
--  Veilig: voegt een tabel en functies toe, en breidt de functie bij een nieuwe gebruiker uit
--  (de horeca-aanvraag werkt precies zoals eerst).
-- ------------------------------------------------------------------

create table if not exists public.particulieren (
  id               uuid primary key references auth.users (id) on delete cascade,
  naam             text not null,
  email            text not null,
  telefoon         text not null default '',
  straat           text not null default '',
  postcode         text not null default '',
  plaats           text not null default '',
  status           text not null default 'in_afwachting' check (status in ('in_afwachting', 'goedgekeurd', 'afgewezen')),
  notitie          text,                        -- alleen voor VMV
  aangemaakt_op    timestamptz not null default now(),
  gewijzigd_op     timestamptz not null default now(),
  mail_aanvraag_op timestamptz,                 -- mail aan VMV over de aanvraag
  mail_welkom_op   timestamptz                  -- welkomstmail na goedkeuring
);
comment on table public.particulieren is 'Accounts van particulieren. Zet status op goedgekeurd om toegang te geven.';
alter table public.particulieren enable row level security;
revoke all on public.particulieren from anon, authenticated;
grant select on public.particulieren to authenticated;
drop policy if exists "particulier leest eigen gegevens" on public.particulieren;
create policy "particulier leest eigen gegevens" on public.particulieren for select to authenticated using (id = auth.uid());
drop policy if exists "beheerder leest particulieren" on public.particulieren;
create policy "beheerder leest particulieren" on public.particulieren for select to authenticated using (public.is_beheerder());

-- ---------- Bij een nieuwe gebruiker: horeca (zoals eerst) of particulier ----------
create or replace function public.nieuwe_klant() returns trigger
language plpgsql security definer set search_path = public as $$
declare m jsonb := new.raw_user_meta_data;
begin
  if m ->> 'aanvraag' = 'horeca' then
    insert into public.klanten (id, bedrijfsnaam, contactpersoon, email, telefoon, kvk, btw, straat, postcode, plaats, type_zaak)
    values (new.id,
            left(coalesce(m ->> 'bedrijfsnaam', ''), 200),
            left(coalesce(m ->> 'contactpersoon', ''), 200),
            new.email,
            left(coalesce(m ->> 'telefoon', ''), 40),
            left(coalesce(m ->> 'kvk', ''), 20),
            left(coalesce(m ->> 'btw', ''), 20),
            left(coalesce(m ->> 'straat', ''), 200),
            left(coalesce(m ->> 'postcode', ''), 12),
            left(coalesce(m ->> 'plaats', ''), 100),
            coalesce(nullif(m ->> 'type_zaak', ''), 'overig'));
  elsif m ->> 'aanvraag' = 'particulier' then
    insert into public.particulieren (id, naam, email, telefoon, straat, postcode, plaats)
    values (new.id,
            left(coalesce(m ->> 'naam', ''), 200),
            new.email,
            left(coalesce(m ->> 'telefoon', ''), 40),
            left(coalesce(m ->> 'straat', ''), 200),
            left(coalesce(m ->> 'postcode', ''), 12),
            left(coalesce(m ->> 'plaats', ''), 100));
  end if;
  return new;
end $$;

-- ---------- Mails: aanvraag aan VMV, welkom na goedkeuring (functie bestelmail) ----------
create or replace function public.particulier_mail() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform net.http_post(url := 'https://iemduldvpylppckpttja.supabase.co/functions/v1/bestelmail',
                          body := jsonb_build_object('particulier', new.id, 'soort', 'aanvraag'));
  elsif new.status = 'goedgekeurd' and old.status is distinct from 'goedgekeurd' and new.mail_welkom_op is null then
    perform net.http_post(url := 'https://iemduldvpylppckpttja.supabase.co/functions/v1/bestelmail',
                          body := jsonb_build_object('particulier', new.id));
  end if;
  return new;
end $$;
drop trigger if exists particulier_mail on public.particulieren;
create trigger particulier_mail after insert or update of status on public.particulieren
  for each row execute function public.particulier_mail();

-- ---------- Backoffice: goedkeuren, afwijzen, notitie ----------
create or replace function public.beheer_particulier(particulier uuid, status text default null, notitie text default null)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_beheerder() then raise exception 'Geen toegang' using errcode = '42501'; end if;
  if status is not null and status not in ('in_afwachting', 'goedgekeurd', 'afgewezen') then raise exception 'Ongeldige status'; end if;
  update public.particulieren p set
    status = coalesce(beheer_particulier.status, p.status),
    notitie = case when beheer_particulier.notitie is null then p.notitie else left(beheer_particulier.notitie, 2000) end,
    gewijzigd_op = now()
  where p.id = particulier;
  if not found then raise exception 'Deze particulier bestaat niet (meer)'; end if;
end $$;
revoke all on function public.beheer_particulier(uuid, text, text) from public, anon;
grant execute on function public.beheer_particulier(uuid, text, text) to authenticated;

-- ---------- Account: wat de particulier ziet ----------
-- Alleen goedgekeurd: zijn gegevens, zijn bestellingen uit de webwinkel en zijn allocaties, op e-mailadres
-- (het adres waarmee hij inlogt is bevestigd, en de eigenaar heeft het account goedgekeurd)
create or replace function public.particulier_overzicht()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  p public.particulieren;
begin
  select * into p from public.particulieren where id = auth.uid();
  if p.id is null then return jsonb_build_object('status', 'geen'); end if;
  if p.status <> 'goedgekeurd' then return jsonb_build_object('status', p.status, 'naam', p.naam); end if;
  return jsonb_build_object(
    'status', p.status,
    'gegevens', jsonb_build_object('naam', p.naam, 'email', p.email, 'telefoon', p.telefoon,
                                   'straat', p.straat, 'postcode', p.postcode, 'plaats', p.plaats),
    'bestellingen', coalesce((select jsonb_agg(jsonb_build_object(
        'bestelnummer', h.bestelnummer, 'betaald_op', h.betaald_op, 'bestelling', h.bestelling, 'totaal', h.totaal,
        'bezorging', h.bezorging, 'adres', h.adres, 'status', h.status, 'geleverd_op', h.geleverd_op) order by h.betaald_op desc)
      from public.hedonist_bestellingen h where lower(h.email) = lower(p.email)), '[]'::jsonb),
    'allocaties', coalesce((select jsonb_agg(jsonb_build_object(
        'code', o.code, 'kop', coalesce(nullif(a.kop, ''), nullif(a.onderwerp, ''), a.naam), 'status', o.status,
        'open', o.status = 'open' and not a.gesloten and now() < a.reageer_voor,
        'reageer_voor', a.reageer_voor, 'gereageerd_op', o.gereageerd_op, 'bestelnummer', o.bestelnummer,
        'wijnen', (select jsonb_agg(jsonb_build_object('producent', w.producent, 'naam', w.naam, 'jaargang', w.jaargang,
                     'formaat', w.formaat, 'aantal', r.aantal, 'genomen', r.genomen, 'prijs', r.prijs) order by r.id)
                   from public.allocatie_regels r join public.producten w on w.id = r.product_id where r.ontvanger_id = o.id)
      ) order by a.reageer_voor desc)
      from public.allocatie_ontvangers o join public.allocaties a on a.id = o.allocatie_id
      where lower(o.email) = lower(p.email) and a.soort = 'particulier' and not a.verwijderd and o.gemaild_op is not null), '[]'::jsonb));
end $$;
revoke all on function public.particulier_overzicht() from public, anon;
grant execute on function public.particulier_overzicht() to authenticated;

-- Gegevens wijzigen (niet het e-mailadres: daarmee logt hij in)
create or replace function public.particulier_gegevens(gegevens jsonb)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(trim(gegevens ->> 'naam'), '') = '' then raise exception 'Vul je naam in'; end if;
  update public.particulieren set
    naam = left(trim(gegevens ->> 'naam'), 200),
    telefoon = left(trim(coalesce(gegevens ->> 'telefoon', '')), 40),
    straat = left(trim(coalesce(gegevens ->> 'straat', '')), 200),
    postcode = left(trim(coalesce(gegevens ->> 'postcode', '')), 12),
    plaats = left(trim(coalesce(gegevens ->> 'plaats', '')), 100),
    gewijzigd_op = now()
  where id = auth.uid() and status = 'goedgekeurd';
  if not found then raise exception 'Je account is nog niet goedgekeurd' using errcode = '42501'; end if;
end $$;
revoke all on function public.particulier_gegevens(jsonb) from public, anon;
grant execute on function public.particulier_gegevens(jsonb) to authenticated;

-- ---------- Ook: een eigen foto bij een allocatie (wens van de eigenaar, 8 dec 2026) ----------
-- beheer_allocatie zoals in 033; alleen de foto mag nu ook een geüploade foto zijn.
create or replace function public.beheer_allocatie(gegevens jsonb)
returns bigint
language plpgsql security definer set search_path = public as $$
declare
  v_id   bigint := nullif(gegevens ->> 'id', '')::bigint;
  v_soort text;
  o      jsonb;
  r      jsonb;
  o_id   bigint;
  houden bigint[] := '{}';
  k      public.klanten;
  oud    public.allocatie_ontvangers;
  n      int;
  prijs  numeric;
begin
  if not public.is_beheerder() then raise exception 'Geen toegang' using errcode = '42501'; end if;
  if coalesce(trim(gegevens ->> 'naam'), '') = '' then raise exception 'Geef de allocatie een naam'; end if;
  if nullif(gegevens ->> 'reageer_voor', '') is null then raise exception 'Vul in tot wanneer er gereageerd kan worden'; end if;

  if v_id is null then
    insert into public.allocaties (naam, reageer_voor, soort)
    values (left(trim(gegevens ->> 'naam'), 150), (gegevens ->> 'reageer_voor')::timestamptz,
            case when gegevens ->> 'soort' = 'particulier' then 'particulier' else 'horeca' end)
    returning id into v_id;
  elsif not exists (select 1 from public.allocaties where id = v_id and not verwijderd) then
    raise exception 'Deze allocatie bestaat niet (meer)';
  end if;
  select soort into v_soort from public.allocaties where id = v_id;
  update public.allocaties set
    naam = left(trim(gegevens ->> 'naam'), 150),
    onderwerp = left(coalesce(gegevens ->> 'onderwerp', ''), 150),
    kop = left(coalesce(gegevens ->> 'kop', ''), 150),
    tekst = left(coalesce(gegevens ->> 'tekst', ''), 10000),
    reageer_voor = (gegevens ->> 'reageer_voor')::timestamptz,
    minder_mag = coalesce((gegevens ->> 'minder_mag')::boolean, false),
    -- Een foto van de site, of een eigen foto uit de backoffice (opslag "drops" in Supabase)
    foto = case when coalesce(gegevens ->> 'foto', '') ~ '^/assets/img/[A-Za-z0-9/_.-]+$'
                  or coalesce(gegevens ->> 'foto', '') ~ '^https://iemduldvpylppckpttja\.supabase\.co/storage/v1/object/public/drops/[A-Za-z0-9._-]+$'
                then gegevens ->> 'foto' else '' end,
    gesloten = coalesce((gegevens ->> 'gesloten')::boolean, false)
  where id = v_id;

  for o in select value from jsonb_array_elements(coalesce(gegevens -> 'ontvangers', '[]')) loop
    o_id := nullif(o ->> 'id', '')::bigint;
    if o_id is not null then
      select * into oud from public.allocatie_ontvangers where id = o_id and allocatie_id = v_id;
      if oud.id is null then raise exception 'Een ontvanger hoort niet bij deze allocatie'; end if;
      houden := houden || o_id;
      continue when oud.status <> 'open';   -- al gereageerd: niets meer aan veranderen
    end if;

    k := null;
    if v_soort = 'horeca' and nullif(o ->> 'klant_id', '') is not null then
      select * into k from public.klanten where id = (o ->> 'klant_id')::uuid;
      if k.id is null then raise exception 'Een gekozen klant bestaat niet (meer)'; end if;
    end if;
    if k.id is null and (coalesce(trim(o ->> 'bedrijfsnaam'), '') = '' or coalesce(o ->> 'email', '') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then
      raise exception '%', case when v_soort = 'particulier' then 'Vul bij iedereen de naam en een geldig e-mailadres in'
                                else 'Vul bij een restaurant zonder account de naam en een geldig e-mailadres in' end;
    end if;

    if o_id is null then
      insert into public.allocatie_ontvangers (allocatie_id, klant_id, bedrijfsnaam, contactpersoon, email, code)
      values (v_id, k.id, coalesce(k.bedrijfsnaam, left(trim(o ->> 'bedrijfsnaam'), 200)),
              coalesce(k.contactpersoon, left(trim(coalesce(o ->> 'contactpersoon', '')), 200)),
              coalesce(k.email, lower(trim(o ->> 'email'))),
              case when v_soort = 'particulier' then substr(replace(gen_random_uuid()::text, '-', ''), 1, 20) end)
      returning id into o_id;
      houden := houden || o_id;
    else
      update public.allocatie_ontvangers set klant_id = k.id,
        bedrijfsnaam = coalesce(k.bedrijfsnaam, left(trim(o ->> 'bedrijfsnaam'), 200)),
        contactpersoon = coalesce(k.contactpersoon, left(trim(coalesce(o ->> 'contactpersoon', '')), 200)),
        email = coalesce(k.email, lower(trim(o ->> 'email'))),
        code = case when v_soort = 'particulier' then coalesce(code, substr(replace(gen_random_uuid()::text, '-', ''), 1, 20)) end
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
      prijs := null;
      if v_soort = 'particulier' then
        prijs := nullif(r ->> 'prijs', '')::numeric;
        if prijs is null or prijs <= 0 or prijs > 10000 then
          raise exception 'Vul bij elke wijn de prijs per fles in (incl. btw)';
        end if;
      end if;
      insert into public.allocatie_regels (ontvanger_id, product_id, aantal, prijs)
      values (o_id, (r ->> 'product_id')::bigint, (r ->> 'aantal')::int, round(prijs, 2));
      n := n + 1;
    end loop;
    if n = 0 then raise exception 'Geef iedereen minstens één fles, of haal hem weg'; end if;
  end loop;

  delete from public.allocatie_ontvangers
  where allocatie_id = v_id and status = 'open' and not (id = any (houden));
  return v_id;
end $$;
revoke all on function public.beheer_allocatie(jsonb) from public, anon;
grant execute on function public.beheer_allocatie(jsonb) to authenticated;
