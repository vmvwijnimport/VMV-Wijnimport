// Allocatie voor een particulier (/allocatie/?c=<code>, supabase/033): haalt de allocatie op met de geheime
// code uit de mail, laat kiezen hoe de wijn komt en stuurt door naar iDEAL (betalen/worker.js,
// /allocatie/betaling). De bedragen hier zijn alleen ter informatie: de Worker en de database rekenen zelf.
document.addEventListener("DOMContentLoaded", function () {
  var pagina = document.getElementById("allocatie");
  if (!pagina) return;
  var EN = document.documentElement.lang === "en";
  var t = function (nl, en) { return EN ? en : nl; };
  var veld = function (naam) { return pagina.querySelector("[data-veld=" + naam + "]"); };
  var code = ((location.search.match(/[?&]c=([A-Za-z0-9]+)/) || [])[1] || "").toLowerCase();

  // De taalkeuze houdt de code vast
  document.querySelectorAll(".drop__taal a, .taalkeuze a[hreflang]").forEach(function (a) {
    if (code) a.href = a.pathname + "?c=" + encodeURIComponent(code);
  });
  var toestand = function (naam) {
    pagina.querySelectorAll("[data-toestand]").forEach(function (el) { el.hidden = el.dataset.toestand !== naam; });
  };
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
  var wijnNaam = function (w) {
    return w.producent + " – " + w.naam + (w.jaargang ? " " + w.jaargang : "") + (w.formaat && w.formaat !== "75 cl" ? " (" + w.formaat + ")" : "");
  };
  var rpc = function (functie, body) {
    return fetch(pagina.dataset.url + "/rest/v1/rpc/" + functie, {
      method: "POST",
      headers: { apikey: pagina.dataset.sleutel, Authorization: "Bearer " + pagina.dataset.sleutel, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (j) {
        if (!r.ok) throw new Error((j && j.message) || "fout");
        return j;
      });
    });
  };

  if (!/^[a-f0-9]{20}$/.test(code)) { toestand("onbekend"); return; }

  var a = null, invoer = {};
  var form = veld("bestel");
  var bezorging = function () { var k = form.querySelector("input[name=bezorging]:checked"); return k ? k.value : "ophalen"; };
  var aantal = function (w) {
    if (!invoer[w.regel]) return w.aantal;
    return Math.min(Math.max(parseInt(invoer[w.regel].value, 10) || 0, 0), w.aantal);
  };
  var reken = function () {
    var sub = 0;
    (a.wijnen || []).forEach(function (w) { sub += Math.round(w.prijs * 100) * aantal(w); });
    sub = sub / 100;
    var k = a.bezorgkosten || {}, b = bezorging();
    var verz = b === "ophalen" ? 0 : (b === "amsterdam" ? sub >= k.gratis_amsterdam_vanaf : sub >= k.gratis_vanaf) ? 0 : Number(k.verzendkosten || 0);
    veld("subtotaal").textContent = euro(sub);
    veld("verzending").textContent = verz ? euro(verz) : t("Gratis", "Free");
    veld("totaal").textContent = euro(sub + verz);
    veld("betaal").textContent = t("Betalen met iDEAL · ", "Pay with iDEAL · ") + euro(sub + verz);
    veld("adresvelden").hidden = b === "ophalen";
  };

  var toon = function () {
    toestand("allocatie");
    // Een foto van de site, een eigen foto uit de backoffice (opslag in Supabase), of de wijngaard
    var eigen = (a.foto || "").indexOf(pagina.dataset.url + "/storage/v1/object/public/drops/") === 0;
    var foto = eigen || /^\/assets\/img\/[\w/.-]+$/.test(a.foto || "") ? a.foto : pagina.dataset.foto;
    veld("foto").src = foto;
    if (!a.foto) veld("foto").style.objectPosition = pagina.dataset.positie || "";
    veld("groet").textContent = (EN ? "Dear " : "Beste ") + String(a.naam || "").trim().split(/\s+/)[0] + ",";
    veld("kop").textContent = a.kop || t("Je allocatie", "Your allocation");
    document.title = (a.kop || t("Allocatie", "Allocation")) + " | VMV Wijnimport";
    var tekst = veld("tekst");
    tekst.textContent = "";
    String(a.tekst || "").split(/\n\s*\n/).map(function (x) { return x.trim(); }).filter(Boolean).forEach(function (x) {
      var p = el("p");
      x.split("\n").forEach(function (regel, i) { if (i) p.appendChild(el("br")); p.appendChild(document.createTextNode(regel)); });
      tekst.appendChild(p);
    });
    tekst.hidden = !tekst.childNodes.length;

    var ul = veld("wijnen");
    ul.textContent = "";
    invoer = {};
    (a.wijnen || []).forEach(function (w) {
      var li = el("li", "allocatie__wijn");
      var naam = el("span", "allocatie__wijnnaam", wijnNaam(w));
      naam.appendChild(el("small", null, euro(w.prijs) + t(" per fles, incl. btw", " per bottle, incl. VAT")));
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
        li.appendChild(el("span", "allocatie__aantal", n + " ×"));
      }
      ul.appendChild(li);
    });
    veld("minder").hidden = !(a.open && a.minder_mag);
    veld("termijn").hidden = !a.open && !a.voorbeeld;
    veld("termijn").textContent = t("Reageer vóór " + moment(a.reageer_voor) + ".", "Please respond before " + moment(a.reageer_voor) + ".");

    var stand = veld("stand");
    stand.hidden = a.open;
    stand.textContent = a.voorbeeld
      ? t("Dit is een voorbeeld: deze allocatie is nog niet verstuurd. Zodra de mail is verstuurd, kan de ontvanger hier kiezen hoe hij de wijn krijgt en betalen.",
          "This is a preview: this allocation hasn’t been sent yet. Once the email has been sent, the recipient can choose delivery and pay here.")
      : a.status === "geaccepteerd"
      ? t("Je hebt betaald" + (a.bestelnummer ? " (bestelling " + a.bestelnummer + ")" : "") + ". Je kreeg een bevestiging per mail. Bedankt!",
          "You’ve paid" + (a.bestelnummer ? " (order " + a.bestelnummer + ")" : "") + ". You received a confirmation by email. Thank you!")
      : a.status === "geweigerd" ? t("Je doet deze keer niet mee. Bedankt dat je het liet weten.", "You’re passing this time. Thanks for letting us know.")
      : t("Deze allocatie is gesloten.", "This allocation is closed.");
    form.hidden = !a.open;
    if (a.open) {
      if (!form.naam.value) form.naam.value = a.naam || "";
      if (!form.email.value) form.email.value = a.email || "";
      // Ingelogd met een account (supabase/034): telefoon en adres alvast invullen
      if (window.vulAccount) window.vulAccount({ url: pagina.dataset.url, sleutel: pagina.dataset.sleutel }, form, { adres: "straat" });
      reken();
    }
  };

  var laad = function () {
    return rpc("allocatie_aanbod", { code: code }).then(function (d) {
      if (!d || d.status === "onbekend") { toestand("onbekend"); return; }
      a = d;
      toon();
    });
  };
  laad().catch(function () { toestand("onbekend"); });

  form.addEventListener("change", function (e) { if (e.target.name === "bezorging") reken(); });
  var status = form.querySelector(".formulier__status");
  var meld = function (tekst, fout) { status.className = "formulier__status" + (fout ? " fout" : ""); status.textContent = tekst || ""; };

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var b = bezorging();
    var verplicht = ["naam", "email", "telefoon"].concat(b === "ophalen" ? [] : ["adres", "postcode", "plaats"]);
    var leeg = verplicht.filter(function (n) { return !form[n].value.trim(); })[0];
    if (leeg) { meld(t("Vul alle verplichte velden in.", "Please fill in all required fields."), true); form[leeg].focus(); return; }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(form.email.value.trim())) { meld(t("Vul een geldig e-mailadres in.", "Please enter a valid email address."), true); form.email.focus(); return; }
    if (!form.achttien.checked) { meld(t("Je moet 18 jaar of ouder zijn om wijn te bestellen.", "You must be 18 or over to order wine."), true); return; }
    if (!form.akkoord.checked) { meld(t("Ga akkoord met de algemene voorwaarden.", "Please agree to the terms and conditions."), true); return; }
    var aantallen = (a.wijnen || []).map(function (w) { return { regel: w.regel, aantal: aantal(w) }; });
    if (!aantallen.some(function (x) { return x.aantal > 0; })) { meld(t("Kies minstens één fles.", "Choose at least one bottle."), true); return; }
    var knop = veld("betaal");
    knop.disabled = true;
    meld(t("Even geduld…", "One moment…"));
    fetch(pagina.dataset.koppeling.replace(/\/$/, "") + "/allocatie/betaling", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: code, aantallen: aantallen, bezorging: b, achttien: true, taal: EN ? "en" : "nl",
        klant: { naam: form.naam.value, email: form.email.value, telefoon: form.telefoon.value, adres: form.adres.value,
                 postcode: form.postcode.value, plaats: form.plaats.value, opmerking: form.opmerking.value }
      })
    })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.fout || ""); return j; }); })
      .then(function (betaling) {
        // Na het betalen komt de klant op /bestelling/ (zoals bij een drop)
        try { sessionStorage.setItem("vmv-betaling", JSON.stringify({ id: betaling.id, bestelnummer: betaling.bestelnummer, taal: EN ? "en" : "nl", soort: "drop", terug: location.pathname + location.search })); } catch (e) {}
        meld(t("Je gaat nu naar de betaalpagina…", "Taking you to the payment page…"));
        location.href = betaling.betaallink;
      })
      .catch(function (err) {
        knop.disabled = false;
        meld((err && err.message) || t("Betalen lukt nu niet. Probeer het opnieuw of mail ons op info@vmvwijnimport.com.", "Payment isn’t possible right now. Please try again or email us at info@vmvwijnimport.com."), true);
      });
  });

  // Niet meedoen: pas na een tweede klik
  var weiger = veld("weiger");
  weiger.addEventListener("click", function () {
    if (!weiger.dataset.zeker) {
      weiger.dataset.zeker = "1";
      weiger.textContent = t("Zeker weten? Klik nogmaals, dan geven we de wijn aan iemand anders", "Are you sure? Click again and we’ll offer the wine to someone else");
      return;
    }
    weiger.disabled = true;
    rpc("allocatie_weigeren", { code: code })
      .then(laad)
      .catch(function (err) {
        weiger.disabled = false;
        meld(/gesloten|gereageerd/.test((err && err.message) || "") && !EN ? err.message + "." : t("Dat lukte niet. Probeer het opnieuw.", "That didn’t work. Please try again."), true);
      });
  });
});
