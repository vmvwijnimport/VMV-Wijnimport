// Backoffice, alleen voor VMV: bestellingen bevestigen (eventueel met andere aantallen), afkeuren
// en op geleverd zetten, aanvragen van horecazaken goedkeuren of afwijzen, en wijnen, prijzen,
// voorraad en instellingen beheren (supabase/012-wijnen-beheren.sql), en facturen maken in
// e-Boekhouden (supabase/018-eboekhouden.sql en de functie factuur).
// Je logt in met een beheerdersaccount. De database controleert bij alles of je beheerder bent
// (supabase/008-backoffice.sql); deze code toont alleen wat de database teruggeeft.
// Na bevestigen of afkeuren krijgt de klant automatisch een mail (supabase/006 en de functie bestelmail),
// na goedkeuren een welkomstmail.
(function () {
  var pagina = document.getElementById("beheer");
  if (!pagina) return;

  var toestanden = pagina.querySelectorAll("[data-toestand]");
  var toon = function (naam) {
    toestanden.forEach(function (t) { t.hidden = t.dataset.toestand !== naam; });
    // Ingelogd: de werkplek met de zijbalk over de hele breedte (stijl.css, .beheer--binnen)
    pagina.classList.toggle("beheer--binnen", naam === "backoffice");
  };
  var fout = function (tekst) { toon("fout"); pagina.querySelector("[data-toestand=fout]").textContent = tekst; };
  if (!window.supabase || !pagina.dataset.url || !pagina.dataset.sleutel) {
    fout("De backoffice is nu niet bereikbaar. Probeer het later opnieuw.");
    return;
  }
  var db = window.supabase.createClient(pagina.dataset.url, pagina.dataset.sleutel);

  var euro = function (n) { return "€" + Number(n).toLocaleString("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  var centen = function (n) { return Math.round(Number(n) * 100); };
  var datum = function (d, kort) {
    return new Date(d).toLocaleDateString("nl-NL", kort ? { day: "numeric", month: "short" } : { day: "numeric", month: "long", year: "numeric" });
  };
  var el = function (tag, klasse, tekst) {
    var e = document.createElement(tag);
    if (klasse) e.className = klasse;
    if (tekst != null) e.textContent = tekst;
    return e;
  };
  // Afleveradres als link naar Google Maps (opent op de telefoon de kaarten-app)
  var kaart = function (k) {
    var adres = k.straat + ", " + k.postcode + " " + k.plaats;
    var a = el("a", null, adres);
    a.href = "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(adres);
    a.target = "_blank"; a.rel = "noopener";
    return a;
  };
  var veld = function (naam) { return pagina.querySelector("[data-veld=" + naam + "]"); };
  var melding = function (plek, tekst, soort) {
    plek.className = "formulier__status" + (soort ? " " + soort : "");
    plek.textContent = tekst || "";
  };
  var vertaal = function (e) {
    var m = (e && e.message) || "";
    if (/invalid login credentials/i.test(m)) return "Je gebruikersnaam of wachtwoord klopt niet.";
    if (/rate limit|too many/i.test(m)) return "Te veel pogingen. Probeer het over een paar minuten opnieuw.";
    if (/geen toegang/i.test(m)) return "Dit account heeft geen toegang tot de backoffice.";
    // Meldingen uit de database (supabase/008) zijn al in gewoon Nederlands
    if (/afgehandeld|leveren|levert|geleverd|bestaat niet|aantal|drop|ongeldig|^vul |^kies /i.test(m)) return m.replace(/\.?$/, ".");
    return "Er ging iets mis. Probeer het opnieuw.";
  };

  var STATUS_BESTELLING = { ontvangen: "Nieuw", voorstel: "Voorstel", bevestigd: "Bevestigd", geleverd: "Geleverd", geannuleerd: "Afgekeurd" };
  var STATUS_KLANT = { in_afwachting: "Aanvraag", goedgekeurd: "Goedgekeurd", afgewezen: "Afgewezen" };
  var TYPE_ZAAK = { restaurant: "Restaurant", bar: "Bar", wijnbar: "Wijnbar", slijterij: "Slijterij", overig: "Overig" };

  // ---------- Gegevens ----------
  var data = { bestellingen: [], klanten: [], inst: null, producten: [], hedonist: [], nieuws: [], drops: [], dropBestellingen: [], dropKosten: null, allocaties: [], particulieren: [] };
  var laadAlles = function () {
    return Promise.all([
      db.from("bestellingen")
        .select("*, klanten(id, bedrijfsnaam, contactpersoon, email, telefoon, straat, postcode, plaats), bestelregels(*, producten(soort, prijs_ex))")
        .order("besteld_op", { ascending: false }).limit(1000),
      db.from("klanten").select("*").order("aangemaakt_op", { ascending: false }),
      db.from("instellingen").select("*").maybeSingle(),
      db.from("producten").select("*").order("volgorde").order("id"),
      db.from("hedonist_bestellingen").select("*").order("betaald_op", { ascending: false }),
      db.from("nieuwsbrieven").select("id, verstuurd_op, door, onderwerp, aantal").order("verstuurd_op", { ascending: false }),
      db.from("drops").select("*").order("open_vanaf", { ascending: false }),
      db.from("drop_bestellingen").select("id, status, aangemaakt_op, regels").neq("status", "vervallen"),
      db.from("drop_instellingen").select("*").maybeSingle(),
      db.from("drops").select("groep").limit(1),
      db.from("drops").select("soort").limit(1),
      db.from("allocaties").select("*, allocatie_ontvangers(*, allocatie_regels(*))").eq("verwijderd", false).order("aangemaakt_op", { ascending: false }),
      db.from("particulieren").select("*").order("aangemaakt_op", { ascending: false })
    ]).then(function (r) {
      // De Hedonist-tabel bestaat pas na supabase/015; zonder die tabel werkt de rest gewoon
      r.slice(0, 4).forEach(function (x) { if (x.error) throw x.error; });
      data.hedonist = r[4].error ? [] : r[4].data;
      data.nieuws = r[5].error ? [] : r[5].data;   // bestaat pas na supabase/016
      data.drops = r[6].error ? [] : r[6].data;    // bestaan pas na supabase/022
      data.dropBestellingen = r[7].error ? [] : r[7].data;
      data.dropKosten = r[8].error ? null : r[8].data;
      data.dropsKlaar = !r[6].error;
      data.dropGroep = !r[9].error;               // meer wijnen in één drop: pas na supabase/026
      data.dropPakket = !r[10].error;             // een pakket in een drop: pas na supabase/029
      data.allocaties = r[11].error ? [] : r[11].data;   // bestaan pas na supabase/032
      data.allocatiesKlaar = !r[11].error;
      data.particulieren = r[12].error ? [] : r[12].data;   // bestaan pas na supabase/034
      data.particulierenKlaar = !r[12].error;
      data.bestellingen = r[0].data;
      data.bestellingen.forEach(function (b) { b.bestelregels.sort(function (x, y) { return x.id - y.id; }); });
      data.klanten = r[1].data;
      data.inst = r[2].data;
      data.producten = r[3].data;
    });
  };
  // Open = nog te bevestigen: nieuw, of met een voorstel dat bij de klant ligt (supabase/020)
  var afgehandeld = function (b) { return b.status !== "ontvangen" && b.status !== "voorstel"; };
  // Wat er geleverd wordt (of is), en het bedrag daarvan
  var getoond = function (b, r) { return afgehandeld(b) && r.toegewezen != null ? r.toegewezen : r.aantal; };
  var totaalVan = function (b) {
    if (!afgehandeld(b) || b.status === "geannuleerd") return Number(b.totaal_ex);
    return b.bestelregels.reduce(function (som, r) { return som + Math.round(r.prijs_ex * 100) * getoond(b, r); }, 0) / 100;
  };

  // ---------- Inloggen en uitloggen ----------
  var inlog = document.getElementById("beheer-inlog");
  var controleer = function (invoer, tekst) {
    var f = document.getElementById(invoer.id + "-fout");
    var leeg = !invoer.value.trim();
    f.textContent = leeg ? tekst : "";
    f.hidden = !leeg;
    if (leeg) invoer.setAttribute("aria-invalid", "true"); else invoer.removeAttribute("aria-invalid");
    return !leeg;
  };
  inlog.addEventListener("submit", function (e) {
    e.preventDefault();
    var goed = controleer(inlog.email, "Vul je gebruikersnaam of e-mailadres in") & controleer(inlog.wachtwoord, "Vul je wachtwoord in");
    if (!goed) { inlog.querySelector("[aria-invalid=true]").focus(); return; }
    var knop = inlog.querySelector("button[type=submit]");
    var status = inlog.querySelector(".formulier__status");
    melding(status);
    knop.disabled = true; knop.textContent = "Inloggen…";
    // Een gebruikersnaam (zonder @): eerst het e-mailadres van die beheerder opzoeken (supabase/025)
    var naam = inlog.email.value.trim();
    var adres = naam.indexOf("@") >= 0 ? Promise.resolve(naam)
      : db.rpc("beheer_inlogadres", { gebruikersnaam: naam }).then(function (r) {
          if (r.error || !r.data) throw new Error("Invalid login credentials");
          return r.data;
        });
    adres
      .then(function (email) { return db.auth.signInWithPassword({ email: email, password: inlog.wachtwoord.value }); })
      .then(function (r) { if (r.error) throw r.error; inlog.reset(); return start(); })
      .catch(function (err) { melding(status, vertaal(err), "fout"); })
      .finally(function () { knop.disabled = false; knop.textContent = "Inloggen"; });
  });
  pagina.querySelectorAll("[data-actie=uitloggen]").forEach(function (k) {
    k.addEventListener("click", function () { db.auth.signOut().then(function () { toon("uit"); }); });
  });

  // ---------- Schermen (via het adres: #bestellingen, #klanten, #bestelling-12, #klant-…) ----------
  var schermen = pagina.querySelectorAll("[data-scherm]");
  var filter = { bestellingen: "ontvangen", klanten: "in_afwachting" };
  var startModus = null;
  var route = function () {
    melding(veld("lijstmelding"));
    var h = location.hash.slice(1) || "start";
    // Vanaf het startscherm: de webwinkel met alleen de bestellingen waarvan de factuur niet lukte
    if (h === "hedonist-factuur") { hfilter = "factuur"; h = "hedonist"; }
    var m = /^(bestelling|klant|wijn|lijst)-(.+)$/.exec(h);
    // #prijslijst (en het oude #wijnen) is het overzicht van de wijnen met hun prijzen
    var scherm = m ? m[1] : h === "prijslijst" || h === "wijnen" ? "wijnen" : (["start", "klanten", "overzicht", "kopers", "bezoekers", "factuur", "inkoop", "hedonist", "drops", "nieuwsmail", "allocaties", "particulieren", "koppelen"].indexOf(h) >= 0 ? h : "bestellingen");
    schermen.forEach(function (s) { s.hidden = s.dataset.scherm !== scherm; });
    var tab = scherm === "klant" || scherm === "klanten" ? "klanten" : ["wijn", "wijnen", "lijst", "koppelen"].indexOf(scherm) >= 0 ? "prijslijst" : ["start", "overzicht", "kopers", "bezoekers", "factuur", "inkoop", "hedonist", "drops", "nieuwsmail", "allocaties", "particulieren"].indexOf(scherm) >= 0 ? scherm : "bestellingen";
    // Bij afdrukken alleen de prijslijst (zie stijl.css, @media print)
    document.body.classList.toggle("drukt-prijslijst", scherm === "lijst");
    pagina.querySelectorAll("[data-tab]").forEach(function (a) {
      if (a.dataset.tab === tab) {
        a.setAttribute("aria-current", "page");
        veld("schermkop").textContent = a.firstChild.textContent.trim();
      } else a.removeAttribute("aria-current");
    });
    var uur = new Date().getHours(), wie = veld("naam").textContent;
    veld("groet").textContent = scherm === "start"
      ? new Date().toLocaleDateString("nl-NL", { weekday: "long", day: "numeric", month: "long" })
      : (uur < 12 ? "Goedemorgen" : uur < 18 ? "Goedemiddag" : "Goedenavond") + (wie ? " " + wie : "");
    if (scherm === "start") veld("schermkop").textContent = "Welkom" + (wie ? " " + wie : "");
    veld("samenvatting").hidden = scherm === "start";
    if (scherm === "bestellingen" || scherm === "klanten") toonLijst(scherm);
    if (scherm === "bestelling") toonBestelling(Number(m[2]));
    if (scherm === "klant") toonKlant(m[2]);
    if (scherm === "wijnen") toonWijnen();
    if (scherm === "wijn") toonWijn(m[2]);
    if (scherm === "overzicht") toonOverzicht();
    if (scherm === "kopers") toonKopers();
    if (scherm === "bezoekers") toonBezoekers();
    if (scherm === "factuur") toonLosFactuur();
    if (scherm === "inkoop") toonInkoop();
    if (scherm === "hedonist") toonHedonist();
    if (scherm === "drops") toonDrops();
    if (scherm === "start") toonStart();
    if (scherm === "nieuwsmail") toonNieuws();
    if (scherm === "allocaties") toonAllocaties();
    if (scherm === "particulieren") toonParticulieren();
    if (scherm === "koppelen") toonKoppelen();
    if (scherm === "lijst") { lijstsoort = m[2] === "particulier" ? "particulier" : "horeca"; toonPrijslijst(); }
  };
  window.addEventListener("hashchange", function () { route(); window.scrollTo(0, 0); });

  var tellers = function () {
    var nieuw = data.bestellingen.filter(function (b) { return b.status === "ontvangen"; }).length;
    var aanvragen = data.klanten.filter(function (k) { return k.status === "in_afwachting"; }).length;
    // In de zijbalk alleen het getal; bovenaan in woorden wat er te doen is
    pagina.querySelector("[data-teller=bestellingen]").textContent = nieuw || "";
    pagina.querySelector("[data-teller=klanten]").textContent = aanvragen || "";
    var teLeveren = data.hedonist.filter(function (h) { return h.status === "te_leveren"; }).length;
    pagina.querySelector("[data-teller=hedonist]").textContent = teLeveren || "";
    // Allocaties: hoeveel er nog open staan
    var alOpenTel = data.allocaties.filter(function (a) { return !a.gesloten && new Date(a.reageer_voor) > new Date(); }).length;
    pagina.querySelector("[data-teller=allocaties]").textContent = alOpenTel || "";
    var tedoen = [];
    if (nieuw) tedoen.push(nieuw + (nieuw === 1 ? " nieuwe bestelling" : " nieuwe bestellingen"));
    if (teLeveren) tedoen.push(teLeveren + " uit de webwinkel te leveren");
    if (aanvragen) tedoen.push(aanvragen + (aanvragen === 1 ? " aanvraag" : " aanvragen") + " van horeca");
    var pAanvragen = data.particulieren.filter(function (p) { return p.status === "in_afwachting"; }).length;
    pagina.querySelector("[data-teller=particulieren]").textContent = pAanvragen || "";
    if (pAanvragen) tedoen.push(pAanvragen + (pAanvragen === 1 ? " aanvraag" : " aanvragen") + " van particulieren");
    veld("samenvatting").textContent = tedoen.length ? "Te doen: " + tedoen.join(", ") : "Er wacht niets op je";
  };

  // ---------- Lijsten ----------
  pagina.querySelectorAll("[data-scherm=bestellingen], [data-scherm=klanten]").forEach(function (scherm) {
    var soort = scherm.dataset.scherm;
    scherm.querySelectorAll("[data-filter]").forEach(function (k) {
      k.addEventListener("click", function () { filter[soort] = k.dataset.filter; toonLijst(soort); });
    });
  });

  var rijBestelling = function (b) {
    var a = el("a", "beheer__rij");
    a.href = "#bestelling-" + b.id;
    var c1 = el("span", "beheer__cel");
    c1.appendChild(el("strong", null, b.bestelnummer));
    c1.appendChild(el("small", null, datum(b.besteld_op, true)));
    var c2 = el("span", "beheer__cel");
    c2.appendChild(el("span", null, b.klanten ? b.klanten.bedrijfsnaam : "Onbekende klant"));
    var stuks = b.bestelregels.reduce(function (s, r) { return s + getoond(b, r); }, 0);
    var wijnen = b.bestelregels.length + (b.bestelregels.length === 1 ? " wijn" : " wijnen") + ", " + stuks + " stuks";
    // Bij bevestigde bestellingen het afleveradres, om de leveringen te plannen
    if (b.status === "bevestigd" && b.klanten) {
      c2.appendChild(el("small", "beheer__adres", b.klanten.straat + ", " + b.klanten.postcode + " " + b.klanten.plaats));
    }
    c2.appendChild(el("small", null, wijnen));
    var c3 = el("span", "beheer__cel beheer__labels");
    if (b.spoed && (b.status === "ontvangen" || b.status === "bevestigd")) c3.appendChild(el("span", "label label--spoed", "Spoed"));
    if (b.bevat_aanvraag && b.status === "ontvangen") c3.appendChild(el("span", "label", "Allocatie"));
    if (b.status === "ontvangen" && b.voorstel_reactie === "afgewezen") c3.appendChild(el("span", "label label--spoed", "Klant niet akkoord"));
    c3.appendChild(el("span", "label label--" + b.status, STATUS_BESTELLING[b.status] || b.status));
    a.appendChild(c1); a.appendChild(c2); a.appendChild(c3);
    a.appendChild(el("span", "beheer__cel beheer__bedrag", euro(totaalVan(b))));
    return a;
  };
  var rijKlant = function (k) {
    var a = el("a", "beheer__rij beheer__rij--klant");
    a.href = "#klant-" + k.id;
    var c1 = el("span", "beheer__cel");
    c1.appendChild(el("strong", null, k.bedrijfsnaam));
    c1.appendChild(el("small", null, k.contactpersoon + ", " + k.plaats));
    var c2 = el("span", "beheer__cel");
    c2.appendChild(el("span", null, TYPE_ZAAK[k.type_zaak] || k.type_zaak));
    c2.appendChild(el("small", null, "aangevraagd " + datum(k.aangemaakt_op, true)));
    var c3 = el("span", "beheer__cel beheer__labels");
    c3.appendChild(el("span", "label label--" + k.status, STATUS_KLANT[k.status] || k.status));
    a.appendChild(c1); a.appendChild(c2); a.appendChild(c3);
    return a;
  };

  var toonLijst = function (soort) {
    var scherm = pagina.querySelector("[data-scherm=" + soort + "]");
    var alle = data[soort];
    var namen = soort === "bestellingen" ? STATUS_BESTELLING : STATUS_KLANT;
    // Bij "Nieuw" staan ook de bestellingen met een voorstel dat nog bij de klant ligt
    var past = function (x, f) { return !f || x.status === f || (f === "ontvangen" && x.status === "voorstel"); };
    scherm.querySelectorAll("[data-filter]").forEach(function (k) {
      var f = k.dataset.filter;
      var n = alle.filter(function (x) { return past(x, f); }).length;
      var naam = f ? (soort === "klanten" && f === "in_afwachting" ? "Aanvragen" : namen[f]) : "Alle";
      k.textContent = naam + " (" + n + ")";
      k.setAttribute("aria-pressed", f === filter[soort] ? "true" : "false");
    });
    var lijst = scherm.querySelector("[data-lijst]");
    lijst.textContent = "";
    var gekozen = alle.filter(function (x) { return past(x, filter[soort]); });
    // Te leveren bestellingen op postcode, zodat bestellingen in dezelfde buurt bij elkaar staan
    var opPostcode = soort === "bestellingen" && filter.bestellingen === "bevestigd";
    if (opPostcode) {
      var pc = function (b) { return b.klanten ? b.klanten.postcode.replace(/\s/g, "").toUpperCase() : "~"; };
      gekozen = gekozen.slice().sort(function (x, y) { return pc(x) < pc(y) ? -1 : pc(x) > pc(y) ? 1 : x.id - y.id; });
    }
    var uitleg = scherm.querySelector("[data-uitleg]");
    if (uitleg) uitleg.hidden = !opPostcode || !gekozen.length;
    gekozen.forEach(function (x) {
      var li = el("li");
      li.appendChild(soort === "bestellingen" ? rijBestelling(x) : rijKlant(x));
      lijst.appendChild(li);
    });
    var leeg = scherm.querySelector("[data-leeg]");
    leeg.hidden = gekozen.length > 0;
    leeg.textContent = soort === "bestellingen"
      ? (filter.bestellingen === "ontvangen" ? "Er zijn geen nieuwe bestellingen. Alles is afgehandeld." : "Geen bestellingen.")
      : (filter.klanten === "in_afwachting" ? "Er zijn geen nieuwe aanvragen." : "Geen klanten.");
  };

  // ---------- Eén bestelling ----------
  var bestelling = null;
  var modus = "bevestigen";
  var lijstRegels = pagina.querySelector(".beheer__regels");
  var form = document.getElementById("beheerformulier");
  var geleverdForm = document.getElementById("geleverdformulier");
  var verwijderForm = document.getElementById("verwijderformulier");
  var keuze = pagina.querySelector(".beheer__keuze");

  var TEKST = {
    bevestigen: {
      uitleg: "Je levert alles zoals besteld. De klant krijgt een bevestigingsmail.",
      label: "Bericht aan de klant", toelichting: "Komt in de bevestigingsmail, bijvoorbeeld de leverdag.",
      knop: "Bestelling bevestigen"
    },
    wijzigen: {
      uitleg: "Vul per wijn in hoeveel je levert (0 = niet leverbaar). Is een wijn op, vervang hem dan door een andere wijn. Al overlegd met de klant? Bevestig dan meteen. Anders stuur je het als voorstel: de klant geeft eerst akkoord in het portaal.",
      label: "Bericht aan de klant", toelichting: "Komt in de mail, bijvoorbeeld waarom je minder levert of de leverdag.",
      knop: "Bevestigen met wijziging"
    },
    afkeuren: {
      uitleg: "De bestelling gaat niet door. De klant krijgt een mail dat we de bestelling niet kunnen leveren.",
      label: "Reden voor de klant", toelichting: "Komt in de mail aan de klant.",
      knop: "Bestelling afkeuren"
    }
  };

  var leveren = function (r) {
    if (afgehandeld(bestelling)) return getoond(bestelling, r);
    if (modus !== "wijzigen") return r.aantal;
    var invoer = lijstRegels.querySelector("[data-regel='" + r.id + "']");
    var n = invoer ? parseInt(invoer.value, 10) : r.aantal;
    return isNaN(n) ? 0 : Math.max(0, Math.min(r.aantal, n));
  };
  // Prijs per stuk bij het aantal dat je levert. De korting vervalt als dat aantal er geen recht meer
  // op geeft: schenkkorting vanaf schenk_vanaf flessen, staffelprijs vanaf glas_staffel_vanaf glazen.
  // De database rekent bij het bevestigen precies zo (supabase/007-korting-bij-bevestigen.sql).
  var isGlas = function (r) { return !!(r.producten && r.producten.soort === "glas"); };
  var isStaffel = function (r) { return isGlas(r) && centen(r.prijs_ex) === centen(data.inst.glas_staffel_prijs_ex); };
  var prijsNormaal = function (r) {
    var p = r.producten, k = Number(r.korting_pct);
    if (isGlas(r)) return Number(p.prijs_ex);
    if (!(k > 0)) return Number(r.prijs_ex);
    if (p && centen(p.prijs_ex * (1 - k / 100)) === centen(r.prijs_ex)) return Number(p.prijs_ex);
    return centen(r.prijs_ex / (1 - k / 100)) / 100;
  };
  var glazen = function () {
    return bestelling.bestelregels.reduce(function (som, r) { return som + (isGlas(r) ? leveren(r) : 0); }, 0);
  };
  var vervalt = function (r, n) {
    if (afgehandeld(bestelling) || modus === "afkeuren") return "";
    if (isStaffel(r) && glazen() < data.inst.glas_staffel_vanaf) return "geen staffelprijs meer (minder dan " + data.inst.glas_staffel_vanaf + " glazen)";
    if (r.korting_pct > 0 && n < data.inst.schenk_vanaf) return "geen schenkkorting meer (minder dan " + data.inst.schenk_vanaf + " flessen)";
    return "";
  };
  var bedrag = function (r, n) {
    if (afgehandeld(bestelling)) return Math.round(r.prijs_ex * 100) * n / 100;
    var weg = vervalt(r, n);
    if (!weg && n === r.aantal) return Number(r.regel_ex);
    return Math.round((weg ? prijsNormaal(r) : r.prijs_ex) * 100) * n / 100;
  };

  // Vervangende wijnen per regel: {product_id, aantal, prijs: "eigen" | "zelfde"} (supabase/020)
  var vervang = {};
  var levWaarde = {};   // ingevulde aantallen, zodat ze blijven staan als de regels opnieuw worden getekend
  var product = function (id) { return data.producten.filter(function (p) { return p.id === Number(id); })[0]; };
  var vervangPrijs = function (r, v) {
    if (v.prijs === "zelfde") return Number(r.prijs_ex);
    var p = product(v.product_id);
    return p ? Number(p.prijs_ex) : 0;
  };
  var vervangingen = function () {
    if (modus !== "wijzigen") return [];
    return Object.keys(vervang).map(function (id) {
      var v = vervang[id];
      return v.product_id ? { id: Number(id), product_id: Number(v.product_id), aantal: v.aantal, prijs: v.prijs } : null;
    }).filter(Boolean);
  };

  var totalen = function () {
    var c = 0;
    vervangingen().forEach(function (v) {
      var r = bestelling.bestelregels.filter(function (x) { return x.id === v.id; })[0];
      var b = Math.round(vervangPrijs(r, v) * 100) * v.aantal;
      c += b;
      var cel = lijstRegels.querySelector("[data-vervangbedrag='" + v.id + "']");
      if (cel) cel.textContent = euro(b / 100);
    });
    bestelling.bestelregels.forEach(function (r) {
      var n = leveren(r), b = bedrag(r, n);
      c += Math.round(b * 100);
      var cel = lijstRegels.querySelector("[data-bedrag='" + r.id + "']");
      if (cel) cel.textContent = euro(b);
      var noot = lijstRegels.querySelector("[data-vervalt='" + r.id + "']");
      if (noot) noot.textContent = vervalt(r, n);
    });
    var btw = Math.round(c * 0.21);
    pagina.querySelector("[data-totaal=ex]").textContent = euro(c / 100);
    pagina.querySelector("[data-totaal=btw]").textContent = euro(btw / 100);
    pagina.querySelector("[data-totaal=incl]").textContent = euro((c + btw) / 100);
  };

  var toonRegels = function () {
    lijstRegels.textContent = "";
    var klaar = afgehandeld(bestelling);
    var weg = modus === "afkeuren" || bestelling.status === "geannuleerd";
    bestelling.bestelregels.forEach(function (r) {
      var li = el("li", "beheer__regel" + (weg ? " beheer__regel--weg" : ""));
      var tekst = el("span", "beheer__tekst");
      var n = getoond(bestelling, r);
      tekst.appendChild(el("span", null, (modus === "wijzigen" && !klaar ? "" : n + " × ") + r.omschrijving));
      var extra = [];
      if (r.korting_pct > 0) extra.push(String(r.korting_pct).replace(".", ",") + "% schenkkorting");
      if (r.allocatie) extra.push("op allocatie");
      var origineel = r.vervangt && bestelling.bestelregels.filter(function (x) { return x.id === r.vervangt; })[0];
      var vervanger = bestelling.bestelregels.filter(function (x) { return x.vervangt === r.id; })[0];
      if (origineel) extra.push("in plaats van " + origineel.omschrijving);
      else if ((modus === "wijzigen" && !klaar) || (klaar && n !== r.aantal)) extra.push("besteld: " + r.aantal);
      if (vervanger) extra.push("vervangen door " + vervanger.omschrijving);
      if (extra.length) tekst.appendChild(el("small", null, extra.join(", ")));
      var noot = el("small", "beheer__vervalt");
      noot.dataset.vervalt = r.id;
      tekst.appendChild(noot);
      li.appendChild(tekst);

      var vak = el("span", "beheer__leveren");
      if (modus === "wijzigen" && !klaar) {
        var label = el("label", "visueel-verborgen", "Aantal leveren: " + r.omschrijving);
        label.htmlFor = "leveren-" + r.id;
        var invoer = el("input", "beheer__invoer");
        invoer.type = "number"; invoer.min = "0"; invoer.max = String(r.aantal); invoer.inputMode = "numeric";
        invoer.id = "leveren-" + r.id;
        invoer.dataset.regel = r.id;
        invoer.value = levWaarde[r.id] != null ? levWaarde[r.id] : r.aantal;
        invoer.addEventListener("input", function () { levWaarde[r.id] = invoer.value; totalen(); });
        vak.appendChild(label);
        vak.appendChild(invoer);
        vak.appendChild(el("span", "beheer__van", "van " + r.aantal));
      }
      li.appendChild(vak);
      var bed = el("span", "beheer__bedrag");
      bed.dataset.bedrag = r.id;
      li.appendChild(bed);
      if (modus === "wijzigen" && !klaar) li.appendChild(vervangVak(r));
      lijstRegels.appendChild(li);
    });
    totalen();
  };

  // Een wijn vervangen door een andere wijn: keuze, aantal en welke prijs
  var vervangVak = function (r) {
    var vak = el("div", "beheer__vervang");
    var v = vervang[r.id];
    var open = el("button", "bestel__terug", v ? "Niet vervangen" : "Vervangen door een andere wijn");
    open.type = "button";
    open.addEventListener("click", function () {
      if (vervang[r.id]) delete vervang[r.id];
      else {
        vervang[r.id] = { product_id: "", aantal: r.aantal, prijs: "eigen" };
        // Meestal is de wijn op: dan niets van de bestelde wijn leveren
        if (levWaarde[r.id] == null || Number(levWaarde[r.id]) === r.aantal) levWaarde[r.id] = 0;
      }
      toonRegels();
      var keuzeVeld = lijstRegels.querySelector("#vervang-" + r.id);
      if (keuzeVeld) keuzeVeld.focus();
    });
    vak.appendChild(open);
    if (!v) return vak;

    var rij = el("div", "beheer__vervangrij");
    var kv = el("div", "veld");
    var kl = el("label", null, "Vervangen door");
    var keuzeLijst = el("select");
    keuzeLijst.id = "vervang-" + r.id;
    kl.htmlFor = keuzeLijst.id;
    var leeg = el("option", null, "Kies een wijn");
    leeg.value = "";
    keuzeLijst.appendChild(leeg);
    var groepen = {};
    data.producten
      .filter(function (p) { return p.soort === "wijn" && p.id !== r.product_id && p.actief !== false; })
      .slice().sort(function (a, b) { return a.producent.localeCompare(b.producent, "nl") || a.naam.localeCompare(b.naam, "nl"); })
      .forEach(function (p) {
        if (!groepen[p.producent]) { groepen[p.producent] = el("optgroup"); groepen[p.producent].label = p.producent; keuzeLijst.appendChild(groepen[p.producent]); }
        var o = el("option", null, p.producent + ", " + [p.naam, p.jaargang].filter(Boolean).join(" ") +
          (p.beschikbaarheid === "uitverkocht" ? " (uitverkocht)" : "") + " · " + euro(p.prijs_ex));
        o.value = p.id;
        groepen[p.producent].appendChild(o);
      });
    keuzeLijst.value = v.product_id;
    keuzeLijst.addEventListener("change", function () { v.product_id = keuzeLijst.value; toonRegels(); });
    kv.appendChild(kl); kv.appendChild(keuzeLijst);

    var av = el("div", "veld");
    var al = el("label", null, "Aantal");
    var aantal = el("input", "beheer__invoer");
    aantal.type = "number"; aantal.min = "1"; aantal.inputMode = "numeric";
    aantal.id = "vervang-aantal-" + r.id;
    al.htmlFor = aantal.id;
    aantal.value = v.aantal;
    aantal.addEventListener("input", function () { v.aantal = Math.max(1, parseInt(aantal.value, 10) || 1); totalen(); });
    av.appendChild(al); av.appendChild(aantal);

    var pv = el("fieldset", "beheer__vervangprijs");
    pv.appendChild(el("legend", null, "Prijs per stuk"));
    var p = product(v.product_id);
    [["eigen", "van deze wijn" + (p ? " (" + euro(p.prijs_ex) + ")" : "")], ["zelfde", "van de bestelde wijn (" + euro(r.prijs_ex) + ")"]].forEach(function (o) {
      var l = el("label", "akkoord");
      var i = el("input");
      i.type = "radio"; i.name = "vervang-prijs-" + r.id; i.value = o[0]; i.checked = v.prijs === o[0];
      i.addEventListener("change", function () { v.prijs = o[0]; totalen(); });
      l.appendChild(i);
      l.appendChild(document.createTextNode(" " + o[1]));
      pv.appendChild(l);
    });
    var bed = el("span", "beheer__bedrag");
    bed.dataset.vervangbedrag = r.id;
    rij.appendChild(kv); rij.appendChild(av); rij.appendChild(pv); rij.appendChild(bed);
    vak.appendChild(rij);
    return vak;
  };

  var knoppen = pagina.querySelectorAll("[data-modus]");
  var kiesModus = function (nieuw) {
    modus = nieuw;
    knoppen.forEach(function (k) { k.setAttribute("aria-pressed", k.dataset.modus === modus ? "true" : "false"); });
    var t = TEKST[modus];
    veld("uitleg").textContent = t.uitleg;
    veld("berichtlabel").firstChild.textContent = t.label + " ";
    veld("berichtuitleg").textContent = t.toelichting;
    veld("knop").textContent = t.knop;
    veld("voorstelknop").hidden = modus !== "wijzigen";
    melding(form.querySelector(".formulier__status"));
    toonRegels();
  };
  knoppen.forEach(function (k) { k.addEventListener("click", function () { kiesModus(k.dataset.modus); }); });

  var STATUSTEKST = {
    bevestigd: "Bevestigd. Is de bestelling bezorgd, zet hem dan hieronder op geleverd.",
    geleverd: "Geleverd. Er hoeft niets meer te gebeuren.",
    geannuleerd: "Afgekeurd. Er hoeft niets meer te gebeuren."
  };
  var naMelding = "";   // melding na een actie, getoond boven de bijgewerkte bestelling of klant

  var toonBestelling = function (id) {
    bestelling = data.bestellingen.filter(function (b) { return b.id === id; })[0];
    if (!bestelling) {
      veld("nummer").textContent = "Deze bestelling bestaat niet (meer).";
      [keuze, form, geleverdForm, factuurBlok, veld("uitleg"), veld("status")].forEach(function (x) { x.hidden = true; });
      lijstRegels.textContent = "";
      return;
    }
    var b = bestelling, k = b.klanten || {};
    veld("nummer").textContent = b.bestelnummer + " van " + (k.bedrijfsnaam || "onbekende klant");
    var dl = veld("klant");
    dl.textContent = "";
    [
      ["Zaak", k.bedrijfsnaam], ["Contact", k.contactpersoon], ["Telefoon", k.telefoon], ["E-mail", k.email],
      ["Afleveradres", k.straat ? kaart(k) : ""],
      ["Besteld op", datum(b.besteld_op)],
      ["Spoed", b.spoed ? "Ja" : ""], ["Opmerking", b.opmerking || ""],
      [b.status === "geannuleerd" ? "Reden aan de klant" : "Bericht aan de klant", afgehandeld(b) ? b.bericht_klant || "" : ""]
    ].forEach(function (p) {
      if (!p[1]) return;
      var rij = el("div");
      rij.appendChild(el("dt", null, p[0]));
      var dd = el("dd");
      if (typeof p[1] === "string") dd.textContent = p[1]; else dd.appendChild(p[1]);
      rij.appendChild(dd);
      dl.appendChild(rij);
    });
    veld("klantlink").href = "#klant-" + b.klant_id;

    var klaar = afgehandeld(b);
    keuze.hidden = klaar;
    form.hidden = klaar;
    veld("uitleg").hidden = klaar;
    vervang = {};
    levWaarde = {};
    // Een voorstel dat bij de klant ligt, of dat de klant heeft afgewezen
    var voorstelTekst = "";
    if (b.voorstel && (b.status === "voorstel" || b.voorstel_reactie === "afgewezen")) {
      var wijz = (b.voorstel.wijzigingen || []).map(function (w) {
        return w.omschrijving + ": " + (w.leveren === 0 ? "niet leveren" : w.leveren < w.besteld ? w.leveren + " van " + w.besteld : "alles") +
          (w.vervangen_door ? ", vervangen door " + w.vervangen_aantal + " × " + w.vervangen_door + " (" + euro(w.vervangen_prijs_ex) + ")" : "");
      }).join("; ");
      voorstelTekst = (b.status === "voorstel"
        ? "Voorstel verstuurd op " + datum(b.voorstel_op) + ". Dit wacht op akkoord van de klant. Heb je het al overlegd, dan kun je de bestelling ook zelf bevestigen, wijzigen of afkeuren."
        : "De klant ging niet akkoord met je voorstel van " + datum(b.voorstel_op) + ". Neem contact op, en bevestig, wijzig of keur de bestelling daarna af.") +
        (wijz ? " Voorstel: " + wijz + "." : "");
    }
    veld("status").hidden = !klaar && !voorstelTekst;
    if (!klaar) veld("status").textContent = voorstelTekst;
    geleverdForm.hidden = b.status !== "bevestigd";
    melding(geleverdForm.querySelector(".formulier__status"));
    melding(verwijderForm.querySelector(".formulier__status"));
    toonFactuur(b);
    var vk = verwijderForm.querySelector("button[type=submit]");
    vk.textContent = "Bestelling verwijderen";
    delete vk.dataset.zeker;
    form.reset();
    if (klaar) {
      veld("status").textContent = naMelding || STATUSTEKST[b.status] || "";
      modus = "bevestigen";
      toonRegels();
    } else {
      kiesModus(startModus || "bevestigen");
    }
    startModus = null;
    naMelding = "";
    veld("nummer").focus({ preventScroll: true });
  };

  var bezig = function (knop, tekst) {
    if (tekst) { knop.dataset.tekst = knop.textContent; knop.textContent = tekst; knop.disabled = true; return; }
    if (knop.dataset.tekst) knop.textContent = knop.dataset.tekst;
    delete knop.dataset.tekst;
    knop.disabled = false;
  };
  // Na een actie: alles opnieuw laden en dezelfde bestelling of klant tonen, met een melding
  var vernieuw = function (tekst) {
    return laadAlles().then(function () { naMelding = tekst; tellers(); route(); });
  };

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var status = form.querySelector(".formulier__status");
    var voorstel = !!(e.submitter && e.submitter.value === "voorstel");
    var knop = voorstel ? veld("voorstelknop") : veld("knop");
    var bericht = form.bericht.value.trim() || null;
    var b = bestelling, naam = (b.klanten || {}).bedrijfsnaam || "De klant";
    var verzoek;
    if (modus === "afkeuren") {
      verzoek = db.rpc("beheer_afkeur", { bestelling: b.id, bericht: bericht });
    } else {
      var regels = b.bestelregels.map(function (r) { return { id: r.id, leveren: leveren(r) }; });
      var verv = vervangingen();
      if (modus === "wijzigen" && Object.keys(vervang).some(function (id) { return !vervang[id].product_id; })) {
        melding(status, "Kies bij elke vervanging een wijn, of klik op Niet vervangen.", "fout");
        return;
      }
      if (regels.every(function (x) { return x.leveren === 0; }) && !verv.length) {
        melding(status, "Je levert niets. Kies Afkeuren als de bestelling niet doorgaat.", "fout");
        return;
      }
      verzoek = db.rpc("beheer_bevestig", { bestelling: b.id, leveren: regels, bericht: bericht, vervangen: verv, voorstel: voorstel });
    }
    var afkeuren = modus === "afkeuren";
    melding(status);
    bezig(knop, "Bezig…");
    verzoek
      .then(function (r) {
        if (r.error) throw r.error;
        bezig(knop);
        return vernieuw(afkeuren
          ? "Afgekeurd. " + naam + " krijgt automatisch een mail dat de bestelling niet doorgaat."
          : voorstel ? "Voorstel verstuurd. " + naam + " krijgt een mail en geeft akkoord in het portaal. Daarna krijg je een mail."
          : "Bevestigd. " + naam + " krijgt automatisch een bevestigingsmail. De factuur maak je hieronder.");
      })
      .catch(function (err) { bezig(knop); melding(status, vertaal(err), "fout"); });
  });

  geleverdForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var status = geleverdForm.querySelector(".formulier__status");
    var knop = geleverdForm.querySelector("button[type=submit]");
    melding(status);
    bezig(knop, "Bezig…");
    db.rpc("beheer_geleverd", { bestelling: bestelling.id })
      .then(function (r) { if (r.error) throw r.error; bezig(knop); return vernieuw("Op geleverd gezet."); })
      .catch(function (err) { bezig(knop); melding(status, vertaal(err), "fout"); });
  });

  // Verwijderen: eerst nogmaals klikken ter controle
  verwijderForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var status = verwijderForm.querySelector(".formulier__status");
    var knop = verwijderForm.querySelector("button[type=submit]");
    if (!knop.dataset.zeker) {
      knop.dataset.zeker = "1";
      knop.textContent = "Zeker weten? Klik nogmaals om te verwijderen";
      return;
    }
    var nummer = bestelling.bestelnummer;
    melding(status);
    bezig(knop, "Bezig…");
    db.rpc("beheer_verwijder", { bestelling: bestelling.id })
      .then(function (r) {
        if (r.error) throw r.error;
        bezig(knop);
        return laadAlles().then(function () {
          tellers();
          history.replaceState(null, "", "#bestellingen");
          route();
          melding(veld("lijstmelding"), "Bestelling " + nummer + " is verwijderd.", "goed");
        });
      })
      .catch(function (err) { bezig(knop); melding(status, vertaal(err), "fout"); });
  });

  // ---------- Factuur in e-Boekhouden (supabase/018 en de functie factuur) ----------
  // Een foutmelding van de functie zelf tonen we zoals hij is
  var factuurFunctie = function (body) {
    return db.functions.invoke("factuur", { body: body }).then(function (r) {
      if (!r.error) return r.data;
      var ctx = r.error.context;
      return (ctx && ctx.json ? ctx.json() : Promise.reject(r.error)).catch(function () { return null; }).then(function (j) {
        throw new Error((j && j.fout) || "De koppeling met e-Boekhouden is nu niet bereikbaar. Probeer het later opnieuw.");
      });
    });
  };
  var foutTekst = function (err) { return (err && err.message) || "Er ging iets mis. Probeer het opnieuw."; };

  // ---------- Verzendlabel via MyParcel (supabase/036 en de functie verzendlabel) ----------
  var labelFunctie = function (body) {
    return db.functions.invoke("verzendlabel", { body: body }).then(function (r) {
      if (!r.error) return r.data;
      var ctx = r.error.context;
      return (ctx && ctx.json ? ctx.json() : Promise.reject(r.error)).catch(function () { return null; }).then(function (j) {
        throw new Error((j && j.fout) || "MyParcel is nu niet bereikbaar. Probeer het later opnieuw.");
      });
    });
  };
  // De pdf (base64) openen in het venster dat bij de klik al is geopend; lukt dat niet, dan downloaden
  var toonPdf = function (pdf, naam, venster) {
    var bytes = atob(pdf), rij = new Uint8Array(bytes.length);
    for (var i = 0; i < bytes.length; i++) rij[i] = bytes.charCodeAt(i);
    var url = URL.createObjectURL(new Blob([rij], { type: "application/pdf" }));
    if (venster && !venster.closed) { venster.location.href = url; return; }
    var a = el("a"); a.href = url; a.download = naam; document.body.appendChild(a); a.click(); a.remove();
  };

  // ---------- Wie kocht wat: klanten per cuvée uit de facturen in e-Boekhouden ----------
  var toonKopers = function () {
    var keuze = document.getElementById("ko-producent");
    if (keuze.options.length) return;
    var namen = [];
    data.producten.forEach(function (p) { if (p.soort !== "glas" && namen.indexOf(p.producent) < 0) namen.push(p.producent); });
    namen.sort(function (a, b) { return a.localeCompare(b, "nl"); }).forEach(function (n) { keuze.appendChild(new Option(n, n)); });
  };
  // De laatste uitkomst bewaren, zodat de keuze "alleen zakelijk" zonder opnieuw zoeken werkt
  var kopersUitkomst = null;
  var toonKopersUitkomst = function () {
    var r = kopersUitkomst, uit = veld("koperuitkomst");
    uit.textContent = "";
    if (!r) return;
    var zakelijk = document.getElementById("ko-zakelijk").checked, particulier = {};
    var cuvees = r.cuvees.map(function (c) {
      return { cuvee: c.cuvee, klanten: c.klanten.filter(function (k) {
        if (k.zakelijk !== false) return true;
        particulier[k.naam] = true;
        return !zakelijk;
      }) };
    }).filter(function (c) { return c.klanten.length; });
    var aantal = cuvees.length, zonder = zakelijk ? Object.keys(particulier).length : 0;
    melding(veld("kopermelding"), (aantal
      ? r.facturen + " facturen doorzocht. " + r.producent + " staat op facturen van " + aantal + (aantal === 1 ? " cuvée." : " cuvées.")
      : r.facturen + " facturen doorzocht. Geen " + (zakelijk ? "zakelijke " : "") + "klanten gevonden met wijnen van " + r.producent + ".")
      + (zonder ? " " + zonder + (zonder === 1 ? " particuliere klant" : " particuliere klanten") + " niet getoond." : ""));
    // Eerst alle klanten samen, daarna per cuvée
    var alle = {};
    cuvees.forEach(function (c) {
      c.klanten.forEach(function (k) {
        var a = alle[k.naam] || (alle[k.naam] = { naam: k.naam, plaats: k.plaats, flessen: 0, cuvees: 0, laatst: "" });
        a.flessen += k.flessen; a.cuvees++;
        if (k.laatst > a.laatst) a.laatst = k.laatst;
      });
    });
    var wie = function (k) { return k.naam + (k.plaats ? ", " + k.plaats : ""); };
    var blok = function (kop, koppen, rijen) {
      var sec = el("section", "kopers__cuvee"), t = el("table"), w = el("div", "beheer__tabel");
      sec.appendChild(el("h2", "beheer__producent", kop));
      tabel(t, koppen, rijen, "");
      w.appendChild(t); sec.appendChild(w); uit.appendChild(sec);
    };
    if (aantal > 1) {
      blok("Alle klanten", ["Klant", "Flessen", "Cuvées", "Laatste factuur"], Object.keys(alle).map(function (n) { return alle[n]; })
        .sort(function (a, b) { return b.laatst.localeCompare(a.laatst); })
        .map(function (k) { return [wie(k), k.flessen, k.cuvees, datum(k.laatst)]; }));
    }
    cuvees.forEach(function (c) {
      blok(c.cuvee, ["Klant", "Flessen", "Facturen", "Laatste factuur"], c.klanten.map(function (k) {
        return [wie(k), k.flessen, k.facturen, datum(k.laatst)];
      }));
    });
  };
  document.getElementById("ko-zakelijk").addEventListener("change", toonKopersUitkomst);
  veld("koperform").addEventListener("submit", function (e) {
    e.preventDefault();
    var knop = this.querySelector("button"), producent = document.getElementById("ko-producent").value;
    if (!producent) return;
    bezig(knop, "Zoeken…");
    kopersUitkomst = null;
    toonKopersUitkomst();
    melding(veld("kopermelding"), "Alle facturen doorzoeken. Dat kan een minuut duren.");
    factuurFunctie({ opdracht: "kopers", producent: producent })
      .then(function (r) { bezig(knop); kopersUitkomst = r; toonKopersUitkomst(); })
      .catch(function (err) { bezig(knop); melding(veld("kopermelding"), foutTekst(err), "fout"); });
  });

  var factuurBlok = document.getElementById("factuurblok");
  var factuurStatus = factuurBlok.querySelector(".formulier__status");
  var voorbereidKnop = factuurBlok.querySelector("[data-actie=factuur-voorbereiden]");
  var maakKnop = factuurBlok.querySelector("[data-actie=factuur-maken]");
  var relatieKeuze = document.getElementById("fa-relatie");
  var factuurVan = null;   // id van de bestelling waarvan het voorbeeld getoond wordt

  var toonFactuur = function (b) {
    factuurVan = null;
    factuurBlok.hidden = b.status !== "bevestigd" && b.status !== "geleverd";
    veld("factuurvoorbeeld").hidden = true;
    melding(factuurStatus);
    bezig(voorbereidKnop); bezig(maakKnop);
    if (b.eb_factuur_id) {
      veld("factuurtekst").textContent = "Factuur " + (b.eb_factuurnummer || "") + " is gemaakt in e-Boekhouden" +
        (b.eb_factuur_op ? " op " + datum(b.eb_factuur_op) : "") + ". Controleer hem daar en verstuur hem vanuit e-Boekhouden." +
        " Klopt hij niet? Verwijder hem in e-Boekhouden en maak hem hier opnieuw.";
      voorbereidKnop.textContent = "Factuur opnieuw maken";
      voorbereidKnop.hidden = false;
    } else if (b.eb_factuur_op) {
      veld("factuurtekst").textContent = "Er is op " + datum(b.eb_factuur_op) + " een factuur gestart, maar het nummer is niet teruggekomen. Kijk in e-Boekhouden of de factuur er staat.";
      voorbereidKnop.hidden = true;
    } else {
      veld("factuurtekst").textContent = "Bekijk eerst een voorbeeld. Pas als jij op “Maak factuur” klikt, komt de factuur in e-Boekhouden. De klant krijgt niets: je verstuurt de factuur zelf vanuit e-Boekhouden.";
      voorbereidKnop.textContent = "Factuur voorbereiden";
      voorbereidKnop.hidden = false;
    }
  };

  voorbereidKnop.addEventListener("click", function () {
    var b = bestelling;
    melding(factuurStatus);
    bezig(voorbereidKnop, "Ophalen uit e-Boekhouden…");
    factuurFunctie({ opdracht: "voorbereiden", bestelling: b.id })
      .then(function (v) {
        bezig(voorbereidKnop);
        if (bestelling !== b) return;
        factuurVan = b.id;
        // Klant in e-Boekhouden: een gevonden relatie, of een nieuwe aanmaken
        relatieKeuze.textContent = "";
        v.relaties.forEach(function (r) {
          var o = el("option", null, r.naam + (r.plaats ? ", " + r.plaats : "") + (r.kvk ? " (KvK " + r.kvk + ")" : "") + (r.code ? " – " + r.code : "") + (r.gekoppeld ? " – gekoppeld" : ""));
          o.value = String(r.id);
          relatieKeuze.appendChild(o);
        });
        var nieuw = el("option", null, "Nieuwe klant aanmaken: " + v.klant.naam + (v.klant.plaats ? ", " + v.klant.plaats : ""));
        nieuw.value = "nieuw";
        relatieKeuze.appendChild(nieuw);
        relatieKeuze.value = v.relaties.length ? String(v.relaties[0].id) : "nieuw";

        var tbody = veld("factuurregels");
        tbody.textContent = "";
        v.regels.forEach(function (r) {
          var tr = el("tr");
          var th = el("th", null, r.omschrijving);
          th.scope = "row";
          if (r.product) { th.appendChild(el("br")); th.appendChild(el("span", "beheer__klein", "e-Boekhouden: " + r.product)); }
          tr.appendChild(th);
          tr.appendChild(el("td", "beheer__getal", String(r.aantal)));
          tr.appendChild(el("td", "beheer__getal", euro(r.prijs)));
          tr.appendChild(el("td", "beheer__getal", euro(centen(r.prijs) * r.aantal / 100)));
          tbody.appendChild(tr);
        });
        factuurBlok.querySelector("[data-factuur=ex]").textContent = euro(v.totaal.ex);
        factuurBlok.querySelector("[data-factuur=btw]").textContent = euro(v.totaal.btw);
        factuurBlok.querySelector("[data-factuur=incl]").textContent = euro(v.totaal.incl);
        veld("factuurinfo").textContent = (v.nummer ? "Factuurnummer " + v.nummer + ". " : "") +
          "Factuurdatum vandaag, betaaltermijn " + v.termijn + " dagen" +
          (v.sjabloon ? ", sjabloon “" + v.sjabloon + "”" : "") + ". " +
          (v.verwerken ? "De factuur wordt meteen verwerkt in de boekhouding." : "De factuur wordt niet meteen verwerkt in de boekhouding.") +
          " De btw rekent e-Boekhouden zelf uit.";
        var lijst = veld("factuurproblemen");
        lijst.textContent = "";
        v.problemen.forEach(function (t) { lijst.appendChild(el("li", null, t)); });
        lijst.hidden = !v.problemen.length;
        maakKnop.hidden = v.problemen.length > 0;
        veld("factuurvoorbeeld").hidden = false;
      })
      .catch(function (err) { bezig(voorbereidKnop); melding(factuurStatus, foutTekst(err), "fout"); });
  });

  maakKnop.addEventListener("click", function () {
    var b = bestelling;
    if (factuurVan !== b.id) return;
    var keuze = relatieKeuze.value === "nieuw" ? "nieuw" : Number(relatieKeuze.value);
    melding(factuurStatus);
    bezig(maakKnop, "Factuur maken…");
    factuurFunctie({ opdracht: "maken", bestelling: b.id, relatie: keuze })
      .then(function (r) {
        bezig(maakKnop);
        return vernieuw("Factuur " + (r.nummer || "") + " staat in e-Boekhouden. Controleer hem daar en verstuur hem vanuit e-Boekhouden.");
      })
      .catch(function (err) {
        bezig(maakKnop);
        melding(factuurStatus, foutTekst(err), "fout");
        // Misschien is de factuur toch (half) gemaakt: de stand opnieuw ophalen
        laadAlles().then(function () {
          var nu = data.bestellingen.filter(function (x) { return x.id === b.id; })[0];
          if (nu && nu.eb_factuur_op && bestelling && bestelling.id === b.id) { bestelling = nu; toonFactuur(nu); melding(factuurStatus, foutTekst(err), "fout"); }
        });
      });
  });

  // ---------- Wijnen koppelen aan producten in e-Boekhouden ----------
  var koppelForm = document.getElementById("koppelformulier");
  var ebProducten = [];
  var koppelNaam = function (p) {
    return [p.producent, p.naam, p.jaargang, p.formaat && p.formaat !== "75 cl" ? p.formaat : null].filter(Boolean).join(" ");
  };
  var woorden = function (t) {
    return String(t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").split(/[^a-z0-9]+/)
      .filter(function (w) { return w.length > 1 && ["de", "le", "la", "les", "et", "cl", "champagne", "domaine", "maison"].indexOf(w) < 0; });
  };
  // Het product met de meeste woorden gemeen (minstens twee, getallen als jaargang tellen alleen
  // mee om te kiezen tussen gelijke); alleen als het duidelijk de beste is
  var voorstelVoor = function (p) {
    var eigen = woorden(koppelNaam(p) + " " + (p.druif || ""));
    var beste = null, score = 0, gelijk = false;
    ebProducten.forEach(function (e) {
      if (!e.actief) return;
      var hun = woorden(e.code + " " + e.omschrijving);
      var gedeeld = eigen.filter(function (w) { return hun.indexOf(w) >= 0; });
      var tekst = gedeeld.filter(function (w) { return !/^\d+$/.test(w); }).length;
      if (tekst < 2) return;
      var s = tekst * 10 + gedeeld.length - tekst;
      if (s > score) { beste = e; score = s; gelijk = false; } else if (s === score) gelijk = true;
    });
    return gelijk ? null : beste;
  };

  var toonKoppelen = function () {
    var plek = veld("koppelmelding");
    koppelForm.hidden = true;
    melding(koppelForm.querySelector(".formulier__status"));
    melding(plek, "Producten ophalen uit e-Boekhouden…");
    veld("koppelkop").focus({ preventScroll: true });
    factuurFunctie({ opdracht: "gegevens" })
      .then(function (g) {
        ebProducten = g.producten;
        var sj = koppelForm.sjabloon;
        sj.textContent = "";
        var leeg = el("option", null, "Kies een sjabloon");
        leeg.value = "";
        sj.appendChild(leeg);
        g.sjablonen.forEach(function (s) { var o = el("option", null, s.naam); o.value = String(s.id); sj.appendChild(o); });
        sj.value = g.sjabloon != null ? String(g.sjabloon) : (g.sjablonen.length === 1 ? String(g.sjablonen[0].id) : "");
        koppelForm.verwerken.checked = g.verwerken;

        var opties = ebProducten.slice().sort(function (a, b) { return (a.code + a.omschrijving).localeCompare(b.code + b.omschrijving, "nl"); });
        // Webwinkel (supabase/023): de producten voor de glazen en de bezorgkosten
        koppelForm.querySelectorAll("select[data-webwinkel]").forEach(function (s) {
          s.textContent = "";
          var geen = el("option", null, "Niet gekoppeld");
          geen.value = "";
          s.appendChild(geen);
          opties.forEach(function (e) {
            var o = el("option", null, (e.code ? e.code + " – " : "") + e.omschrijving + (e.actief ? "" : " (niet actief)"));
            o.value = String(e.id);
            s.appendChild(o);
          });
          var nu = g.webwinkel ? g.webwinkel[s.name] : null;
          s.value = nu != null && ebProducten.some(function (e) { return e.id === nu; }) ? String(nu) : "";
        });
        var tbody = veld("koppelrijen");
        tbody.textContent = "";
        data.producten.forEach(function (p) {
          var tr = el("tr");
          var th = el("th", null, koppelNaam(p));
          th.scope = "row";
          // Druif en kleur erbij: dezelfde wijn bestaat soms als pinot noir én als chardonnay
          var extra = [p.druif, { wit: "wit", rood: "rood", rose: "rosé" }[p.kleur], p.actief ? null : "niet zichtbaar in het portaal"].filter(Boolean).join(", ");
          if (extra) { th.appendChild(el("br")); th.appendChild(el("span", "beheer__klein", extra.charAt(0).toUpperCase() + extra.slice(1))); }
          tr.appendChild(th);
          var td = el("td");
          var s = el("select", "beheer__keuzelijst");
          s.dataset.product = String(p.id);
          s.setAttribute("aria-label", "Product in e-Boekhouden voor " + koppelNaam(p));
          var geen = el("option", null, "Niet gekoppeld");
          geen.value = "";
          s.appendChild(geen);
          opties.forEach(function (e) {
            var o = el("option", null, (e.code ? e.code + " – " : "") + e.omschrijving + (e.actief ? "" : " (niet actief)"));
            o.value = String(e.id);
            s.appendChild(o);
          });
          s.value = p.eb_product_id != null && ebProducten.some(function (e) { return e.id === p.eb_product_id; }) ? String(p.eb_product_id) : "";
          td.appendChild(s);
          td.appendChild(el("span", "beheer__klein beheer__voorstel"));
          tr.appendChild(td);
          tbody.appendChild(tr);
        });
        var los = data.producten.filter(function (p) { return p.eb_product_id == null; }).length;
        melding(plek, los ? los + " van de " + data.producten.length + " wijnen en glazen zijn nog niet gekoppeld." : "Alle wijnen en glazen zijn gekoppeld.");
        koppelForm.hidden = false;
      })
      .catch(function (err) { melding(plek, foutTekst(err), "fout"); });
  };

  koppelForm.querySelector("[data-actie=voorstel]").addEventListener("click", function () {
    var n = 0;
    koppelForm.querySelectorAll("select[data-product]").forEach(function (s) {
      if (s.value) return;
      var p = data.producten.filter(function (x) { return String(x.id) === s.dataset.product; })[0];
      var e = p && voorstelVoor(p);
      if (!e) return;
      s.value = String(e.id);
      s.parentNode.querySelector(".beheer__voorstel").textContent = "Voorstel, nog niet opgeslagen";
      n++;
    });
    melding(koppelForm.querySelector(".formulier__status"), n ? n + " voorstellen ingevuld. Kijk ze na en sla op." : "Geen nieuwe voorstellen gevonden. Kies de rest zelf.", n ? "goed" : "");
  });

  koppelForm.addEventListener("change", function (e) {
    if (e.target.dataset && e.target.dataset.product) e.target.parentNode.querySelector(".beheer__voorstel").textContent = "";
  });

  koppelForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var status = koppelForm.querySelector(".formulier__status");
    var knop = koppelForm.querySelector("button[type=submit]");
    var koppelingen = [];
    koppelForm.querySelectorAll("select[data-product]").forEach(function (s) {
      koppelingen.push({ id: Number(s.dataset.product), eb: s.value ? Number(s.value) : null });
    });
    var sjabloon = koppelForm.sjabloon.value ? Number(koppelForm.sjabloon.value) : null;
    melding(status);
    bezig(knop, "Opslaan…");
    var webwinkel = {};
    koppelForm.querySelectorAll("select[data-webwinkel]").forEach(function (s) { webwinkel[s.name] = s.value ? Number(s.value) : null; });
    factuurFunctie({ opdracht: "koppelen", koppelingen: koppelingen, sjabloon: sjabloon, verwerken: koppelForm.verwerken.checked, webwinkel: webwinkel })
      .then(function () {
        bezig(knop);
        koppelForm.querySelectorAll(".beheer__voorstel").forEach(function (x) { x.textContent = ""; });
        return laadAlles().then(function () {
          var los = koppelingen.filter(function (k) { return k.eb == null; }).length;
          melding(status, "Opgeslagen." + (los ? " Nog " + los + " niet gekoppeld." : "") + (sjabloon ? "" : " Kies nog een factuursjabloon."), "goed");
        });
      })
      .catch(function (err) { bezig(knop); melding(status, foutTekst(err), "fout"); });
  });

  // ---------- Eén klant ----------
  var klant = null;
  var notitieForm = document.getElementById("notitieformulier");
  var KLANTTEKST = {
    in_afwachting: "Nieuwe aanvraag. Controleer de gegevens en keur goed of wijs af.",
    goedgekeurd: "Goedgekeurd: deze zaak kan inloggen, ziet de horecaprijzen en kan bestellen.",
    afgewezen: "Afgewezen: deze zaak kan wel inloggen, maar ziet geen prijzen en kan niet bestellen."
  };

  var klantActie = function (status, tekst) {
    var plek = veld("klantmelding");
    var knoppenKlant = veld("klantknoppen").querySelectorAll("button");
    melding(plek);
    knoppenKlant.forEach(function (k) { k.disabled = true; });
    return db.rpc("beheer_klant", { klant: klant.id, status: status })
      .then(function (r) { if (r.error) throw r.error; return vernieuw(tekst); })
      .catch(function (err) { melding(plek, vertaal(err), "fout"); knoppenKlant.forEach(function (k) { k.disabled = false; }); });
  };
  // Knop die bij een ingrijpende keuze eerst om bevestiging vraagt (tweede klik)
  var klantKnop = function (tekst, primair, status, klaarTekst, zeker) {
    var k = el("button", "knop " + (primair ? "knop--primair" : "knop--secundair"), tekst);
    k.type = "button";
    k.addEventListener("click", function () {
      if (zeker && !k.dataset.zeker) {
        k.dataset.zeker = "1";
        k.textContent = zeker;
        return;
      }
      klantActie(status, klaarTekst);
    });
    return k;
  };

  var toonKlant = function (id) {
    klant = data.klanten.filter(function (k) { return k.id === id; })[0];
    var plekKnoppen = veld("klantknoppen");
    plekKnoppen.textContent = "";
    melding(veld("klantmelding"));
    if (!klant) {
      veld("klantnaam").textContent = "Deze klant bestaat niet (meer).";
      veld("klantstatus").hidden = true;
      veld("klantgegevens").textContent = "";
      veld("controle").textContent = "";
      return;
    }
    var k = klant;
    veld("geennieuws").checked = !!k.geen_nieuwsmail;
    veld("klantnaam").textContent = k.bedrijfsnaam;
    veld("klantstatus").hidden = false;
    veld("klantstatus").textContent = naMelding || KLANTTEKST[k.status] || "";
    naMelding = "";

    var dl = veld("klantgegevens");
    dl.textContent = "";
    [
      ["Contactpersoon", k.contactpersoon], ["E-mail", k.email], ["Telefoon", k.telefoon],
      ["Type zaak", TYPE_ZAAK[k.type_zaak] || k.type_zaak],
      ["KvK-nummer", k.kvk], ["Btw-nummer", k.btw],
      ["Afleveradres", kaart(k)],
      ["Aangevraagd op", datum(k.aangemaakt_op)],
      ["Welkomstmail verstuurd", k.mail_welkom_op ? datum(k.mail_welkom_op) : ""]
    ].forEach(function (p) {
      if (!p[1]) return;
      var rij = el("div");
      rij.appendChild(el("dt", null, p[0]));
      var dd = el("dd");
      if (typeof p[1] === "string") dd.textContent = p[1]; else dd.appendChild(p[1]);
      rij.appendChild(dd);
      dl.appendChild(rij);
    });

    // Snel controleren of de zaak bestaat en bij de aanvrager hoort
    var controle = veld("controle");
    controle.textContent = "Controleer de zaak: ";
    var kvk = el("a", null, "KvK-nummer opzoeken");
    kvk.href = "https://www.kvk.nl/zoeken/?source=all&q=" + encodeURIComponent(k.kvk);
    kvk.target = "_blank"; kvk.rel = "noopener";
    var vies = el("a", null, "btw-nummer controleren (VIES)");
    vies.href = "https://ec.europa.eu/taxation_customs/vies/#/vat-validation";
    vies.target = "_blank"; vies.rel = "noopener";
    controle.appendChild(kvk);
    controle.appendChild(document.createTextNode(", "));
    controle.appendChild(vies);
    controle.appendChild(document.createTextNode("."));

    var welkom = k.mail_welkom_op ? " kan weer inloggen." : " krijgt automatisch een welkomstmail en kan nu inloggen.";
    if (k.status === "in_afwachting") {
      plekKnoppen.appendChild(klantKnop("Goedkeuren", true, "goedgekeurd", "Goedgekeurd. " + k.bedrijfsnaam + welkom));
      plekKnoppen.appendChild(klantKnop("Afwijzen", false, "afgewezen", "Afgewezen. " + k.bedrijfsnaam + " ziet bij het inloggen dat de aanvraag niet is goedgekeurd. Er gaat geen mail.", "Zeker weten? Klik nogmaals om af te wijzen"));
    } else if (k.status === "goedgekeurd") {
      plekKnoppen.appendChild(klantKnop("Toegang intrekken", false, "afgewezen", "Toegang ingetrokken. " + k.bedrijfsnaam + " ziet geen prijzen meer en kan niet bestellen.", "Zeker weten? Klik nogmaals om de toegang in te trekken"));
    } else {
      plekKnoppen.appendChild(klantKnop("Alsnog goedkeuren", true, "goedgekeurd", "Goedgekeurd. " + k.bedrijfsnaam + welkom));
    }

    notitieForm.notitie.value = k.notitie || "";
    melding(notitieForm.querySelector(".formulier__status"));

    var mini = veld("klantbestellingen");
    mini.textContent = "";
    var eigen = data.bestellingen.filter(function (b) { return b.klant_id === k.id; });
    if (!eigen.length) mini.appendChild(el("li", "beheer__klein", "Nog geen bestellingen."));
    eigen.forEach(function (b) {
      var li = el("li");
      var a = el("a", null, b.bestelnummer);
      a.href = "#bestelling-" + b.id;
      li.appendChild(a);
      li.appendChild(el("span", null, datum(b.besteld_op, true) + ", " + (STATUS_BESTELLING[b.status] || b.status).toLowerCase()));
      mini.appendChild(li);
    });
    veld("klantnaam").focus({ preventScroll: true });
  };

  notitieForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var status = notitieForm.querySelector(".formulier__status");
    var knop = notitieForm.querySelector("button[type=submit]");
    var tekst = notitieForm.notitie.value;
    melding(status);
    bezig(knop, "Opslaan…");
    db.rpc("beheer_klant", { klant: klant.id, notitie: tekst })
      .then(function (r) {
        if (r.error) throw r.error;
        klant.notitie = tekst.trim() || null;
        melding(status, "Opgeslagen.", "goed");
      })
      .catch(function (err) { melding(status, vertaal(err), "fout"); })
      .finally(function () { bezig(knop); });
  });

  // ---------- Webwinkel: Hedonist-glazen en wijn uit een drop ----------
  // De betaal-Worker zet betaalde bestellingen in de database (supabase/015 en 022); hier zet je ze op geleverd.
  var hfilter = "te_leveren";
  pagina.querySelectorAll("[data-hfilter]").forEach(function (k) {
    k.addEventListener("click", function () { hfilter = k.dataset.hfilter; toonHedonist(); });
  });
  var hedonistActie = function (h, status, knop) {
    var plek = veld("hedonistmelding");
    melding(plek);
    bezig(knop, "Bezig…");
    db.rpc("beheer_hedonist", { bestelling: h.id, status: status })
      .then(function (r) {
        if (r.error) throw r.error;
        h.status = status;
        h.geleverd_op = status === "geleverd" ? new Date().toISOString() : null;
        tellers();
        toonHedonist();
        melding(veld("hedonistmelding"), h.bestelnummer + (status === "geleverd" ? " staat op geleverd." : " staat weer op te leveren."), "goed");
      })
      .catch(function (err) { bezig(knop); melding(plek, vertaal(err), "fout"); });
  };
  // Alle mislukte facturen na elkaar opnieuw proberen; daarna de stand
  pagina.querySelector("[data-actie=factuur-alle]").addEventListener("click", function () {
    var knop = this, plek = veld("hedonistmelding");
    var lijst = data.hedonist.filter(factuurMis);
    if (!lijst.length) return;
    melding(plek);
    bezig(knop, "Bezig met 1 van " + lijst.length + "…");
    var gelukt = 0, fouten = [];
    lijst.reduce(function (klaar, h, i) {
      return klaar.then(function () {
        knop.textContent = "Bezig met " + (i + 1) + " van " + lijst.length + "…";
        return factuurFunctie({ opdracht: "webwinkel", bestelling: h.id })
          .then(function () { gelukt++; })
          .catch(function (err) { fouten.push(h.bestelnummer + ": " + foutTekst(err)); });
      });
    }, Promise.resolve())
      .then(laadAlles)
      .then(function () {
        bezig(knop);
        tellers();
        toonHedonist();
        melding(veld("hedonistmelding"), (gelukt ? gelukt + (gelukt === 1 ? " factuur staat" : " facturen staan") + " klaar in e-Boekhouden (niet gemaild)." : "Geen factuur gelukt.") +
          (fouten.length ? " Niet gelukt: " + fouten.join("; ") : ""), fouten.length ? "fout" : "goed");
      });
  });
  var hbezorging = "";
  var leverwijze = function (h) { return h.adres === "Ophalen" ? "Ophalen bij Oocker" : h.bezorging || "Verzenden"; };
  var wijzePlek = function (w) { var i = ["Ophalen bij Oocker", "Bezorgen in Amsterdam", "Verzenden"].indexOf(w); return i < 0 ? 3 : i; };
  // De stad uit het adres ("Straat 1, 1234 AB Plaats"); bij ophalen geen stad
  var stadVan = function (h) {
    if (!h.adres || h.adres === "Ophalen") return "";
    var deel = String(h.adres).split(",").pop().trim().replace(/^\d{4}\s?[A-Za-z]{2}\s+/, "");
    // Elk woord met een hoofdletter, zodat "amsterdam" en "Amsterdam" samen staan
    return deel.toLowerCase().replace(/(^|[\s-])(\S)/g, function (m, voor, letter) { return voor + letter.toUpperCase(); });
  };
  // De factuur in e-Boekhouden lukte niet (supabase/023): de reden staat bij de bestelling
  var factuurMis = function (h) { return "eb_factuur_id" in h && !h.eb_factuur_id && !!h.eb_factuur_fout; };
  var hPast = function (h, f) { return !f || (f === "factuur" ? factuurMis(h) : h.status === f); };
  var toonHedonist = function () {
    var namen = { te_leveren: "Te leveren", geleverd: "Geleverd", factuur: "Factuur niet gelukt" };
    var mis = data.hedonist.filter(factuurMis).length;
    if (hfilter === "factuur" && !mis) hfilter = "";
    pagina.querySelectorAll("[data-hfilter]").forEach(function (k) {
      var f = k.dataset.hfilter;
      var n = data.hedonist.filter(function (h) { return hPast(h, f); }).length;
      k.textContent = (f ? namen[f] : "Alle") + " (" + n + ")";
      k.setAttribute("aria-pressed", f === hfilter ? "true" : "false");
      if (f === "factuur") k.hidden = !mis;
    });
    veld("hfactuuralle").hidden = hfilter !== "factuur";
    var doel = veld("hedonistlijst");
    doel.textContent = "";
    var metStatus = data.hedonist.filter(function (h) { return hPast(h, hfilter); });
    // Filter op leverwijze: Ophalen bij Oocker, Bezorgen in Amsterdam, Verzenden
    var wijzen = [];
    metStatus.forEach(function (h) { var w = leverwijze(h); if (wijzen.indexOf(w) < 0) wijzen.push(w); });
    wijzen.sort(function (x, y) { return wijzePlek(x) - wijzePlek(y) || x.localeCompare(y, "nl"); });
    if (hbezorging && wijzen.indexOf(hbezorging) < 0) hbezorging = "";
    var fk = veld("hbezorgfilter");
    fk.textContent = "";
    fk.hidden = wijzen.length < 2 && !hbezorging;
    [""].concat(wijzen).forEach(function (w) {
      var n = metStatus.filter(function (h) { return !w || leverwijze(h) === w; }).length;
      var k = el("button", null, (w || "Alle leverwijzen") + " (" + n + ")");
      k.type = "button";
      k.setAttribute("aria-pressed", w === hbezorging ? "true" : "false");
      k.addEventListener("click", function () { hbezorging = w; toonHedonist(); });
      fk.appendChild(k);
    });
    var gekozen = metStatus.filter(function (h) { return !hbezorging || leverwijze(h) === hbezorging; });
    // Volgorde: leverwijze, dan stad, dan klant (zijn bestellingen bij elkaar, nieuwste eerst)
    var klantSleutel = function (h) { return String(h.email || h.naam || "").trim().toLowerCase(); };
    var naamVan = {};
    gekozen.forEach(function (h) { var k = klantSleutel(h); if (!(k in naamVan)) naamVan[k] = String(h.naam || "").trim(); });
    gekozen = gekozen.slice().sort(function (x, y) {
      return wijzePlek(leverwijze(x)) - wijzePlek(leverwijze(y)) || leverwijze(x).localeCompare(leverwijze(y), "nl") ||
        stadVan(x).localeCompare(stadVan(y), "nl") ||
        naamVan[klantSleutel(x)].localeCompare(naamVan[klantSleutel(y)], "nl", { sensitivity: "base" }) ||
        klantSleutel(x).localeCompare(klantSleutel(y)) || new Date(y.betaald_op) - new Date(x.betaald_op);
    });
    var aantalPer = {};
    gekozen.forEach(function (h) { var k = klantSleutel(h); aantalPer[k] = (aantalPer[k] || 0) + 1; });
    var vorigeKop = null, vorigeKlant = null, klantVak = null;
    gekozen.forEach(function (h) {
      // Een kop per leverwijze en stad
      var kopTekst = leverwijze(h) + (stadVan(h) ? ", " + stadVan(h) : "");
      if (kopTekst !== vorigeKop) {
        var n = gekozen.filter(function (x) { return leverwijze(x) + (stadVan(x) ? ", " + stadVan(x) : "") === kopTekst; }).length;
        doel.appendChild(el("h3", "beheer__producent beheer__hgroep", kopTekst + " (" + n + ")"));
        vorigeKop = kopTekst; vorigeKlant = null;
      }
      // Meer bestellingen van dezelfde klant: samen in een vak met de naam erboven
      var k = klantSleutel(h);
      var plek = doel;
      if (aantalPer[k] > 1) {
        if (k !== vorigeKlant) {
          klantVak = el("div", "beheer__hklant");
          klantVak.appendChild(el("p", "beheer__hklantnaam", h.naam + ", " + aantalPer[k] + " bestellingen"));
          doel.appendChild(klantVak);
        }
        plek = klantVak;
      }
      vorigeKlant = k;
      var d = el("details", "bestelling");
      var s = el("summary", "bestelling__kop beheer__hkop");
      var c1 = el("span", "beheer__cel");
      c1.appendChild(el("strong", null, h.bestelnummer));
      c1.appendChild(el("small", null, datum(h.betaald_op, true)));
      var c2 = el("span", "beheer__cel");
      c2.appendChild(el("span", null, h.naam));
      c2.appendChild(el("small", null, h.bestelling));
      var c3 = el("span", "beheer__cel beheer__labels");
      if (factuurMis(h)) c3.appendChild(el("span", "label label--spoed", "Factuur niet gelukt"));
      if (h.status === "te_leveren") c3.appendChild(el("span", "label", h.bezorging || "Te leveren"));
      c3.appendChild(el("span", "label label--" + (h.status === "geleverd" ? "geleverd" : "ontvangen"), namen[h.status]));
      s.appendChild(c1); s.appendChild(c2); s.appendChild(c3);
      s.appendChild(el("span", "beheer__cel beheer__bedrag", euro(h.totaal)));
      d.appendChild(s);
      var dl = el("dl", "beheer__gegevens beheer__gegevens--breed");
      var kaartlink = function (adres) {
        var a = el("a", null, adres);
        a.href = "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(adres);
        a.target = "_blank"; a.rel = "noopener";
        return a;
      };
      // Gemaakt label: wanneer, hoeveel dozen en de link naar track & trace van PostNL
      var labelTekst = function (h) {
        var vak = el("span", null, "Gemaakt" + (h.label_op ? " " + moment(h.label_op) : "") + (h.label_dozen > 1 ? ", " + h.label_dozen + " dozen" : ""));
        var pc = (/(\d{4})\s?([A-Za-z]{2})/.exec(h.adres || "") || []).slice(1).join("").toUpperCase();
        if (h.label_barcode) {
          vak.appendChild(document.createTextNode(", "));
          var tt = el("a", null, h.label_barcode);
          tt.href = "https://jouw.postnl.nl/track-and-trace/" + encodeURIComponent(h.label_barcode) + "-NL-" + pc;
          tt.target = "_blank"; tt.rel = "noopener";
          vak.appendChild(tt);
        }
        return vak;
      };
      var mail = el("a", null, h.email); mail.href = "mailto:" + h.email;
      var tel = el("a", null, h.telefoon); tel.href = "tel:" + String(h.telefoon || "").replace(/[^\d+]/g, "");
      [
        ["Bestelling", h.bestelling], ["Bezorging", h.bezorging],
        ["Adres", h.adres && h.adres !== "Ophalen" ? kaartlink(h.adres) : ""],
        ["E-mail", h.email ? mail : ""], ["Telefoon", h.telefoon ? tel : ""], ["Opmerking", h.opmerking || ""],
        // Bestellingen met wijn uit een drop (VMV-D…): het subtotaal van wijn en glazen
        [/^VMV-D/.test(h.bestelnummer) ? "Subtotaal" : "Glazen", h.glazen != null ? euro(h.glazen) : ""], ["Verzending", h.verzending != null ? euro(h.verzending) : ""],
        ["Totaal incl. btw", euro(h.totaal)],
        ["Betaald", datum(h.betaald_op) + ({ ideal: ", iDEAL", banktransfer: ", overschrijving" }[h.methode] || "")],
        ["Geleverd", h.geleverd_op ? datum(h.geleverd_op) : ""],
        ["Klaar-mail", h.klaar_gemaild_op ? "Verstuurd " + moment(h.klaar_gemaild_op) : ""],
        ["Label", h.label_id ? labelTekst(h) : h.label_fout ? "Niet gelukt: " + h.label_fout : ""],
        ["Factuur", h.eb_factuurnummer ? h.eb_factuurnummer + " (klaargezet in e-Boekhouden)" : h.eb_factuur_fout ? "Niet gelukt: " + h.eb_factuur_fout : ""],
        ["Mollie", h.mollie_id]
      ].forEach(function (p) {
        if (!p[1]) return;
        var rij = el("div");
        rij.appendChild(el("dt", null, p[0]));
        var dd = el("dd");
        if (typeof p[1] === "string") dd.textContent = p[1]; else dd.appendChild(p[1]);
        rij.appendChild(dd);
        dl.appendChild(rij);
      });
      d.appendChild(dl);
      var knop = el("button", "knop " + (h.status === "te_leveren" ? "knop--primair" : "knop--secundair"),
        h.status === "te_leveren" ? (h.adres === "Ophalen" ? "Opgehaald" : "Op geleverd zetten") : "Terug naar te leveren");
      knop.type = "button";
      knop.addEventListener("click", function () { hedonistActie(h, h.status === "te_leveren" ? "geleverd" : "te_leveren", knop); });
      var vak = el("div", "beheer__hknop");
      vak.appendChild(knop);
      // Ophalen bij Oocker: de klant mailen dat de bestelling klaarligt (functie bestelmail, supabase/033)
      if (h.adres === "Ophalen" && h.status === "te_leveren" && "klaar_gemaild_op" in h) {
        var km = el("button", "knop knop--secundair", h.klaar_gemaild_op ? "Nogmaals mailen: ligt klaar" : "Mail: ligt klaar");
        km.type = "button";
        km.addEventListener("click", function () {
          if (!km.dataset.zeker) { km.dataset.zeker = "1"; km.textContent = "Klik nogmaals om " + h.naam + " te mailen"; return; }
          var plek = veld("hedonistmelding");
          melding(plek);
          bezig(km, "Versturen…");
          nieuwsFunctie({ klaar: h.id })
            .then(function (d) {
              h.klaar_gemaild_op = d.klaar_gemaild_op || new Date().toISOString();
              toonHedonist();
              melding(veld("hedonistmelding"), h.naam + " heeft een mail gekregen dat " + h.bestelnummer + " klaarligt.", "goed");
            })
            .catch(function (err) { bezig(km); delete km.dataset.zeker; melding(plek, (err && err.message) || "Er ging iets mis. Probeer het opnieuw.", "fout"); });
        });
        vak.appendChild(km);
      }
      // Verzenden: een PostNL-label via MyParcel, één per doos (functie verzendlabel, supabase/036)
      if (h.bezorging === "Verzenden" && "label_id" in h) {
        var dozen = null;
        if (!h.label_id) {
          dozen = el("div", "veld beheer__dozen");
          var dl2 = el("label", null, "Dozen");
          var dk = el("select");
          dk.id = "dozen-" + h.id; dl2.htmlFor = dk.id;
          for (var n = 1; n <= 10; n++) dk.appendChild(new Option(String(n), String(n)));
          dozen.appendChild(dl2); dozen.appendChild(dk);
        }
        var lk = el("button", "knop knop--secundair", h.label_id ? "Label openen" : "Maak label");
        lk.type = "button";
        lk.addEventListener("click", function () {
          var aantal = dozen ? Number(dozen.querySelector("select").value) : 0;
          // Een nieuw label kost geld: eerst bevestigen
          if (!h.label_id && !lk.dataset.zeker) {
            lk.dataset.zeker = "1";
            lk.textContent = "Klik nogmaals: " + aantal + (aantal === 1 ? " label" : " labels") + " in MyParcel";
            return;
          }
          var plek = veld("hedonistmelding");
          melding(plek);
          var venster = window.open("", "_blank");
          if (venster) venster.document.title = "Label " + h.bestelnummer;
          bezig(lk, h.label_id ? "Label ophalen…" : "Label maken…");
          labelFunctie({ opdracht: "label", bestelling: h.id, dozen: aantal })
            .then(function (r) {
              toonPdf(r.pdf, "label-" + h.bestelnummer + ".pdf", venster);
              return laadAlles().then(function () {
                toonHedonist();
                if (!r.bestaand) melding(veld("hedonistmelding"), "Het label voor " + h.bestelnummer + " staat in MyParcel" + (r.dozen > 1 ? " (" + r.dozen + " dozen)" : "") + ". Zet de bestelling op geleverd als hij weg is.", "goed");
              });
            })
            .catch(function (err) {
              if (venster) venster.close();
              bezig(lk); delete lk.dataset.zeker;
              melding(plek, foutTekst(err), "fout");
              if (!h.label_id) laadAlles().then(toonHedonist).then(function () { melding(veld("hedonistmelding"), foutTekst(err), "fout"); });
            });
        });
        if (dozen) vak.appendChild(dozen);
        vak.appendChild(lk);
      }
      // De factuur komt vanzelf (supabase/023); lukte dat niet, of is hij in e-Boekhouden verwijderd, dan hier opnieuw
      if (!h.eb_factuur_id && "eb_factuur_id" in h) {
        var fk = el("button", "knop knop--secundair", "Factuur maken in e-Boekhouden");
        fk.type = "button";
        fk.addEventListener("click", function () {
          var plek = veld("hedonistmelding");
          melding(plek);
          bezig(fk, "Factuur maken…");
          factuurFunctie({ opdracht: "webwinkel", bestelling: h.id })
            .then(function (r) {
              return laadAlles().then(function () {
                toonHedonist();
                melding(veld("hedonistmelding"), "Factuur " + (r.nummer || "") + " staat klaar in e-Boekhouden. Hij is niet gemaild.", "goed");
              });
            })
            .catch(function (err) { bezig(fk); melding(plek, foutTekst(err), "fout"); });
        });
        vak.appendChild(fk);
      }
      d.appendChild(vak);
      plek.appendChild(d);
    });
    var leeg = veld("hedonistleeg");
    leeg.hidden = gekozen.length > 0;
    leeg.textContent = hfilter === "te_leveren" ? "Er zijn geen bestellingen om te leveren." : "Geen bestellingen.";
    // Alleen de mislukte facturen: meteen openklappen, zodat de reden en de knop te zien zijn
    if (hfilter === "factuur") doel.querySelectorAll("details").forEach(function (d) { d.open = true; });
  };

  // ---------- Drops: één tot drie wijnen met een eigen link voor WhatsApp (supabase/022 en 026) ----------
  // Elke wijn is een eigen drop (eigen prijs, voorraad en foto); de tweede en derde wijzen met "groep"
  // naar de eerste. De link is die van de eerste wijn; de droppagina haalt de rest erbij.
  var dropForm = document.getElementById("dropformulier");
  var kostenForm = document.getElementById("dropkosten");
  var drop = null;          // de (eerste wijn van de) drop die open staat; null = nieuwe drop
  var dropWeg = [];         // wijnen die bij het wijzigen uit de drop zijn gehaald
  var MAX_WIJNEN = 3;       // losse wijnen
  var MAX_PAKKETTEN = 3;
  var MAX_PAKKETWIJNEN = 12; // verschillende wijnen in één pakket
  var dropLink = function (d) { return location.origin + "/drop/?c=" + d.code; };
  // datetime-local werkt met de tijd van de computer; de database met een vast tijdstip
  var lokaal = function (iso) {
    if (!iso) return "";
    var d = new Date(iso), twee = function (n) { return String(n).padStart(2, "0"); };
    return d.getFullYear() + "-" + twee(d.getMonth() + 1) + "-" + twee(d.getDate()) + "T" + twee(d.getHours()) + ":" + twee(d.getMinutes());
  };
  var moment = function (iso) {
    return new Date(iso).toLocaleString("nl-NL", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  };
  // Betaald en nu gereserveerd (een reservering geldt 30 minuten, zie drop_bezet)
  var dropTelling = function (d) {
    var t = { verkocht: 0, gereserveerd: 0, bestellingen: 0 };
    var grens = Date.now() - 30 * 60 * 1000;
    data.dropBestellingen.forEach(function (b) {
      (b.regels || []).forEach(function (r) {
        if (r.soort !== "wijn") return;
        // Flessen van deze wijn in een pakket (supabase/029) tellen ook mee
        var n = Number(r.drop_id) === d.id ? r.aantal : (r.flessen || []).reduce(function (s, f) { return s + (Number(f.drop_id) === d.id ? f.aantal : 0); }, 0);
        if (!n) return;
        t.bestellingen++;
        if (b.status === "betaald") t.verkocht += n;
        else if (new Date(b.aangemaakt_op).getTime() > grens) t.gereserveerd += n;
      });
    });
    return t;
  };
  var dropStatus = function (d, t) {
    if (d.gestopt) return ["Gestopt", "afgewezen"];
    if (d.open_tot && new Date(d.open_tot) < new Date()) return ["Voorbij", "afgewezen"];
    if (t.verkocht >= d.aantal) return ["Uitverkocht", "geleverd"];
    if (new Date(d.open_vanaf) > new Date()) return ["Binnenkort", "ontvangen"];
    return ["Open", "bevestigd"];
  };
  var productVan = function (id) { return data.producten.filter(function (p) { return p.id === id; })[0]; };
  var dropNaam = function (d) {
    if (d.soort === "pakket") return d.naam || "Pakket";
    var p = productVan(d.product_id);
    return p ? p.producent + ", " + wijnNaam(p) : "Wijn niet meer in de prijslijst";
  };
  // De eerste wijn en de andere wijnen van dezelfde drop
  var dropWijnen = function (d) {
    return [d].concat(data.drops.filter(function (x) { return x.groep === d.id && !x.verwijderd; }));
  };
  var dropTitel = function (alles) {
    var pakket = alles.filter(function (d) { return d.soort === "pakket"; }).map(dropNaam);
    // Wijnen die alleen in een pakket zitten, staan niet in de titel (behalve zonder pakket)
    var wijnen = alles.filter(function (d) { return d.soort !== "pakket" && (!pakket.length || d.los !== false); });
    if (!wijnen.length) return pakket.join(", ");
    var titel = wijnenTitel(wijnen);
    return pakket.length ? titel + " + " + pakket.join(", ") : titel;
  };
  var wijnenTitel = function (wijnen) {
    if (wijnen.length === 1) return dropNaam(wijnen[0]);
    var p = wijnen.map(function (d) { return productVan(d.product_id); });
    var zelfde = p.every(function (x) { return x && p[0] && x.producent === p[0].producent; });
    return zelfde ? p[0].producent + ": " + p.map(wijnNaam).join(", ") : wijnen.map(dropNaam).join(" + ");
  };
  var kopieerLink = function (d) {
    var plek = veld("dropmelding"), link = dropLink(d);
    var klaar = function () { melding(plek, "De link staat op je klembord: " + link, "goed"); };
    if (navigator.clipboard) navigator.clipboard.writeText(link).then(klaar, function () { melding(plek, "Kopieer deze link: " + link); });
    else melding(plek, "Kopieer deze link: " + link);
  };

  var toonDrops = function () {
    var plek = veld("dropmelding");
    if (!data.dropsKlaar) {
      melding(plek, "Drops werken pas als supabase/022-drops.sql is uitgevoerd in Supabase.", "fout");
      pagina.querySelector("[data-scherm=drops] .beheer__dropnieuw").hidden = true;
      return;
    }
    var lijst = veld("droplijst");
    lijst.textContent = "";
    // Eén regel per drop: de wijnen met een groep staan bij hun eerste wijn
    var zichtbaar = data.drops.filter(function (d) {
      return !d.verwijderd && !(d.groep && data.drops.some(function (x) { return x.id === d.groep && !x.verwijderd; }));
    });
    zichtbaar.forEach(function (d) {
      var wijnen = dropWijnen(d);
      var tellingen = wijnen.map(dropTelling);
      var st = dropStatus(d, tellingen[0]);
      // Alleen uitverkocht als alle wijnen op zijn
      if (st[0] === "Uitverkocht" || st[0] === "Open") {
        st = wijnen.every(function (w, i) { return w.soort === "pakket" || tellingen[i].verkocht >= w.aantal; }) ? ["Uitverkocht", "geleverd"] : dropStatus(d, { verkocht: -1 });
      }
      var rij = el("div", "beheer__droprij");
      var c1 = el("div", "beheer__cel");
      c1.appendChild(el("strong", null, dropTitel(wijnen)));
      c1.appendChild(el("small", null, "Open " + moment(d.open_vanaf) + (d.open_tot ? " tot " + moment(d.open_tot) : "") +
        (d.max_per_klant ? " · max. " + d.max_per_klant + " per klant" + (wijnen.length > 1 ? " per wijn" : "") : "")));
      wijnen.forEach(function (w, i) {
        var t = tellingen[i], p = productVan(w.product_id);
        if (w.soort === "pakket") {
          c1.appendChild(el("small", null, dropNaam(w) + ": " + euro(w.prijs) + " per pakket · verkocht " + t.verkocht + (w.aantal ? " van " + w.aantal : "") +
            (t.gereserveerd ? ", " + t.gereserveerd + " nu aan het betalen" : "")));
          return;
        }
        c1.appendChild(el("small", null, (wijnen.length > 1 ? (p ? wijnNaam(p) : "Wijn") + ": " : "") + euro(w.prijs) + " per fles · verkocht " + t.verkocht + " van " + w.aantal +
          (t.gereserveerd ? ", " + t.gereserveerd + " nu aan het betalen" : "") + (w.los === false ? " · alleen in het pakket" : w.max_los != null ? " · max. " + w.max_los + " los" : "")));
      });
      var c2 = el("div", "beheer__labels");
      c2.appendChild(el("span", "label label--" + st[1], st[0]));
      var knoppen = el("div", "beheer__knoppen beheer__dropknoppen");
      var kopieer = el("button", "knop knop--primair", "Kopieer link");
      kopieer.type = "button";
      kopieer.addEventListener("click", function () { kopieerLink(d); });
      var bekijk = el("a", "knop knop--secundair", "Bekijken");
      bekijk.href = dropLink(d); bekijk.target = "_blank"; bekijk.rel = "noopener";
      var wijzig = el("button", "knop knop--secundair", "Wijzigen");
      wijzig.type = "button";
      wijzig.addEventListener("click", function () { openDrop(d); });
      knoppen.appendChild(kopieer); knoppen.appendChild(bekijk); knoppen.appendChild(wijzig);
      // Verwijderen kan altijd; is er al op besteld, dan blijft de drop bewaard voor de bestellingen (supabase/023)
      var weg = el("button", "knop knop--secundair", "Verwijderen");
      weg.type = "button";
      weg.addEventListener("click", function () {
        if (weg.dataset.zeker !== "ja") {
          weg.dataset.zeker = "ja";
          weg.textContent = "Echt verwijderen?";
          if (tellingen.some(function (t) { return t.bestellingen; })) melding(plek, "Op deze drop is besteld. Na verwijderen is hij niet meer te bestellen; de bestellingen blijven bewaard onder Webwinkel.");
          return;
        }
        bezig(weg, "Bezig…");
        wijnen.reduce(function (klaar, w) {
          return klaar.then(function () { return db.rpc("beheer_drop_verwijderen", { drop_id: w.id }); })
                      .then(function (r) { if (r.error) throw r.error; });
        }, Promise.resolve())
          .then(laadAlles)
          .then(function () { toonDrops(); melding(veld("dropmelding"), "De drop is verwijderd.", "goed"); })
          .catch(function (err) { bezig(weg); melding(plek, vertaal(err), "fout"); });
      });
      knoppen.appendChild(weg);
      rij.appendChild(c1); rij.appendChild(c2); rij.appendChild(knoppen);
      lijst.appendChild(rij);
    });
    veld("dropleeg").hidden = zichtbaar.length > 0;

    var k = data.dropKosten || {};
    kostenForm.verzendkosten.value = kaal(k.verzendkosten);
    kostenForm.gratis_vanaf.value = kaal(k.gratis_vanaf);
    kostenForm.gratis_amsterdam_vanaf.value = kaal(k.gratis_amsterdam_vanaf);
  };

  // ---------- Het formulier: per wijn een regel met wijn, prijs, aantal en foto ----------
  var wijnKeuze = function (keuze, gekozen) {
    keuze.appendChild(el("option", null, "Kies een wijn")).value = "";
    data.producten
      .filter(function (p) { return p.soort === "wijn"; })
      .slice().sort(function (a, b) { return (a.producent + wijnNaam(a)).localeCompare(b.producent + wijnNaam(b), "nl"); })
      .forEach(function (p) {
        var o = el("option", null, p.producent + ", " + wijnNaam(p) + (p.actief ? "" : " (verborgen)"));
        o.value = p.id;
        keuze.appendChild(o);
      });
    keuze.value = gekozen || "";
  };
  // Foto verkleinen (max. 1600 pixels) en in Supabase Storage zetten
  var uploadFoto = function (bestand, status, klaar) {
    melding(status, "Foto wordt geüpload…");
    var img = new Image();
    var adres = URL.createObjectURL(bestand);
    img.onload = function () {
      var schaal = Math.min(1, 1600 / Math.max(img.width, img.height));
      var doek = document.createElement("canvas");
      doek.width = Math.round(img.width * schaal);
      doek.height = Math.round(img.height * schaal);
      doek.getContext("2d").drawImage(img, 0, 0, doek.width, doek.height);
      URL.revokeObjectURL(adres);
      doek.toBlob(function (blob) {
        var pad = new Date().toISOString().slice(0, 10) + "-" + Math.random().toString(36).slice(2, 10) + ".jpg";
        db.storage.from("drops").upload(pad, blob, { contentType: "image/jpeg" })
          .then(function (r) {
            if (r.error) throw r.error;
            klaar(db.storage.from("drops").getPublicUrl(pad).data.publicUrl);
            melding(status, "De foto staat klaar. Vergeet niet op te slaan.", "goed");
          })
          .catch(function () { melding(status, "De foto uploaden lukte niet. Probeer het opnieuw.", "fout"); });
      }, "image/jpeg", 0.85);
    };
    img.onerror = function () { melding(status, "Dit bestand is geen foto die we kunnen lezen.", "fout"); };
    img.src = adres;
  };
  // Alle wijnen: eerst de losse (hierboven), dan de wijnen die alleen in het pakket zitten
  var wijnRegels = function () {
    var los = Array.prototype.slice.call(veld("dropwijnen").querySelectorAll(".beheer__dropwijn"));
    return los.concat(Array.prototype.slice.call(veld("droppakket").querySelectorAll(".beheer__pakketwijn")));
  };
  var nummerRegels = function () {
    var regels = Array.prototype.slice.call(veld("dropwijnen").querySelectorAll(".beheer__dropwijn"));
    var meer = data.dropGroep !== false;
    var pakketten = pakketRegels();
    regels.forEach(function (r, i) {
      r.querySelector(".beheer__dropwijnkop").textContent = regels.length > 1 ? "Wijn " + (i + 1) : "Wijn";
      // Met een pakket mag de laatste losse wijn ook weg: dan zijn er alleen pakketten
      r.querySelector("[data-actie=drop-wijnweg]").hidden = regels.length < 2 && !pakketten.length;
    });
    pagina.querySelector("[data-actie=drop-wijnerbij]").hidden = !meer || regels.length >= MAX_WIJNEN;
    pakketten.forEach(function (pk, i) {
      pk.querySelector(".beheer__dropwijnkop").textContent = pakketten.length > 1 ? "Pakket " + (i + 1) : "Pakket";
      pk.querySelector("[data-actie=pakket-wijnerbij]").hidden = pk.querySelectorAll(".beheer__pakketwijn").length >= MAX_PAKKETWIJNEN;
      pk.querySelector(".beheer__pakketdelen").hidden = pakketten.length < 2;
    });
    veld("dropwijnenmelding").hidden = meer;
    toonPakketKnop();
  };

  // ---------- Pakketten (supabase/029): een eigen naam en prijs, met flessen van de wijnen hierboven ----------
  // Een drop kan tot drie pakketten hebben, ook zonder losse wijnen. Elk pakket heeft zijn eigen wijnen
  // die alleen in het pakket zitten; met "Deel wijnen met de andere pakketten" kan een pakket ook flessen
  // van de wijnen van een ander pakket bevatten (dan delen ze die voorraad).
  var pakketRegels = function () { return Array.prototype.slice.call(veld("droppakket").querySelectorAll(".beheer__droppakket")); };
  var toonPakketKnop = function () {
    var n = pakketRegels().length;
    var knop = pagina.querySelector("[data-actie=drop-pakket]");
    knop.hidden = n >= MAX_PAKKETTEN || data.dropPakket === false;
    knop.textContent = n ? "Nog een pakket" : "Pakket toevoegen";
    // "Hooguit los" is alleen nodig als er een pakket is
    dropForm.querySelectorAll("[data-pakketveld]").forEach(function (v) { v.hidden = !n; });
  };
  // Per pakket de wijnen die erin kunnen als regels "aantal flessen per pakket": de losse wijnen, de eigen
  // wijnen van het pakket, en bij "delen" ook die van de andere pakketten. Ingevulde aantallen blijven staan.
  var vulPakketInhoud = function () {
    var losse = Array.prototype.slice.call(veld("dropwijnen").querySelectorAll(".beheer__dropwijn"));
    pakketRegels().forEach(function (regel) {
      var lijst = regel.querySelector(".beheer__pakketinhoud");
      var delen = pakketRegels().length > 1 && regel.querySelector(".beheer__pakketdelen input").checked;
      var oud = {};
      lijst.querySelectorAll("input").forEach(function (i) { oud[i.dataset.sleutel] = i.value; });
      lijst.textContent = "";
      var anderen = [];
      if (delen) pakketRegels().forEach(function (pk) { if (pk !== regel) anderen = anderen.concat(Array.prototype.slice.call(pk.querySelectorAll(".beheer__pakketwijn"))); });
      lijst.parentNode.hidden = !losse.length && !anderen.length;
      losse.concat(anderen).forEach(function (w, n) {
        var p = productVan(Number(w.querySelector(".beheer__dropkeuze").value));
        var v = el("div", "veld"), i = el("input");
        i.type = "number"; i.min = "0"; i.max = "24"; i.inputMode = "numeric"; i.autocomplete = "off";
        i.id = "d-pakket-" + regel.dataset.sleutel + "-" + w.dataset.sleutel; i.dataset.sleutel = w.dataset.sleutel;
        // Standaard niet erin (0); bij een bestaand pakket het opgeslagen aantal
        var begin = regel.beginInhoud && regel.beginInhoud[w.dataset.id];
        i.value = w.dataset.sleutel in oud ? oud[w.dataset.sleutel] : begin || "0";
        var l = el("label", null, (p ? p.producent + ", " + wijnNaam(p) : "Wijn " + (n + 1)) + " ");
        l.appendChild(el("span", "veld__optioneel", anderen.indexOf(w) >= 0 ? "(uit een ander pakket; flessen per pakket, 0 = niet erin)" : "(flessen per pakket; 0 = niet erin)"));
        l.htmlFor = i.id;
        v.appendChild(l); v.appendChild(i);
        lijst.appendChild(v);
      });
    });
  };
  // Aantal pakketten van een bestaand pakket: opgeslagen in "aantal", of (oudere pakketten) uit de voorraad
  // van de wijnen die alleen in dit pakket zitten
  var beginAantal = function (d) {
    if (d.aantal) return d.aantal;
    var n = null;
    (d.inhoud || []).forEach(function (f) {
      var w = data.drops.filter(function (x) { return x.id === Number(f.drop_id); })[0];
      if (w && w.los === false) n = Math.min(n == null ? Infinity : n, Math.floor(w.aantal / Math.max(1, f.aantal)));
    });
    return n == null ? "" : n;
  };
  // Een wijn die alleen in een pakket zit: één regel met de wijn, het aantal flessen per pakket en de prijs
  // per fles (voor de factuur); de tekst over de wijn staat ingeklapt eronder
  var maakPakketWijn = function (d, pakket, per) {
    var regel = el("div", "beheer__pakketwijn");
    regel.dataset.id = d ? d.id : "";
    regel.dataset.sleutel = "w" + Date.now() + Math.random().toString(36).slice(2, 6);
    regel.dataset.foto = d && d.foto ? d.foto : "";
    var id = "d-pw-" + regel.dataset.sleutel;
    var rij = el("div", "beheer__pakketwijnrij");
    var veldMet = function (label, invoer) {
      var v = el("div", "veld"), l = el("label", null, label);
      invoer.id = id + "-" + invoer.className; l.htmlFor = invoer.id;
      v.appendChild(l); v.appendChild(invoer);
      rij.appendChild(v);
      return invoer;
    };
    var keuze = veldMet("Wijn", el("select", "beheer__dropkeuze"));
    wijnKeuze(keuze, d ? d.product_id : "");
    var aantal = veldMet("Flessen per pakket", el("input", "beheer__pakketper"));
    aantal.type = "number"; aantal.min = "1"; aantal.max = "24"; aantal.inputMode = "numeric"; aantal.value = per || "1";
    var prijs = veldMet("Prijs per fles (factuur)", el("input", "beheer__dropprijs"));
    prijs.inputMode = "decimal"; prijs.autocomplete = "off"; prijs.title = "Incl. btw, alleen voor de factuur";
    if (d) prijs.value = kaal(d.prijs);
    var weg = el("button", "beheer__dropwijnweg", "Weghalen");
    weg.type = "button";
    weg.addEventListener("click", function () {
      if (regel.dataset.id) dropWeg.push(Number(regel.dataset.id));
      regel.remove();
      nummerRegels();
      vulPakketInhoud();
    });
    rij.appendChild(weg);
    regel.appendChild(rij);
    var meer = el("details", "beheer__pakketwijntekst");
    meer.appendChild(el("summary", null, "Tekst over deze wijn"));
    [["beheer__droptekst", "Nederlands", d && d.tekst], ["beheer__droptekst-en", "Engels (leeg = de Nederlandse tekst)", d && d.tekst_en]].forEach(function (x) {
      var v = el("div", "veld"), t = el("textarea", x[0]), l = el("label", null, x[1]);
      t.id = id + "-" + x[0]; t.rows = 4; t.maxLength = 3000; t.value = x[2] || "";
      l.htmlFor = t.id;
      v.appendChild(l); v.appendChild(t);
      meer.appendChild(v);
    });
    if (d && (d.tekst || d.tekst_en)) meer.open = true;
    regel.appendChild(meer);
    // Bij een nieuwe wijn de particuliere prijs uit de prijslijst voorstellen
    keuze.addEventListener("change", function () {
      var p = productVan(Number(keuze.value));
      if (p && !regel.dataset.id && !prijs.value && p.prijs_particulier != null) prijs.value = kaal(p.prijs_particulier);
      vulPakketInhoud();
    });
    pakket.querySelector(".beheer__pakketwijnen").appendChild(regel);
    nummerRegels();
    vulPakketInhoud();
    return regel;
  };
  var maakPakketRegel = function (d, delen) {
    var regel = el("div", "beheer__dropwijn beheer__droppakket");
    regel.dataset.id = d ? d.id : "";
    regel.dataset.sleutel = "p" + Date.now() + Math.random().toString(36).slice(2, 6);
    regel.dataset.foto = d && d.foto ? d.foto : "";
    regel.beginInhoud = {};
    ((d && d.inhoud) || []).forEach(function (x) { regel.beginInhoud[x.drop_id] = String(x.aantal); });
    var kop = el("div", "beheer__dropwijnbalk");
    kop.appendChild(el("p", "beheer__dropwijnkop", "Pakket"));
    var weg = el("button", "beheer__dropwijnweg", "Weghalen");
    weg.type = "button";
    weg.addEventListener("click", function () {
      if (regel.dataset.id) dropWeg.push(Number(regel.dataset.id));
      regel.querySelectorAll(".beheer__pakketwijn").forEach(function (w) { if (w.dataset.id) dropWeg.push(Number(w.dataset.id)); });
      regel.remove();
      nummerRegels();
      vulPakketInhoud();
    });
    kop.appendChild(weg);
    regel.appendChild(kop);
    var id = "d-pk-" + regel.dataset.sleutel;
    var invoer = function (plek, label, uitleg, klasse, waarde) {
      var v = el("div", "veld"), i = el("input", klasse);
      i.id = id + "-" + klasse; i.autocomplete = "off";
      if (waarde != null) i.value = waarde;
      var l = el("label", null, label + " ");
      if (uitleg) l.appendChild(el("span", "veld__optioneel", uitleg));
      l.htmlFor = i.id;
      v.appendChild(l); v.appendChild(i);
      plek.appendChild(v);
      return i;
    };
    var velden = el("div", "beheer__velden");
    invoer(velden, "Naam", "(bijv. \"Carteret-pakket\")", "beheer__pakketnaam", d ? d.naam : "").maxLength = 120;
    invoer(velden, "Naam in het Engels", "(leeg = dezelfde)", "beheer__pakketnaam-en", d ? d.naam_en || "" : "").maxLength = 120;
    var prijs = invoer(velden, "Prijs per pakket", "(incl. btw)", "beheer__dropprijs", d ? kaal(d.prijs) : "");
    prijs.inputMode = "decimal";
    // Hoeveel pakketten je verkoopt; daaruit volgt de voorraad van de wijnen die alleen in dit pakket zitten
    var stuks = invoer(velden, "Aantal pakketten", "", "beheer__pakketaantal", d ? beginAantal(d) : "");
    stuks.type = "number"; stuks.min = "0"; stuks.inputMode = "numeric";
    var fotoVeld = el("div", "veld"), foto = el("input");
    foto.id = id + "-foto"; foto.type = "file"; foto.accept = "image/jpeg,image/png,image/webp";
    var fl = el("label", null, "Foto ");
    fl.appendChild(el("span", "veld__optioneel", "(bijv. de flessen samen)"));
    fl.htmlFor = foto.id;
    fotoVeld.appendChild(fl); fotoVeld.appendChild(foto);
    velden.appendChild(fotoVeld);
    regel.appendChild(velden);
    // De wijnen in het pakket: per wijn één regel (wijn, flessen per pakket, prijs voor de factuur)
    regel.appendChild(el("p", "beheer__pakketkop", "Wijnen in dit pakket"));
    regel.appendChild(el("div", "beheer__pakketwijnen"));
    var erbij = el("button", "knop knop--secundair beheer__pakketerbij", "Wijn toevoegen");
    erbij.type = "button";
    erbij.dataset.actie = "pakket-wijnerbij";
    erbij.addEventListener("click", function () { maakPakketWijn(null, regel).querySelector("select").focus(); });
    regel.appendChild(erbij);
    // Flessen van de losse wijnen hierboven, en met "delen" ook van de wijnen van een ander pakket
    var extra = el("div", "beheer__pakketextra");
    extra.appendChild(el("p", "beheer__klein", "Ook flessen van deze wijnen in het pakket? Die gaan af van hun eigen voorraad."));
    extra.appendChild(el("div", "beheer__velden beheer__pakketinhoud"));
    var delenVeld = el("label", "akkoord beheer__pakketdelen"), delenVink = el("input");
    delenVink.type = "checkbox"; delenVink.checked = !!delen;
    delenVeld.appendChild(delenVink);
    delenVeld.appendChild(document.createTextNode(" Deel wijnen met de andere pakketten (ze delen dan de voorraad van die wijnen)"));
    delenVink.addEventListener("change", vulPakketInhoud);
    regel.appendChild(delenVeld);
    regel.appendChild(extra);
    var tekstVeld = function (klasse, label, uitleg, waarde) {
      var v = el("div", "veld"), t = el("textarea", klasse);
      t.id = id + "-" + klasse; t.rows = 4; t.maxLength = 3000; t.value = waarde || "";
      var l = el("label", null, label + " ");
      l.appendChild(el("span", "veld__optioneel", uitleg));
      l.htmlFor = t.id;
      v.appendChild(l); v.appendChild(t);
      regel.appendChild(v);
    };
    tekstVeld("beheer__droptekst", "Tekst over het pakket", "(een witregel is een nieuwe alinea)", d && d.tekst);
    tekstVeld("beheer__droptekst-en", "In het Engels", "(leeg = de Nederlandse tekst)", d && d.tekst_en);
    var vak = el("div", "beheer__dropfoto"), img = el("img");
    img.alt = "Foto bij het pakket";
    var fotoWeg = el("button", "knop knop--secundair", "Foto weghalen");
    fotoWeg.type = "button";
    vak.appendChild(img); vak.appendChild(fotoWeg);
    regel.appendChild(vak);
    var zetFoto = function (adres) { regel.dataset.foto = adres || ""; vak.hidden = !adres; if (adres) img.src = adres; };
    zetFoto(regel.dataset.foto);
    fotoWeg.addEventListener("click", function () { zetFoto(""); foto.value = ""; });
    foto.addEventListener("change", function (e) {
      if (e.target.files[0]) uploadFoto(e.target.files[0], dropForm.querySelector(".formulier__status"), zetFoto);
    });
    veld("droppakket").appendChild(regel);
    vulPakketInhoud();
    nummerRegels();
    return regel;
  };
  // Een losse wijn bovenaan (wijnen die alleen in een pakket zitten: maakPakketWijn)
  var maakWijnRegel = function (d) {
    var n = wijnRegels().length + 1;
    var regel = el("div", "beheer__dropwijn");
    regel.dataset.id = d ? d.id : "";
    regel.dataset.sleutel = "w" + Date.now() + Math.random().toString(36).slice(2, 6);
    regel.dataset.foto = d && d.foto ? d.foto : "";
    var kop = el("div", "beheer__dropwijnbalk");
    kop.appendChild(el("p", "beheer__dropwijnkop", "Wijn"));
    var weg = el("button", "beheer__dropwijnweg", "Weghalen");
    weg.type = "button";
    weg.dataset.actie = "drop-wijnweg";
    weg.addEventListener("click", function () {
      if (regel.dataset.id) dropWeg.push(Number(regel.dataset.id));
      regel.remove();
      nummerRegels();
      vulPakketInhoud();
    });
    kop.appendChild(weg);
    regel.appendChild(kop);

    var wijnVeld = el("div", "veld");
    var keuze = el("select");
    keuze.id = "d-wijn-" + n + "-" + Date.now();
    keuze.className = "beheer__dropkeuze";
    var label = el("label", null, "Welke wijn");
    label.htmlFor = keuze.id;
    wijnVeld.appendChild(label);
    wijnVeld.appendChild(keuze);
    wijnKeuze(keuze, d ? d.product_id : "");
    regel.appendChild(wijnVeld);

    var velden = el("div", "beheer__velden");
    var prijsVeld = el("div", "veld"), prijs = el("input");
    prijs.id = keuze.id + "-prijs"; prijs.type = "text"; prijs.inputMode = "decimal"; prijs.autocomplete = "off"; prijs.className = "beheer__dropprijs";
    var pl = el("label", null, "Prijs per fles ");
    pl.appendChild(el("span", "veld__optioneel", "(incl. btw)"));
    pl.htmlFor = prijs.id;
    prijsVeld.appendChild(pl); prijsVeld.appendChild(prijs);
    var aantalVeld = el("div", "veld"), aantal = el("input");
    aantal.id = keuze.id + "-aantal"; aantal.type = "number"; aantal.min = "0"; aantal.inputMode = "numeric"; aantal.autocomplete = "off"; aantal.className = "beheer__dropaantal";
    var al = el("label", null, "Aantal flessen");
    al.htmlFor = aantal.id;
    aantalVeld.appendChild(al); aantalVeld.appendChild(aantal);
    var fotoVeld = el("div", "veld"), foto = el("input");
    foto.id = keuze.id + "-foto"; foto.type = "file"; foto.accept = "image/jpeg,image/png,image/webp";
    var fl = el("label", null, "Foto ");
    fl.appendChild(el("span", "veld__optioneel", "(bijv. de fles)"));
    fl.htmlFor = foto.id;
    fotoVeld.appendChild(fl); fotoVeld.appendChild(foto);
    velden.appendChild(prijsVeld); velden.appendChild(aantalVeld);
    velden.appendChild(fotoVeld);
    regel.appendChild(velden);
    // Alleen met een pakket (supabase/029): hoeveel flessen hooguit los, de rest blijft voor het pakket
    var losVak = el("div", "beheer__droplos");
    losVak.dataset.pakketveld = "";
    var maxVeld = el("div", "veld"), maxLos = el("input");
    maxLos.id = keuze.id + "-maxlos"; maxLos.type = "number"; maxLos.min = "0"; maxLos.inputMode = "numeric"; maxLos.autocomplete = "off"; maxLos.className = "beheer__dropmaxlos";
    var ml = el("label", null, "Hooguit los ");
    ml.appendChild(el("span", "veld__optioneel", "(flessen; leeg = geen grens, de rest blijft voor het pakket)"));
    ml.htmlFor = maxLos.id;
    maxVeld.appendChild(ml); maxVeld.appendChild(maxLos);
    if (d && d.max_los != null) maxLos.value = d.max_los;
    losVak.appendChild(maxVeld);
    regel.appendChild(losVak);
    // Elke wijn een eigen beschrijving, in het Nederlands en het Engels
    var tekstVeld = function (klasse, label, uitleg) {
      var v = el("div", "veld"), t = el("textarea", klasse);
      t.id = keuze.id + "-" + klasse; t.rows = 5; t.maxLength = 3000;
      var l = el("label", null, label + " ");
      l.appendChild(el("span", "veld__optioneel", uitleg));
      l.htmlFor = t.id;
      v.appendChild(l); v.appendChild(t);
      regel.appendChild(v);
      return t;
    };
    var tekst = tekstVeld("beheer__droptekst", "Tekst over deze wijn", "(een witregel is een nieuwe alinea)");
    var tekstEn = tekstVeld("beheer__droptekst-en", "In het Engels", "(leeg = de Nederlandse tekst)");
    if (d) { prijs.value = kaal(d.prijs); aantal.value = d.aantal; tekst.value = d.tekst || ""; tekstEn.value = d.tekst_en || ""; }

    var vak = el("div", "beheer__dropfoto");
    var img = el("img");
    img.alt = "Foto bij deze wijn";
    var fotoWeg = el("button", "knop knop--secundair", "Foto weghalen");
    fotoWeg.type = "button";
    vak.appendChild(img); vak.appendChild(fotoWeg);
    regel.appendChild(vak);
    var zetFoto = function (adres) {
      regel.dataset.foto = adres || "";
      vak.hidden = !adres;
      if (adres) img.src = adres;
    };
    zetFoto(regel.dataset.foto);
    fotoWeg.addEventListener("click", function () { zetFoto(""); foto.value = ""; });
    foto.addEventListener("change", function (e) {
      if (e.target.files[0]) uploadFoto(e.target.files[0], dropForm.querySelector(".formulier__status"), zetFoto);
    });
    // Bij een nieuwe wijn de particuliere prijs uit de prijslijst voorstellen
    keuze.addEventListener("change", function () {
      var p = productVan(Number(keuze.value));
      if (p && !regel.dataset.id && !prijs.value && p.prijs_particulier != null) prijs.value = kaal(p.prijs_particulier);
      vulPakketInhoud();
    });
    veld("dropwijnen").appendChild(regel);
    nummerRegels();
    vulPakketInhoud();
    return regel;
  };

  var openDrop = function (d) {
    drop = d;
    dropWeg = [];
    dropForm.reset();
    melding(dropForm.querySelector(".formulier__status"));
    veld("dropwijnen").textContent = "";
    veld("droppakket").textContent = "";
    if (d) {
      var wijnen = dropWijnen(d);
      veld("dropkop").textContent = "Drop wijzigen: " + dropTitel(wijnen);
      var pks = wijnen.filter(function (w) { return w.soort === "pakket"; });
      wijnen.filter(function (w) { return w.soort !== "pakket" && (!pks.length || w.los !== false); }).forEach(function (w) { maakWijnRegel(w); });
      // Een wijn die alleen in een pakket zit, hoort bij het eerste pakket waar hij in zit
      var eigenaar = {};
      wijnen.filter(function (w) { return w.soort !== "pakket" && w.los === false; }).forEach(function (w) {
        var pk = pks.filter(function (x) { return (x.inhoud || []).some(function (f) { return Number(f.drop_id) === w.id; }); })[0] || pks[0];
        if (pk) eigenaar[w.id] = pk.id;
      });
      pks.forEach(function (pk) {
        var delen = (pk.inhoud || []).some(function (f) { return eigenaar[f.drop_id] && eigenaar[f.drop_id] !== pk.id; });
        var regel = maakPakketRegel(pk, delen);
        wijnen.filter(function (w) { return eigenaar[w.id] === pk.id; }).forEach(function (w) {
          var f = (pk.inhoud || []).filter(function (x) { return Number(x.drop_id) === w.id; })[0];
          maakPakketWijn(w, regel, f ? f.aantal : 1);
        });
      });
      dropForm.max_per_klant.value = d.max_per_klant || "";
      dropForm.open_vanaf.value = lokaal(d.open_vanaf);
      dropForm.open_tot.value = lokaal(d.open_tot);
      dropForm.toon_aantal.checked = d.toon_aantal;
      dropForm.gestopt.checked = d.gestopt;
      dropForm.levering.value = d.levering || "";
      dropForm.levering_en.value = d.levering_en || "";
    } else {
      veld("dropkop").textContent = "Nieuwe drop";
      maakWijnRegel(null);
      dropForm.open_vanaf.value = lokaal(new Date().toISOString());
    }
    dropForm.hidden = false;
    pagina.querySelector(".beheer__dropnieuw").hidden = true;
    veld("dropkop").focus();
  };
  var sluitDrop = function () {
    dropForm.hidden = true;
    pagina.querySelector(".beheer__dropnieuw").hidden = false;
  };
  pagina.querySelector("[data-actie=drop-nieuw]").addEventListener("click", function () { openDrop(null); });
  pagina.querySelector("[data-actie=drop-annuleer]").addEventListener("click", sluitDrop);
  pagina.querySelector("[data-actie=drop-wijnerbij]").addEventListener("click", function () {
    if (wijnRegels().length < MAX_WIJNEN) maakWijnRegel(null).querySelector("select").focus();
  });
  pagina.querySelector("[data-actie=drop-pakket]").addEventListener("click", function () {
    if (pakketRegels().length < MAX_PAKKETTEN) maakPakketRegel(null).querySelector("input").focus();
  });

  dropForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var status = dropForm.querySelector(".formulier__status");
    var pks = pakketRegels();
    var regels = wijnRegels().map(function (r) {
      var inPakket = r.closest(".beheer__droppakket");
      return { id: r.dataset.id ? Number(r.dataset.id) : null, foto: r.dataset.foto, sleutel: r.dataset.sleutel,
               los: !r.classList.contains("beheer__pakketwijn"), pakket: inPakket ? pks.indexOf(inPakket) : -1,
               max_los: pks.length && !r.classList.contains("beheer__pakketwijn") ? r.querySelector(".beheer__dropmaxlos").value : "",
               product_id: r.querySelector(".beheer__dropkeuze").value,
               prijs: getal(r.querySelector(".beheer__dropprijs").value),
               // Alleen in een pakket: de voorraad volgt uit het aantal pakketten (hieronder)
               aantal: inPakket ? "0" : r.querySelector(".beheer__dropaantal").value,
               per: inPakket ? parseInt(r.querySelector(".beheer__pakketper").value, 10) || 0 : 0,
               tekst: r.querySelector(".beheer__droptekst").value, tekst_en: r.querySelector(".beheer__droptekst-en").value };
    });
    var fout = regels.length ? null : "Kies minstens één wijn, los of in een pakket.";
    regels.forEach(function (w, i) {
      var welke = !w.los ? " bij een wijn in " + (pks.length > 1 ? "pakket " + (w.pakket + 1) : "het pakket") : regels.length > 1 ? " bij wijn " + (i + 1) : "";
      if (fout) return;
      if (!w.product_id) fout = "Kies een wijn" + welke + ".";
      else if (!(w.prijs > 0)) fout = "Vul de prijs per fles in" + welke + ", alleen in cijfers.";
      else if (w.aantal === "") fout = "Vul het aantal flessen in" + welke + ".";
      else if (!w.los && !(w.per >= 1 && w.per <= 24)) fout = "Vul het aantal flessen per pakket in" + welke + ".";
    });
    // Dezelfde wijn twee keer mag alleen in twee verschillende pakketten (elk met een eigen voorraad)
    if (!fout && regels.some(function (w, i) { return regels.some(function (x, j) { return j !== i && x.product_id === w.product_id && (w.los || x.los || w.pakket === x.pakket); }); })) fout = "Je hebt dezelfde wijn twee keer gekozen.";
    var pakketten = [];
    pks.forEach(function (pk, n) {
      if (fout) return;
      var welk = pks.length > 1 ? "pakket " + (n + 1) : "het pakket";
      var pakket = {
        id: pk.dataset.id ? Number(pk.dataset.id) : null, soort: "pakket", foto: pk.dataset.foto,
        naam: pk.querySelector(".beheer__pakketnaam").value.trim(), naam_en: pk.querySelector(".beheer__pakketnaam-en").value.trim(),
        prijs: getal(pk.querySelector(":scope > .beheer__velden .beheer__dropprijs").value),
        tekst: pk.querySelector(":scope > .veld > .beheer__droptekst").value, tekst_en: pk.querySelector(":scope > .veld > .beheer__droptekst-en").value,
        aantal: parseInt(pk.querySelector(".beheer__pakketaantal").value, 10) || 0,
        // Eerst de eigen wijnen van het pakket, dan flessen van de losse wijnen (en bij "delen" van andere pakketten)
        inhoud: regels.filter(function (w) { return !w.los && w.pakket === n; }).map(function (w) { return { sleutel: w.sleutel, aantal: w.per }; })
          .concat([].slice.call(pk.querySelectorAll(".beheer__pakketinhoud input")).map(function (i) {
            return { sleutel: i.dataset.sleutel, aantal: parseInt(i.value, 10) || 0 };
          })).filter(function (x) { return x.aantal > 0; })
      };
      if (!pakket.naam) fout = "Geef " + welk + " een naam.";
      else if (!(pakket.prijs > 0)) fout = "Vul de prijs van " + welk + " in, alleen in cijfers.";
      else if (!pakket.inhoud.length) fout = "Voeg een wijn toe aan " + welk + ".";
      else if (regels.some(function (w) { return !w.los && w.pakket === n; }) && !(pakket.aantal >= 1)) fout = "Vul in hoeveel pakketten je verkoopt bij " + welk + ".";
      pakketten.push(pakket);
    });
    // Voorraad van een wijn die alleen in een pakket zit: aantal pakketten × flessen per pakket,
    // opgeteld over de pakketten waar hij in zit
    if (!fout) regels.forEach(function (w) {
      if (w.los) return;
      w.aantal = String(pakketten.reduce(function (som, pk) {
        return som + pk.aantal * pk.inhoud.filter(function (x) { return x.sleutel === w.sleutel; }).reduce(function (s, x) { return s + x.aantal; }, 0);
      }, 0));
    });
    if (!fout && !dropForm.open_vanaf.value) fout = "Vul in vanaf wanneer de drop open is.";
    if (fout) { melding(status, fout, "fout"); return; }
    // Bij wijzigen blijft de eerste wijn de eerste, ook als hij in een pakket zit: anders verandert de link
    var kop = drop ? regels.map(function (w) { return w.id; }).indexOf(drop.id) : -1;
    if (kop > 0) regels.unshift(regels.splice(kop, 1)[0]);
    var samen = {
      max_per_klant: dropForm.max_per_klant.value, toon_aantal: dropForm.toon_aantal.checked, gestopt: dropForm.gestopt.checked,
      open_vanaf: new Date(dropForm.open_vanaf.value).toISOString(),
      open_tot: dropForm.open_tot.value ? new Date(dropForm.open_tot.value).toISOString() : "",
      levering: dropForm.levering.value, levering_en: dropForm.levering_en.value
    };
    var bewaar = function (w, groep) {
      return db.rpc("beheer_drop", { gegevens: Object.assign({}, samen, {
        id: w.id, product_id: w.product_id, prijs: w.prijs, aantal: w.aantal, foto: w.foto,
        tekst: w.tekst, tekst_en: w.tekst_en, groep: groep || "",
        soort: w.soort || "wijn", los: w.los !== false, max_los: w.max_los || "", naam: w.naam || "", naam_en: w.naam_en || "", inhoud: w.inhoud || []
      }) }).then(function (r) { if (r.error) throw r.error; return r.data; });
    };
    var ids = {};   // sleutel van de wijnregel → id van de drop, voor de inhoud van het pakket
    var knop = dropForm.querySelector("button[type=submit]");
    bezig(knop, "Opslaan…");
    // Eerst de eerste wijn (die bepaalt de link), dan de andere wijnen, dan de weggehaalde wijnen
    bewaar(regels[0], null)
      .then(function (eerste) {
        ids[regels[0].sleutel] = eerste;
        return regels.slice(1).reduce(function (klaar, w) {
          return klaar.then(function () { return bewaar(w, eerste).then(function (id) { ids[w.sleutel] = id; }); });
        }, Promise.resolve()).then(function () {
          return pakketten.reduce(function (klaar, pakket) {
            return klaar.then(function () {
              pakket.inhoud = pakket.inhoud.map(function (x) { return { drop_id: ids[x.sleutel], aantal: x.aantal }; });
              return bewaar(pakket, eerste);
            });
          }, Promise.resolve());
        });
      })
      .then(function () {
        return dropWeg.reduce(function (klaar, id) {
          return klaar.then(function () { return db.rpc("beheer_drop_verwijderen", { drop_id: id }); })
                      .then(function (r) { if (r.error) throw r.error; });
        }, Promise.resolve());
      })
      .then(laadAlles)
      .then(function () {
        bezig(knop);
        var nieuw = !drop;
        sluitDrop();
        toonDrops();
        melding(veld("dropmelding"), nieuw ? "De drop is opgeslagen. Kopieer de link om hem te delen." : "De drop is opgeslagen.", "goed");
      })
      .catch(function (err) { bezig(knop); melding(status, vertaal(err), "fout"); });
  });

  kostenForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var status = kostenForm.querySelector(".formulier__status");
    var bedragen = { verzendkosten: getal(kostenForm.verzendkosten.value), gratis_vanaf: getal(kostenForm.gratis_vanaf.value), gratis_amsterdam_vanaf: getal(kostenForm.gratis_amsterdam_vanaf.value) };
    if (Object.keys(bedragen).some(function (n) { return isNaN(bedragen[n]); })) { melding(status, "Vul alle drie de bedragen in, alleen in cijfers.", "fout"); return; }
    var knop = kostenForm.querySelector("button[type=submit]");
    bezig(knop, "Opslaan…");
    db.rpc("beheer_drop_instellingen", { inst: bedragen })
      .then(function (r) { if (r.error) throw r.error; return laadAlles(); })
      .then(function () { bezig(knop); toonDrops(); melding(kostenForm.querySelector(".formulier__status"), "De bezorgkosten zijn opgeslagen.", "goed"); })
      .catch(function (err) { bezig(knop); melding(status, vertaal(err), "fout"); });
  });

  // ---------- Startscherm ----------
  // Te doen en drops uit de gegevens die al geladen zijn; de omzet uit e-Boekhouden (functie factuur,
  // opdracht "cijfers") en de bezoekers (supabase/021) worden apart opgehaald.
  var startLink = function (tekst, adres, klein) {
    var li = el("li");
    var a = el("a", null, tekst);
    a.href = adres;
    li.appendChild(a);
    if (klein) li.appendChild(el("small", null, klein));
    return li;
  };
  var heel = function (n) { return "€" + Math.round(Number(n)).toLocaleString("nl-NL"); };
  var toonStart = function () {
    var nieuw = data.bestellingen.filter(function (b) { return b.status === "ontvangen"; }).length;
    var voorstel = data.bestellingen.filter(function (b) { return b.status === "voorstel"; }).length;
    var lever = data.bestellingen.filter(function (b) { return b.status === "bevestigd"; }).length;
    var webwinkel = data.hedonist.filter(function (h) { return h.status === "te_leveren"; }).length;
    var aanvragen = data.klanten.filter(function (k) { return k.status === "in_afwachting"; }).length;
    var zonderFactuur = data.hedonist.filter(function (h) { return "eb_factuur_id" in h && !h.eb_factuur_id && h.eb_factuur_fout; }).length;
    var lijst = veld("starttedoen");
    lijst.textContent = "";
    if (nieuw) lijst.appendChild(startLink(nieuw + (nieuw === 1 ? " nieuwe horecabestelling" : " nieuwe horecabestellingen"), "#bestellingen", "Bevestigen, aanpassen of afkeuren"));
    if (aanvragen) lijst.appendChild(startLink(aanvragen + (aanvragen === 1 ? " aanvraag" : " aanvragen") + " van een horecazaak", "#klanten", "Goedkeuren of afwijzen"));
    if (webwinkel) lijst.appendChild(startLink(webwinkel + (webwinkel === 1 ? " bestelling" : " bestellingen") + " uit de webwinkel te leveren", "#hedonist", "Glazen en drops"));
    if (lever) lijst.appendChild(startLink(lever + (lever === 1 ? " horecabestelling" : " horecabestellingen") + " te bezorgen", "#bestellingen", "Bevestigd, nog niet geleverd"));
    if (voorstel) lijst.appendChild(startLink(voorstel + (voorstel === 1 ? " voorstel wacht" : " voorstellen wachten") + " op de klant", "#bestellingen"));
    if (zonderFactuur) lijst.appendChild(startLink(zonderFactuur + (zonderFactuur === 1 ? " factuur" : " facturen") + " uit de webwinkel niet gelukt", "#hedonist-factuur", "Bekijk de reden en maak ze opnieuw"));
    if (!lijst.children.length) lijst.appendChild(el("li", "start__leeg", "Er wacht niets op je."));

    var drops = veld("startdrops");
    drops.textContent = "";
    var lopend = data.drops.filter(function (d) { return d.soort !== "pakket" && !d.verwijderd && !d.gestopt && !(d.open_tot && new Date(d.open_tot) < new Date()); });
    lopend.slice(0, 4).forEach(function (d) {
      var t = dropTelling(d);
      var li = startLink(dropNaam(d), "#drops", "Verkocht " + t.verkocht + " van " + d.aantal + (new Date(d.open_vanaf) > new Date() ? ", opent " + moment(d.open_vanaf) : ""));
      var balk = el("span", "start__balk");
      var vul = el("span");
      vul.style.width = Math.min(100, d.aantal ? Math.round(t.verkocht / d.aantal * 100) : 0) + "%";
      balk.appendChild(vul);
      li.appendChild(balk);
      drops.appendChild(li);
    });
    if (!lopend.length) drops.appendChild(startLink("Geen drop open", "#drops", "Maak een nieuwe drop"));

    // Bezoekers: de afgelopen 7 dagen
    var tot = new Date(), van = new Date(Date.now() - 6 * 864e5);
    db.rpc("beheer_bezoekers", { van: isoDatum(van), tot: isoDatum(tot), per: "dag" })
      .then(function (r) {
        if (r.error) throw r.error;
        veld("startbezoek").textContent = telling(r.data.bezoeken) + (r.data.bezoeken === 1 ? " bezoek" : " bezoeken") + ", " + telling(r.data.weergaven) + " bekeken pagina's";
      })
      .catch(function () { veld("startbezoek").textContent = "Nu niet beschikbaar."; });

    // Omzet uit e-Boekhouden
    var cijferMelding = veld("startcijfermelding");
    factuurFunctie({ opdracht: "cijfers" })
      .then(function (c) {
        var dl = veld("startcijfers");
        dl.querySelector("[data-cijfer=jaar]").textContent = heel(c.jaar);
        dl.querySelector("[data-cijfer=maand]").textContent = heel(c.maand);
        dl.querySelector("[data-cijfer=open]").textContent = heel(c.openstaand.bedrag);
        dl.querySelector("[data-cijfer=vergelijk]").textContent = c.vorigJaar ? "Vorig jaar tot vandaag: " + heel(c.vorigJaar) : "";
        dl.querySelector("[data-cijfer=facturen]").textContent = c.facturen + (c.facturen === 1 ? " factuur" : " facturen") + " dit jaar";
        dl.querySelector("[data-cijfer=openaantal]").textContent = c.openstaand.aantal + (c.openstaand.aantal === 1 ? " factuur" : " facturen") + ", incl. btw";
        cijferMelding.hidden = true;
        dl.hidden = false;
      })
      .catch(function (err) { cijferMelding.textContent = "De cijfers uit e-Boekhouden zijn nu niet beschikbaar. " + foutTekst(err); });
  };

  // ---------- Nieuwsmail ----------
  // Opstellen, voorbeeld en proef gaan via de functie bestelmail, die controleert of je beheerder bent
  // en in twee stappen bent ingelogd. Versturen kan alleen na een tweede klik.
  var nieuwsForm = document.getElementById("nieuwsformulier");
  var NIEUWS_CONCEPT = "vmv-nieuwsmail-concept";
  var nieuwsVelden = ["onderwerp", "kop", "tekst", "knoptekst", "knoplink"];
  try {
    var concept = JSON.parse(localStorage.getItem(NIEUWS_CONCEPT) || "{}");
    nieuwsVelden.forEach(function (n) { if (concept[n]) nieuwsForm.elements[n].value = concept[n]; });
  } catch (e) {}
  var nieuwsGegevens = function () {
    var g = {};
    nieuwsVelden.forEach(function (n) { g[n] = nieuwsForm.elements[n].value.trim(); });
    return g;
  };
  var versturenKnop = veld("nieuwsknop");
  var nieuwsKlaar = function () { delete versturenKnop.dataset.zeker; telOntvangers(); };
  nieuwsForm.addEventListener("input", function () {
    try { localStorage.setItem(NIEUWS_CONCEPT, JSON.stringify(nieuwsGegevens())); } catch (e) {}
    nieuwsKlaar();
  });
  var gekozenOntvangers = function () {
    return [].map.call(veld("ontvangers").querySelectorAll("input:checked"), function (i) { return i.value; });
  };
  var telOntvangers = function () {
    var n = gekozenOntvangers().length;
    if (!versturenKnop.dataset.zeker) versturenKnop.textContent = "Versturen naar " + n + (n === 1 ? " klant" : " klanten");
    var alle = veld("ontvangers").querySelectorAll("input:not(:disabled)");
    nieuwsForm.querySelector("[data-actie=allen]").checked = alle.length > 0 && n === alle.length;
  };
  nieuwsForm.querySelector("[data-actie=allen]").addEventListener("change", function (e) {
    veld("ontvangers").querySelectorAll("input:not(:disabled)").forEach(function (i) { i.checked = e.target.checked; });
    nieuwsKlaar();
  });
  var toonNieuws = function () {
    var plek = veld("ontvangers");
    var eerder = gekozenOntvangers();
    var eersteKeer = !plek.children.length;
    plek.textContent = "";
    data.klanten.filter(function (k) { return k.status === "goedgekeurd"; })
      .sort(function (x, y) { return x.bedrijfsnaam.localeCompare(y.bedrijfsnaam, "nl"); })
      .forEach(function (k) {
        var label = el("label", "akkoord");
        var vak = el("input");
        vak.type = "checkbox";
        vak.value = k.id;
        vak.disabled = !!k.geen_nieuwsmail;
        vak.checked = !k.geen_nieuwsmail && (eersteKeer || eerder.indexOf(k.id) >= 0);
        vak.addEventListener("change", nieuwsKlaar);
        label.appendChild(vak);
        label.appendChild(document.createTextNode(" " + k.bedrijfsnaam + " (" + k.contactpersoon + ")" + (k.geen_nieuwsmail ? ": wil geen nieuwsmail" : "")));
        plek.appendChild(label);
      });
    if (!plek.children.length) plek.appendChild(el("p", "beheer__klein", "Er zijn nog geen goedgekeurde klanten."));
    telOntvangers();
    var lijst = veld("nieuwsgeschiedenis");
    lijst.textContent = "";
    data.nieuws.forEach(function (n) {
      var li = el("li");
      li.appendChild(el("strong", null, n.onderwerp));
      li.appendChild(el("span", null, datum(n.verstuurd_op, true) + ", " + n.aantal + (n.aantal === 1 ? " klant" : " klanten")));
      lijst.appendChild(li);
    });
    if (!data.nieuws.length) lijst.appendChild(el("li", null, "Nog geen nieuwsmail verstuurd."));
  };
  var nieuwsFout = function (naam, tekst) {
    var invoer = nieuwsForm.elements[naam];
    var f = document.getElementById(invoer.id + "-fout");
    f.textContent = tekst || "";
    f.hidden = !tekst;
    if (tekst) invoer.setAttribute("aria-invalid", "true"); else invoer.removeAttribute("aria-invalid");
    return !tekst;
  };
  var nieuwsControle = function (voorbeeld) {
    var g = nieuwsGegevens();
    var goed = [
      nieuwsFout("onderwerp", voorbeeld || g.onderwerp ? "" : "Vul een onderwerp in"),
      nieuwsFout("tekst", voorbeeld || g.tekst ? "" : "Vul de tekst van de mail in"),
      nieuwsFout("knoplink", !g.knoplink || /^https:\/\/\S+$/.test(g.knoplink) ? (g.knoptekst && !g.knoplink ? "Vul de link van de knop in" : "") : "De link moet met https:// beginnen")
    ].every(Boolean);
    if (!goed) nieuwsForm.querySelector("[aria-invalid=true]").focus();
    return goed ? g : null;
  };
  // Aanroep van de functie; een foutmelding van de functie zelf tonen we zoals hij is
  var nieuwsFunctie = function (body) {
    return db.functions.invoke("bestelmail", { body: body }).then(function (r) {
      if (!r.error) return r.data;
      var ctx = r.error.context;
      return (ctx && ctx.json ? ctx.json() : Promise.reject(r.error)).then(function (j) {
        throw new Error((j && j.fout) || "Er ging iets mis. Probeer het opnieuw.");
      });
    });
  };
  var nieuwsStatus = function (tekst, soort) { melding(nieuwsForm.querySelector(".formulier__status"), tekst, soort); };
  var nieuwsMis = function (err) { nieuwsStatus((err && err.message) || "Er ging iets mis. Probeer het opnieuw.", "fout"); };

  nieuwsForm.querySelector("[data-actie=voorbeeld]").addEventListener("click", function () {
    var g = nieuwsControle(true), knop = this;
    if (!g) return;
    nieuwsStatus();
    bezig(knop, "Bezig…");
    nieuwsFunctie({ nieuwsmail: g, soort: "voorbeeld" })
      .then(function (d) {
        var vak = veld("nieuwsvoorbeeld");
        vak.hidden = false;
        vak.querySelector("iframe").srcdoc = d.html;
        vak.scrollIntoView({ behavior: "smooth", block: "start" });
      })
      .catch(nieuwsMis)
      .finally(function () { bezig(knop); });
  });
  nieuwsForm.querySelector("[data-actie=proef]").addEventListener("click", function () {
    var g = nieuwsControle(false), knop = this;
    if (!g) return;
    nieuwsStatus();
    bezig(knop, "Versturen…");
    nieuwsFunctie({ nieuwsmail: g, soort: "proef" })
      .then(function () { nieuwsStatus("Proefmail verstuurd naar info@. Kijk hoe hij eruitziet voordat je hem naar de klanten stuurt.", "goed"); })
      .catch(nieuwsMis)
      .finally(function () { bezig(knop); });
  });
  nieuwsForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var g = nieuwsControle(false);
    if (!g) return;
    var ids = gekozenOntvangers();
    if (!ids.length) { nieuwsStatus("Kies minstens één klant.", "fout"); return; }
    if (!versturenKnop.dataset.zeker) {
      versturenKnop.dataset.zeker = "1";
      versturenKnop.textContent = "Zeker weten? Klik nogmaals om naar " + ids.length + (ids.length === 1 ? " klant" : " klanten") + " te sturen";
      return;
    }
    nieuwsStatus();
    bezig(versturenKnop, "Versturen…");
    nieuwsFunctie({ nieuwsmail: g, soort: "versturen", klanten: ids })
      .then(function (d) {
        bezig(versturenKnop);
        nieuwsForm.reset();
        try { localStorage.removeItem(NIEUWS_CONCEPT); } catch (e) {}
        veld("nieuwsvoorbeeld").hidden = true;
        return laadAlles().then(function () {
          delete versturenKnop.dataset.zeker;
          toonNieuws();
          nieuwsStatus("Verstuurd naar " + d.verstuurd + (d.verstuurd === 1 ? " klant." : " klanten."), "goed");
        });
      })
      .catch(function (err) { bezig(versturenKnop); delete versturenKnop.dataset.zeker; telOntvangers(); nieuwsMis(err); });
  });

  // Op het klantscherm: wil geen nieuwsmail
  veld("geennieuws").addEventListener("change", function (e) {
    var vak = e.target, plek = veld("klantmelding");
    vak.disabled = true;
    melding(plek);
    db.rpc("beheer_nieuwsmail", { klant: klant.id, geen: vak.checked })
      .then(function (r) {
        if (r.error) throw r.error;
        klant.geen_nieuwsmail = vak.checked;
        melding(plek, vak.checked ? "Deze klant krijgt geen nieuwsmail meer." : "Deze klant krijgt weer nieuwsmail.", "goed");
      })
      .catch(function (err) { vak.checked = !vak.checked; melding(plek, vertaal(err), "fout"); })
      .finally(function () { vak.disabled = false; });
  });

  // ---------- Particulieren: één klantenlijst (supabase/034) ----------
  // Accounts, mensen uit allocaties voor particulieren en kopers uit de webwinkel, samengevoegd op e-mailadres.
  // Alleen een account kun je goedkeuren of afwijzen.
  var pfilter = null;   // null = nog niet gekozen: eerst de aanvragen als die er zijn, anders alle
  pagina.querySelectorAll("[data-pfilter]").forEach(function (k) {
    k.addEventListener("click", function () { pfilter = k.dataset.pfilter; toonParticulieren(); });
  });
  veld("particulierzoek").addEventListener("input", function () { toonParticulieren(); });
  var particulierActie = function (p, status, knop) {
    var plek = veld("particuliermelding");
    melding(plek);
    bezig(knop, "Bezig…");
    db.rpc("beheer_particulier", { particulier: p.id, status: status })
      .then(function (r) {
        if (r.error) throw r.error;
        p.status = status;
        tellers();
        toonParticulieren();
        melding(veld("particuliermelding"), p.naam + (status === "goedgekeurd" ? " is goedgekeurd en krijgt een welkomstmail." : status === "afgewezen" ? " is afgewezen." : " staat weer bij de aanvragen."), "goed");
      })
      .catch(function (err) { bezig(knop); melding(plek, vertaal(err), "fout"); });
  };
  var klantenlijst = function () {
    var per = {}, lijst = [];
    var mens = function (email, naam) {
      var m = String(email || "").trim().toLowerCase();
      if (!m) return null;
      if (!per[m]) { per[m] = { email: m, naam: String(naam || "").trim() || m, plaats: "", account: null, bestellingen: [], allocaties: [] }; lijst.push(per[m]); }
      return per[m];
    };
    data.particulieren.forEach(function (p) { var x = mens(p.email, p.naam); x.account = p; x.naam = p.naam; x.plaats = p.plaats; });
    data.hedonist.forEach(function (h) {
      var x = mens(h.email, h.naam);
      if (!x) return;
      x.bestellingen.push(h);
      if (!x.plaats && h.adres && h.adres !== "Ophalen") x.plaats = stadVan(h);
    });
    data.allocaties.filter(function (a) { return a.soort === "particulier"; }).forEach(function (a) {
      (a.allocatie_ontvangers || []).forEach(function (o) { var x = mens(o.email, o.bedrijfsnaam); if (x) x.allocaties.push({ a: a, o: o }); });
    });
    return lijst.sort(function (x, y) { return x.naam.localeCompare(y.naam, "nl", { sensitivity: "base" }); });
  };
  var toonParticulieren = function () {
    veld("particulierscript").hidden = !!data.particulierenKlaar;
    var alle = klantenlijst();
    var aanvragen = alle.filter(function (x) { return x.account && x.account.status === "in_afwachting"; }).length;
    if (pfilter === null) pfilter = aanvragen ? "in_afwachting" : "";
    var past = function (x, f) {
      return !f || (f === "in_afwachting" ? x.account && x.account.status === "in_afwachting"
        : f === "account" ? x.account && x.account.status === "goedgekeurd" : !x.account || x.account.status === "afgewezen");
    };
    var namen = { in_afwachting: "Aanvragen", account: "Met account", geen: "Zonder account" };
    pagina.querySelectorAll("[data-pfilter]").forEach(function (k) {
      var f = k.dataset.pfilter;
      k.textContent = (f ? namen[f] : "Alle") + " (" + alle.filter(function (x) { return past(x, f); }).length + ")";
      k.setAttribute("aria-pressed", f === pfilter ? "true" : "false");
    });
    var zoek = veld("particulierzoek").value.trim().toLowerCase();
    var lijst = alle.filter(function (x) { return past(x, pfilter) && (!zoek || (x.naam + " " + x.email + " " + x.plaats).toLowerCase().indexOf(zoek) >= 0); });
    var doel = veld("particulierlijst");
    doel.textContent = "";
    lijst.forEach(function (x) {
      var p = x.account;
      var d = el("details", "bestelling");
      var s = el("summary", "bestelling__kop beheer__hkop");
      var c1 = el("span", "beheer__cel");
      c1.appendChild(el("strong", null, x.naam));
      c1.appendChild(el("small", null, x.plaats || (p ? "Aangevraagd " + datum(p.aangemaakt_op, true) : "")));
      var c2 = el("span", "beheer__cel");
      c2.appendChild(el("span", null, x.email));
      c2.appendChild(el("small", null, [x.bestellingen.length ? x.bestellingen.length + (x.bestellingen.length === 1 ? " bestelling" : " bestellingen") : "",
        x.allocaties.length ? x.allocaties.length + (x.allocaties.length === 1 ? " allocatie" : " allocaties") : ""].filter(Boolean).join(", ") || "Nog niets"));
      var c3 = el("span", "beheer__cel beheer__labels");
      if (p) c3.appendChild(el("span", "label label--" + p.status, p.status === "goedgekeurd" ? "Account" : STATUS_KLANT[p.status] || p.status));
      else c3.appendChild(el("span", "label", "Geen account"));
      s.appendChild(c1); s.appendChild(c2); s.appendChild(c3); s.appendChild(el("span", "beheer__cel"));
      d.appendChild(s);
      var dl = el("dl", "beheer__gegevens beheer__gegevens--breed");
      var laatste = x.bestellingen[0];
      [["E-mail", x.email], ["Telefoon", p ? p.telefoon : laatste ? laatste.telefoon : ""],
       ["Adres", p && p.straat ? p.straat + ", " + p.postcode + " " + p.plaats : laatste && laatste.adres !== "Ophalen" ? laatste.adres : ""],
       ["Bestellingen", x.bestellingen.map(function (h) { return h.bestelnummer + " (" + datum(h.betaald_op, true) + ")"; }).join(", ")],
       ["Allocaties", x.allocaties.map(function (y) {
         return y.a.naam + ": " + (y.o.status === "geaccepteerd" ? "betaald" : y.o.status === "geweigerd" ? "geweigerd" : !y.o.gemaild_op ? "nog niet gemaild" : alOpen(y.a) ? "wacht" : "geen reactie");
       }).join(", ")],
       ["Account", p ? (p.status === "goedgekeurd" ? "Ja, sinds " : "Aangevraagd ") + datum(p.aangemaakt_op, true) : "Nee"]].forEach(function (rij) {
        if (!rij[1]) return;
        var div = el("div");
        div.appendChild(el("dt", null, rij[0]));
        div.appendChild(el("dd", null, rij[1]));
        dl.appendChild(div);
      });
      d.appendChild(dl);
      if (p) {
        var vak = el("div", "beheer__hknop");
        var knop = function (tekst, status, primair) {
          var k = el("button", "knop " + (primair ? "knop--primair" : "knop--secundair"), tekst);
          k.type = "button";
          k.addEventListener("click", function () { particulierActie(p, status, k); });
          vak.appendChild(k);
        };
        if (p.status !== "goedgekeurd") knop("Account goedkeuren", "goedgekeurd", true);
        if (p.status === "in_afwachting") knop("Afwijzen", "afgewezen");
        if (p.status === "goedgekeurd") knop("Toegang intrekken", "afgewezen");
        d.appendChild(vak);
      }
      doel.appendChild(d);
    });
    var leeg = veld("particulierleeg");
    leeg.hidden = lijst.length > 0;
    leeg.textContent = zoek ? "Niemand gevonden met deze zoekterm." : pfilter === "in_afwachting" ? "Er zijn geen nieuwe aanvragen." : "Geen particulieren.";
  };

  // ---------- Allocaties (supabase/032) ----------
  // Wijnen verdelen over restaurants: een tabel met een rij per restaurant en een kolom per wijn.
  // Opslaan, voorbeeld, proef en versturen; versturen kan alleen na een tweede klik en gaat via de
  // functie bestelmail (die controleert of je beheerder bent). Wie al gereageerd heeft, staat vast.
  var allocatieForm = document.getElementById("allocatieformulier");
  var allocatie = null;     // de allocatie die open staat; null = nieuw
  var alWijnen = [];        // product-id's, de kolommen
  var alRijen = [];         // de restaurants of particulieren: {id, klant_id, bedrijfsnaam, contactpersoon, email, status, gemaild_op, aantallen: {product: n}}
  var alSoort = "horeca";   // horeca, of particulier (supabase/033): eigen link en meteen betalen
  var alPrijzen = {};       // particulier: prijs per fles incl. btw, per wijn
  var alPakket = {};        // "Per persoon": het pakket dat nieuwe mensen krijgen (niet opgeslagen)
  var alParticulier = function () { return alSoort === "particulier"; };
  var alStatus = function (tekst, soort) { melding(allocatieForm.querySelector(".formulier__status"), tekst, soort); };
  var alOpen = function (a) { return !a.gesloten && new Date(a.reageer_voor) > new Date(); };
  var productVan = function (id) { return data.producten.filter(function (p) { return p.id === Number(id); })[0]; };
  var wijnTekst = function (p) { return p ? p.producent + " – " + p.naam + (p.jaargang ? " " + p.jaargang : "") : "Onbekende wijn"; };
  var klantVan = function (id) { return data.klanten.filter(function (k) { return k.id === id; })[0]; };
  var alVast = function (r) { return r.status && r.status !== "open"; };

  var toonAllocaties = function () {
    veld("allocatiescript").hidden = !!data.allocatiesKlaar;
    pagina.querySelector(".beheer__allocatienieuw").hidden = !allocatieForm.hidden || !data.allocatiesKlaar;
    var doel = veld("allocatielijst");
    doel.textContent = "";
    data.allocaties.forEach(function (a) {
      var o = a.allocatie_ontvangers || [];
      var tel = function (f) { return o.filter(f).length; };
      var ja = tel(function (x) { return x.status === "geaccepteerd"; }), nee = tel(function (x) { return x.status === "geweigerd"; });
      var wacht = tel(function (x) { return x.status === "open" && x.gemaild_op; }), concept = tel(function (x) { return !x.gemaild_op; });
      var d = el("details", "bestelling");
      var s = el("summary", "bestelling__kop beheer__hkop");
      var c1 = el("span", "beheer__cel");
      c1.appendChild(el("strong", null, a.naam));
      c1.appendChild(el("small", null, (a.soort === "particulier" ? "Particulieren, " : "Horeca, ") + "reageren vóór " + moment(a.reageer_voor)));
      var c2 = el("span", "beheer__cel");
      c2.appendChild(el("span", null, o.length + (a.soort === "particulier" ? (o.length === 1 ? " persoon" : " personen") : o.length === 1 ? " restaurant" : " restaurants")));
      c2.appendChild(el("small", null, [ja ? ja + (a.soort === "particulier" ? " betaald" : " geaccepteerd") : "", nee ? nee + " geweigerd" : "", wacht ? wacht + (alOpen(a) ? " wacht" + (wacht === 1 ? "" : "en") : " zonder reactie") : "", concept ? concept + " nog niet gemaild" : ""].filter(Boolean).join(", ") || "Nog niemand"));
      var c3 = el("span", "beheer__cel beheer__labels");
      c3.appendChild(el("span", "label label--" + (alOpen(a) ? "ontvangen" : "geleverd"), alOpen(a) ? "Open" : "Gesloten"));
      s.appendChild(c1); s.appendChild(c2); s.appendChild(c3);
      var flessen = 0, genomen = 0;
      o.forEach(function (x) { (x.allocatie_regels || []).forEach(function (r) { flessen += r.aantal; genomen += r.genomen || 0; }); });
      s.appendChild(el("span", "beheer__cel beheer__bedrag", (ja ? genomen + " van " : "") + flessen + " fl."));
      d.appendChild(s);
      var lijst = el("ul", "beheer__mini");
      o.forEach(function (x) {
        var li = el("li");
        li.appendChild(el("strong", null, x.bedrijfsnaam));
        li.appendChild(el("span", null, alStatusTekst(a, x)));
        lijst.appendChild(li);
      });
      d.appendChild(lijst);
      var knop = el("button", "knop knop--secundair", "Openen");
      knop.type = "button";
      knop.addEventListener("click", function () { openAllocatie(a); });
      var vak = el("div", "beheer__hknop");
      vak.appendChild(knop);
      d.appendChild(vak);
      doel.appendChild(d);
    });
    veld("allocatieleeg").hidden = !data.allocatiesKlaar || data.allocaties.length > 0;
  };
  var alStatusTekst = function (a, x) {
    if (x.status === "geaccepteerd") return (a.soort === "particulier" ? "Betaald " : "Geaccepteerd ") + datum(x.gereageerd_op, true) + (x.bestelnummer ? ", " + x.bestelnummer : "");
    if (x.status === "geweigerd") return "Geweigerd " + datum(x.gereageerd_op, true);
    if (!x.gemaild_op) return "Nog niet gemaild";
    if (a.soort === "particulier") return alOpen(a) ? "Gemaild " + datum(x.gemaild_op, true) + ", wacht op reactie" : "Geen reactie";
    var k = x.klant_id ? klantVan(x.klant_id) : null;
    var account = k && k.status === "goedgekeurd" ? "" : k ? ", account aangevraagd" : ", nog geen account";
    return (alOpen(a) ? "Gemaild " + datum(x.gemaild_op, true) + ", wacht op reactie" : "Geen reactie") + account;
  };

  var openAllocatie = function (a) {
    allocatie = a;
    allocatieForm.reset();
    alStatus();
    veld("allocatievoorbeeld").hidden = true;
    delete allocatieForm.querySelector("[data-actie=allocatie-versturen]").dataset.zeker;
    delete allocatieForm.querySelector("[data-actie=allocatie-verwijderen]").dataset.zeker;
    veld("allocatienieuwklant").hidden = true;
    veld("allocatiekop").textContent = a ? "Allocatie: " + a.naam : "Nieuwe allocatie";
    // Horeca of particulier kies je bij een nieuwe allocatie; daarna staat het vast
    alSoort = a ? a.soort || "horeca" : "horeca";
    alPrijzen = {};
    alPakket = {};
    veld("allocatiekies").hidden = true;
    allocatieForm.querySelectorAll("input[name=soort]").forEach(function (i) { i.checked = i.value === alSoort; i.disabled = !!a; });
    veld("allocatiesoort").hidden = !!a;
    // De foto bovenin de mail: de wijngaard, of een foto of fles van een producent
    var foto = veld("allocatiefoto");
    foto.textContent = "";
    var optie = function (waarde, tekst) { var o = el("option", null, tekst); o.value = waarde; foto.appendChild(o); };
    optie("", "De wijngaard (standaard)");
    siteProducenten.forEach(function (p) {
      if (p.foto) optie(p.foto, p.naam);
      if (p.fles) optie(p.fles, p.naam + ", fles");
    });
    if (a) {
      ["naam", "onderwerp", "kop", "tekst"].forEach(function (n) { allocatieForm.elements[n].value = a[n] || ""; });
      allocatieForm.reageer_voor.value = lokaal(a.reageer_voor);
      allocatieForm.minder_mag.checked = a.minder_mag;
      allocatieForm.gesloten.checked = a.gesloten;
      // Een eigen foto staat niet in de lijst: als eigen keuze erbij
      if (a.foto && !foto.querySelector("option[value='" + a.foto.replace(/'/g, "") + "']")) eigenFotoOptie(a.foto);
      foto.value = a.foto || "";
      alWijnen = [];
      alRijen = (a.allocatie_ontvangers || []).slice().sort(function (x, y) { return x.id - y.id; }).map(function (x) {
        var rij = { id: x.id, klant_id: x.klant_id, bestelnummer: x.bestelnummer, bedrijfsnaam: x.bedrijfsnaam, contactpersoon: x.contactpersoon, email: x.email,
                    status: x.status, gemaild_op: x.gemaild_op, gereageerd_op: x.gereageerd_op, bestelling_id: x.bestelling_id, aantallen: {}, genomen: {} };
        (x.allocatie_regels || []).slice().sort(function (p, q) { return p.id - q.id; }).forEach(function (r) {
          if (alWijnen.indexOf(r.product_id) < 0) alWijnen.push(r.product_id);
          rij.aantallen[r.product_id] = r.aantal;
          if (r.prijs != null && !(r.product_id in alPrijzen)) alPrijzen[r.product_id] = Number(r.prijs);
          if (r.genomen != null) rij.genomen[r.product_id] = r.genomen;
        });
        return rij;
      });
    } else {
      // Standaard: over een week, om 18.00 uur
      var d = new Date(Date.now() + 7 * 864e5);
      d.setHours(18, 0, 0, 0);
      allocatieForm.reageer_voor.value = lokaal(d.toISOString());
      alWijnen = []; alRijen = [];
    }
    allocatieForm.querySelector(".beheer__allocatieweg").hidden = !a;
    veld("allocatiefotoupload").value = "";
    toonAllocatieFoto();
    alTeksten();
    vulAllocatieKeuzes();
    tekenVerdeling();
    allocatieForm.hidden = false;
    pagina.querySelector(".beheer__allocatienieuw").hidden = true;
    veld("allocatiekop").focus();
  };
  // Eigen foto: verkleinen en in de opslag van de drops zetten (uploadFoto), daarna in de keuzelijst
  var eigenFotoOptie = function (adres) {
    var o = el("option", null, "Eigen foto");
    o.value = adres;
    veld("allocatiefoto").insertBefore(o, veld("allocatiefoto").children[1] || null);
  };
  var toonAllocatieFoto = function () {
    var v = veld("allocatiefoto").value;
    var site = v.charAt(0) === "/" ? v : "";
    veld("allocatiefotovak").hidden = !v;
    if (v) veld("allocatiefotobeeld").src = site ? site : v;
  };
  veld("allocatiefoto").addEventListener("change", toonAllocatieFoto);
  veld("allocatiefotoupload").addEventListener("change", function (e) {
    if (!e.target.files[0]) return;
    uploadFoto(e.target.files[0], allocatieForm.querySelector(".formulier__status"), function (adres) {
      eigenFotoOptie(adres);
      veld("allocatiefoto").value = adres;
      toonAllocatieFoto();
    });
  });
  var alTeksten = function () {
    var p = alParticulier();
    veld("allocatiemensenknop").textContent = p ? "Mensen toevoegen" : "Restaurants toevoegen";
    veld("allocatieanderknop").textContent = p ? "Iemand die er niet in staat" : "Restaurant zonder account";
    veld("allocatienknaam").textContent = p ? "Naam" : "Naam van de zaak";
    veld("allocatienkcontact").hidden = p;
    veld("allocatieuitleg").textContent = p
      ? "Kies een producent (al zijn wijnen komen erbij) of losse wijnen, vul bij \"Per persoon\" het pakket in en voeg mensen toe: ze krijgen dat pakket vanzelf. Per persoon kun je het daarna aanpassen. Bij elke wijn staat de prijs per fles incl. btw (de particuliere prijs uit de prijslijst; je kunt hem aanpassen). Wie al gereageerd heeft, kun je niet meer wijzigen."
      : "Kies een producent (al zijn wijnen komen erbij) of losse wijnen, vul bij \"Per persoon\" het pakket in en voeg restaurants toe: ze krijgen dat pakket vanzelf. Per restaurant kun je het daarna aanpassen. Wie al gereageerd heeft, kun je niet meer wijzigen.";
  };
  allocatieForm.querySelectorAll("input[name=soort]").forEach(function (i) {
    i.addEventListener("change", function () {
      if (!i.checked || allocatie) return;
      alSoort = i.value;
      // Een andere soort: andere ontvangers (een klant is geen particulier en andersom)
      alRijen = [];
      alTeksten();
      vulAllocatieKeuzes();
      tekenVerdeling();
    });
  });
  var sluitAllocatie = function () {
    allocatieForm.hidden = true;
    allocatie = null;
    toonAllocaties();
  };

  // De keuzelijsten voor een wijn en een restaurant
  var vulAllocatieKeuzes = function () {
    // Een producent: al zijn wijnen (die nog niet in de tabel staan) in één keer
    var prod = veld("allocatieproducent");
    prod.textContent = "";
    var leeg = el("option", null, "Kies een producent…"); leeg.value = ""; prod.appendChild(leeg);
    var perProducent = {};
    data.producten.filter(function (p) { return p.soort === "wijn" && p.actief && alWijnen.indexOf(p.id) < 0; }).forEach(function (p) {
      perProducent[p.producent] = (perProducent[p.producent] || 0) + 1;
    });
    Object.keys(perProducent).sort(function (x, y) { return x.localeCompare(y, "nl"); }).forEach(function (n) {
      var o = el("option", null, n + " (" + perProducent[n] + (perProducent[n] === 1 ? " wijn)" : " wijnen)"));
      o.value = n;
      prod.appendChild(o);
    });
    var wijn = veld("allocatiewijn");
    wijn.textContent = "";
    leeg = el("option", null, "Kies een wijn…"); leeg.value = ""; wijn.appendChild(leeg);
    var groepen = {};
    data.producten.filter(function (p) { return p.soort === "wijn" && alWijnen.indexOf(p.id) < 0; }).forEach(function (p) {
      if (!groepen[p.producent]) { groepen[p.producent] = el("optgroup"); groepen[p.producent].label = p.producent; wijn.appendChild(groepen[p.producent]); }
      var o = el("option", null, p.naam + (p.jaargang ? " " + p.jaargang : "") + (p.formaat && p.formaat !== "75 cl" ? " (" + p.formaat + ")" : "") + (p.allocatie ? ", allocatie" : "") + (p.actief ? "" : ", verborgen"));
      o.value = p.id;
      groepen[p.producent].appendChild(o);
    });
    if (!veld("allocatiekies").hidden) tekenKandidaten();
  };
  // Wie je kunt toevoegen: horecaklanten, of (particulieren) mensen met een account en eerdere kopers
  var alKandidaten = function () {
    var bekend = alRijen.map(function (r) { return String(r.email).toLowerCase(); });
    if (!alParticulier()) {
      var al = alRijen.map(function (r) { return r.klant_id; });
      return data.klanten.filter(function (k) { return k.status !== "afgewezen" && al.indexOf(k.id) < 0 && bekend.indexOf(String(k.email).toLowerCase()) < 0; })
        .sort(function (x, y) { return x.bedrijfsnaam.localeCompare(y.bedrijfsnaam, "nl"); })
        .map(function (k) {
          return { naam: k.bedrijfsnaam, uitleg: [k.plaats, k.status === "in_afwachting" ? "aanvraag" : ""].filter(Boolean).join(", "),
                   rij: { klant_id: k.id, bedrijfsnaam: k.bedrijfsnaam, contactpersoon: k.contactpersoon, email: k.email } };
        });
    }
    var mensen = {};
    data.particulieren.filter(function (p) { return p.status === "goedgekeurd"; }).forEach(function (p) {
      var m = String(p.email).toLowerCase();
      if (bekend.indexOf(m) < 0) mensen[m] = { naam: p.naam, uitleg: m + ", heeft een account" + (p.plaats ? ", " + p.plaats : "") };
    });
    data.hedonist.forEach(function (h) {
      var m = String(h.email || "").trim().toLowerCase();
      if (m && !(m in mensen) && bekend.indexOf(m) < 0) mensen[m] = { naam: String(h.naam || "").trim() || m, uitleg: m };
    });
    return Object.keys(mensen).sort(function (x, y) { return mensen[x].naam.localeCompare(mensen[y].naam, "nl"); }).map(function (m) {
      return { naam: mensen[m].naam, uitleg: mensen[m].uitleg, rij: { klant_id: null, bedrijfsnaam: mensen[m].naam, contactpersoon: "", email: m } };
    });
  };
  var kandidaten = [];
  var tekenKandidaten = function () {
    var doel = veld("allocatiekieslijst");
    var aan = {};
    doel.querySelectorAll("input:checked").forEach(function (i) { aan[i.value] = true; });
    doel.textContent = "";
    kandidaten = alKandidaten();
    var zoek = veld("allocatiezoek").value.trim().toLowerCase();
    var getoond = 0;
    kandidaten.forEach(function (k, i) {
      if (zoek && (k.naam + " " + k.uitleg).toLowerCase().indexOf(zoek) < 0) return;
      var label = el("label", "akkoord");
      var vak = el("input");
      vak.type = "checkbox"; vak.value = String(i);
      vak.checked = !!aan[String(i)];
      label.appendChild(vak);
      label.appendChild(document.createTextNode(" " + k.naam + " "));
      if (k.uitleg) label.appendChild(el("small", null, k.uitleg));
      doel.appendChild(label);
      getoond++;
    });
    if (!getoond) doel.appendChild(el("p", "beheer__klein", kandidaten.length ? "Niemand gevonden met deze zoekterm." : "Iedereen staat er al in. Voeg iemand toe die er niet in staat."));
  };
  // Nieuwe mensen krijgen het pakket ("Per persoon" bovenaan de tabel)
  var nieuweRij = function (rij) {
    var a = {};
    alWijnen.forEach(function (id) { if (alPakket[id] > 0) a[id] = alPakket[id]; });
    return Object.assign({ status: "open", aantallen: a, genomen: {} }, rij);
  };
  veld("allocatieproducent").addEventListener("change", function (e) {
    var n = e.target.value;
    if (!n) return;
    data.producten.filter(function (p) { return p.soort === "wijn" && p.actief && p.producent === n && alWijnen.indexOf(p.id) < 0; })
      .forEach(function (p) { alWijnen.push(p.id); });
    vulAllocatieKeuzes();
    tekenVerdeling();
  });
  veld("allocatiewijn").addEventListener("change", function (e) {
    if (!e.target.value) return;
    alWijnen.push(Number(e.target.value));
    vulAllocatieKeuzes();
    tekenVerdeling();
  });
  allocatieForm.querySelector("[data-actie=allocatie-mensen]").addEventListener("click", function () {
    var vak = veld("allocatiekies");
    vak.hidden = !vak.hidden;
    if (!vak.hidden) { veld("allocatiezoek").value = ""; tekenKandidaten(); veld("allocatiezoek").focus(); }
  });
  veld("allocatiezoek").addEventListener("input", tekenKandidaten);
  veld("allocatiezoek").addEventListener("keydown", function (e) { if (e.key === "Enter") e.preventDefault(); });
  allocatieForm.querySelector("[data-actie=allocatie-kies-alles]").addEventListener("click", function () {
    var vakjes = veld("allocatiekieslijst").querySelectorAll("input");
    var alles = [].every.call(vakjes, function (i) { return i.checked; });
    vakjes.forEach(function (i) { i.checked = !alles; });
  });
  allocatieForm.querySelector("[data-actie=allocatie-kies-toevoegen]").addEventListener("click", function () {
    var gekozen = [].map.call(veld("allocatiekieslijst").querySelectorAll("input:checked"), function (i) { return kandidaten[Number(i.value)]; });
    if (!gekozen.length) { alStatus("Vink eerst aan wie je wilt toevoegen.", "fout"); return; }
    gekozen.forEach(function (k) { alRijen.push(nieuweRij(k.rij)); });
    alStatus(gekozen.length + (gekozen.length === 1 ? " toegevoegd." : " toegevoegd.") + (Object.keys(alPakket).length ? " Ze hebben het pakket gekregen." : ""), "goed");
    veld("allocatiekies").hidden = true;
    vulAllocatieKeuzes();
    tekenVerdeling();
  });
  allocatieForm.querySelector("[data-actie=allocatie-kies-sluit]").addEventListener("click", function () { veld("allocatiekies").hidden = true; });
  allocatieForm.querySelector("[data-actie=allocatie-kies-ander]").addEventListener("click", function () {
    veld("allocatienieuwklant").hidden = false;
    document.getElementById("al-nk-naam").focus();
  });
  allocatieForm.querySelector("[data-actie=allocatie-leeg]").addEventListener("click", function () {
    var voor = alWijnen.length;
    alWijnen = alWijnen.filter(function (id) { return alRijen.some(function (r) { return r.aantallen[id] > 0; }) || alPakket[id] > 0; });
    alStatus(voor - alWijnen.length ? (voor - alWijnen.length) + (voor - alWijnen.length === 1 ? " wijn weggehaald." : " wijnen weggehaald.") : "Alle wijnen hebben flessen.", "goed");
    vulAllocatieKeuzes();
    tekenVerdeling();
  });
  allocatieForm.querySelector("[data-actie=allocatie-nieuwklant]").addEventListener("click", function () {
    var naam = document.getElementById("al-nk-naam"), contact = document.getElementById("al-nk-contact"), mail = document.getElementById("al-nk-email");
    var adres = mail.value.trim().toLowerCase();
    if (!naam.value.trim()) { alStatus(alParticulier() ? "Vul de naam in." : "Vul de naam van de zaak in.", "fout"); naam.focus(); return; }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(adres)) { alStatus("Vul een geldig e-mailadres in.", "fout"); mail.focus(); return; }
    if (alRijen.some(function (r) { return String(r.email).toLowerCase() === adres; })) { alStatus("Dit e-mailadres staat er al in.", "fout"); return; }
    // Heeft dit adres toch een account? Dan die klant
    var k = alParticulier() ? null : data.klanten.filter(function (x) { return String(x.email).toLowerCase() === adres; })[0];
    alRijen.push(nieuweRij(k ? { klant_id: k.id, bedrijfsnaam: k.bedrijfsnaam, contactpersoon: k.contactpersoon, email: k.email }
                             : { klant_id: null, bedrijfsnaam: naam.value.trim(), contactpersoon: contact.value.trim(), email: adres }));
    alStatus(k ? "Dit e-mailadres hoort bij " + k.bedrijfsnaam + ", die al een account heeft. We gebruiken dat account." : "");
    naam.value = ""; contact.value = ""; mail.value = "";
    veld("allocatienieuwklant").hidden = true;
    vulAllocatieKeuzes();
    tekenVerdeling();
  });

  // De tabel: een rij per restaurant, een kolom per wijn, en onderaan de totalen
  var tekenVerdeling = function () {
    var t = veld("allocatietabel");
    t.textContent = "";
    if (!alWijnen.length && !alRijen.length) {
      t.appendChild(el("caption", "beheer__klein", "Kies hierboven een producent of een wijn, en voeg mensen toe."));
      return;
    }
    var kop = t.appendChild(el("thead")).appendChild(el("tr"));
    kop.appendChild(el("th", null, alParticulier() ? "Wie" : "Restaurant"));
    alWijnen.forEach(function (id) {
      var p = productVan(id);
      var th = el("th", "beheer__verdeelwijn");
      th.appendChild(el("span", null, p ? p.naam + (p.jaargang ? " " + p.jaargang : "") + (p.formaat && p.formaat !== "75 cl" ? " (" + p.formaat + ")" : "") : "Onbekende wijn"));
      if (p && !alParticulier()) th.appendChild(el("small", null, p.producent + ", " + euro(p.prijs_ex) + " excl. btw"));
      if (p && alParticulier()) {
        th.appendChild(el("small", null, p.producent));
        // Prijs per fles incl. btw: standaard de particuliere prijs uit de prijslijst
        if (!(id in alPrijzen) && Number(p.prijs_particulier) > 0) alPrijzen[id] = Number(p.prijs_particulier);
        var pl = el("label", "beheer__verdeelprijs");
        pl.appendChild(el("span", null, "Prijs incl. btw"));
        var pi = el("input");
        pi.type = "text"; pi.inputMode = "decimal"; pi.autocomplete = "off";
        pi.value = alPrijzen[id] ? String(alPrijzen[id]).replace(".", ",") : "";
        pi.disabled = alRijen.some(function (r) { return r.gemaild_op && r.aantallen[id]; });
        pi.addEventListener("input", function () { var g = getal(pi.value); if (g > 0) alPrijzen[id] = g; else delete alPrijzen[id]; });
        pl.appendChild(pi);
        th.appendChild(pl);
      }
      if (!alRijen.some(function (r) { return alVast(r) && r.aantallen[id]; })) {
        var weg = el("button", "beheer__tekstknop", "Weghalen");
        weg.type = "button";
        weg.addEventListener("click", function () {
          alWijnen.splice(alWijnen.indexOf(id), 1);
          alRijen.forEach(function (r) { delete r.aantallen[id]; });
          delete alPakket[id];
          vulAllocatieKeuzes();
          tekenVerdeling();
        });
        th.appendChild(weg);
      }
      kop.appendChild(th);
    });
    kop.appendChild(el("th", null, "Status"));
    kop.appendChild(el("th"));
    var body = t.appendChild(el("tbody"));
    // Per persoon: vul één keer het pakket in; nieuwe mensen krijgen het vanzelf, en met de knop iedereen
    if (alWijnen.length) {
      var pr = body.appendChild(el("tr", "beheer__verdeelpakket"));
      var pth = el("th");
      pth.appendChild(el("strong", null, "Per persoon"));
      pth.appendChild(el("small", null, "Het pakket voor iedereen die je toevoegt"));
      pr.appendChild(pth);
      alWijnen.forEach(function (id) {
        var td = el("td", "beheer__getal");
        var invoer = el("input", "beheer__verdeelaantal");
        invoer.type = "number"; invoer.min = "0"; invoer.max = "1200"; invoer.inputMode = "numeric";
        invoer.value = alPakket[id] || "";
        invoer.setAttribute("aria-label", "Flessen " + wijnTekst(productVan(id)) + " per persoon");
        invoer.addEventListener("input", function () {
          var n = parseInt(invoer.value, 10);
          if (n > 0) alPakket[id] = n; else delete alPakket[id];
          delete iedereen.dataset.zeker;
          iedereen.textContent = "Bij iedereen invullen";
        });
        td.appendChild(invoer);
        pr.appendChild(td);
      });
      pr.appendChild(el("td"));
      var pa = el("td", "beheer__verdeelacties");
      var iedereen = el("button", "beheer__tekstknop", "Bij iedereen invullen");
      iedereen.type = "button";
      iedereen.addEventListener("click", function () {
        var open = alRijen.filter(function (x) { return !alVast(x); });
        if (!open.length) { alStatus("Voeg eerst mensen toe; zij krijgen dan dit pakket.", "fout"); return; }
        if (!iedereen.dataset.zeker) { iedereen.dataset.zeker = "1"; iedereen.textContent = "Klik nogmaals: " + open.length + " overschrijven"; return; }
        open.forEach(function (x) { x.aantallen = {}; alWijnen.forEach(function (id) { if (alPakket[id] > 0) x.aantallen[id] = alPakket[id]; }); });
        alStatus("Het pakket staat bij " + open.length + (open.length === 1 ? " ontvanger." : " ontvangers.") + " Je kunt per persoon nog aanpassen.", "goed");
        tekenVerdeling();
      });
      pa.appendChild(iedereen);
      pr.appendChild(pa);
    }
    alRijen.forEach(function (r, i) {
      var tr = body.appendChild(el("tr"));
      var th = el("th");
      th.appendChild(el("strong", null, r.bedrijfsnaam));
      var k = r.klant_id ? klantVan(r.klant_id) : null;
      th.appendChild(el("small", null, (r.contactpersoon ? r.contactpersoon + ", " : "") + r.email + (alParticulier() || (k && k.status === "goedgekeurd") ? "" : k ? " (account aangevraagd)" : " (nog geen account)")));
      tr.appendChild(th);
      alWijnen.forEach(function (id) {
        var td = el("td", "beheer__getal");
        if (alVast(r)) {
          td.textContent = r.status === "geaccepteerd" && r.genomen[id] != null && r.genomen[id] !== r.aantallen[id]
            ? r.genomen[id] + " van " + (r.aantallen[id] || 0) : String(r.aantallen[id] || "–");
        } else {
          var invoer = el("input", "beheer__verdeelaantal");
          invoer.type = "number"; invoer.min = "0"; invoer.max = "1200"; invoer.inputMode = "numeric";
          invoer.value = r.aantallen[id] || "";
          invoer.setAttribute("aria-label", "Flessen " + wijnTekst(productVan(id)) + " voor " + r.bedrijfsnaam);
          invoer.addEventListener("input", function () {
            var n = parseInt(invoer.value, 10);
            if (n > 0) r.aantallen[id] = n; else delete r.aantallen[id];
            tekenTotalen();
          });
          td.appendChild(invoer);
        }
        tr.appendChild(td);
      });
      var st = el("td");
      st.appendChild(el("span", null, allocatie && r.id ? alStatusTekst(allocatie, r) : "Nog niet opgeslagen"));
      var b = r.bestelling_id && data.bestellingen.filter(function (x) { return x.id === r.bestelling_id; })[0];
      if (b) {
        var a = el("a", null, b.bestelnummer);
        a.href = "#bestelling-" + b.id;
        st.appendChild(el("br"));
        st.appendChild(a);
      }
      // Particulier: de betaalde bestelling staat onder Webwinkel
      if (r.bestelnummer) {
        var w = el("a", null, "Webwinkel");
        w.href = "#hedonist";
        st.appendChild(el("br"));
        st.appendChild(w);
      }
      tr.appendChild(st);
      var acties = el("td", "beheer__verdeelacties");
      if (r.id) {
        var vb = el("button", "beheer__tekstknop", "Voorbeeld");
        vb.type = "button";
        vb.addEventListener("click", function () { allocatieVoorbeeld(r.id, vb); });
        acties.appendChild(vb);
      }
      if (!alVast(r)) {
        if (r.id && r.gemaild_op) {
          var opnieuw = el("button", "beheer__tekstknop", "Opnieuw mailen");
          opnieuw.type = "button";
          opnieuw.addEventListener("click", function () { allocatieVersturen(opnieuw, [r.id]); });
          acties.appendChild(opnieuw);
        }
        var weg = el("button", "beheer__tekstknop", "Weghalen");
        weg.type = "button";
        weg.addEventListener("click", function () { alRijen.splice(i, 1); vulAllocatieKeuzes(); tekenVerdeling(); });
        acties.appendChild(weg);
      }
      tr.appendChild(acties);
    });
    t.appendChild(el("tfoot"));
    tekenTotalen();
  };
  var tekenTotalen = function () {
    var voet = veld("allocatietabel").querySelector("tfoot");
    if (!voet) return;
    voet.textContent = "";
    var rij = function (label, waarde) {
      var tr = voet.appendChild(el("tr"));
      tr.appendChild(el("th", null, label));
      alWijnen.forEach(function (id) { tr.appendChild(el("td", "beheer__getal", String(waarde(id)))); });
      tr.appendChild(el("td")); tr.appendChild(el("td"));
    };
    var som = function (f) { return function (id) { return alRijen.reduce(function (s, r) { return s + (f(r, id) || 0); }, 0); }; };
    rij("Verdeeld", som(function (r, id) { return r.aantallen[id]; }));
    if (alRijen.some(function (r) { return r.status === "geaccepteerd"; })) {
      rij(alParticulier() ? "Betaald" : "Geaccepteerd", som(function (r, id) { return r.status === "geaccepteerd" ? (r.genomen[id] != null ? r.genomen[id] : r.aantallen[id]) : 0; }));
    }
  };

  // Opslaan; geeft het id van de allocatie terug
  var bewaarAllocatie = function () {
    var f = allocatieForm;
    if (!f.naam.value.trim()) { f.naam.focus(); return Promise.reject(new Error("Geef de allocatie een naam.")); }
    if (!f.reageer_voor.value) { f.reageer_voor.focus(); return Promise.reject(new Error("Vul in tot wanneer restaurants kunnen reageren.")); }
    var leeg = alRijen.filter(function (r) { return !alVast(r) && !alWijnen.some(function (id) { return r.aantallen[id] > 0; }); })[0];
    if (leeg) return Promise.reject(new Error("Geef " + leeg.bedrijfsnaam + " minstens één fles, of haal " + (alParticulier() ? "hem" : "het restaurant") + " weg."));
    var zonderPrijs = alParticulier() && alWijnen.filter(function (id) { return !(alPrijzen[id] > 0) && alRijen.some(function (r) { return r.aantallen[id] > 0; }); })[0];
    if (zonderPrijs) return Promise.reject(new Error("Vul de prijs per fles in bij " + wijnTekst(productVan(zonderPrijs)) + " (incl. btw)."));
    var gegevens = {
      id: allocatie ? allocatie.id : "", soort: alSoort, naam: f.naam.value.trim(), onderwerp: f.onderwerp.value.trim(), kop: f.kop.value.trim(),
      tekst: f.tekst.value.trim(), reageer_voor: new Date(f.reageer_voor.value).toISOString(),
      minder_mag: f.minder_mag.checked, gesloten: f.gesloten.checked, foto: f.foto.value,
      ontvangers: alRijen.map(function (r) {
        return { id: r.id || "", klant_id: r.klant_id || "", bedrijfsnaam: r.bedrijfsnaam, contactpersoon: r.contactpersoon || "", email: r.email,
                 regels: alWijnen.filter(function (id) { return r.aantallen[id] > 0; }).map(function (id) { return { product_id: id, aantal: r.aantallen[id], prijs: alParticulier() ? alPrijzen[id] : "" }; }) };
      })
    };
    return db.rpc("beheer_allocatie", { gegevens: gegevens })
      .then(function (r) { if (r.error) throw r.error; return laadAlles().then(function () { return r.data; }); })
      .then(function (id) {
        // Opnieuw openen met wat er nu in de database staat (met de nummers van de nieuwe restaurants)
        var a = data.allocaties.filter(function (x) { return x.id === id; })[0];
        var voorbeeld = !veld("allocatievoorbeeld").hidden;
        if (a) openAllocatie(a);
        veld("allocatievoorbeeld").hidden = !voorbeeld;
        tellers();
        toonAllocaties();   // ook het overzicht onder het formulier bijwerken
        return id;
      });
  };
  var alFout = function (err) {
    var m = (err && err.message) || "";
    // Meldingen van de database en de functie zijn al in gewoon Nederlands
    alStatus(/allocatie|restaurant|klant|wijn|fles|prijs|e-mail|onderwerp|ontvanger|iedereen|^vul |^geef |^kies |^voeg |gesloten|datum/i.test(m) ? m.replace(/\.?$/, ".") : vertaal(err), "fout");
  };
  allocatieForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var knop = allocatieForm.querySelector("button[type=submit]");
    alStatus();
    bezig(knop, "Opslaan…");
    bewaarAllocatie()
      .then(function () { alStatus("De allocatie is opgeslagen. Er is nog niets gemaild.", "goed"); })
      .catch(alFout)
      .finally(function () { bezig(knop); });
  });
  var allocatieVoorbeeld = function (ontvanger, knop) {
    alStatus();
    bezig(knop, "Bezig…");
    bewaarAllocatie()
      .then(function (id) {
        var o = ontvanger || (alRijen.filter(function (r) { return !alVast(r); })[0] || alRijen[0] || {}).id;
        return nieuwsFunctie({ allocatie: { id: id, soort: "voorbeeld", ontvanger: o } }).then(function (d) {
          var rij = alRijen.filter(function (r) { return r.id === o; })[0];
          var vak = veld("allocatievoorbeeld");
          vak.hidden = false;
          veld("allocatievoorbeeldvoor").textContent = rij ? "voor " + rij.bedrijfsnaam + ", onderwerp: " + d.onderwerp : "";
          vak.querySelector("iframe").srcdoc = d.html;
          vak.scrollIntoView({ behavior: "smooth", block: "start" });
        });
      })
      .catch(alFout)
      .finally(function () { bezig(knop); });
  };
  allocatieForm.querySelector("[data-actie=allocatie-voorbeeld]").addEventListener("click", function () { allocatieVoorbeeld(null, this); });
  allocatieForm.querySelector("[data-actie=allocatie-proef]").addEventListener("click", function () {
    var knop = this;
    alStatus();
    bezig(knop, "Versturen…");
    bewaarAllocatie()
      .then(function (id) {
        var o = (alRijen.filter(function (r) { return !alVast(r); })[0] || alRijen[0] || {}).id;
        return nieuwsFunctie({ allocatie: { id: id, soort: "proef", ontvanger: o } });
      })
      .then(function () { alStatus("Proefmail verstuurd naar info@, met de allocatie van de eerste in de lijst.", "goed"); })
      .catch(alFout)
      .finally(function () { bezig(knop); });
  });
  // Versturen naar de restaurants die nog geen mail kregen (of, met "opnieuw", naar dat ene restaurant)
  var allocatieVersturen = function (knop, opnieuw) {
    var f = allocatieForm;
    var naar = opnieuw ? opnieuw.length : alRijen.filter(function (r) { return !alVast(r) && !r.gemaild_op; }).length;
    if (!naar) { alStatus("Iedereen heeft de mail al gekregen.", "fout"); return; }
    if (!f.onderwerp.value.trim() || !f.tekst.value.trim()) { alStatus("Vul een onderwerp en een tekst voor de mail in.", "fout"); (f.onderwerp.value.trim() ? f.tekst : f.onderwerp).focus(); return; }
    if (!knop.dataset.zeker) {
      knop.dataset.zeker = "1";
      knop.dataset.oud = knop.textContent;
      knop.textContent = "Zeker weten? Klik nogmaals om naar " + naar + (alParticulier() ? (naar === 1 ? " persoon" : " personen") : naar === 1 ? " restaurant" : " restaurants") + " te mailen";
      return;
    }
    alStatus();
    knop.textContent = knop.dataset.oud;
    delete knop.dataset.zeker;
    bezig(knop, "Versturen…");
    bewaarAllocatie()
      .then(function (id) { return nieuwsFunctie({ allocatie: { id: id, soort: "versturen", opnieuw: opnieuw || [] } }); })
      .then(function (d) {
        return laadAlles().then(function () {
          var a = data.allocaties.filter(function (x) { return allocatie && x.id === allocatie.id; })[0];
          if (a) openAllocatie(a);
          alStatus("Verstuurd naar " + d.verstuurd + (alParticulier() ? (d.verstuurd === 1 ? " persoon." : " personen.") : d.verstuurd === 1 ? " restaurant." : " restaurants."), "goed");
        });
      })
      .catch(alFout)
      .finally(function () { if (knop.isConnected) bezig(knop); });
  };
  allocatieForm.querySelector("[data-actie=allocatie-versturen]").addEventListener("click", function () { allocatieVersturen(this, null); });
  allocatieForm.querySelector("[data-actie=allocatie-annuleer]").addEventListener("click", sluitAllocatie);
  allocatieForm.querySelector("[data-actie=allocatie-verwijderen]").addEventListener("click", function () {
    var knop = this;
    if (!allocatie) return;
    if (!knop.dataset.zeker) { knop.dataset.zeker = "1"; knop.textContent = "Zeker weten? Klik nogmaals om te verwijderen"; return; }
    bezig(knop, "Verwijderen…");
    db.rpc("beheer_allocatie_verwijderen", { allocatie: allocatie.id })
      .then(function (r) { if (r.error) throw r.error; return laadAlles(); })
      .then(function () {
        bezig(knop); knop.textContent = "Allocatie verwijderen"; delete knop.dataset.zeker;
        sluitAllocatie();
        tellers();
        melding(veld("allocatiemelding"), "De allocatie is verwijderd. Bestellingen die eruit kwamen blijven bestaan.", "goed");
      })
      .catch(function (err) { bezig(knop); alFout(err); });
  });
  pagina.querySelector("[data-actie=allocatie-nieuw]").addEventListener("click", function () { melding(veld("allocatiemelding")); openAllocatie(null); });

  // ---------- Prijslijst: afdrukken of als PDF bewaren ----------
  // Horeca: prijzen excl. btw, met de voorwaarden uit de instellingen. Particulier: de particuliere
  // prijs incl. btw (supabase/017); wijnen zonder particuliere prijs staan er niet op.
  var lijstsoort = "horeca";
  var REGIONAAM = { Franken: "Duitsland", "Piëmont": "Italië" };
  var REGIOVOLGORDE = ["Champagne", "Bourgogne", "Duitsland", "Italië", "Glaswerk"];
  pagina.querySelectorAll("[data-lijstsoort]").forEach(function (k) {
    k.addEventListener("click", function () {
      lijstsoort = k.dataset.lijstsoort;
      history.replaceState(null, "", "#lijst-" + lijstsoort);
      toonPrijslijst();
    });
  });
  veld("metuitverkocht").addEventListener("change", function () { toonPrijslijst(); });
  // PDF downloaden: de lijst wordt in de browser zelf een PDF (A4), zonder afdrukvenster en zonder
  // datum of adres van de browser. Een wijnregel wordt nooit over twee pagina's verdeeld.
  // De bibliotheek (html2pdf.js) wordt pas geladen bij de eerste klik, met een controle op de inhoud.
  var HTML2PDF = "https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js";
  var HTML2PDF_SRI = "sha512-GsLlZN/3F2ErC5ifS5QtgpiJtWd43JWSuIgh7mbzZ8zBps+dvLusV+eNQATqgA/HdeKFVgA5v3S/cIrLF7QnIg==";
  var laadPdf = function () {
    if (window.html2pdf) return Promise.resolve();
    return new Promise(function (goed, fout) {
      var sc = document.createElement("script");
      sc.src = HTML2PDF; sc.integrity = HTML2PDF_SRI; sc.crossOrigin = "anonymous"; sc.referrerPolicy = "no-referrer";
      sc.onload = goed; sc.onerror = fout;
      document.head.appendChild(sc);
    });
  };
  var bestandsnaam = function () {
    return "VMV Wijnimport prijslijst " + (lijstsoort === "horeca" ? "horeca " : "") + new Date().toISOString().slice(0, 10);
  };
  pagina.querySelector("[data-actie=pdf]").addEventListener("click", function () {
    var knop = this, plek = veld("pdfmelding");
    melding(plek);
    bezig(knop, "PDF maken…");
    var kopie = veld("prijslijst").cloneNode(true);
    kopie.classList.add("prijslijst--pdf");
    kopie.removeAttribute("data-veld");
    var houder = el("div", "prijslijst__houder");
    houder.appendChild(kopie);
    document.body.appendChild(houder);
    // Is de pagina naar beneden gescrold, dan verschuift de momentopname (bovenkant weg, onderkant
    // afgesneden). Daarom eerst naar boven, en daarna terug naar waar je was.
    var waar = window.scrollY;
    window.scrollTo(0, 0);
    // In de PDF het logo als PNG: niet elke browser tekent een SVG goed in de momentopname
    var logo = kopie.querySelector(".prijslijst__logo");
    var logoKlaar = Promise.resolve();
    if (logo && pagina.dataset.logoPng) {
      logo.src = pagina.dataset.logoPng;
      logoKlaar = logo.decode ? logo.decode().catch(function () {}) : Promise.resolve();
    }
    logoKlaar.then(laadPdf)
      .then(function () { return document.fonts ? document.fonts.ready : null; })
      .then(function () {
        return window.html2pdf().set({
          margin: [14, 15, 14, 15],
          filename: bestandsnaam() + ".pdf",
          image: { type: "jpeg", quality: 0.95 },
          html2canvas: { scale: 2, backgroundColor: "#FFFFFF", scrollX: 0, scrollY: 0 },
          jsPDF: { unit: "mm", format: "a4", orientation: "portrait" },
          pagebreak: { mode: ["css"], avoid: [".prijslijst__wijnen li", ".prijslijst__producent h4", ".prijslijst__regionaam", ".prijslijst__voet", ".prijslijst__kop"] }
        }).from(kopie).save();
      })
      .then(function () { melding(plek, "De PDF staat in je map Downloads.", "goed"); })
      .catch(function () { melding(plek, "De PDF kon niet worden gemaakt. Probeer het opnieuw, of kies Afdrukken.", "fout"); })
      .finally(function () { houder.remove(); bezig(knop); window.scrollTo(0, waar); });
  });
  pagina.querySelector("[data-actie=afdrukken]").addEventListener("click", function () {
    var oud = document.title;
    // De titel wordt de bestandsnaam van de PDF
    document.title = bestandsnaam();
    window.print();
    document.title = oud;
  });
  var procent = function (n) { return String(Number(n)).replace(".", ",") + "%"; };
  var toonPrijslijst = function () {
    pagina.querySelectorAll("[data-lijstsoort]").forEach(function (k) { k.setAttribute("aria-pressed", k.dataset.lijstsoort === lijstsoort ? "true" : "false"); });
    var horeca = lijstsoort === "horeca";
    var metUit = veld("metuitverkocht").checked;
    var inst = data.inst || {};
    var wijnen = data.producten.filter(function (p) {
      if (p.actief === false) return false;
      if (!metUit && p.beschikbaarheid === "uitverkocht") return false;
      return horeca || p.prijs_particulier != null;
    });
    var doel = veld("prijslijst");
    doel.textContent = "";

    var kop = el("header", "prijslijst__kop");
    var logo = el("img", "prijslijst__logo");
    logo.src = pagina.dataset.logo; logo.alt = "VMV Wijnimport"; logo.width = 200;
    kop.appendChild(logo);
    var titel = el("div", "prijslijst__titel");
    titel.appendChild(el("h2", null, horeca ? "Prijslijst horeca" : "Prijslijst"));
    titel.appendChild(el("p", null, (horeca ? "Prijzen per fles, excl. btw" : "Prijzen per fles, incl. btw") + ". Geldig vanaf " + datum(new Date()) + "."));
    kop.appendChild(titel);
    doel.appendChild(kop);

    // Per regio, dan per producent, in de volgorde van het portaal
    var regios = [], perRegio = {};
    wijnen.forEach(function (p) {
      var regio = p.soort === "glas" ? "Glaswerk" : REGIONAAM[p.regio] || p.regio || "Overig";
      if (!perRegio[regio]) { perRegio[regio] = { naam: regio, producenten: [], index: {} }; regios.push(regio); }
      var r = perRegio[regio];
      var sleutel = p.soort === "glas" ? "Hedonist" : p.producent;
      if (!r.index[sleutel]) { r.index[sleutel] = { naam: sleutel, p: p, items: [] }; r.producenten.push(r.index[sleutel]); }
      r.index[sleutel].items.push(p);
    });
    var plek = function (r) { var i = REGIOVOLGORDE.indexOf(r); return i < 0 ? 50 : i; };
    regios.sort(function (a, b) { return plek(a) - plek(b); });
    regios.forEach(function (rnaam) {
      var sectie = el("section", "prijslijst__regio");
      sectie.appendChild(el("h3", "prijslijst__regionaam", rnaam));
      perRegio[rnaam].producenten.forEach(function (g) {
        var blok = el("div", "prijslijst__producent");
        var h = el("h4", null, g.naam);
        var sp = siteProducenten.filter(function (x) { return x.slug && x.slug === g.p.producent_slug; })[0];
        var waar = g.p.soort === "glas" ? "handgeblazen, loodvrij" : [sp && sp.plaats, g.p.regio].filter(Boolean).join(", ");
        if (waar) h.appendChild(el("small", null, waar));
        blok.appendChild(h);
        var ul = el("ul", "prijslijst__wijnen");
        g.items.forEach(function (p) {
          var li = el("li");
          li.appendChild(el("span", "stip stip--" + (p.kleur || "leeg")));
          var t = el("span", "prijslijst__wijn");
          t.appendChild(el("span", "prijslijst__naam", wijnNaam(p)));
          // Bij glazen één keer "per glas" (het formaat van een glas is vaak al "per glas")
          var meer = [p.druif, p.formaat && p.formaat !== "75 cl" && !(p.soort === "glas" && /glas/i.test(p.formaat)) ? p.formaat : null, p.soort === "glas" ? "per glas" : null].filter(Boolean).join(", ");
          if (meer) t.appendChild(el("small", null, meer));
          li.appendChild(t);
          var lab = [];
          // Op de particuliere lijst ook bij "allocatie voor particulieren" (supabase/030)
          if (p.allocatie || (!horeca && p.allocatie_particulier)) lab.push("allocatie");
          if (p.beschikbaarheid === "binnenkort") lab.push("binnenkort");
          if (p.beschikbaarheid === "uitverkocht") lab.push("uitverkocht");
          // Glazen: de lagere prijs bij meer glazen groot achter de prijs
          var stVanaf = horeca ? inst.glas_staffel_vanaf : inst.part_glas_staffel_vanaf;
          var stPrijs = horeca ? inst.glas_staffel_prijs_ex : inst.part_glas_staffel_prijs;
          if (p.soort === "glas" && stVanaf && stPrijs != null) {
            li.appendChild(el("span", "prijslijst__staffel", "vanaf " + stVanaf + " glazen " + euro(stPrijs)));
          } else {
            li.appendChild(el("span", "prijslijst__label", lab.join(", ")));
          }
          li.appendChild(el("span", "prijslijst__prijs", euro(horeca ? p.prijs_ex : p.prijs_particulier)));
          ul.appendChild(li);
        });
        blok.appendChild(ul);
        sectie.appendChild(blok);
      });
      doel.appendChild(sectie);
    });
    if (!wijnen.length) doel.appendChild(el("p", "beheer__leeg", horeca ? "Er staan geen wijnen op deze lijst." : "Nog geen wijnen met een particuliere prijs."));

    var voet = el("footer", "prijslijst__voet");
    if (!horeca && wijnen.some(function (p) { return p.allocatie || p.allocatie_particulier; })) {
      voet.appendChild(el("p", "prijslijst__klein", "Allocatie: kleine productie, te bestellen in overleg."));
    }
    if (horeca) {
      var regels = [];
      if (inst.schenk_vanaf) regels.push("Schenkkorting: " + procent(inst.schenk_korting_pct) + " vanaf " + inst.schenk_vanaf + " flessen van dezelfde wijn, niet voor wijnen op allocatie.");
      if (wijnen.some(function (p) { return p.allocatie; })) regels.push("Allocatie: je vraagt een aantal aan, wij bevestigen wat we kunnen leveren.");
      if (inst.glas_staffel_vanaf && wijnen.some(function (p) { return p.soort === "glas"; })) regels.push("Hedonist-glazen: de lagere prijs geldt vanaf " + inst.glas_staffel_vanaf + " glazen, modellen gemengd.");
      if (inst.minimale_bestelling_ex) regels.push("Minimale bestelling: " + euro(inst.minimale_bestelling_ex) + " excl. btw.");
      regels.push("Bestellen via het horecaportaal op vmvwijnimport.com/horeca. Elke bestelling bevestigen we eerst. Betaling op factuur binnen " + (inst.betaaltermijn_dagen || 14) + " dagen.");
      var ul2 = el("ul", "prijslijst__voorwaarden");
      regels.forEach(function (r) { ul2.appendChild(el("li", null, r)); });
      voet.appendChild(ul2);
    }
    var contact = el("p", "prijslijst__contact");
    ["VMV Wijnimport B.V.", "info@vmvwijnimport.com", "WhatsApp 06 15 74 23 32", "vmvwijnimport.com"].forEach(function (t) { contact.appendChild(el("span", null, t)); });
    voet.appendChild(contact);
    voet.appendChild(el("p", "prijslijst__klein", "Prijzen onder voorbehoud van tik- en drukfouten. KvK 99082918, btw NL868786901B01"));
    doel.appendChild(voet);
  };

  // ---------- Overzicht: best bestellende klanten en meest bestelde wijnen ----------
  // Alleen bevestigde en geleverde bestellingen, met het aantal dat VMV levert. Geen omzet:
  // het portaal ziet alleen de horecabestellingen, dus een omzetcijfer zou een vertekend beeld geven.
  var periode = "jaar";
  var PERIODES = { jaar: "Dit jaar", vorig: "Vorig jaar", twaalf: "Afgelopen 12 maanden", alles: "Alles" };
  var inPeriode = function (d) {
    var t = new Date(d), nu = new Date();
    if (periode === "jaar") return t.getFullYear() === nu.getFullYear();
    if (periode === "vorig") return t.getFullYear() === nu.getFullYear() - 1;
    if (periode === "twaalf") return t >= new Date(nu.getFullYear() - 1, nu.getMonth(), nu.getDate());
    return true;
  };
  var tabel = function (doel, koppen, rijen, leeg) {
    doel.textContent = "";
    if (!rijen.length) {
      var c = el("caption", "beheer__leeg", leeg);
      doel.appendChild(c);
      return;
    }
    var thead = el("thead"), tr = el("tr");
    koppen.forEach(function (k, i) { var th = el("th", i ? "beheer__getal" : null, k); th.scope = "col"; tr.appendChild(th); });
    thead.appendChild(tr);
    var tbody = el("tbody");
    rijen.forEach(function (r) {
      var rij = el("tr");
      r.forEach(function (v, i) {
        var td = el(i ? "td" : "th", i ? "beheer__getal" : null);
        if (!i) td.scope = "row";
        if (v && v.nodeType) td.appendChild(v); else td.textContent = v;
        rij.appendChild(td);
      });
      tbody.appendChild(rij);
    });
    doel.appendChild(thead);
    doel.appendChild(tbody);
  };
  var toonOverzicht = function () {
    var knoppen = veld("periodes");
    if (!knoppen.children.length) {
      Object.keys(PERIODES).forEach(function (p) {
        var k = el("button", null, PERIODES[p]);
        k.type = "button";
        k.dataset.periode = p;
        k.addEventListener("click", function () { periode = p; toonOverzicht(); });
        knoppen.appendChild(k);
      });
    }
    knoppen.querySelectorAll("button").forEach(function (k) { k.setAttribute("aria-pressed", k.dataset.periode === periode ? "true" : "false"); });

    var klanten = {}, wijnen = {};
    data.bestellingen.forEach(function (b) {
      if ((b.status !== "bevestigd" && b.status !== "geleverd") || !inPeriode(b.besteld_op)) return;
      var naam = b.klanten ? b.klanten.bedrijfsnaam : "Onbekende klant";
      var k = klanten[b.klant_id] || (klanten[b.klant_id] = { id: b.klant_id, naam: naam, bestellingen: 0, flessen: 0, glazen: 0, laatst: b.besteld_op });
      k.bestellingen++;
      if (b.besteld_op > k.laatst) k.laatst = b.besteld_op;
      b.bestelregels.forEach(function (r) {
        var n = getoond(b, r);
        if (!n) return;
        if (isGlas(r)) k.glazen += n; else k.flessen += n;
        var w = wijnen[r.omschrijving] || (wijnen[r.omschrijving] = { naam: r.omschrijving, glas: isGlas(r), aantal: 0, klanten: {} });
        w.aantal += n;
        w.klanten[b.klant_id] = true;
      });
    });
    var topKlanten = Object.keys(klanten).map(function (id) { return klanten[id]; })
      .sort(function (x, y) { return (y.flessen - x.flessen) || (y.bestellingen - x.bestellingen); });
    tabel(veld("topklanten"), ["Zaak", "Bestellingen", "Flessen", "Glazen", "Laatste"], topKlanten.map(function (k) {
      var a = el("a", null, k.naam);
      a.href = "#klant-" + k.id;
      return [a, k.bestellingen, k.flessen, k.glazen || "", datum(k.laatst, true)];
    }), "Nog geen bevestigde bestellingen in deze periode.");
    var topWijnen = Object.keys(wijnen).map(function (n) { return wijnen[n]; })
      .sort(function (x, y) { return (y.aantal - x.aantal) || x.naam.localeCompare(y.naam, "nl"); });
    tabel(veld("topwijnen"), ["Wijn", "Aantal", "Klanten"], topWijnen.map(function (w) {
      return [w.naam, w.aantal + (w.glas ? " glazen" : " fl."), Object.keys(w.klanten).length];
    }), "Nog geen bevestigde bestellingen in deze periode.");
  };

  // ---------- Wijnen, prijzen en voorraad ----------
  // Opslaan gaat via de databasefuncties beheer_product en beheer_instellingen (supabase/012),
  // die zelf controleren of je beheerder bent en de invoer nakijken.
  var BESCHIKBAAR = { op_voorraad: "Op voorraad", binnenkort: "Binnenkort", uitverkocht: "Uitverkocht" };
  var siteProducenten = [];
  try { siteProducenten = JSON.parse(document.getElementById("beheer-producenten").textContent); } catch (e) { siteProducenten = []; }
  var wfilter = "";
  var wijnZoek = document.getElementById("wijn-zoek");
  var wijnForm = document.getElementById("wijnformulier");
  var instForm = document.getElementById("instellingenformulier");
  var wijn = null;            // de wijn die open staat; null = nieuwe wijn
  var wijnKopie = null;       // gegevens voor "Nieuwe jaargang van deze wijn"
  var wijnMelding = "";       // melding na opslaan, getoond boven de lijst

  // "12,50" of "12.50" → 12.5; leeg of onzin → NaN
  var getal = function (tekst) {
    var t = String(tekst == null ? "" : tekst).trim().replace(/\s|€/g, "");
    if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) t = t.replace(/\./g, "");
    t = t.replace(",", ".");
    return /^\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
  };
  var kaal = function (n) { return n == null ? "" : String(Number(n)).replace(".", ","); };
  var zoekTekst = function (s) { return s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, ""); };
  var wijnNaam = function (p) { return [p.naam, p.jaargang].filter(Boolean).join(" "); };
  var naarDb = function (p) {
    return {
      id: p.id || null, soort: p.soort, producent: p.producent, producent_slug: p.producent_slug || "",
      regio: p.regio || "", naam: p.naam, druif: p.druif || "", jaargang: p.jaargang || "", formaat: p.formaat || "",
      kleur: p.kleur || "", prijs_ex: String(p.prijs_ex), beschikbaarheid: p.beschikbaarheid, allocatie: !!p.allocatie,
      allocatie_particulier: !!p.allocatie_particulier,
      max_per_bestelling: p.max_per_bestelling == null ? "" : String(p.max_per_bestelling), actief: p.actief !== false,
      prijs_particulier: p.prijs_particulier == null ? "" : String(p.prijs_particulier)
    };
  };

  pagina.querySelectorAll("[data-wfilter]").forEach(function (k) {
    k.addEventListener("click", function () { wfilter = k.dataset.wfilter; toonWijnen(); });
  });
  wijnZoek.addEventListener("input", function () { toonWijnen(); });

  // Beschikbaarheid direct in de lijst wijzigen
  var snelStatus = function (p, keuze) {
    var plek = veld("wijnmelding");
    keuze.disabled = true;
    melding(plek);
    var nieuw = naarDb(p);
    nieuw.beschikbaarheid = keuze.value;
    db.rpc("beheer_product", { product: nieuw })
      .then(function (r) {
        if (r.error) throw r.error;
        p.beschikbaarheid = keuze.value;
        melding(plek, p.producent + ", " + wijnNaam(p) + ": " + BESCHIKBAAR[p.beschikbaarheid].toLowerCase() + ". Opgeslagen.", "goed");
        toonWijnen(true);
      })
      .catch(function (err) { keuze.value = p.beschikbaarheid; melding(plek, vertaal(err), "fout"); })
      .finally(function () { keuze.disabled = false; });
  };

  var rijWijn = function (p) {
    var li = el("li", "beheer__wijn" + (p.actief === false ? " beheer__wijn--verborgen" : ""));
    var a = el("a", "beheer__cel beheer__wijnnaam");
    a.href = "#wijn-" + p.id;
    a.appendChild(el("strong", null, wijnNaam(p)));
    var meer = [p.druif, p.formaat].filter(Boolean).join(", ");
    if (meer) a.appendChild(el("small", null, meer));
    var labels = el("span", "beheer__cel beheer__labels");
    if (p.allocatie) labels.appendChild(el("span", "label", "Allocatie"));
    else if (p.allocatie_particulier) labels.appendChild(el("span", "label", "Allocatie particulier"));
    if (p.max_per_bestelling) labels.appendChild(el("span", "label", "max. " + p.max_per_bestelling));
    if (p.actief === false) labels.appendChild(el("span", "label label--geannuleerd", "Niet zichtbaar"));
    var prijs = el("span", "beheer__cel beheer__bedrag", euro(p.prijs_ex));
    prijs.appendChild(el("small", null, p.prijs_particulier != null ? "particulier " + euro(p.prijs_particulier) : "alleen horeca"));
    var vak = el("span", "beheer__cel");
    var label = el("label", "visueel-verborgen", "Beschikbaarheid van " + p.producent + ", " + wijnNaam(p));
    label.htmlFor = "wb-" + p.id;
    var keuze = el("select", "beheer__keuzelijst");
    keuze.id = "wb-" + p.id;
    Object.keys(BESCHIKBAAR).forEach(function (w) {
      var o = el("option", null, BESCHIKBAAR[w]);
      o.value = w;
      keuze.appendChild(o);
    });
    keuze.value = p.beschikbaarheid;
    keuze.addEventListener("change", function () { snelStatus(p, keuze); });
    vak.appendChild(label);
    vak.appendChild(keuze);
    li.appendChild(a); li.appendChild(labels); li.appendChild(prijs); li.appendChild(vak);
    return li;
  };

  var toonWijnen = function (meldingHouden) {
    var plek = veld("wijnlijst");
    if (wijnMelding) { melding(veld("wijnmelding"), wijnMelding, "goed"); wijnMelding = ""; }
    else if (!meldingHouden && document.activeElement !== wijnZoek) melding(veld("wijnmelding"));
    var past = function (p, f) {
      if (f === "verborgen") return p.actief === false;
      return !f || p.beschikbaarheid === f;
    };
    pagina.querySelectorAll("[data-wfilter]").forEach(function (k) {
      var f = k.dataset.wfilter;
      var n = data.producten.filter(function (p) { return past(p, f); }).length;
      k.textContent = (f ? (f === "verborgen" ? "Niet zichtbaar" : BESCHIKBAAR[f]) : "Alle") + " (" + n + ")";
      k.setAttribute("aria-pressed", f === wfilter ? "true" : "false");
    });
    var woorden = zoekTekst(wijnZoek.value).split(/\s+/).filter(Boolean);
    var gekozen = data.producten.filter(function (p) {
      if (!past(p, wfilter)) return false;
      var tekst = zoekTekst([p.producent, p.naam, p.jaargang, p.druif, p.regio, p.formaat].join(" "));
      return woorden.every(function (w) { return tekst.indexOf(w) >= 0; });
    });
    // Groeperen per producent, in de volgorde van het portaal; glazen samen
    var groepen = [], index = {};
    gekozen.forEach(function (p) {
      var sleutel = p.soort === "glas" ? "Hedonist-glazen" : p.producent;
      if (!index[sleutel]) { index[sleutel] = { naam: sleutel, regio: p.soort === "glas" ? "" : p.regio, items: [] }; groepen.push(index[sleutel]); }
      index[sleutel].items.push(p);
    });
    plek.textContent = "";
    groepen.forEach(function (g) {
      var kop = el("h3", "beheer__producent", g.naam);
      if (g.regio) kop.appendChild(el("small", null, g.regio));
      var ul = el("ul", "beheer__wijnen");
      g.items.forEach(function (p) { ul.appendChild(rijWijn(p)); });
      plek.appendChild(kop);
      plek.appendChild(ul);
    });
    veld("wijnleeg").hidden = gekozen.length > 0;
    vulInstellingen();
  };

  // ---------- Eén wijn ----------
  var datalist = document.getElementById("w-producenten");
  var vulProducenten = function () {
    var namen = [];
    siteProducenten.forEach(function (p) { if (namen.indexOf(p.naam) < 0) namen.push(p.naam); });
    data.producten.forEach(function (p) { if (namen.indexOf(p.producent) < 0) namen.push(p.producent); });
    datalist.textContent = "";
    namen.sort(function (a, b) { return a.localeCompare(b, "nl"); }).forEach(function (n) {
      var o = el("option");
      o.value = n;
      datalist.appendChild(o);
    });
  };
  // Bekende producent gekozen: regio invullen als die nog leeg is
  var zoekProducent = function (naam) {
    var n = naam.trim().toLowerCase();
    return siteProducenten.filter(function (p) { return p.naam.toLowerCase() === n; })[0] || null;
  };
  wijnForm.producent.addEventListener("change", function () {
    var sp = zoekProducent(wijnForm.producent.value);
    var db_ = data.producten.filter(function (p) { return p.producent.toLowerCase() === wijnForm.producent.value.trim().toLowerCase(); })[0];
    if (!wijnForm.regio.value.trim()) wijnForm.regio.value = (sp && sp.regio) || (db_ && db_.regio) || "";
  });

  var wijnFout = function (naam, tekst) {
    var invoer = wijnForm.elements[naam];
    var f = document.getElementById(invoer.id + "-fout");
    f.textContent = tekst || "";
    f.hidden = !tekst;
    if (tekst) invoer.setAttribute("aria-invalid", "true"); else invoer.removeAttribute("aria-invalid");
    return !tekst;
  };

  var toonWijn = function (id) {
    vulProducenten();
    melding(wijnForm.querySelector(".formulier__status"));
    ["producent", "naam", "prijs_ex", "prijs_particulier", "max_per_bestelling"].forEach(function (n) { wijnFout(n); });
    var nieuw = id === "nieuw";
    wijn = nieuw ? null : data.producten.filter(function (p) { return String(p.id) === id; })[0];
    if (!nieuw && !wijn) {
      veld("wijnkop").textContent = "Deze wijn bestaat niet (meer).";
      wijnForm.hidden = true;
      return;
    }
    wijnForm.hidden = false;
    var p = wijn || wijnKopie || { soort: "wijn", formaat: "75 cl", beschikbaarheid: "op_voorraad", actief: true };
    veld("wijnkop").textContent = wijn ? wijn.producent + ", " + wijnNaam(wijn) : (wijnKopie ? "Nieuwe jaargang van " + wijnKopie.naam : "Nieuwe wijn");
    wijnForm.producent.value = p.producent || "";
    wijnForm.regio.value = p.regio || "";
    wijnForm.naam.value = p.naam || "";
    wijnForm.druif.value = p.druif || "";
    wijnForm.jaargang.value = p.jaargang || "";
    wijnForm.formaat.value = p.formaat || "";
    wijnForm.kleur.value = p.kleur || "";
    wijnForm.soort.value = p.soort || "wijn";
    wijnForm.prijs_ex.value = p.prijs_ex != null ? kaal(p.prijs_ex) : "";
    wijnForm.prijs_particulier.value = p.prijs_particulier != null ? kaal(p.prijs_particulier) : "";
    // Een bestaande wijn zonder particuliere prijs is alleen voor horeca; bij een nieuwe wijn vragen we beide prijzen
    wijnForm.alleen_horeca.checked = !!(p.id && p.prijs_particulier == null);
    alleenHoreca();
    wijnForm.beschikbaarheid.value = p.beschikbaarheid || "op_voorraad";
    wijnForm.max_per_bestelling.value = p.max_per_bestelling || "";
    wijnForm.allocatie.checked = !!p.allocatie;
    wijnForm.allocatie_particulier.checked = !!p.allocatie_particulier;
    wijnForm.actief.checked = p.actief !== false;
    veld("wijnknop").textContent = wijn ? "Wijzigingen opslaan" : "Wijn toevoegen";
    wijnForm.querySelector("[data-actie=jaargang]").hidden = !wijn;
    wijnKopie = null;
    veld("wijnkop").focus({ preventScroll: true });
  };

  // Alleen voor horeca: geen particuliere prijs
  var alleenHoreca = function () {
    var uit = wijnForm.alleen_horeca.checked;
    wijnForm.prijs_particulier.disabled = uit;
    if (uit) { wijnForm.prijs_particulier.value = ""; wijnFout("prijs_particulier"); }
  };
  wijnForm.alleen_horeca.addEventListener("change", alleenHoreca);

  wijnForm.querySelector("[data-actie=jaargang]").addEventListener("click", function () {
    wijnKopie = Object.assign({}, wijn, { id: null, jaargang: "", beschikbaarheid: "op_voorraad", actief: true });
    if (location.hash === "#wijn-nieuw") route(); else location.hash = "wijn-nieuw";
  });

  wijnForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var status = wijnForm.querySelector(".formulier__status");
    var prijs = getal(wijnForm.prijs_ex.value);
    var alleenH = wijnForm.alleen_horeca.checked;
    var part = alleenH ? null : wijnForm.prijs_particulier.value.trim() ? getal(wijnForm.prijs_particulier.value) : NaN;
    var max = wijnForm.max_per_bestelling.value.trim();
    var goed = [
      wijnFout("producent", wijnForm.producent.value.trim() ? "" : "Vul de producent in"),
      wijnFout("naam", wijnForm.naam.value.trim() ? "" : "Vul de naam van de wijn in"),
      wijnFout("prijs_ex", isNaN(prijs) ? "Vul een prijs in, bijvoorbeeld 12,50" : ""),
      wijnFout("prijs_particulier", !alleenH && isNaN(part) ? "Vul de particuliere prijs in, bijvoorbeeld 24,95, of vink aan dat de wijn alleen voor horeca is" : ""),
      wijnFout("max_per_bestelling", max && !(/^\d+$/.test(max) && Number(max) > 0) ? "Vul een heel getal in, of laat het leeg" : "")
    ].every(Boolean);
    if (!goed) { wijnForm.querySelector("[aria-invalid=true]").focus(); return; }
    var sp = zoekProducent(wijnForm.producent.value);
    var gegevens = {
      id: wijn ? wijn.id : null,
      soort: wijnForm.soort.value,
      producent: wijnForm.producent.value.trim(),
      // Link naar de producentpagina: van de site, anders die van de wijn zelf (als de producent niet is veranderd)
      producent_slug: sp ? sp.slug : (wijn && wijn.producent === wijnForm.producent.value.trim() ? wijn.producent_slug : ""),
      regio: wijnForm.regio.value.trim(),
      naam: wijnForm.naam.value.trim(),
      druif: wijnForm.druif.value.trim(),
      jaargang: wijnForm.jaargang.value.trim(),
      formaat: wijnForm.formaat.value.trim(),
      kleur: wijnForm.kleur.value,
      prijs_ex: prijs,
      beschikbaarheid: wijnForm.beschikbaarheid.value,
      allocatie: wijnForm.allocatie.checked,
      allocatie_particulier: wijnForm.allocatie_particulier.checked,
      max_per_bestelling: max ? Number(max) : null,
      actief: wijnForm.actief.checked,
      prijs_particulier: part
    };
    var knop = veld("wijnknop");
    melding(status);
    bezig(knop, "Opslaan…");
    db.rpc("beheer_product", { product: naarDb(gegevens) })
      .then(function (r) {
        if (r.error) throw r.error;
        bezig(knop);
        wijnMelding = gegevens.producent + ", " + wijnNaam(gegevens) + (wijn ? ": wijzigingen opgeslagen." : ": toegevoegd.") +
          (gegevens.actief ? "" : " Niet zichtbaar in het portaal.");
        return laadAlles().then(function () { history.replaceState(null, "", "#prijslijst"); route(); window.scrollTo(0, 0); });
      })
      .catch(function (err) { bezig(knop); melding(status, vertaal(err), "fout"); });
  });

  // ---------- Instellingen ----------
  var vulInstellingen = function () {
    var i = data.inst;
    if (!i || instForm.contains(document.activeElement)) return;
    instForm.schenk_vanaf.value = i.schenk_vanaf;
    instForm.schenk_korting_pct.value = kaal(i.schenk_korting_pct);
    instForm.glas_staffel_vanaf.value = i.glas_staffel_vanaf;
    instForm.glas_staffel_prijs_ex.value = kaal(i.glas_staffel_prijs_ex);
    instForm.minimale_bestelling_ex.value = i.minimale_bestelling_ex == null ? "" : kaal(i.minimale_bestelling_ex);
    instForm.betaaltermijn_dagen.value = i.betaaltermijn_dagen;
    instForm.part_glas_staffel_vanaf.value = i.part_glas_staffel_vanaf == null ? "" : i.part_glas_staffel_vanaf;
    instForm.part_glas_staffel_prijs.value = i.part_glas_staffel_prijs == null ? "" : kaal(i.part_glas_staffel_prijs);
  };
  instForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var status = instForm.querySelector(".formulier__status");
    var knop = instForm.querySelector("button[type=submit]");
    var nieuw = {
      schenk_vanaf: getal(instForm.schenk_vanaf.value),
      schenk_korting_pct: getal(instForm.schenk_korting_pct.value),
      glas_staffel_vanaf: getal(instForm.glas_staffel_vanaf.value),
      glas_staffel_prijs_ex: getal(instForm.glas_staffel_prijs_ex.value),
      minimale_bestelling_ex: instForm.minimale_bestelling_ex.value.trim() ? getal(instForm.minimale_bestelling_ex.value) : null,
      betaaltermijn_dagen: getal(instForm.betaaltermijn_dagen.value),
      part_glas_staffel_vanaf: instForm.part_glas_staffel_vanaf.value.trim() ? getal(instForm.part_glas_staffel_vanaf.value) : null,
      part_glas_staffel_prijs: instForm.part_glas_staffel_prijs.value.trim() ? getal(instForm.part_glas_staffel_prijs.value) : null
    };
    var fouten = Object.keys(nieuw).filter(function (k) { return nieuw[k] !== null && isNaN(nieuw[k]); });
    if (fouten.length) { melding(status, "Vul overal een geldig getal in.", "fout"); instForm.elements[fouten[0]].focus(); return; }
    var verzend = {};
    Object.keys(nieuw).forEach(function (k) { verzend[k] = nieuw[k] === null ? "" : String(nieuw[k]); });
    melding(status);
    bezig(knop, "Opslaan…");
    db.rpc("beheer_instellingen", { inst: verzend })
      .then(function (r) {
        if (r.error) throw r.error;
        Object.keys(nieuw).forEach(function (k) { data.inst[k] = nieuw[k]; });
        melding(status, "Instellingen opgeslagen.", "goed");
      })
      .catch(function (err) { melding(status, vertaal(err), "fout"); })
      .finally(function () { bezig(knop); });
  });

  // ---------- Start ----------
  // Via een knop in de mail: ?id=12&actie=wijzigen → die bestelling, in die modus
  var zoek = new URLSearchParams(location.search);
  if (zoek.get("id")) {
    if (["bevestigen", "wijzigen", "afkeuren"].indexOf(zoek.get("actie")) >= 0) startModus = zoek.get("actie");
    history.replaceState(null, "", location.pathname + "#bestelling-" + parseInt(zoek.get("id"), 10));
  }

  // ---------- Tweede stap: een code uit een app op de telefoon ----------
  // Een beheerder logt in met wachtwoord én code. De database geeft alleen toegang na beide
  // (supabase/014-tweestaps.sql). De eerste keer stel je de app in met een QR-code.
  var codeForm = document.getElementById("beheer-code");
  var factor = null;
  var vraagCode = function (bestaand) {
    melding(codeForm.querySelector(".formulier__status"));
    codeForm.reset();
    if (bestaand) {
      factor = bestaand.id;
      veld("codekop").textContent = "Code invullen";
      veld("codeuitleg").textContent = "Open de app voor codes op je telefoon en vul de code van 6 cijfers voor VMV Wijnimport in.";
      veld("qr").hidden = true;
      toon("code");
      codeForm.code.focus();
      return Promise.resolve();
    }
    // Nog geen app ingesteld: halfafgemaakte pogingen opruimen en een nieuwe QR-code maken
    return db.auth.mfa.listFactors().then(function (f) {
      var oud = ((f.data && f.data.all) || []).filter(function (x) { return x.status !== "verified"; });
      return Promise.all(oud.map(function (x) { return db.auth.mfa.unenroll({ factorId: x.id }); }));
    }).then(function () {
      return db.auth.mfa.enroll({ factorType: "totp", friendlyName: "VMV backoffice " + new Date().toISOString().slice(0, 10) });
    }).then(function (r) {
      if (r.error) throw r.error;
      factor = r.data.id;
      veld("codekop").textContent = "Inloggen in twee stappen instellen";
      veld("codeuitleg").textContent = "Eén keer instellen: scan de QR-code met een app voor codes op je telefoon, zoals Microsoft Authenticator, Google Authenticator of Wachtwoorden op de iPhone. Vul daarna de code van 6 cijfers in die de app laat zien.";
      veld("qrbeeld").src = r.data.totp.qr_code;
      veld("qrsleutel").textContent = r.data.totp.secret;
      veld("qr").hidden = false;
      toon("code");
      codeForm.code.focus();
    });
  };
  codeForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var code = codeForm.code.value.replace(/\s/g, "");
    var f = document.getElementById("bc-code-fout");
    var goed = /^\d{6}$/.test(code);
    f.textContent = goed ? "" : "Vul de 6 cijfers uit de app in";
    f.hidden = goed;
    if (!goed) { codeForm.code.setAttribute("aria-invalid", "true"); codeForm.code.focus(); return; }
    codeForm.code.removeAttribute("aria-invalid");
    var knop = codeForm.querySelector("button[type=submit]");
    var status = codeForm.querySelector(".formulier__status");
    melding(status);
    bezig(knop, "Controleren…");
    db.auth.mfa.challengeAndVerify({ factorId: factor, code: code })
      .then(function (r) {
        if (r.error) throw r.error;
        bezig(knop);
        return start();
      })
      .catch(function () {
        bezig(knop);
        melding(status, "Deze code klopt niet of is verlopen. Vul de nieuwe code uit de app in.", "fout");
        codeForm.code.select();
      });
  });

  // ---------- Bezoekers van de website (supabase/021-bezoekers.sql) ----------
  // Totalen per dag (of per maand), de meest bekeken pagina's en waar bezoekers vandaan komen.
  var BEZOEKPERIODES = [
    { naam: "7 dagen", dagen: 7, per: "dag" }, { naam: "30 dagen", dagen: 30, per: "dag" },
    { naam: "90 dagen", dagen: 90, per: "dag" }, { naam: "12 maanden", maanden: 12, per: "maand" }
  ];
  var bezoekPeriode = 1;
  var isoDatum = function (d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  var telling = function (n) { return Number(n).toLocaleString("nl-NL"); };
  var PAGINANAAM = { "/": "Home", "/en/": "Home (Engels)" };
  var paginaNaam = function (pad) {
    if (PAGINANAAM[pad]) return PAGINANAAM[pad];
    var t = pad.replace(/^\/|\/$/g, "").replace(/-/g, " ").replace(/\//g, " / ");
    return t.charAt(0).toUpperCase() + t.slice(1);
  };
  var niet = veld("niettellen");
  try { niet.checked = !!localStorage.getItem("vmv-niet-tellen"); } catch (e) {}
  niet.addEventListener("change", function () {
    try { if (niet.checked) localStorage.setItem("vmv-niet-tellen", "1"); else localStorage.removeItem("vmv-niet-tellen"); } catch (e) {}
  });

  var toonBezoekers = function () {
    var knoppen = veld("bezoekperiodes");
    knoppen.textContent = "";
    BEZOEKPERIODES.forEach(function (p, i) {
      var k = el("button", null, p.naam);
      k.type = "button";
      k.setAttribute("aria-pressed", i === bezoekPeriode ? "true" : "false");
      k.addEventListener("click", function () { bezoekPeriode = i; toonBezoekers(); });
      knoppen.appendChild(k);
    });
    var p = BEZOEKPERIODES[bezoekPeriode];
    var tot = new Date(), van = new Date();
    if (p.maanden) van = new Date(tot.getFullYear(), tot.getMonth() - p.maanden + 1, 1);
    else van.setDate(tot.getDate() - p.dagen + 1);
    var plek = veld("bezoekmelding");
    melding(plek, "Even geduld…");
    db.rpc("beheer_bezoekers", { van: isoDatum(van), tot: isoDatum(tot), per: p.per })
      .then(function (r) {
        if (r.error) throw r.error;
        melding(plek);
        tekenBezoekers(r.data, p);
      })
      .catch(function (err) {
        veld("bezoek").hidden = true;
        melding(plek, /function|does not exist|schema cache/i.test((err && err.message) || "")
          ? "Voer eerst supabase/021-bezoekers.sql uit in Supabase." : vertaal(err), "fout");
      });
  };

  var tekenBezoekers = function (d, p) {
    veld("bezoek").hidden = false;
    pagina.querySelector("[data-cijfer=bezoeken]").textContent = telling(d.bezoeken);
    pagina.querySelector("[data-cijfer=weergaven]").textContent = telling(d.weergaven);
    pagina.querySelector("[data-cijfer=mobiel]").textContent = d.bezoeken ? Math.round(d.mobiel / d.bezoeken * 100) + "%" : "–";
    veld("grafiekkop").textContent = p.per === "maand" ? "Bezoeken per maand" : "Bezoeken per dag";

    // Staafjes: één per dag of maand, de hoogte naar het aantal bezoeken
    var staven = veld("staven"), as = veld("as");
    staven.textContent = ""; as.textContent = "";
    var max = Math.max.apply(null, d.reeks.map(function (x) { return x.bezoeken; }).concat([1]));
    var label = function (x) {
      var dt = new Date(x.begin + "T12:00:00");
      return p.per === "maand" ? dt.toLocaleDateString("nl-NL", { month: "short", year: "numeric" }) : dt.toLocaleDateString("nl-NL", { day: "numeric", month: "short" });
    };
    d.reeks.forEach(function (x) {
      var s = el("span", "staaf");
      var tekst = label(x) + ": " + x.bezoeken + (x.bezoeken === 1 ? " bezoek" : " bezoeken") + ", " + x.weergaven + (x.weergaven === 1 ? " pagina" : " pagina's");
      s.setAttribute("role", "img");
      s.setAttribute("aria-label", tekst);
      s.dataset.tip = tekst;
      s.tabIndex = 0;
      var balk = el("span", "staaf__balk");
      balk.style.height = (x.bezoeken / max * 100) + "%";
      s.appendChild(balk);
      staven.appendChild(s);
    });
    staven.dataset.max = telling(max);
    // Onder de grafiek: het begin, het midden en het eind
    var n = d.reeks.length;
    [0, Math.floor((n - 1) / 2), n - 1].filter(function (i, j, a) { return a.indexOf(i) === j; }).forEach(function (i) {
      var t = el("span", null, label(d.reeks[i]));
      t.style.left = ((i + 0.5) / n * 100) + "%";
      as.appendChild(t);
    });

    var tabel = function (doel, kop, rijen) {
      var t = veld(doel);
      t.textContent = "";
      var thead = el("thead"), tr = el("tr");
      kop.forEach(function (k, i) { var th = el("th", i ? "beheer__getal" : null, k); th.scope = "col"; tr.appendChild(th); });
      thead.appendChild(tr); t.appendChild(thead);
      var tbody = el("tbody");
      if (!rijen.length) {
        var leeg = el("tr"), cel = el("td", null, "Nog geen bezoeken in deze periode.");
        cel.colSpan = kop.length; leeg.appendChild(cel); tbody.appendChild(leeg);
      }
      rijen.forEach(function (r) {
        var rij = el("tr");
        r.forEach(function (c, i) { rij.appendChild(el(i ? "td" : "th", i ? "beheer__getal" : null, c)); });
        rij.firstChild.scope = "row";
        tbody.appendChild(rij);
      });
      t.appendChild(tbody);
    };
    tabel("bezoekpaginas", ["Pagina", "Bekeken"], d.paginas.map(function (x) { return [paginaNaam(x.pad), telling(x.weergaven)]; }));
    tabel("bezoekherkomst", ["Vandaan", "Bezoeken"], d.herkomst.map(function (x) { return [x.herkomst === "direct" ? "Direct" : x.herkomst, telling(x.bezoeken)]; }));
  };

  // ---------- Losse factuur in e-Boekhouden (functie factuur: klanten, los_voorbereiden, los_maken) ----------
  // Een klant uit e-Boekhouden of een nieuwe, wijnen uit de prijslijst, en de horecaprijs (excl. btw)
  // of de particuliere prijs (incl. btw). De functie rekent alles opnieuw uit; dit scherm is een hulp.
  var lf = document.getElementById("losfactuur");
  var lfStatus = lf.querySelector(".formulier__status");
  var lfVoorbeeld = veld("lfvoorbeeld");
  var lfKlant = null;   // id van de gekozen relatie, of "nieuw"
  var lfSoort = function () { return lf.querySelector("input[name=lf-soort]:checked").value; };
  var lfProduct = function (id) { return data.producten.filter(function (p) { return p.id === Number(id); })[0]; };
  var lfLijstprijs = function (p) {
    var x = p && (lfSoort() === "particulier" ? p.prijs_particulier : p.prijs_ex);
    return x == null ? null : Number(x);
  };
  var lfKlaar = function () { lfVoorbeeld.hidden = true; };

  var lfRegel = function () {
    var li = el("li", "beheer__losregel");
    var nr = Date.now() + Math.random().toString(36).slice(2, 6);
    var kv = el("div", "veld"), kl = el("label", null, "Wijn"), keuze = el("select");
    keuze.id = "lf-w-" + nr; kl.htmlFor = keuze.id;
    var leeg = el("option", null, "Kies een wijn"); leeg.value = ""; keuze.appendChild(leeg);
    var groepen = {};
    data.producten.filter(function (p) { return p.actief !== false; })
      .slice().sort(function (a, b) { return a.producent.localeCompare(b.producent, "nl") || a.naam.localeCompare(b.naam, "nl"); })
      .forEach(function (p) {
        var g = p.soort === "glas" ? "Hedonist-glazen" : p.producent;
        if (!groepen[g]) { groepen[g] = el("optgroup"); groepen[g].label = g; keuze.appendChild(groepen[g]); }
        var o = el("option", null, (p.soort === "glas" ? "" : p.producent + ", ") + [p.naam, p.jaargang].filter(Boolean).join(" ") +
          (p.beschikbaarheid === "uitverkocht" ? " (uitverkocht)" : ""));
        o.value = p.id;
        groepen[g].appendChild(o);
      });
    kv.appendChild(kl); kv.appendChild(keuze);
    var av = el("div", "veld"), al = el("label", null, "Aantal"), aantal = el("input", "beheer__invoer");
    aantal.type = "number"; aantal.min = "1"; aantal.inputMode = "numeric"; aantal.value = "6"; aantal.id = "lf-a-" + nr; al.htmlFor = aantal.id;
    av.appendChild(al); av.appendChild(aantal);
    var pv = el("div", "veld"), pl = el("label", null, "Prijs per stuk"), prijs = el("input");
    prijs.inputMode = "decimal"; prijs.autocomplete = "off"; prijs.id = "lf-p-" + nr; pl.htmlFor = prijs.id;
    pv.appendChild(pl); pv.appendChild(prijs);
    var bedrag = el("span", "beheer__bedrag");
    var weg = el("button", "bestel__terug", "Weghalen"); weg.type = "button";
    // De prijs komt uit de prijslijst, tot je hem zelf aanpast
    var vul = function () {
      if (prijs.dataset.handmatig) return;
      var x = lfLijstprijs(lfProduct(keuze.value));
      prijs.value = x == null ? "" : kaal(x);
      prijs.placeholder = keuze.value && x == null ? (lfSoort() === "particulier" ? "geen particuliere prijs" : "geen horecaprijs") : "";
    };
    keuze.addEventListener("change", function () { delete prijs.dataset.handmatig; vul(); lfTotaal(); lfKlaar(); });
    aantal.addEventListener("input", function () { lfTotaal(); lfKlaar(); });
    prijs.addEventListener("input", function () { prijs.dataset.handmatig = prijs.value.trim() ? "1" : ""; if (!prijs.value.trim()) delete prijs.dataset.handmatig; lfTotaal(); lfKlaar(); });
    weg.addEventListener("click", function () { li.remove(); lfTotaal(); lfKlaar(); });
    li.vul = vul;
    li.lees = function () {
      var x = getal(prijs.value);
      return { product: Number(keuze.value) || null, aantal: parseInt(aantal.value, 10) || 0, prijs: prijs.dataset.handmatig && !isNaN(x) ? x : "" , _prijs: isNaN(x) ? null : x };
    };
    li.bedrag = bedrag;
    li.appendChild(kv); li.appendChild(av); li.appendChild(pv); li.appendChild(bedrag); li.appendChild(weg);
    return li;
  };
  var lfRegels = function () { return [].slice.call(veld("lfregels").children); };
  // Glaskorting zoals de functie factuur hem rekent: particulier per 6 de prijs voor 6 (winkel.json),
  // horeca vanaf glas_staffel_vanaf glazen (modellen gemengd) de staffelprijs
  var lfWinkel = null;
  fetch("/winkel.json").then(function (r) { return r.ok ? r.json() : null; }).then(function (w) {
    if (w && w.prijsZes > 0) { lfWinkel = w; if (veld("lfregels").children.length) lfTotaal(); }
  }).catch(function () {});
  var lfTotaal = function () {
    var c = 0;
    var glasZonderPrijs = function (li) { var r = li.lees(), p = lfProduct(r.product); return p && p.soort === "glas" && r.prijs === ""; };
    var glazen = lfRegels().filter(glasZonderPrijs).reduce(function (n, li) { return n + Math.max(0, li.lees().aantal); }, 0);
    var inst = data.inst || {};
    var staffel = lfSoort() === "horeca" && Number(inst.glas_staffel_prijs_ex) > 0 && Number(inst.glas_staffel_vanaf) > 0 && glazen >= Number(inst.glas_staffel_vanaf);
    lfRegels().forEach(function (li) {
      var glas = glasZonderPrijs(li);
      if (glas && lfSoort() === "horeca") {
        var x = staffel ? Number(inst.glas_staffel_prijs_ex) : lfLijstprijs(lfProduct(li.lees().product));
        li.querySelector("input[id^='lf-p-']").value = x == null ? "" : kaal(x);
      }
      var r = li.lees();
      var b = r._prijs != null && r.aantal > 0 ? Math.round(r._prijs * 100) * r.aantal : 0;
      var zessen = glas && lfSoort() === "particulier" && lfWinkel && b ? Math.floor(r.aantal / 6) : 0;
      var korting = zessen ? Math.max(0, 6 * Math.round(r._prijs * 100) - Math.round(lfWinkel.prijsZes * 100)) * zessen : 0;
      b -= korting;
      li.bedrag.textContent = b ? euro(b / 100) + (korting ? " (met korting per 6)" : staffel && glas ? " (staffelprijs)" : "") : "";
      c += b;
    });
    veld("lftotaalkop").textContent = lfSoort() === "particulier" ? "Totaal incl. btw" : "Totaal excl. btw";
    veld("lftotaal").textContent = euro(c / 100);
  };
  lf.querySelector("[data-actie=lf-regel]").addEventListener("click", function () {
    var li = lfRegel(); veld("lfregels").appendChild(li); li.querySelector("select").focus();
  });
  lf.querySelectorAll("input[name=lf-soort]").forEach(function (r) {
    r.addEventListener("change", function () { lfRegels().forEach(function (li) { li.vul(); }); lfTotaal(); lfKlaar(); });
  });
  lf.querySelectorAll("input[name=lf-type]").forEach(function (r) {
    r.addEventListener("change", function () {
      var bedrijf = lf.querySelector("input[name=lf-type]:checked").value === "B";
      lf.querySelectorAll("[data-bedrijf]").forEach(function (v) { v.hidden = !bedrijf; });
      lfKlaar();
    });
  });
  veld("lfnieuw").addEventListener("input", lfKlaar);

  // Klanten zoeken in e-Boekhouden; altijd ook de keuze voor een nieuwe klant
  var lfKlanten = function (lijst) {
    var vak = veld("lfklanten");
    [].slice.call(vak.querySelectorAll("label")).forEach(function (l) { l.remove(); });
    lijst.concat([{ id: "nieuw" }]).forEach(function (k) {
      var l = el("label", "akkoord beheer__klantkeuze");
      var i = el("input"); i.type = "radio"; i.name = "lf-klant"; i.value = String(k.id);
      i.checked = String(lfKlant) === String(k.id);
      i.addEventListener("change", function () {
        lfKlant = k.id === "nieuw" ? "nieuw" : k.id;
        veld("lfnieuw").hidden = lfKlant !== "nieuw";
        lfKlaar();
      });
      l.appendChild(i);
      l.appendChild(document.createTextNode(" " + (k.id === "nieuw" ? "Nieuwe klant aanmaken in e-Boekhouden"
        : k.naam + (k.plaats ? ", " + k.plaats : "") + (k.email ? " (" + k.email + ")" : "") + (k.type === "P" ? " · particulier" : ""))));
      vak.appendChild(l);
    });
  };
  var lfZoek = function () {
    var knop = lf.querySelector("[data-actie=lf-zoek]");
    var tekst = document.getElementById("lf-zoek").value.trim();
    if (tekst.length < 2) { melding(lfStatus, "Vul minstens twee letters in om te zoeken.", "fout"); return; }
    melding(lfStatus);
    bezig(knop, "Zoeken…");
    factuurFunctie({ opdracht: "klanten", zoek: tekst })
      .then(function (r) {
        bezig(knop);
        lfKlant = r.klanten.length ? r.klanten[0].id : "nieuw";
        lfKlanten(r.klanten);
        veld("lfnieuw").hidden = lfKlant !== "nieuw";
        if (!r.klanten.length) { melding(lfStatus, "Geen klant gevonden met “" + tekst + "”. Maak een nieuwe aan, of zoek anders."); document.getElementById("lf-naam").value = document.getElementById("lf-naam").value || tekst; }
        lfKlaar();
      })
      .catch(function (err) { bezig(knop); melding(lfStatus, foutTekst(err), "fout"); });
  };
  lf.querySelector("[data-actie=lf-zoek]").addEventListener("click", lfZoek);
  document.getElementById("lf-zoek").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); lfZoek(); } });

  var lfOpdracht = function (soort) {
    var n = function (naam) { return (lf.elements[naam] && lf.elements[naam].value) || ""; };
    return {
      opdracht: soort, soort: lfSoort(), relatie: lfKlant, tekst: n("tekst"),
      nieuw: lfKlant === "nieuw" ? { type: lf.querySelector("input[name=lf-type]:checked").value, naam: n("naam"), contact: n("contact"), email: n("email"),
        adres: n("adres"), postcode: n("postcode"), plaats: n("plaats"), btw: n("btw") } : null,
      regels: lfRegels().map(function (li) { var r = li.lees(); return { product: r.product, aantal: r.aantal, prijs: r.prijs }; })
        .filter(function (r) { return r.product; })
    };
  };
  lf.addEventListener("submit", function (e) {
    e.preventDefault();
    var knop = lf.querySelector("button[type=submit]");
    if (lfKlant == null) { melding(lfStatus, "Zoek en kies eerst de klant.", "fout"); return; }
    melding(lfStatus);
    bezig(knop, "Ophalen uit e-Boekhouden…");
    factuurFunctie(lfOpdracht("los_voorbereiden"))
      .then(function (v) {
        bezig(knop);
        var tbody = veld("lfvoorbeeldregels");
        tbody.textContent = "";
        v.regels.forEach(function (r) {
          var tr = el("tr"), th = el("th", null, r.omschrijving);
          th.scope = "row";
          if (r.product) { th.appendChild(el("br")); th.appendChild(el("span", "beheer__klein", "e-Boekhouden: " + r.product)); }
          tr.appendChild(th);
          tr.appendChild(el("td", "beheer__getal", String(r.aantal)));
          tr.appendChild(el("td", "beheer__getal", euro(r.prijs)));
          tr.appendChild(el("td", "beheer__getal", euro(centen(r.prijs) * r.aantal / 100)));
          tbody.appendChild(tr);
        });
        veld("lfprijskop").textContent = v.soort === "particulier" ? "Prijs incl. btw" : "Prijs excl. btw";
        lfVoorbeeld.querySelector("[data-lf=ex]").textContent = euro(v.totaal.ex);
        lfVoorbeeld.querySelector("[data-lf=btw]").textContent = euro(v.totaal.btw);
        lfVoorbeeld.querySelector("[data-lf=incl]").textContent = euro(v.totaal.incl);
        veld("lfkop").textContent = "Voorbeeld" + (v.nummer ? ": factuur " + v.nummer : "");
        veld("lfinfo").textContent = (v.klant ? "Voor " + v.klant.naam + (v.klant.nieuw ? " (nieuwe klant)" : "") + ". " : "") +
          "Factuurdatum vandaag, betaaltermijn " + v.termijn + " dagen. " +
          (v.soort === "particulier" ? "Particuliere prijzen, incl. btw. " : "Horecaprijzen, excl. btw. ") +
          (v.verwerken ? "De factuur wordt meteen verwerkt in de boekhouding." : "De factuur wordt niet meteen verwerkt in de boekhouding.");
        var lijst = veld("lfproblemen");
        lijst.textContent = "";
        v.problemen.forEach(function (t) { lijst.appendChild(el("li", null, t)); });
        lijst.hidden = !v.problemen.length;
        lfVoorbeeld.querySelector("[data-actie=lf-maak]").hidden = v.problemen.length > 0;
        melding(lfVoorbeeld.querySelector(".formulier__status"));
        lfVoorbeeld.hidden = false;
        veld("lfkop").focus();
      })
      .catch(function (err) { bezig(knop); melding(lfStatus, foutTekst(err), "fout"); });
  });
  lfVoorbeeld.querySelector("[data-actie=lf-maak]").addEventListener("click", function () {
    var knop = this, status = lfVoorbeeld.querySelector(".formulier__status");
    bezig(knop, "Factuur maken…");
    factuurFunctie(lfOpdracht("los_maken"))
      .then(function (r) {
        bezig(knop);
        knop.hidden = true;
        melding(status, "Factuur " + (r.nummer || "") + " staat in e-Boekhouden. Controleer hem daar en verstuur hem vanuit e-Boekhouden.", "goed");
        lf.reset(); veld("lfregels").textContent = ""; veld("lfregels").appendChild(lfRegel());
        lfKlant = null; lfKlanten([]); veld("lfnieuw").hidden = true; lfTotaal();
      })
      .catch(function (err) { bezig(knop); melding(status, foutTekst(err), "fout"); });
  });
  var toonLosFactuur = function () {
    if (!veld("lfregels").children.length) { veld("lfregels").appendChild(lfRegel()); lfTotaal(); }
  };

  // ---------- Inkoopfactuur inboeken (functie factuur: leveranciers, inkoop_voorbereiden, inkoop_maken) ----------
  // Leverancier, factuurgegevens, markup en de wijnen. De functie rekent alles opnieuw uit; dit scherm is een hulp.
  var ik = document.getElementById("inkoop");
  var ikStatus = ik.querySelector(".formulier__status");
  var ikVoorbeeld = veld("ikvoorbeeld");
  var ikLeverancier = null;   // id van de gekozen relatie, of "nieuw" (vinkje)
  var ikKlaar = function () { ikVoorbeeld.hidden = true; };
  var ikVeld = function (naam) { return (ik.elements[naam] && ik.elements[naam].value.trim()) || ""; };

  // Uit de omschrijving ("Producent - Cuvée 2019 75cl") de gegevens voor de prijslijst halen
  var ikBekend = function () {
    var lijst = [];
    siteProducenten.forEach(function (p) { lijst.push({ naam: p.naam, regio: p.regio || "", slug: p.slug || "" }); });
    data.producten.forEach(function (p) {
      if (p.soort === "wijn" && !lijst.some(function (x) { return x.naam.toLowerCase() === p.producent.toLowerCase(); })) lijst.push({ naam: p.producent, regio: p.regio || "", slug: p.producent_slug || "" });
    });
    return lijst.sort(function (a, b) { return b.naam.length - a.naam.length; });
  };
  var ikOntleed = function (tekst) {
    var t = String(tekst || "").trim(), delen = t.split(/\s+[-–]\s+/);
    var links = delen.length > 1 ? delen[0] : "", rest = delen.length > 1 ? delen.slice(1).join(" - ") : t;
    var formaat = "", jaargang = "", m;
    if ((m = /\s+(\d+(?:[.,]\d+)?)\s*cl$/i.exec(rest))) { formaat = m[1] + " cl"; rest = rest.slice(0, m.index); }
    if ((m = /\s+((?:19|20)\d{2}|B\d{2}|NV)$/i.exec(rest))) { jaargang = m[1]; rest = rest.slice(0, m.index); }
    var waar = zoekTekst(links || t);
    var p = ikBekend().filter(function (x) { return waar.indexOf(zoekTekst(x.naam)) >= 0; })[0] || null;
    var kleuren = {};
    data.producten.forEach(function (x) { if (p && x.kleur && x.producent.toLowerCase() === p.naam.toLowerCase()) kleuren[x.kleur] = (kleuren[x.kleur] || 0) + 1; });
    var kleur = Object.keys(kleuren).sort(function (a, b) { return kleuren[b] - kleuren[a]; })[0] || "";
    return { producent: p ? p.naam : links, regio: p ? p.regio : "", producent_slug: p ? p.slug : "", naam: rest.trim().replace(/^["“”']+|["“”']+$/g, ""), jaargang: jaargang, formaat: formaat || "75 cl", kleur: kleur };
  };

  var ikRegel = function (w) {
    w = w || {};
    var li = el("li", "beheer__losregel");
    var nr = Date.now() + Math.random().toString(36).slice(2, 6);
    var maak = function (label, klasse, waarde, soort, plek) {
      var v = el("div", "veld"), l = el("label", null, label), i = el("input", klasse);
      i.id = "ik-" + soort + "-" + nr; l.htmlFor = i.id; i.autocomplete = "off";
      if (waarde != null) i.value = waarde;
      v.appendChild(l); v.appendChild(i); (plek || li).appendChild(v);
      i.addEventListener("input", function () { ikTotaal(); ikKlaar(); });
      return i;
    };
    var oms = maak("Omschrijving in e-Boekhouden", null, w.omschrijving, "o");
    var aantal = maak("Flessen", "beheer__invoer", w.aantal, "a");
    aantal.type = "number"; aantal.min = "1"; aantal.inputMode = "numeric";
    var prijs = maak("Inkoop per fles", null, w.prijs != null ? kaal(w.prijs) : "", "p");
    prijs.inputMode = "decimal";
    var bedrag = el("span", "beheer__bedrag");
    var weg = el("button", "bestel__terug", "Weghalen"); weg.type = "button";
    weg.addEventListener("click", function () { li.remove(); ikTotaal(); ikKlaar(); });
    li.appendChild(bedrag); li.appendChild(weg);
    // Voor de prijslijst: producent, wijn en jaargang komen uit de omschrijving; je kiest alleen de kleur en of het een magnum is
    var lijst = el("div", "beheer__inkooplijst");
    var kv = el("div", "veld"), kl = el("label", null, "Kleur"), lk = el("select");
    lk.id = "ik-lk-" + nr; kl.htmlFor = lk.id;
    [["", "Kies"], ["wit", "Wit"], ["rood", "Rood"], ["rose", "Rosé"]].forEach(function (k) { var o = el("option", null, k[1]); o.value = k[0]; lk.appendChild(o); });
    kv.appendChild(kl); kv.appendChild(lk); lijst.appendChild(kv);
    var ml = el("label", "akkoord"), mg = el("input");
    mg.type = "checkbox"; ml.appendChild(mg); ml.appendChild(document.createTextNode(" Magnum (150 cl)"));
    lijst.appendChild(ml);
    li.appendChild(lijst);
    lk.addEventListener("change", function () { lk.dataset.handmatig = "1"; ikKlaar(); });
    mg.addEventListener("change", function () { mg.dataset.handmatig = "1"; ikKlaar(); });
    var vulLijst = function () {
      var o = ikOntleed(oms.value);
      if (!lk.dataset.handmatig) lk.value = o.kleur || "";
      if (!mg.dataset.handmatig) mg.checked = /^150/.test(o.formaat);
    };
    oms.addEventListener("input", vulLijst);
    vulLijst();
    li.bedrag = bedrag;
    li.lees = function () {
      var x = getal(prijs.value), o = ikOntleed(oms.value);
      var formaat = mg.checked ? "150 cl" : (/^150/.test(o.formaat) ? "75 cl" : o.formaat);
      return {
        omschrijving: oms.value.trim(), aantal: parseInt(aantal.value, 10) || 0, prijs: isNaN(x) ? null : x,
        prijslijst: { producent: o.producent, regio: o.regio, producent_slug: o.producent_slug, naam: o.naam, jaargang: o.jaargang, formaat: formaat, kleur: lk.value }
      };
    };
    return li;
  };
  var ikRegels = function () { return [].slice.call(veld("ikregels").children); };
  var ikTotaal = function () {
    var c = 0;
    ikRegels().forEach(function (li) {
      var r = li.lees();
      var b = r.prijs != null && r.aantal > 0 ? Math.round(r.prijs * 100) * r.aantal : 0;
      li.bedrag.textContent = b ? euro(b / 100) : "";
      c += b;
    });
    veld("iktotaal").textContent = euro(c / 100);
  };
  veld("ikprijslijst").addEventListener("change", function () { veld("ikregels").classList.toggle("beheer__losregels--zonderlijst", !this.checked); ikKlaar(); });
  ik.querySelector("[data-actie=ik-regel]").addEventListener("click", function () {
    var li = ikRegel(); veld("ikregels").appendChild(li); li.querySelector("input").focus();
  });
  // Plakken: "omschrijving; aantal; prijs" per regel (ook met tabs, zoals uit een spreadsheet)
  ik.querySelector("[data-actie=ik-plak]").addEventListener("click", function () {
    var vak = document.getElementById("ik-plak");
    var nieuw = vak.value.split(/\r?\n/).map(function (r) { return r.trim(); }).filter(Boolean).map(function (r) {
      var d = r.split(/\t|;/).map(function (x) { return x.trim(); });
      return { omschrijving: d[0] || "", aantal: parseInt(d[1], 10) || "", prijs: isNaN(getal(d[2] || "")) ? null : getal(d[2]) };
    });
    if (!nieuw.length) { melding(ikStatus, "Plak eerst de regels in het vak.", "fout"); return; }
    ikRegels().forEach(function (li) { if (!li.lees().omschrijving) li.remove(); });
    nieuw.forEach(function (w) { veld("ikregels").appendChild(ikRegel(w)); });
    vak.value = ""; vak.closest("details").open = false;
    melding(ikStatus, nieuw.length === 1 ? "1 wijn overgenomen." : nieuw.length + " wijnen overgenomen.", "goed");
    ikTotaal(); ikKlaar();
  });

  // De markup van een leverancier invullen (als hij is onthouden)
  var ikMarkup = function (m) {
    if (!m) return;
    if (m.particulier != null) ik.elements.markup_particulier.value = kaal(m.particulier);
    if (m.horeca != null) ik.elements.markup_horeca.value = kaal(m.horeca);
    if (m.toeslag != null) ik.elements.toeslag.value = kaal(m.toeslag);
  };
  var ikLijst = function (lijst) {
    var vak = veld("ikleveranciers");
    [].slice.call(vak.querySelectorAll("label")).forEach(function (l) { l.remove(); });
    lijst.forEach(function (k) {
      var l = el("label", "akkoord beheer__klantkeuze");
      var i = el("input"); i.type = "radio"; i.name = "ik-leverancier"; i.value = String(k.id);
      i.checked = ikLeverancier === k.id;
      i.addEventListener("change", function () {
        ikLeverancier = k.id; veld("iknieuwvink").checked = false; veld("iknieuw").hidden = true;
        ikMarkup(k.markup); ikKlaar();
      });
      l.appendChild(i);
      l.appendChild(document.createTextNode(" " + k.naam + (k.plaats ? ", " + k.plaats : "") + (k.markup ? " · markup onthouden" : "")));
      vak.appendChild(l);
    });
  };
  veld("iknieuwvink").addEventListener("change", function () {
    var aan = this.checked;
    veld("iknieuw").hidden = !aan;
    if (aan) {
      ikLeverancier = "nieuw";
      veld("ikleveranciers").querySelectorAll("input").forEach(function (i) { i.checked = false; });
      if (!document.getElementById("ik-naam").value) document.getElementById("ik-naam").value = document.getElementById("ik-zoek").value.trim();
    } else ikLeverancier = null;
    ikKlaar();
  });
  veld("iknieuw").addEventListener("input", ikKlaar);
  ik.addEventListener("change", ikKlaar);
  var ikZoek = function () {
    var knop = ik.querySelector("[data-actie=ik-zoek]");
    var tekst = document.getElementById("ik-zoek").value.trim();
    if (tekst.length < 2) { melding(ikStatus, "Vul minstens twee letters in om te zoeken.", "fout"); return; }
    melding(ikStatus);
    bezig(knop, "Zoeken…");
    factuurFunctie({ opdracht: "leveranciers", zoek: tekst })
      .then(function (r) {
        bezig(knop);
        if (r.leveranciers.length && !veld("iknieuwvink").checked) { ikLeverancier = r.leveranciers[0].id; ikMarkup(r.leveranciers[0].markup); }
        ikLijst(r.leveranciers);
        if (!r.leveranciers.length) melding(ikStatus, "Geen leverancier gevonden met “" + tekst + "”. Zoek anders, of zet het vinkje voor een nieuwe leverancier aan.");
        ikKlaar();
      })
      .catch(function (err) { bezig(knop); melding(ikStatus, foutTekst(err), "fout"); });
  };
  ik.querySelector("[data-actie=ik-zoek]").addEventListener("click", ikZoek);
  document.getElementById("ik-zoek").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); ikZoek(); } });

  var ikOpdracht = function (soort) {
    var n = function (naam) { var i = document.getElementById("ik-" + naam); return i ? i.value.trim() : ""; };
    var g = function (naam) { var x = getal(ikVeld(naam)); return isNaN(x) ? "" : x; };
    return {
      opdracht: soort, relatie: ikLeverancier,
      nieuw: ikLeverancier === "nieuw" ? { naam: n("naam"), adres: n("adres"), postcode: n("postcode"), plaats: n("plaats"), land: n("land"), email: n("email"), btw: n("btw") } : null,
      factuurnummer: ikVeld("factuurnummer"), datum: ikVeld("datum"), termijn: ikVeld("termijn"), btw: ikVeld("btw"),
      markup_particulier: g("markup_particulier"), markup_horeca: g("markup_horeca"), toeslag: g("toeslag"),
      prijslijst: veld("ikprijslijst").checked,
      regels: ikRegels().map(function (li) { return li.lees(); }).filter(function (r) { return r.omschrijving || r.prijs != null; })
        .map(function (r) { if (!veld("ikprijslijst").checked) delete r.prijslijst; return r; })
    };
  };
  var ikToon = function (v) {
    var tbody = veld("ikvoorbeeldregels");
    tbody.textContent = "";
    v.regels.forEach(function (r) {
      var tr = el("tr"), th = el("th", null, r.omschrijving);
      th.scope = "row";
      tr.appendChild(th);
      tr.appendChild(el("td", null, r.bestaand ? r.code + " (bestaat al)" : r.code + " (nieuw)"));
      tr.appendChild(el("td", "beheer__getal", String(r.aantal)));
      tr.appendChild(el("td", "beheer__getal", euro(r.prijs)));
      tr.appendChild(el("td", "beheer__getal", r.horeca == null ? "" : euro(r.horeca)));
      tr.appendChild(el("td", "beheer__getal", r.particulier == null ? "" : euro(r.particulier)));
      tr.appendChild(el("td", null, r.prijslijst === "nieuw" ? "Nieuw, binnenkort" : r.prijslijst === "bestaat" ? "Staat er al" : "Niet"));
      tbody.appendChild(tr);
    });
    veld("iktotaal2").textContent = euro(v.totaal);
  };
  ik.addEventListener("submit", function (e) {
    e.preventDefault();
    var knop = ik.querySelector("button[type=submit]");
    if (ikLeverancier == null) { melding(ikStatus, "Zoek en kies eerst de leverancier, of zet het vinkje voor een nieuwe leverancier aan.", "fout"); return; }
    melding(ikStatus);
    bezig(knop, "Ophalen uit e-Boekhouden…");
    factuurFunctie(ikOpdracht("inkoop_voorbereiden"))
      .then(function (v) {
        bezig(knop);
        ikToon(v);
        veld("ikkop").textContent = "Voorbeeld" + (v.factuurnummer ? ": factuur " + v.factuurnummer : "");
        veld("ikinfo").textContent = (v.leverancier ? "Van " + v.leverancier.naam + (v.leverancier.nieuw ? " (nieuwe leverancier)" : "") + ". " : "") +
          (v.datum ? "Factuurdatum " + new Date(v.datum + "T12:00:00").toLocaleDateString("nl-NL", { day: "numeric", month: "long", year: "numeric" }) + ", " : "") +
          "betaaltermijn " + v.termijn + " dagen. Btw: " + v.btw + ", op rekening " + v.rekening + ". " +
          (v.alGeboekt ? "Deze factuur staat al in e-Boekhouden: hij wordt niet nog een keer geboekt, alleen de nieuwe producten worden aangemaakt." : "");
        var lijst = veld("ikproblemen");
        lijst.textContent = "";
        v.problemen.forEach(function (t) { lijst.appendChild(el("li", null, t)); });
        lijst.hidden = !v.problemen.length;
        ikVoorbeeld.querySelector("[data-actie=ik-maak]").hidden = v.problemen.length > 0;
        veld("ikklaar").hidden = true;
        melding(ikVoorbeeld.querySelector(".formulier__status"));
        ikVoorbeeld.hidden = false;
        veld("ikkop").focus();
      })
      .catch(function (err) { bezig(knop); melding(ikStatus, foutTekst(err), "fout"); });
  });
  ikVoorbeeld.querySelector("[data-actie=ik-maak]").addEventListener("click", function () {
    var knop = this, status = ikVoorbeeld.querySelector(".formulier__status");
    bezig(knop, "Inboeken…");
    // De geopende pdf gaat mee, zodat de functie hem naar de inbox van e-Boekhouden mailt
    var bestand = document.getElementById("ik-pdf").files[0];
    new Promise(function (klaar, mis) {
      if (!bestand) { klaar(null); return; }
      var lezer = new FileReader();
      lezer.onload = function () { klaar(String(lezer.result).split(",")[1] || null); };
      lezer.onerror = function () { mis(new Error("De factuur kon niet worden gelezen. Kies hem opnieuw.")); };
      lezer.readAsDataURL(bestand);
    })
      .then(function (pdf) {
        var o = ikOpdracht("inkoop_maken");
        // Een naam zonder extensie (bijv. van een foto) krijgt die van het soort bestand
        if (pdf) { o.pdf = pdf; o.pdfnaam = /\.(pdf|jpe?g|png)$/i.test(bestand.name) ? bestand.name : bestand.name + (/png/i.test(bestand.type) ? ".png" : /jpe?g/i.test(bestand.type) ? ".jpg" : ".pdf"); }
        return factuurFunctie(o);
      })
      .then(function (r) {
        bezig(knop);
        knop.hidden = true;
        ikToon(r);
        melding(status, (r.geboekt ? "De factuur is ingeboekt" : "De factuur stond al in e-Boekhouden") +
          (r.producten.length ? (r.producten.length === 1 ? " en product " : " en de producten ") + r.producten.join(", ") + (r.producten.length === 1 ? " is" : " zijn") + " aangemaakt." : ". Er waren geen nieuwe producten.") +
          (r.prijslijst && r.prijslijst.length ? " " + (r.prijslijst.length === 1 ? "1 wijn staat" : r.prijslijst.length + " wijnen staan") + " nu in de prijslijst, op binnenkort." : "") +
          (r.nietInPrijslijst && r.nietInPrijslijst.length ? " Niet in de prijslijst gelukt: " + r.nietInPrijslijst.join(", ") + ". Voeg die zelf toe." : ""), r.nietInPrijslijst && r.nietInPrijslijst.length ? "fout" : "goed");
        if (r.prijslijst && r.prijslijst.length) laadAlles().catch(function () {});
        veld("ikbijlage").textContent = r.pdfGemaild ? "De factuur is naar de inbox van e-Boekhouden gemaild. Koppel hem daar aan de boeking."
          : (r.pdfFout ? r.pdfFout + " " : "") + (r.geboekt ? "Voeg de factuur zelf toe aan de boeking in e-Boekhouden." : "");
        var vr = veld("ikvoorraad");
        vr.textContent = "";
        r.regels.forEach(function (x) { vr.appendChild(el("li", null, x.code + " " + x.omschrijving + ": " + x.aantal + " flessen")); });
        veld("ikklaar").hidden = false;
        var mp = ik.elements.markup_particulier.value, mh = ik.elements.markup_horeca.value, ts = ik.elements.toeslag.value;
        ik.reset(); ik.elements.markup_particulier.value = mp; ik.elements.markup_horeca.value = mh; ik.elements.toeslag.value = ts;
        veld("ikregels").textContent = ""; veld("ikregels").appendChild(ikRegel()); ikTotaal();
        veld("iknieuw").hidden = true;
        if (ikLeverancier === "nieuw") { ikLeverancier = null; ikLijst([]); }
        ikPdfDicht();
      })
      .catch(function (err) { bezig(knop); melding(status, foutTekst(err), "fout"); });
  });
  // De factuur (pdf, of een foto in jpg of png) naast het formulier tonen. Alleen in deze browser: hij gaat
  // pas bij Inboeken mee, naar de inbox van e-Boekhouden.
  var ikPdfAdres = null;
  var ikPdfDicht = function () {
    if (ikPdfAdres) URL.revokeObjectURL(ikPdfAdres);
    ikPdfAdres = null;
    veld("ikpdfkader").removeAttribute("src");
    veld("ikbeeld").removeAttribute("src");
    veld("ikpdf").hidden = true;
    veld("ikraster").classList.remove("beheer__inkoop--pdf");
    document.getElementById("ik-pdf").value = "";
  };
  document.getElementById("ik-pdf").addEventListener("change", function () {
    var bestand = this.files[0];
    if (!bestand) return;
    var beeld = /^image\/(jpeg|png)$/i.test(bestand.type) || /\.(jpe?g|png)$/i.test(bestand.name);
    if (!beeld && !/pdf$/i.test(bestand.type || bestand.name)) { melding(ikStatus, "Kies een pdf, of een foto in jpg of png.", "fout"); this.value = ""; return; }
    if (ikPdfAdres) URL.revokeObjectURL(ikPdfAdres);
    ikPdfAdres = URL.createObjectURL(bestand);
    // Een foto in een eigen vak (passend in de breedte), een pdf in het kader
    veld("ikpdfkader").hidden = beeld;
    veld("ikbeeldvak").hidden = !beeld;
    if (beeld) { veld("ikpdfkader").removeAttribute("src"); veld("ikbeeld").src = ikPdfAdres; }
    else veld("ikpdfkader").src = ikPdfAdres;
    veld("ikpdflink").href = ikPdfAdres;
    veld("ikpdfnaam").textContent = bestand.name;
    veld("ikpdf").hidden = false;
    veld("ikraster").classList.add("beheer__inkoop--pdf");
    melding(ikStatus);
  });
  ik.closest("[data-scherm]").querySelector("[data-actie=ik-pdfdicht]").addEventListener("click", ikPdfDicht);
  var toonInkoop = function () {
    vulProducenten();
    if (!veld("ikregels").children.length) { veld("ikregels").appendChild(ikRegel()); ikTotaal(); }
    if (!ik.elements.datum.value) ik.elements.datum.value = new Date().toISOString().slice(0, 10);
  };

  var start = function () {
    return db.auth.getSession().then(function (r) {
      var sessie = r.data && r.data.session;
      if (!sessie) { toon("uit"); return; }
      return db.from("beheerders").select("naam").eq("id", sessie.user.id).maybeSingle().then(function (be) {
        if (be.error) throw be.error;
        if (!be.data) { veld("account").textContent = sessie.user.email || "onbekend"; toon("geen-toegang"); return; }
        veld("naam").textContent = be.data.naam;
        return db.auth.mfa.getAuthenticatorAssuranceLevel().then(function (a) {
          if (a.error) throw a.error;
          if (a.data.currentLevel === "aal2") {
            return laadAlles().then(function () { tellers(); toon("backoffice"); route(); });
          }
          return db.auth.mfa.listFactors().then(function (f) {
            if (f.error) throw f.error;
            return vraagCode(((f.data && f.data.totp) || []).filter(function (x) { return x.status === "verified"; })[0]);
          });
        });
      });
    }).catch(function () { fout("De backoffice kon niet worden geladen. Probeer het opnieuw."); });
  };
  start();
})();
