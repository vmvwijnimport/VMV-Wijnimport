// Horecaportaal: allocaties (supabase/032). Na het inloggen haalt klant_allocaties de allocaties van deze
// klant op; de klant accepteert (eventueel minder flessen, als dat mag) of weigert, vóór de datum.
// Accepteren wordt in de database meteen een bevestigde bestelling (klant_allocatie).
// Er staan geen prijzen in deze code: die komen uit de database, alleen voor goedgekeurde klanten.
(function () {
  var doel = document.getElementById("allocaties");
  var EN = document.documentElement.lang === "en";
  var t = function (nl, en) { return EN ? en : nl; };

  // Uit de mail "Account aanvragen": het e-mailadres alvast invullen
  var adres = (location.search.match(/[?&]email=([^&#]+)/) || [])[1];
  var aanvraagMail = document.getElementById("aa-email");
  if (adres && aanvraagMail && !aanvraagMail.value) {
    try { aanvraagMail.value = decodeURIComponent(adres); } catch (e) {}
  }
  if (!doel) return;

  var euro = function (n) {
    return "€" + Number(n).toLocaleString(EN ? "en-GB" : "nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  };
  var el = function (tag, klasse, tekst) {
    var e = document.createElement(tag);
    if (klasse) e.className = klasse;
    if (tekst != null) e.textContent = tekst;
    return e;
  };
  var moment = function (iso) {
    return new Date(iso).toLocaleString(EN ? "en-GB" : "nl-NL", {
      weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam"
    });
  };
  var dag = function (iso) {
    return new Date(iso).toLocaleDateString(EN ? "en-GB" : "nl-NL", { day: "numeric", month: "long", timeZone: "Europe/Amsterdam" });
  };
  var wijnNaam = function (w) {
    return w.producent + " – " + w.naam + (w.jaargang ? " " + w.jaargang : "") + (w.formaat && w.formaat !== "75 cl" ? " (" + w.formaat + ")" : "");
  };

  var laad = function () {
    var db = window.vmvHoreca && window.vmvHoreca.db;
    if (!db) return Promise.resolve();
    return db.rpc("klant_allocaties").then(function (r) {
      // Zonder supabase/032 bestaat de functie nog niet: dan geen allocaties
      if (r.error) { doel.hidden = true; return; }
      toon(r.data || []);
    });
  };

  var toon = function (lijst) {
    doel.textContent = "";
    doel.hidden = !lijst.length;
    if (!lijst.length) return;
    var open = lijst.filter(function (a) { return a.open; }).length;
    var kop = doel.appendChild(el("h2", "allocaties__kop", open
      ? t(open === 1 ? "Er ligt een allocatie voor je klaar" : "Er liggen " + open + " allocaties voor je klaar", open === 1 ? "An allocation is waiting for you" : open + " allocations are waiting for you")
      : t("Je allocaties", "Your allocations")));
    kop.id = "allocaties-kop";
    lijst.forEach(function (a) { doel.appendChild(blok(a)); });
    if (/[?&]allocatie=/.test(location.search) && !doel.dataset.gescrold) {
      doel.dataset.gescrold = "1";
      doel.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  var blok = function (a) {
    var vak = el("article", "allocatie" + (a.open ? "" : " allocatie--klaar"));
    vak.appendChild(el("h3", "allocatie__naam", a.kop || a.naam));
    if (a.open && a.tekst) {
      var tekst = el("div", "allocatie__tekst");
      String(a.tekst).split(/\n\s*\n/).map(function (x) { return x.trim(); }).filter(Boolean).forEach(function (x) {
        var p = el("p");
        x.split("\n").forEach(function (regel, i) { if (i) p.appendChild(el("br")); p.appendChild(document.createTextNode(regel)); });
        tekst.appendChild(p);
      });
      vak.appendChild(tekst);
    }

    var wijnen = a.wijnen || [];
    var invoer = {};
    var ul = el("ul", "allocatie__wijnen");
    var totaalEl = el("p", "allocatie__totaal");
    var reken = function () {
      var som = 0, flessen = 0;
      wijnen.forEach(function (w) {
        var n = a.status === "geaccepteerd" ? (w.genomen != null ? w.genomen : w.aantal) : invoer[w.regel] ? Math.min(Math.max(parseInt(invoer[w.regel].value, 10) || 0, 0), w.aantal) : w.aantal;
        som += Math.round(w.prijs_ex * 100) * n;
        flessen += n;
      });
      totaalEl.textContent = flessen + t(flessen === 1 ? " fles, " : " flessen, ", flessen === 1 ? " bottle, " : " bottles, ") + euro(som / 100) + t(" excl. btw", " excl. VAT");
    };
    wijnen.forEach(function (w) {
      var li = el("li", "allocatie__wijn");
      var naam = el("span", "allocatie__wijnnaam", wijnNaam(w));
      naam.appendChild(el("small", null, euro(w.prijs_ex) + t(" per fles excl. btw", " per bottle excl. VAT")));
      li.appendChild(naam);
      if (a.open && a.minder_mag) {
        var label = el("label", "allocatie__aantal");
        var i = el("input");
        i.type = "number"; i.min = "0"; i.max = String(w.aantal); i.value = String(w.aantal); i.inputMode = "numeric";
        i.setAttribute("aria-label", t("Aantal flessen ", "Bottles of ") + wijnNaam(w));
        i.addEventListener("input", reken);
        invoer[w.regel] = i;
        label.appendChild(i);
        label.appendChild(el("span", null, t(" van " + w.aantal, " of " + w.aantal)));
        li.appendChild(label);
      } else {
        var n = a.status === "geaccepteerd" && w.genomen != null ? w.genomen : w.aantal;
        li.appendChild(el("span", "allocatie__aantal", n + " ×" + (a.status === "geaccepteerd" && w.genomen != null && w.genomen < w.aantal ? t(" (van " + w.aantal + ")", " (of " + w.aantal + ")") : "")));
      }
      ul.appendChild(li);
    });
    vak.appendChild(ul);
    if (a.status !== "geweigerd") { vak.appendChild(totaalEl); reken(); }

    if (a.status === "geaccepteerd") {
      vak.appendChild(el("p", "allocatie__stand", t("Geaccepteerd op " + dag(a.gereageerd_op) + ". Je bestelling " + (a.bestelnummer || "") + " is bevestigd; je vindt hem onder Je bestellingen.",
        "Accepted on " + dag(a.gereageerd_op) + ". Your order " + (a.bestelnummer || "") + " is confirmed; you’ll find it under Your orders.")));
      return vak;
    }
    if (a.status === "geweigerd") {
      vak.appendChild(el("p", "allocatie__stand", t("Je hebt deze allocatie geweigerd op " + dag(a.gereageerd_op) + ".", "You declined this allocation on " + dag(a.gereageerd_op) + ".")));
      return vak;
    }
    if (!a.open) {
      vak.appendChild(el("p", "allocatie__stand", t("Deze allocatie is gesloten.", "This allocation is closed.")));
      return vak;
    }

    vak.appendChild(el("p", "allocatie__termijn", t("Reageer vóór " + moment(a.reageer_voor) + ".", "Please respond before " + moment(a.reageer_voor) + ".")
      + (a.minder_mag ? t(" Je kunt ook minder flessen nemen.", " You can also take fewer bottles.") : "")));
    var knoppen = el("div", "allocatie__knoppen");
    var status = el("p", "formulier__status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    var ja = el("button", "knop knop--primair", t("Accepteren", "Accept"));
    var nee = el("button", "knop knop--secundair", t("Weigeren", "Decline"));
    ja.type = nee.type = "button";
    var reageer = function (akkoord, knop) {
      // Weigeren pas na een tweede klik
      if (!akkoord && !nee.dataset.zeker) {
        nee.dataset.zeker = "1";
        nee.textContent = t("Zeker weten? Klik nogmaals om te weigeren", "Are you sure? Click again to decline");
        return;
      }
      var aantallen = Object.keys(invoer).map(function (regel) {
        return { regel: Number(regel), aantal: Math.min(Math.max(parseInt(invoer[regel].value, 10) || 0, 0), 1200) };
      });
      if (akkoord && aantallen.length && !aantallen.some(function (x) { return x.aantal > 0; })) {
        status.className = "formulier__status fout";
        status.textContent = t("Kies minstens één fles, of weiger de allocatie.", "Choose at least one bottle, or decline the allocation.");
        return;
      }
      ja.disabled = nee.disabled = true;
      status.className = "formulier__status";
      status.textContent = t("Bezig…", "One moment…");
      window.vmvHoreca.db.rpc("klant_allocatie", { ontvanger: a.id, akkoord: akkoord, aantallen: aantallen })
        .then(function (r) {
          if (r.error) throw r.error;
          // Ook de lijst met bestellingen bijwerken (horeca-bestellen.js)
          document.dispatchEvent(new CustomEvent("horeca:herlaad"));
          return laad();
        })
        .catch(function (err) {
          ja.disabled = nee.disabled = false;
          status.className = "formulier__status fout";
          var m = (err && err.message) || "";
          status.textContent = /gesloten|al gereageerd|meer flessen|minstens/.test(m) && !EN ? m.replace(/\.?$/, ".")
            : t("Dat lukte niet. Probeer het opnieuw of mail ons op info@vmvwijnimport.com.", "That didn’t work. Please try again or email us at info@vmvwijnimport.com.");
        });
    };
    ja.addEventListener("click", function () { reageer(true, ja); });
    nee.addEventListener("click", function () { reageer(false, nee); });
    knoppen.appendChild(ja);
    knoppen.appendChild(nee);
    vak.appendChild(knoppen);
    vak.appendChild(el("p", "horeca__klein", t("Na accepteren is je bestelling meteen bevestigd en krijg je een bevestiging per mail. Je betaalt op factuur.",
      "Once you accept, your order is confirmed right away and you’ll receive a confirmation by email. You pay by invoice.")));
    vak.appendChild(status);
    return vak;
  };

  document.addEventListener("horeca:goedgekeurd", function () { laad(); });
})();
