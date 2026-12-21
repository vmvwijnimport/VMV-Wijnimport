// Verzendlabel via MyParcel (Supabase Edge Function "verzendlabel", supabase/036-verzendlabel.sql).
//
// Alleen een ingelogde beheerder (wachtwoord én code) kan deze functie gebruiken, vanuit de backoffice.
// Voor een webwinkelbestelling met "Verzenden" maakt hij in MyParcel een PostNL-pakket aan (zonder
// leeftijdscheck of handtekening), met één label per doos, en geeft hij de labels terug als pdf (A6).
// Is er al een label, dan komt hetzelfde label terug: zo betaal je nooit twee keer voor één zending.
//
// Instelling in Supabase → Edge Functions → Secrets (staat niet in de repository):
//   MYPARCEL_API_KEY  de API-sleutel uit MyParcel (Instellingen → Algemeen → API)

const MP = "https://api.myparcel.nl";
const MAX_DOZEN = 10;

const CORS = {
  "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info"
};
const antwoord = (data, status = 200) => Response.json(data, { status, headers: CORS });
const schoon = (v, max) => String(v ?? "").trim().slice(0, max);

// Een fout die we zo aan de beheerder kunnen laten zien
class Melding extends Error {
  constructor(tekst, status = 400) { super(tekst); this.status = status; }
}

// Controleert het inlogbewijs uit de backoffice: geldig, ingelogd in twee stappen, en een beheerder
const beheerderUit = async (db, req) => {
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token || token.split(".").length !== 3) return null;
  const { data, error } = await db.auth.getUser(token);
  if (error || !data || !data.user) return null;
  let aal = "";
  try {
    const deel = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    aal = JSON.parse(atob(deel + "===".slice((deel.length + 3) % 4))).aal;
  } catch (_) { aal = ""; }
  if (aal !== "aal2") return null;
  const { data: be } = await db.from("beheerders").select("naam").eq("id", data.user.id).maybeSingle();
  return be ? { id: data.user.id, naam: be.naam } : null;
};

// "Teststraat 12a, 1017 AB Amsterdam" → straat, huisnummer, toevoeging, postcode, plaats (alleen Nederland)
export const adresDelen = (adres) => {
  const m = /^(.*?),\s*(\d{4})\s?([A-Za-z]{2})\s+(.+)$/.exec(String(adres || "").trim());
  if (!m) return null;
  const s = /^(.*?\D)\s*(\d+)\s*[-\/]?\s*([A-Za-z0-9 ]{0,6})$/.exec(m[1].trim());
  if (!s) return null;
  return { straat: s[1].trim(), nummer: s[2], toevoeging: s[3].trim(), postcode: m[2] + m[3].toUpperCase(), plaats: m[4].trim() };
};

// ---------- MyParcel ----------
const mpVraag = async (methode, pad, { body, type, accept } = {}) => {
  const sleutel = Deno.env.get("MYPARCEL_API_KEY");
  if (!sleutel) throw new Melding("De koppeling met MyParcel is nog niet ingesteld: de API-sleutel ontbreekt in Supabase.", 503);
  const r = await fetch(`${MP}${pad}`, {
    method: methode,
    headers: {
      Authorization: `bearer ${btoa(sleutel.trim())}`, "User-Agent": "VMVportaal/1",
      Accept: accept || "application/json;charset=utf-8",
      ...(body ? { "Content-Type": type } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  if (r.status === 401 || r.status === 403) throw new Melding("MyParcel accepteert de API-sleutel niet. Maak in MyParcel een nieuwe sleutel en zet die in Supabase.", 502);
  if (r.status === 402) throw new Melding("MyParcel vraagt eerst een betaling (tegoed opwaarderen) voordat het label gemaakt kan worden.", 502);
  if (!r.ok) {
    let j = null;
    try { j = await r.json(); } catch (_) { j = null; }
    const fouten = j && Array.isArray(j.errors)
      ? j.errors.map((e) => e.human ? [].concat(e.human).join(" ") : e.message || "").filter(Boolean).join("; ")
      : "";
    throw new Melding(`MyParcel meldt: ${fouten || (j && j.message) || `fout ${r.status}`}`, 502);
  }
  return r;
};

const pdfVan = async (id) => {
  const r = await mpVraag("GET", `/shipment_labels/${id}?format=A6`, { accept: "application/pdf" });
  const bytes = new Uint8Array(await r.arrayBuffer());
  let tekst = "";
  for (let i = 0; i < bytes.length; i += 0x8000) tekst += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(tekst);
};

const barcodeVan = async (id) => {
  try {
    const j = await (await mpVraag("GET", `/shipments/${id}`)).json();
    const z = j && j.data && j.data.shipments && j.data.shipments[0];
    return z && z.barcode ? String(z.barcode) : null;
  } catch (_) { return null; }
};

// ---------- Label maken (of het bestaande opnieuw ophalen) ----------
const label = async (db, opdracht) => {
  const { data: h, error } = await db.from("hedonist_bestellingen").select("*").eq("id", opdracht.bestelling).maybeSingle();
  if (error) throw error;
  if (!h) throw new Melding("Deze bestelling bestaat niet (meer).", 404);

  if (h.label_id) {
    const pdf = await pdfVan(h.label_id);
    const barcode = h.label_barcode || await barcodeVan(h.label_id);
    if (barcode && !h.label_barcode) await db.from("hedonist_bestellingen").update({ label_barcode: barcode }).eq("id", h.id);
    return { pdf, barcode, bestaand: true, label_op: h.label_op, dozen: h.label_dozen };
  }

  if (h.bezorging !== "Verzenden") throw new Melding("Een label is alleen voor bestellingen die verstuurd worden.");
  const a = adresDelen(h.adres);
  if (!a) throw new Melding(`Het adres "${h.adres}" kan ik niet in straat, huisnummer, postcode en plaats splitsen. Maak dit label in MyParcel zelf.`);
  const dozen = Math.min(MAX_DOZEN, Math.max(1, Math.floor(Number(opdracht.dozen) || 1)));

  // Claimen: zo komt er nooit twee keer een zending voor dezelfde bestelling (twee keer klikken)
  const { data: claim } = await db.from("hedonist_bestellingen").update({ label_op: new Date().toISOString() })
    .eq("id", h.id).is("label_op", null).is("label_id", null).select("id");
  if (!claim || !claim.length) throw new Melding("Voor deze bestelling wordt al een label gemaakt. Wacht even en open de bestelling opnieuw.", 409);

  let id = null;
  try {
    const zending = {
      reference_identifier: schoon(h.bestelnummer, 50),
      carrier: 1,   // PostNL
      recipient: {
        cc: "NL", person: schoon(h.naam, 50), street: schoon(a.straat, 40), number: a.nummer,
        ...(a.toevoeging ? { number_suffix: schoon(a.toevoeging, 6) } : {}),
        postal_code: a.postcode, city: schoon(a.plaats, 40),
        ...(h.email ? { email: schoon(h.email, 100) } : {}), ...(h.telefoon ? { phone: schoon(h.telefoon, 20) } : {})
      },
      options: { package_type: 1, label_description: schoon(h.bestelnummer, 45) },
      ...(dozen > 1 ? { secondary_shipments: Array.from({ length: dozen - 1 }, (_, i) => ({ reference_identifier: schoon(`${h.bestelnummer}-${i + 2}`, 50) })) } : {})
    };
    const j = await (await mpVraag("POST", "/shipments", {
      body: { data: { shipments: [zending] } }, type: "application/vnd.shipment+json;charset=utf-8;version=1.1"
    })).json();
    id = j && j.data && j.data.ids && j.data.ids[0] && j.data.ids[0].id;
    if (!id) throw new Melding("MyParcel gaf geen zending terug. Kijk in MyParcel of hij er staat.", 502);
    await db.from("hedonist_bestellingen").update({ label_id: id, label_dozen: dozen, label_fout: null }).eq("id", h.id);
  } catch (e) {
    // Mislukt vóór de zending er was: vrijgeven en de reden bewaren, zodat je het opnieuw kunt proberen
    if (!id) await db.from("hedonist_bestellingen").update({ label_op: null, label_fout: e instanceof Melding ? e.message : "Er ging iets mis bij MyParcel." }).eq("id", h.id);
    throw e;
  }
  const pdf = await pdfVan(id);
  const barcode = await barcodeVan(id);
  if (barcode) await db.from("hedonist_bestellingen").update({ label_barcode: barcode }).eq("id", h.id);
  return { pdf, barcode, bestaand: false, dozen };
};

// ---------- Afhandelen ----------
const afhandelen = async (req, db) => {
  const opdracht = await req.json().catch(() => ({}));
  if (!(await beheerderUit(db, req))) return antwoord({ fout: "Geen toegang. Log opnieuw in op de backoffice." }, 401);
  if (opdracht.opdracht !== "label") return antwoord({ fout: "Onbekende opdracht." }, 400);
  if (!Number.isInteger(opdracht.bestelling)) return antwoord({ fout: "Onbekende bestelling." }, 400);
  try {
    return antwoord(await label(db, opdracht));
  } catch (e) {
    if (e instanceof Melding) return antwoord({ fout: e.message }, e.status);
    console.error(e);
    return antwoord({ fout: "Er ging iets mis. Probeer het opnieuw." }, 500);
  }
};

if (typeof Deno !== "undefined" && Deno.serve) Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return new Response("niet gevonden", { status: 404, headers: CORS });
  try {
    const { createClient } = await import("jsr:@supabase/supabase-js@2");
    const db = createClient(Deno.env.get("SUPABASE_URL"), Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"));
    return await afhandelen(req, db);
  } catch (e) {
    console.error(e);
    return antwoord({ fout: "Er ging iets mis. Probeer het opnieuw." }, 500);
  }
});
