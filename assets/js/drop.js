// Droppagina (/drop/?c=<code>): haalt de wijn op uit de database (drop_aanbod, supabase/022-drops.sql)
// en legt hem in het winkelmandje (assets/js/winkel.js, event "vmv:wijn"). Afrekenen gaat in de lade.
// Meer wijnen in één link (/drop/?c=<code>-<code>): elke wijn krijgt een eigen kaart, naast elkaar.
document.addEventListener("DOMContentLoaded", function () {
  var pagina = document.getElementById("drop");
  if (!pagina) return;
  var EN = document.documentElement.lang === "en";
  var veld = function (naam, binnen) { return (binnen || pagina).querySelector("[data-veld=" + naam + "]"); };
  // In de link maximaal vijf codes; dubbele codes tellen één keer. Van dezelfde drop halen we alles erbij
  // (tot drie losse wijnen, drie pakketten en de wijnen die alleen in een pakket zitten)
  var MAX = 5, MAX_SAMEN = 48;
  var codes = [];
  ((location.search.match(/[?&]c=([A-Za-z0-9,.\-]+)/) || [])[1] || "").toLowerCase().split(/[^a-z0-9]+/).forEach(function (c) {
    if (c && codes.indexOf(c) < 0 && codes.length < MAX) codes.push(c);
  });
  var code = codes.join("-");

  // De taalkeuze (op de pagina en rechtsboven) houdt de code vast, en wordt onthouden (zie head.html)
  document.querySelectorAll(".drop__taal a, .taalkeuze a[hreflang]").forEach(function (a) {
    if (code) a.href = a.pathname + "?c=" + encodeURIComponent(code);
  });
  pagina.querySelectorAll(".drop__taal a").forEach(function (a) {
    a.addEventListener("click", function () {
      try { localStorage.setItem("vmv-taal", a.getAttribute("hreflang")); } catch (e) {}
    });
  });

  var toestand = function (naam) {
    pagina.querySelectorAll("[data-toestand]").forEach(function (el) { el.hidden = el.dataset.toestand !== naam; });
  };
  var euro = function (bedrag) {
    var tekst = Number(bedrag).toFixed(2).replace(".00", "");
    return "€" + (EN ? tekst : tekst.replace(".", ","));
  };
  var moment = function (iso) {
    return new Date(iso).toLocaleString(EN ? "en-GB" : "nl-NL", {
      weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam"
    });
  };
  var fles = function (n) { return EN ? (n === 1 ? " bottle" : " bottles") : (n === 1 ? " fles" : " flessen"); };
  var pakket = function (n) { return EN ? (n === 1 ? " bundle" : " bundles") : (n === 1 ? " pakket" : " pakketten"); };
  // Tekst van de eigenaar, met een witregel tussen alinea's
  var alineas = function (plek, tekst) {
    String(tekst || "").split(/\n\s*\n/).forEach(function (alinea) {
      if (!alinea.trim()) return;
      var p = document.createElement("p");
      alinea.trim().split("\n").forEach(function (regel, i) {
        if (i) p.appendChild(document.createElement("br"));
        p.appendChild(document.createTextNode(regel));
      });
      plek.appendChild(p);
    });
  };
  var KLEUR = EN ? { wit: "White", rood: "Red", rose: "Rosé" } : { wit: "Wit", rood: "Rood", rose: "Rosé" };
  var fotos = {};
  try { JSON.parse(document.getElementById("drop-fotos").textContent).forEach(function (p) { if (p) fotos[p[0]] = p[1]; }); } catch (e) {}
  var producentLink = function (a) { return (EN ? "/en/producers/" : "/producenten/") + a.slug + "/"; };

  if (!codes.length) { toestand("onbekend"); return; }

  var ophalen = function (c) {
    return fetch(pagina.dataset.url + "/rest/v1/rpc/drop_aanbod", {
      method: "POST",
      headers: { apikey: pagina.dataset.sleutel, Authorization: "Bearer " + pagina.dataset.sleutel, "Content-Type": "application/json" },
      body: JSON.stringify({ drop_code: c })
    }).then(function (r) { if (!r.ok) throw new Error(); return r.json(); });
  };

  // Eén wijn: foto links, de wijn met aantal en knop rechts
  var kaartVan = function (kaart) {
    var aanbod = null;
    var invoer = kaart.querySelector(".drop__aantal .aantal__veld");
    var maximum = function () {
      if (!aanbod) return 1;
      return Math.max(1, aanbod.max ? Math.min(aanbod.beschikbaar, aanbod.max) : aanbod.beschikbaar);
    };
    var zetAantal = function (n) {
      invoer.value = Math.max(1, Math.min(maximum(), parseInt(n, 10) || 1));
    };
    kaart.querySelectorAll(".drop__aantal [data-stap]").forEach(function (k) {
      k.addEventListener("click", function () { zetAantal((parseInt(invoer.value, 10) || 1) + parseInt(k.dataset.stap, 10)); });
    });
    invoer.addEventListener("change", function () { zetAantal(invoer.value); });

    var toon = function (a) {
      aanbod = a;
      var isPakket = a.soort === "pakket";
      // Wijnen van meer dan één wijnmaker in een pakket: geen wijnmaker bovenaan, wel bij elke wijn
      var gemengd = isPakket && (a.inhoud || []).some(function (w) { return w.producent !== (a.inhoud[0] || {}).producent; });
      // Een pakket zonder eigen foto krijgt de wijngaard van de homepage (_data/fotos.yml), niet de foto van de
      // wijnmaker: daarop staat vaak een fles die er niet in zit
      var wijngaard = isPakket && !a.foto && pagina.dataset.pakketfoto;
      var foto = a.foto || (isPakket ? wijngaard : fotos[a.slug]);
      veld("fotovak", kaart).hidden = !foto;
      kaart.classList.toggle("drop__wijn--zonderfoto", !foto);
      // Een eigen foto uit de backoffice (bijv. een etiket) tonen we helemaal; die van de producent bijgesneden
      veld("fotovak", kaart).classList.toggle("drop__foto--heel", !!a.foto);
      if (foto) { veld("foto", kaart).src = foto; veld("foto", kaart).alt = wijngaard ? "" : a.naam || ""; }
      veld("foto", kaart).style.objectPosition = wijngaard ? pagina.dataset.pakketpositie || "" : "";

      var producent = veld("producent", kaart);
      producent.textContent = "";
      producent.hidden = gemengd;
      if (gemengd) {
        // niets: de wijnmakers staan bij de wijnen in het pakket
      } else if (a.slug) {
        var link = document.createElement("a");
        link.href = producentLink(a);
        link.textContent = a.producent;
        producent.appendChild(link);
      } else if (a.producent) {
        producent.appendChild(document.createTextNode(a.producent));
      }
      if (a.regio) producent.appendChild(document.createTextNode(", " + a.regio));

      var stuks = isPakket ? pakket : fles;
      veld("naam", kaart).textContent = isPakket ? (EN ? a.pakket_en || a.wijn : a.wijn) : (a.wijn || "") + (a.jaargang ? " " + a.jaargang : "");
      veld("kenmerken", kaart).textContent = isPakket ? "" : [a.druif, KLEUR[a.kleur], a.formaat].filter(Boolean).join(", ");
      veld("prijs", kaart).textContent = a.prijs ? euro(a.prijs) : "";
      veld("per", kaart).textContent = isPakket ? (EN ? "per bundle, incl. VAT" : "per pakket, incl. btw") : (EN ? "per bottle, incl. VAT" : "per fles, incl. btw");
      kaart.querySelectorAll(".drop__aantal, .drop__aantal .aantal__veld").forEach(function (x) {
        x.setAttribute("aria-label", isPakket ? (EN ? "Number of bundles" : "Aantal pakketten") : (EN ? "Number of bottles" : "Aantal flessen"));
      });
      // Pakket: de wijnen erin, en de tekst bij wijnen die alleen in het pakket zitten
      var inhoud = veld("inhoud", kaart), inhoudTekst = veld("inhoudtekst", kaart);
      inhoud.textContent = ""; inhoudTekst.textContent = "";
      (isPakket ? a.inhoud || [] : []).forEach(function (w) {
        var li = document.createElement("li");
        var stip = document.createElement("span");
        stip.className = "drop__kleurstip drop__kleurstip--" + (w.kleur || "wit");
        stip.setAttribute("aria-hidden", "true");
        li.appendChild(stip);
        li.appendChild(document.createTextNode(w.aantal + " × " + (gemengd && w.producent ? w.producent + ", " : "") + w.cuvee));
        inhoud.appendChild(li);
        var eigen = EN ? w.tekst_en || w.tekst : w.tekst;
        if (w.los === false && eigen) {
          inhoudTekst.appendChild(document.createElement("h2")).textContent = (gemengd && w.producent ? w.producent + ", " : "") + w.cuvee;
          alineas(inhoudTekst, eigen);
        }
      });
      inhoud.hidden = !inhoud.childNodes.length;
      inhoudTekst.hidden = !inhoudTekst.childNodes.length;

      var voorraad = veld("voorraad", kaart);
      voorraad.textContent = "";
      voorraad.className = "drop__voorraad";
      var open = a.status === "open" && a.beschikbaar > 0;
      if (a.status === "uitverkocht" || a.status === "voorbij") {
        var label = document.createElement("span");
        label.className = "label label--uitverkocht";
        label.textContent = a.status === "voorbij" ? (EN ? "This drop has ended" : "Deze drop is voorbij") : (EN ? "Sold out" : "Uitverkocht");
        voorraad.appendChild(label);
      } else if (a.status === "vol") {
        voorraad.textContent = isPakket
          ? (EN ? "All bundles are reserved right now. If any become available, you’ll see them here within half an hour."
                : "Alle pakketten zijn nu gereserveerd. Komt er iets vrij, dan zie je dat hier binnen een half uur.")
          : (EN ? "All bottles are reserved right now. If any become available, you’ll see them here within half an hour."
                : "Alle flessen zijn nu gereserveerd. Komt er iets vrij, dan zie je dat hier binnen een half uur.");
      } else if (open && a.toon_aantal) {
        voorraad.classList.add("drop__voorraad--stip");
        voorraad.textContent = EN ? a.beschikbaar + stuks(a.beschikbaar) + " left" : "Nog " + a.beschikbaar + stuks(a.beschikbaar);
      }
      veld("bestel", kaart).hidden = !open;
      zetAantal(invoer.value);

      var regels = [];
      if (open && a.max) regels.push(EN ? "Up to " + a.max + stuks(a.max) + " per customer." : "Maximaal " + a.max + stuks(a.max) + " per klant.");
      if (open && a.open_tot) regels.push(EN ? "Available until " + moment(a.open_tot) + "." : "Te bestellen tot " + moment(a.open_tot) + ".");
      veld("regels", kaart).textContent = regels.join(" ");
      veld("regels", kaart).hidden = !regels.length;
      var levering = EN ? (a.levering_en || a.levering) : a.levering;
      veld("levering", kaart).textContent = levering ? (EN ? "Delivery: " : "Levering: ") + levering : "";
      veld("levering", kaart).hidden = !levering;

      var tekst = veld("tekst", kaart);
      tekst.textContent = "";
      alineas(tekst, EN ? a.tekst_en || a.tekst : a.tekst);
      tekst.hidden = !tekst.childNodes.length;

      var meer = veld("meer", kaart);
      meer.hidden = !a.slug;
      if (!meer.hidden) {
        meer.querySelector("a").href = producentLink(a);
        meer.querySelector("a").textContent = (EN ? "More about " : "Meer over ") + a.producent;
      }
    };

    veld("erin", kaart).addEventListener("click", function () {
      var knop = this;
      knop.disabled = true;
      // Eerst kijken of er nog genoeg is, dan pas in het mandje
      ophalen(aanbod.code)
        .then(function (a) {
          if (!a.naam) a = { status: "voorbij", code: aanbod.code, naam: aanbod.naam, wijn: aanbod.wijn, jaargang: aanbod.jaargang,
                             producent: aanbod.producent, slug: aanbod.slug, regio: aanbod.regio, foto: aanbod.foto };
          toon(a);
          if (a.status !== "open" || a.beschikbaar <= 0) return;
          var n = Math.min(parseInt(invoer.value, 10) || 1, maximum());
          document.dispatchEvent(new CustomEvent("vmv:wijn", { detail: { aanbod: a, aantal: n } }));
        })
        .catch(function () {
          veld("voorraad", kaart).textContent = EN ? "That didn’t work. Please try again." : "Dat lukte niet. Probeer het opnieuw.";
        })
        .finally(function () { knop.disabled = false; });
    });
    return toon;
  };

  var sjabloon = pagina.querySelector(".drop__wijn");
  var binnenkort = function (lijst) {
    var eerst = lijst.map(function (a) { return a.open_vanaf; }).sort()[0];
    veld("opent").textContent = EN ? "This drop opens on " + moment(eerst) + "." : "Deze drop gaat open op " + moment(eerst) + ".";
    toestand("binnenkort");
  };

  // Eén wijn: zoals altijd
  var enkel = function (a) {
    if (a.status === "onbekend") { toestand("onbekend"); return; }
    if (a.status === "binnenkort") { binnenkort([a]); return; }
    document.title = a.naam + " | VMV Wijnimport";
    kaartVan(sjabloon)(a);
    toestand("wijn");
  };

  // ---------- Twee of drie wijnen: een rij met de wijnen, en per wijn een eigen pagina ----------
  var el = function (tag, klasse, tekst) {
    var e = document.createElement(tag);
    if (klasse) e.className = klasse;
    if (tekst != null) e.textContent = tekst;
    return e;
  };
  var meer = function (lijst) {
    // Volgorde: eerst champagne, dan wit, rosé en rood; pakketten na de losse wijnen (goedkoopste eerst), en de wijnen in
    // een pakket op dezelfde manier (hun regio komt van hun eigen drop in de lijst)
    var regio = {};
    lijst.forEach(function (a) { if (a.code) regio[a.code] = a.regio; });
    var KLEUR = { wit: 0, rose: 1, rood: 2 };
    var plek = function (w) {
      if (w.soort === "pakket") return 8;
      // Coteaux Champenois komt uit de Champagne, maar is stille wijn: die telt bij wit, rosé en rood
      var bubbels = (w.regio || regio[w.code]) === "Champagne" && !/coteaux/i.test([w.wijn, w.naam, w.cuvee].join(" "));
      return (bubbels ? 0 : 4) + (w.kleur in KLEUR ? KLEUR[w.kleur] : 3);
    };
    var sorteer = function (rij) {
      return rij.map(function (w, i) { return { w: w, i: i }; })
        .sort(function (x, y) {
          // Pakketten onderling van goedkoop naar duur
          var prijs = x.w.soort === "pakket" && y.w.soort === "pakket" ? (Number(x.w.prijs) || 0) - (Number(y.w.prijs) || 0) : 0;
          return plek(x.w) - plek(y.w) || prijs || x.i - y.i;
        })
        .map(function (x) { return x.w; });
    };
    lijst = sorteer(lijst);
    lijst.forEach(function (a) { if (a.soort === "pakket" && a.inhoud) a.inhoud = sorteer(a.inhoud); });
    // Wijnen die alleen in een pakket zitten, krijgen geen eigen tabblad (hun tekst staat bij het pakket)
    var wijnen = lijst.filter(function (a) { return a.naam && a.los !== false; });
    if (!wijnen.length) {
      var later = lijst.filter(function (a) { return a.status === "binnenkort"; });
      if (later.length) binnenkort(later); else toestand("onbekend");
      return;
    }
    if (wijnen.length === 1) { enkel(wijnen[0]); return; }

    var kiezer = veld("kiezer"), panelen = veld("panelen");
    kiezer.textContent = ""; panelen.textContent = "";
    var tabs = [], vakken = [], gekozen = 0;
    // Op de telefoon: één wijn tegelijk, met pijltjes en "1 / 3" ernaast (de rij met wijnen is daar verborgen)
    var oud = veld("blader");
    if (oud) oud.remove();
    var blader = el("div", "drop__blader");
    blader.dataset.veld = "blader";
    var pijl = function (stap, label, pad) {
      var k = el("button", "fotoreeks__knop");
      k.type = "button";
      k.setAttribute("aria-label", label);
      k.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="' + pad + '" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>';
      k.addEventListener("click", function () {
        kies((gekozen + stap + wijnen.length) % wijnen.length);
        // Verderop gescrold: terug naar het begin van de nieuwe wijn
        if (panelen.getBoundingClientRect().top < 0) kiezer.parentNode.scrollIntoView({ block: "start" });
      });
      return k;
    };
    var teller = el("span", "fotoreeks__teller");
    teller.setAttribute("aria-live", "polite");
    blader.appendChild(pijl(-1, EN ? "Previous wine" : "Vorige wijn", "M15 5l-7 7 7 7"));
    blader.appendChild(teller);
    blader.appendChild(pijl(1, EN ? "Next wine" : "Volgende wijn", "M9 5l7 7-7 7"));
    kiezer.parentNode.insertBefore(blader, panelen);
    var kies = function (i, focus) {
      gekozen = i;
      teller.textContent = (i + 1) + " / " + wijnen.length;
      tabs.forEach(function (t, j) {
        t.setAttribute("aria-selected", j === i ? "true" : "false");
        t.tabIndex = j === i ? 0 : -1;
        vakken[j].hidden = j !== i;
      });
      if (focus) tabs[i].focus();
      document.title = (wijnen[i].soort === "pakket" && EN ? wijnen[i].pakket_en || wijnen[i].naam : wijnen[i].naam) + " | VMV Wijnimport";
    };
    wijnen.forEach(function (a, i) {
      var id = "drop-wijn-" + i;
      var tab = el("button", "drop__keuze");
      tab.type = "button";
      tab.id = id + "-tab";
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-controls", id);
      // Een pakket krijgt een stip per wijn erin
      var stippen = el("span", "drop__stippen");
      stippen.setAttribute("aria-hidden", "true");
      (a.soort === "pakket" ? (a.inhoud || []).map(function (w) { return w.kleur; }) : [a.kleur]).forEach(function (k) {
        stippen.appendChild(el("span", "drop__kleurstip drop__kleurstip--" + (k || "wit")));
      });
      tab.appendChild(stippen);
      var tekst = el("span", "drop__keuzetekst");
      tekst.appendChild(el("span", "drop__keuzenaam", a.soort === "pakket" ? (EN ? a.pakket_en || a.wijn : a.wijn) : (a.wijn || "") + (a.jaargang ? " " + a.jaargang : "")));
      var open = a.status === "open" && a.beschikbaar > 0;
      tekst.appendChild(el("span", "drop__keuzeklein", open ? euro(a.prijs)
        : a.status === "voorbij" ? (EN ? "Ended" : "Voorbij") : a.status === "vol" ? (EN ? "All reserved" : "Alles gereserveerd") : (EN ? "Sold out" : "Uitverkocht")));
      tab.appendChild(tekst);
      tab.addEventListener("click", function () { kies(i); tab.scrollIntoView({ block: "nearest", inline: "nearest" }); });
      // Pijltjestoetsen tussen de wijnen
      tab.addEventListener("keydown", function (e) {
        var stap = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (stap) { e.preventDefault(); kies((i + stap + wijnen.length) % wijnen.length, true); }
      });
      kiezer.appendChild(tab);
      tabs.push(tab);

      var vak = sjabloon.cloneNode(true);
      vak.removeAttribute("data-toestand");
      vak.id = id;
      vak.setAttribute("role", "tabpanel");
      vak.setAttribute("aria-labelledby", tab.id);
      vak.classList.add("drop__paneel");
      panelen.appendChild(vak);
      vakken.push(vak);
      kaartVan(vak)(a);
    });
    kies(0);
    toestand("samen");
  };

  // Eén code: die wijn, plus de andere wijnen van dezelfde drop (supabase/026). Meer codes in de link kan ook.
  Promise.all(codes.map(ophalen))
    .then(function (lijst) {
      var extra = [];
      lijst.forEach(function (a) {
        (a.samen || []).forEach(function (c) { if (codes.indexOf(c) < 0 && extra.indexOf(c) < 0) extra.push(c); });
      });
      if (lijst.length === 1 && !extra.length) { enkel(lijst[0]); return; }
      return Promise.all(extra.slice(0, MAX_SAMEN).map(ophalen)).then(function (rest) { meer(lijst.concat(rest)); });
    })
    .catch(function () {
      veld("opent").textContent = EN ? "We can’t load this drop right now. Please try again in a moment." : "We kunnen deze drop nu niet laden. Probeer het zo opnieuw.";
      toestand("binnenkort");
    });
});
