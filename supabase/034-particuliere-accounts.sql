-- ------------------------------------------------------------------
--  034: accounts voor particulieren (wens van de eigenaar, 8 dec 2026).
--  Een particulier vraagt op /account/ een account aan (naam, e-mail, telefoon, adres, wachtwoord) en
--  bevestigt zijn e-mailadres. De eigenaar keurt hem goed in de backoffice (Klanten → Particulieren).
--  Daarna ziet hij op /account/ zijn bestellingen uit de webwinkel en zijn allocaties, ook van vóór het
--  account (gekoppeld op het bevestigde e-mailadres), en staan zijn gegevens klaar bij het afrekenen.
--  Een particulier ziet nooit horecaprijzen: is_goedgekeurd() kijkt alleen naar horecaklanten.
--  Mails (aanvraag aan VMV, welkom na goedkeuring) gaan via de functie bestelmail (opnieuw plakken).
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
