// Account voor particulieren (/account/, supabase/034): aanvragen, inloggen, wachtwoord herstellen, en na
// goedkeuring de bestellingen, allocaties en gegevens (particulier_overzicht). De database bepaalt wat
// iemand ziet; deze code toont alleen wat er terugkomt.
(function () {
  var pagina = document.getElementById("account");
  if (!pagina) return;
  var EN = document.documentElement.lang === "en";
  var t = function (nl, en) { return EN ? en : nl; };
  var veld = function (naam) { return pagina.querySelector("[data-veld=" + naam + "]"); };
  var toon = function (naam) {
    pagina.querySelectorAll("[data-toestand]").forEach(function (el) { el.hidden = el.dataset.toestand !== naam; });
    veld("intro").hidden = naam !== "uit";
  };
  var fout = function (tekst) {
    toon("fout");
    pagina.querySelector("[data-toestand=fout]").textContent = tekst;
  };
  if (!window.supabase || !pagina.dataset.url || !pagina.dataset.sleutel) {
    fout(t("Je account is nu niet bereikbaar. Probeer het later opnieuw.", "Your account isn’t available right now. Please try again later."));
    return;
  }
  var db = window.supabase.createClient(pagina.dataset.url, pagina.dataset.sleutel);
  var adres = location.origin + location.pathname;   // terug naar deze pagina (NL of EN) na de mail van Supabase

  var el = function (tag, klasse, tekst) {
    var e = document.createElement(tag);
    if (klasse) e.className = klasse;
    if (tekst != null) e.textContent = tekst;
    return e;
  };
  var euro = function (n) {
    return "€" + Number(n).toLocaleString(EN ? "en-GB" : "nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  };
  var datum = function (d) {
    return new Date(d).toLocaleDateString(EN ? "en-GB" : "nl-NL", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Amsterdam" });
  };
  var moment = function (iso) {
    return new Date(iso).toLocaleString(EN ? "en-GB" : "nl-NL", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" });
  };

  // ---------- Validatie (zoals het horecaportaal) ----------
  var EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;
  var verplicht = function (melding) { return function (v) { return v ? "" : melding; }; };
  var REGELS = {
    email: function (v) { return !v ? t("Vul je e-mailadres in", "Please enter your email address") : EMAIL.test(v) ? "" : t("Dit e-mailadres klopt niet. Bijvoorbeeld: naam@voorbeeld.nl", "This email address doesn’t look right. For example: name@example.com"); },
    wachtwoord: verplicht(t("Vul je wachtwoord in", "Please enter your password")),
    naam: verplicht(t("Vul je naam in", "Please enter your name")),
    telefoon: verplicht(t("Vul je telefoonnummer in", "Please enter your phone number")),
    straat: verplicht(t("Vul straat en huisnummer in", "Please enter your street and house number")),
    postcode: verplicht(t("Vul de postcode in", "Please enter the postcode")),
    plaats: verplicht(t("Vul de plaats in", "Please enter the town or city"))
  };
  var NIEUW_WACHTWOORD = function (v) { return !v ? t("Kies een wachtwoord", "Please choose a password") : v.length >= 8 ? "" : t("Je wachtwoord moet minimaal 8 tekens hebben", "Your password must be at least 8 characters"); };
  var koppelValidatie = function (form, extra) {
    var regel = function (v) { return (extra && extra[v.name]) || REGELS[v.name]; };
    var controleer = function (v) {
      var melding = regel(v)(v.value.trim());
      var f = document.getElementById(v.id + "-fout");
      if (f) { f.textContent = melding; f.hidden = !melding; }
      if (melding) v.setAttribute("aria-invalid", "true"); else v.removeAttribute("aria-invalid");
      return !melding;
    };
    var velden = Array.prototype.filter.call(form.elements, function (v) { return v.name && v.type !== "checkbox" && regel(v); });
    velden.forEach(function (v) {
      v.addEventListener("blur", function () { controleer(v); });
      v.addEventListener("input", function () { if (v.getAttribute("aria-invalid") === "true") controleer(v); });
    });
    return function () {
      var eerste = null;
      velden.forEach(function (v) { if (!controleer(v) && !eerste) eerste = v; });
      if (eerste) { eerste.scrollIntoView({ block: "center" }); eerste.focus({ preventScroll: true }); }
      return !eerste;
    };
  };
  var bezig = function (form, tekst) {
    var knop = form.querySelector("button[type=submit]");
    if (!knop.dataset.tekst) knop.dataset.tekst = knop.textContent;
    knop.disabled = !!tekst;
    knop.textContent = tekst || knop.dataset.tekst;
  };
  var status = function (form, tekst, soort) {
    var s = form.querySelector(".formulier__status");
    s.className = "formulier__status" + (soort ? " " + soort : "");
    s.textContent = tekst || "";
  };
  var vertaal = function (e) {
    var m = (e && e.message) || "";
    if (/invalid login credentials/i.test(m)) return t("Je e-mailadres of wachtwoord klopt niet.", "Your email address or password is incorrect.");
    if (/email not confirmed/i.test(m)) return t("Bevestig eerst je e-mailadres via de link in je mail.", "Please confirm your email address first, using the link in your email.");
    if (/already registered|already been registered/i.test(m)) return t("Er is al een account met dit e-mailadres. Log in, of kies 'Wachtwoord vergeten'.", "There’s already an account with this email address. Log in, or choose ‘Forgot your password?’.");
    if (/rate limit|too many/i.test(m)) return t("Te veel pogingen. Probeer het over een paar minuten opnieuw.", "Too many attempts. Please try again in a few minutes.");
    if (/password/i.test(m)) return t("Kies een sterker wachtwoord van minimaal 8 tekens.", "Please choose a stronger password of at least 8 characters.");
    if (/^Vul /.test(m) && !EN) return m.replace(/\.?$/, ".");
    return t("Er ging iets mis. Probeer het opnieuw of mail ons op info@vmvwijnimport.com.", "Something went wrong. Please try again or email us at info@vmvwijnimport.com.");
  };

  // ---------- Het overzicht ----------
  var STATUS = { te_leveren: t("Wordt geleverd", "Being prepared"), geleverd: t("Geleverd", "Delivered") };
  var toonOverzicht = function (d) {
    var g = d.gegevens || {};
    veld("naam").textContent = g.naam || "";
    veld("email").textContent = g.email || "";
    var form = document.getElementById("ac-gegevens");
    ["naam", "telefoon", "straat", "postcode", "plaats"].forEach(function (n) { form.elements[n].value = g[n] || ""; });

    // Allocaties: open bovenaan, met een knop naar de eigen pagina om te betalen
    var al = veld("allocaties");
    al.textContent = "";
    (d.allocaties || []).forEach(function (a) {
      var vak = el("article", "allocatie" + (a.open ? "" : " allocatie--klaar"));
      vak.appendChild(el("h3", "allocatie__naam", a.kop));
      var ul = el("ul", "allocatie__wijnen");
      (a.wijnen || []).forEach(function (w) {
        var li = el("li", "allocatie__wijn");
        var naam = el("span", "allocatie__wijnnaam", w.producent + " – " + w.naam + (w.jaargang ? " " + w.jaargang : ""));
        if (w.prijs != null) naam.appendChild(el("small", null, euro(w.prijs) + t(" per fles, incl. btw", " per bottle, incl. VAT")));
        li.appendChild(naam);
        li.appendChild(el("span", "allocatie__aantal", (a.status === "geaccepteerd" && w.genomen != null ? w.genomen : w.aantal) + " ×"));
        ul.appendChild(li);
      });
      vak.appendChild(ul);
      if (a.open) {
        vak.appendChild(el("p", "allocatie__termijn", t("Reageer vóór " + moment(a.reageer_voor) + ".", "Please respond before " + moment(a.reageer_voor) + ".")));
        var k = el("a", "knop knop--primair", t("Bekijk en betaal", "View and pay"));
        k.href = (EN ? "/en/allocation/" : "/allocatie/") + "?c=" + encodeURIComponent(a.code);
        var knoppen = el("div", "allocatie__knoppen");
        knoppen.appendChild(k);
        vak.appendChild(knoppen);
      } else {
        vak.appendChild(el("p", "allocatie__stand", a.status === "geaccepteerd"
          ? t("Betaald" + (a.bestelnummer ? ", bestelling " + a.bestelnummer : "") + ".", "Paid" + (a.bestelnummer ? ", order " + a.bestelnummer : "") + ".")
          : a.status === "geweigerd" ? t("Je deed deze keer niet mee.", "You passed this time.") : t("Gesloten.", "Closed.")));
      }
      al.appendChild(vak);
    });
    veld("allocatieblok").hidden = !(d.allocaties || []).length;

    var be = veld("bestellingen");
    be.textContent = "";
    if (!(d.bestellingen || []).length) {
      be.appendChild(el("p", "horeca__klein", t("Je hebt nog geen bestellingen in de webwinkel.", "You don’t have any orders from the web shop yet.")));
    }
    (d.bestellingen || []).forEach(function (b) {
      var r = el("article", "account__bestelling");
      var kop = el("div", "account__bestelkop");
      kop.appendChild(el("strong", null, b.bestelnummer));
      kop.appendChild(el("span", null, datum(b.betaald_op)));
      kop.appendChild(el("span", "label label--" + (b.status === "geleverd" ? "geleverd" : "ontvangen"), STATUS[b.status] || b.status));
      r.appendChild(kop);
      r.appendChild(el("p", null, b.bestelling));
      r.appendChild(el("p", "horeca__klein", (b.adres === "Ophalen" ? t("Ophalen bij Oocker", "Pick-up at Oocker") : b.bezorging + (b.adres ? ", " + b.adres : "")) + ". " + t("Totaal ", "Total ") + euro(b.totaal) + t(" incl. btw", " incl. VAT")));
      be.appendChild(r);
    });
    toon("goedgekeurd");
  };

  var laad = function () {
    return db.auth.getSession().then(function (r) {
      var sessie = r.data && r.data.session;
      if (!sessie) { toon("uit"); return; }
      return db.rpc("particulier_overzicht").then(function (o) {
        if (o.error) throw o.error;
        var d = o.data || {};
        if (d.status === "geen") {
          // Een horeca-account of de backoffice hoort ergens anders
          return db.from("klanten").select("id").eq("id", sessie.user.id).maybeSingle().then(function (k) {
            if (k.data) { toon("horeca"); return; }
            fout(t("Bij dit account hoort geen klantaccount. Neem contact met ons op.", "There’s no customer account for this login. Please get in touch with us."));
          });
        }
        if (d.status !== "goedgekeurd") { toon(d.status); return; }
        toonOverzicht(d);
      });
    }).catch(function () { fout(t("Je account is nu niet bereikbaar. Probeer het later opnieuw.", "Your account isn’t available right now. Please try again later.")); });
  };

  // ---------- Inloggen ----------
  var inlog = document.getElementById("ac-inlog");
  var inlogGeldig = koppelValidatie(inlog);
  inlog.addEventListener("submit", function (e) {
    e.preventDefault();
    if (!inlogGeldig()) return;
    status(inlog);
    bezig(inlog, t("Inloggen…", "Logging in…"));
    db.auth.signInWithPassword({ email: inlog.email.value.trim(), password: inlog.wachtwoord.value })
      .then(function (r) { if (r.error) throw r.error; inlog.reset(); return laad(); })
      .catch(function (err) { status(inlog, vertaal(err), "fout"); })
      .finally(function () { bezig(inlog); });
  });

  // ---------- Wachtwoord vergeten ----------
  var vergeten = document.getElementById("ac-vergeten");
  var vergetenGeldig = koppelValidatie(vergeten);
  pagina.querySelector("[data-actie=vergeten]").addEventListener("click", function () { inlog.hidden = true; vergeten.hidden = false; vergeten.email.focus(); });
  pagina.querySelector("[data-actie=terug-inloggen]").addEventListener("click", function () { vergeten.hidden = true; inlog.hidden = false; inlog.email.focus(); });
  vergeten.addEventListener("submit", function (e) {
    e.preventDefault();
    if (!vergetenGeldig()) return;
    bezig(vergeten, t("Versturen…", "Sending…"));
    db.auth.resetPasswordForEmail(vergeten.email.value.trim(), { redirectTo: adres })
      .then(function (r) {
        if (r.error && /rate limit/i.test(r.error.message)) throw r.error;
        status(vergeten, t("Als dit e-mailadres bij ons bekend is, krijg je zo een mail met een link.", "If we know this email address, you’ll receive an email with a link shortly."), "goed");
      })
      .catch(function (err) { status(vergeten, vertaal(err), "fout"); })
      .finally(function () { bezig(vergeten); });
  });
  var nieuw = document.getElementById("ac-nieuw");
  var nieuwGeldig = koppelValidatie(nieuw, { wachtwoord: NIEUW_WACHTWOORD });
  db.auth.onAuthStateChange(function (gebeurtenis) { if (gebeurtenis === "PASSWORD_RECOVERY") toon("nieuw-wachtwoord"); });
  nieuw.addEventListener("submit", function (e) {
    e.preventDefault();
    if (!nieuwGeldig()) return;
    bezig(nieuw, t("Opslaan…", "Saving…"));
    db.auth.updateUser({ password: nieuw.wachtwoord.value })
      .then(function (r) { if (r.error) throw r.error; nieuw.reset(); return laad(); })
      .catch(function (err) { status(nieuw, vertaal(err), "fout"); })
      .finally(function () { bezig(nieuw); });
  });

  // ---------- Account aanvragen ----------
  var aanvraag = document.getElementById("ac-aanvraag");
  var aanvraagGeldig = koppelValidatie(aanvraag, { wachtwoord: NIEUW_WACHTWOORD });
  aanvraag.addEventListener("submit", function (e) {
    e.preventDefault();
    if (!aanvraagGeldig()) return;
    if (!aanvraag.achttien.checked) { status(aanvraag, t("Je moet 18 jaar of ouder zijn voor een account.", "You must be 18 or over to have an account."), "fout"); return; }
    if (!aanvraag.privacy.checked) { status(aanvraag, t("Lees de privacyverklaring en vink het vakje aan.", "Please read the privacy statement and tick the box."), "fout"); return; }
    var g = { aanvraag: "particulier" };
    ["naam", "telefoon", "straat", "postcode", "plaats"].forEach(function (n) { g[n] = aanvraag.elements[n].value.trim(); });
    g.voornaam = g.naam.split(/\s+/)[0];   // voor de aanhef van de bevestigingsmail
    status(aanvraag);
    bezig(aanvraag, t("Versturen…", "Sending…"));
    db.auth.signUp({ email: aanvraag.email.value.trim(), password: aanvraag.wachtwoord.value, options: { data: g, emailRedirectTo: adres } })
      .then(function (r) {
        if (r.error) throw r.error;
        // Een bestaand e-mailadres geeft (bewust) geen fout maar een gebruiker zonder identiteiten
        if (r.data.user && r.data.user.identities && r.data.user.identities.length === 0) throw new Error("already registered");
        aanvraag.reset();
        if (r.data.session) return laad();
        status(aanvraag, t("Bedankt voor je aanvraag. Bevestig je e-mailadres via de link in je mail; daarna kijken we je aanvraag na.",
          "Thank you for your request. Please confirm your email address using the link in your email; we’ll then review your request."), "goed");
      })
      .catch(function (err) { status(aanvraag, vertaal(err), "fout"); })
      .finally(function () { bezig(aanvraag); });
  });

  // ---------- Gegevens wijzigen ----------
  var gegevens = document.getElementById("ac-gegevens");
  gegevens.addEventListener("submit", function (e) {
    e.preventDefault();
    var g = {};
    ["naam", "telefoon", "straat", "postcode", "plaats"].forEach(function (n) { g[n] = gegevens.elements[n].value.trim(); });
    if (!g.naam) { status(gegevens, t("Vul je naam in.", "Please enter your name."), "fout"); return; }
    bezig(gegevens, t("Opslaan…", "Saving…"));
    db.rpc("particulier_gegevens", { gegevens: g })
      .then(function (r) {
        if (r.error) throw r.error;
        veld("naam").textContent = g.naam;
        status(gegevens, t("Je gegevens zijn opgeslagen.", "Your details have been saved."), "goed");
      })
      .catch(function (err) { status(gegevens, vertaal(err), "fout"); })
      .finally(function () { bezig(gegevens); });
  });

  pagina.querySelectorAll("[data-actie=uitloggen]").forEach(function (k) {
    k.addEventListener("click", function () { db.auth.signOut().finally(function () { toon("uit"); }); });
  });

  laad();
})();
