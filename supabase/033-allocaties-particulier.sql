-- ------------------------------------------------------------------
--  033: allocaties voor particulieren, en de mail "je bestelling ligt klaar" (wens van de eigenaar, 8 dec 2026).
--  Een allocatie is voor horeca (032) of voor particulieren. Een particulier krijgt een mail met een
--  eigen link (/allocatie/?c=<code>, zonder inloggen). Daar kiest hij hoe hij de wijn krijgt en betaalt
--  hij meteen met iDEAL, zoals bij een drop (betalen/worker.js, route /allocatie/betaling). De betaalde
--  bestelling komt onder Webwinkel, met de mails en de factuur in e-Boekhouden zoals bij een drop.
--  Prijs: per wijn een prijs incl. btw (standaard de particuliere prijs uit de prijslijst).
--  Bezorging: zoals bij drops (ophalen gratis, de bezorgkosten uit de drop-instellingen).
--  Ook: hedonist_bestellingen.klaar_gemaild_op, voor de knop "Mail: ligt klaar" bij ophalen.
--  Eerst 032. Daarna: functies bestelmail en factuur opnieuw plakken, en de Worker.
--  Veilig: voegt kolommen en functies toe; er wordt niets verwijderd.
-- ------------------------------------------------------------------

alter table public.allocaties
  add column if not exists soort text not null default 'horeca' check (soort in ('horeca', 'particulier'));
alter table public.allocatie_ontvangers
  add column if not exists code text unique,              -- particulier: de geheime link
  add column if not exists bestelnummer text;             -- particulier: de betaalde webwinkelbestelling
alter table public.allocatie_regels
  add column if not exists prijs numeric(10, 2);          -- particulier: prijs per fles incl. btw
alter table public.drop_bestellingen
  add column if not exists allocatie_ontvanger bigint references public.allocatie_ontvangers (id) on delete set null;
alter table public.hedonist_bestellingen
  add column if not exists klaar_gemaild_op timestamptz;   -- mail "je bestelling ligt klaar" verstuurd

-- ---------- Backoffice: een allocatie opslaan (zoals 032, nu ook voor particulieren) ----------
-- Extra: "soort" (alleen bij een nieuwe allocatie) en per regel "prijs" (particulier, incl. btw).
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
    foto = case when coalesce(gegevens ->> 'foto', '') ~ '^/assets/img/[A-Za-z0-9/_.-]+$' then gegevens ->> 'foto' else '' end,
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

-- ---------- Portaal (horeca): alleen horeca-allocaties ----------
create or replace function public.klant_allocaties()
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  k public.klanten;
begin
  select * into k from public.klanten where id = auth.uid() and status = 'goedgekeurd';
  if k.id is null then return '[]'::jsonb; end if;
  update public.allocatie_ontvangers o set klant_id = k.id
  where o.klant_id is null and lower(o.email) = lower(k.email)
    and exists (select 1 from public.allocaties a where a.id = o.allocatie_id and a.soort = 'horeca');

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
    where o.klant_id = k.id and a.soort = 'horeca' and not a.verwijderd and o.gemaild_op is not null
      and (o.status <> 'open' or now() < a.reageer_voor + interval '30 days')
  ), '[]'::jsonb);
end $$;
revoke all on function public.klant_allocaties() from public, anon;
grant execute on function public.klant_allocaties() to authenticated;

-- Accepteren in het portaal kan alleen bij een horeca-allocatie (de rest zoals 032)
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
  if a.soort <> 'horeca' then raise exception 'Deze allocatie is niet voor jou'; end if;
  if o.status <> 'open' then raise exception 'Je hebt al gereageerd op deze allocatie'; end if;
  if a.verwijderd or a.gesloten or now() >= a.reageer_voor then raise exception 'Deze allocatie is gesloten'; end if;

  if not coalesce(akkoord, false) then
    update public.allocatie_ontvangers set status = 'geweigerd', gereageerd_op = now() where id = o.id;
    perform net.http_post(url := 'https://iemduldvpylppckpttja.supabase.co/functions/v1/bestelmail',
                          body := jsonb_build_object('allocatie_reactie', o.id));
    return jsonb_build_object('status', 'geweigerd');
  end if;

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

-- ---------- Allocatiepagina (particulier, zonder inloggen): wat ligt er klaar ----------
create or replace function public.allocatie_aanbod(code text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  o public.allocatie_ontvangers;
  a public.allocaties;
  i public.drop_instellingen;
begin
  select * into o from public.allocatie_ontvangers x where x.code = lower(trim(coalesce(allocatie_aanbod.code, ''))) and x.code is not null;
  if o.id is null or o.gemaild_op is null then return jsonb_build_object('status', 'onbekend'); end if;
  select * into a from public.allocaties where id = o.allocatie_id;
  if a.verwijderd or a.soort <> 'particulier' then return jsonb_build_object('status', 'onbekend'); end if;
  select * into i from public.drop_instellingen where id = 1;
  return jsonb_build_object(
    'status', o.status, 'open', o.status = 'open' and not a.gesloten and now() < a.reageer_voor,
    'naam', o.bedrijfsnaam, 'email', o.email, 'kop', a.kop, 'tekst', a.tekst, 'foto', a.foto,
    'reageer_voor', a.reageer_voor, 'minder_mag', a.minder_mag, 'bestelnummer', o.bestelnummer,
    'bezorgkosten', jsonb_build_object('verzendkosten', i.verzendkosten, 'gratis_vanaf', i.gratis_vanaf, 'gratis_amsterdam_vanaf', i.gratis_amsterdam_vanaf),
    'wijnen', (select jsonb_agg(jsonb_build_object(
        'regel', r.id, 'producent', p.producent, 'slug', p.producent_slug, 'naam', p.naam, 'jaargang', p.jaargang,
        'formaat', p.formaat, 'kleur', p.kleur, 'prijs', r.prijs, 'aantal', r.aantal, 'genomen', r.genomen) order by r.id)
      from public.allocatie_regels r join public.producten p on p.id = r.product_id where r.ontvanger_id = o.id));
end $$;
revoke all on function public.allocatie_aanbod(text) from public;
grant execute on function public.allocatie_aanbod(text) to anon, authenticated;

create or replace function public.allocatie_weigeren(code text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  o public.allocatie_ontvangers;
  a public.allocaties;
begin
  select * into o from public.allocatie_ontvangers x where x.code = lower(trim(coalesce(allocatie_weigeren.code, ''))) and x.code is not null for update;
  if o.id is null or o.gemaild_op is null then raise exception 'Deze link werkt niet'; end if;
  select * into a from public.allocaties where id = o.allocatie_id;
  if o.status <> 'open' then raise exception 'Je hebt al gereageerd op deze allocatie'; end if;
  if a.verwijderd or a.gesloten or now() >= a.reageer_voor then raise exception 'Deze allocatie is gesloten'; end if;
  update public.allocatie_ontvangers set status = 'geweigerd', gereageerd_op = now() where id = o.id;
  perform net.http_post(url := 'https://iemduldvpylppckpttja.supabase.co/functions/v1/bestelmail',
                        body := jsonb_build_object('allocatie_reactie', o.id));
end $$;
revoke all on function public.allocatie_weigeren(text) from public;
grant execute on function public.allocatie_weigeren(text) to anon, authenticated;

-- ---------- Betalen (aanroep door de Worker, met de koppelsleutel) ----------
-- gegevens: {"code", "bestelnummer", "aantallen": [{"regel", "aantal"}], "bezorging", "bezorging_tekst",
--            "naam", "email", "telefoon", "adres", "opmerking", "taal"}
-- Zet een reservering in drop_bestellingen (zoals een drop); na betaling doet drop_betaald de rest,
-- en zet de trigger hieronder de allocatie op geaccepteerd.
create or replace function public.allocatie_reserveren(gegevens jsonb, sleutel text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  g      jsonb := gegevens;
  en     boolean := g ->> 'taal' = 'en';
  o      public.allocatie_ontvangers;
  a      public.allocaties;
  i      public.drop_instellingen;
  r      record;
  n      int;
  regels jsonb := '[]';
  sub    numeric := 0;
  verz   numeric;
  bez    text := g ->> 'bezorging';
begin
  if not exists (select 1 from public.koppelsleutels k where k.naam = 'hedonist' and k.sleutel = allocatie_reserveren.sleutel) then
    raise exception 'Geen toegang' using errcode = '42501';
  end if;
  select * into o from public.allocatie_ontvangers x where x.code = lower(trim(coalesce(g ->> 'code', ''))) and x.code is not null for update;
  if o.id is null or o.gemaild_op is null then raise exception '%', case when en then 'This link doesn’t work' else 'Deze link werkt niet' end; end if;
  select * into a from public.allocaties where id = o.allocatie_id;
  if a.soort <> 'particulier' then raise exception '%', case when en then 'This link doesn’t work' else 'Deze link werkt niet' end; end if;
  if o.status <> 'open' then raise exception '%', case when en then 'You’ve already responded to this allocation' else 'Je hebt al gereageerd op deze allocatie' end; end if;
  if a.verwijderd or a.gesloten or now() >= a.reageer_voor then raise exception '%', case when en then 'This allocation is closed' else 'Deze allocatie is gesloten' end; end if;
  if bez not in ('verzenden', 'amsterdam', 'ophalen') then
    raise exception '%', case when en then 'Choose how you’d like to receive your order' else 'Kies hoe je je bestelling wilt ontvangen' end;
  end if;
  select * into i from public.drop_instellingen where id = 1;
  if i.verzendkosten is null or i.gratis_vanaf is null or i.gratis_amsterdam_vanaf is null then
    raise exception '%', case when en then 'Ordering isn’t possible right now' else 'Bestellen lukt nu niet' end;
  end if;

  for r in select ar.*, p.producent, p.naam as wijn, p.jaargang, p.formaat
           from public.allocatie_regels ar join public.producten p on p.id = ar.product_id
           where ar.ontvanger_id = o.id order by ar.id loop
    n := r.aantal;
    if a.minder_mag then
      select (x.v ->> 'aantal')::int into n from jsonb_array_elements(coalesce(g -> 'aantallen', '[]')) as x(v)
      where (x.v ->> 'regel')::bigint = r.id;
      n := coalesce(n, r.aantal);
      if n < 0 or n > r.aantal then
        raise exception '%', case when en then 'You can’t take more bottles than your allocation' else 'Je kunt niet meer flessen nemen dan je allocatie' end;
      end if;
    end if;
    continue when n = 0;
    if r.prijs is null or r.prijs <= 0 then raise exception '%', case when en then 'Ordering isn’t possible right now' else 'Bestellen lukt nu niet' end; end if;
    regels := regels || jsonb_build_object('soort', 'wijn', 'product_id', r.product_id, 'allocatie_regel', r.id,
      'naam', r.producent || ' – ' || r.wijn || coalesce(' ' || r.jaargang, '') ||
              case when r.formaat not in ('75 cl', 'per glas') then ' (' || r.formaat || ')' else '' end,
      'aantal', n, 'prijs', r.prijs, 'bedrag', r.prijs * n);
    sub := sub + r.prijs * n;
  end loop;
  if sub = 0 then raise exception '%', case when en then 'Choose at least one bottle' else 'Kies minstens één fles' end; end if;

  verz := case when bez = 'ophalen' then 0
               when bez = 'amsterdam' and sub >= i.gratis_amsterdam_vanaf then 0
               when bez = 'verzenden' and sub >= i.gratis_vanaf then 0
               else i.verzendkosten end;
  insert into public.drop_bestellingen (bestelnummer, naam, email, telefoon, bezorging, adres, opmerking, taal,
                                        regels, subtotaal, verzending, totaal, allocatie_ontvanger)
  values (left(g ->> 'bestelnummer', 40), left(coalesce(g ->> 'naam', ''), 200), left(coalesce(g ->> 'email', ''), 200),
          left(coalesce(g ->> 'telefoon', ''), 40), left(coalesce(g ->> 'bezorging_tekst', bez), 100),
          left(coalesce(g ->> 'adres', ''), 300), left(g ->> 'opmerking', 500), case when en then 'en' else 'nl' end,
          regels, sub, verz, sub + verz, o.id);
  return jsonb_build_object('subtotaal', sub, 'verzending', verz, 'totaal', sub + verz);
end $$;
revoke all on function public.allocatie_reserveren(jsonb, text) from public;
grant execute on function public.allocatie_reserveren(jsonb, text) to anon;

-- Betaald (drop_betaald zet de status): de allocatie op geaccepteerd, met de genomen aantallen
create or replace function public.allocatie_na_betaling() returns trigger
language plpgsql security definer set search_path = public as $$
declare x jsonb;
begin
  if new.allocatie_ontvanger is not null and new.status = 'betaald' and old.status is distinct from 'betaald' then
    update public.allocatie_ontvangers set status = 'geaccepteerd', gereageerd_op = now(), bestelnummer = new.bestelnummer
    where id = new.allocatie_ontvanger;
    update public.allocatie_regels set genomen = 0 where ontvanger_id = new.allocatie_ontvanger;
    for x in select value from jsonb_array_elements(new.regels) loop
      update public.allocatie_regels set genomen = (x ->> 'aantal')::int
      where id = (x ->> 'allocatie_regel')::bigint and ontvanger_id = new.allocatie_ontvanger;
    end loop;
  end if;
  return new;
end $$;
drop trigger if exists allocatie_na_betaling on public.drop_bestellingen;
create trigger allocatie_na_betaling after update of status on public.drop_bestellingen
  for each row execute function public.allocatie_na_betaling();
