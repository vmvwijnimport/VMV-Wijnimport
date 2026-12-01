-- Herstel (1 dec 2026): na het wijzigen van een drop met alleen pakketten was een andere wijn de
-- eerste wijn geworden, waardoor de verstuurde link nog maar één fles liet zien. Dit maakt de wijn
-- met code 3fc41f06 weer de eerste wijn van zijn drop; de andere wijnen en pakketten wijzen er weer naar.
update public.drops d
   set groep = case when d.code = '3fc41f06' then null else o.id end
  from (select id, groep from public.drops where code = '3fc41f06') o
 where o.groep is not null
   and (d.id = o.groep or d.groep = o.groep);
