-- ------------------------------------------------------------------
--  036: verzendlabels via MyParcel voor webwinkelbestellingen met "Verzenden" (wens van de eigenaar, 21 dec 2026).
--  De functie verzendlabel maakt de zending in MyParcel en bewaart hier welke zending het is, zodat
--  een tweede klik hetzelfde label teruggeeft in plaats van een nieuwe (betaalde) zending.
--  Veilig: voegt alleen kolommen toe aan hedonist_bestellingen.
-- ------------------------------------------------------------------
alter table public.hedonist_bestellingen
  add column if not exists label_id bigint,        -- zending in MyParcel
  add column if not exists label_barcode text,     -- PostNL-barcode (track & trace)
  add column if not exists label_dozen int,        -- aantal dozen (labels)
  add column if not exists label_op timestamptz,   -- wanneer het label is gemaakt
  add column if not exists label_fout text;        -- reden als het niet lukte
