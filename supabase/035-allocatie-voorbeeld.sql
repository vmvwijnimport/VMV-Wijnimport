-- ------------------------------------------------------------------
--  035: de link in de proefmail van een allocatie voor particulieren werkt (melding van de eigenaar, 8 dec 2026).
--  Tot nu toe opende /allocatie/?c=<code> pas als de mail echt naar die persoon was gestuurd. Nu toont de
--  pagina een allocatie die nog niet is verstuurd als voorbeeld: alles is te zien, maar betalen en
--  weigeren kan pas na het versturen (allocatie_reserveren en allocatie_weigeren controleren dat nog steeds).
--  Veilig: vervangt alleen de functie allocatie_aanbod (uit 033).
-- ------------------------------------------------------------------
create or replace function public.allocatie_aanbod(code text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  o public.allocatie_ontvangers;
  a public.allocaties;
  i public.drop_instellingen;
begin
  select * into o from public.allocatie_ontvangers x where x.code = lower(trim(coalesce(allocatie_aanbod.code, ''))) and x.code is not null;
  if o.id is null then return jsonb_build_object('status', 'onbekend'); end if;
  select * into a from public.allocaties where id = o.allocatie_id;
  if a.verwijderd or a.soort <> 'particulier' then return jsonb_build_object('status', 'onbekend'); end if;
  select * into i from public.drop_instellingen where id = 1;
  return jsonb_build_object(
    'status', o.status, 'voorbeeld', o.gemaild_op is null,
    'open', o.gemaild_op is not null and o.status = 'open' and not a.gesloten and now() < a.reageer_voor,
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
