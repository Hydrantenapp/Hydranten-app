/* Hydranten Feuerwehr Kleve – © 2026 Simone Loosen. Alle Rechte vorbehalten. Siehe LICENSE. */
/* ---------- Konstanten ---------- */
const DB_NAME = "hydranten-db";
const DB_VERSION = 3; // v2: settings-Store; v3: zusätzlicher "archive"-Store für die Jahresarchive
const STORE = "hydranten";
const SETTINGS_STORE = "settings";
const ARCHIVE_STORE = "archive";

/* ---------- Einheiten & Rollen ---------- */
const EINHEITEN = [
  "LZ Kleve", "LZ Materborn", "LZ Kellen", "LZ Rindern",
  "LG Reichswalde", "LG Donsbrüggen", "LG Wardhausen-Brienen", "LG Griethausen",
  "LG Düffelward", "LG Keeken", "LG Schenkenschanz", "LG Warbeyen",
];
const SONDERROLLEN = ["Einsatzleitung", "Stadtwerke", "Wehrführung", "App-Admin"];
// Die Stadtwerke und die Wehrführung bearbeiten Daten (Import/Export, Neuanlage, Statistik-
// Übersicht), gehen aber nicht selbst auf Kontrollrunde - daher bekommen sie keinen eigenen
// Hydrantenkontrolle-Tab (dafür aber die entsprechenden Funktionen im Reiter "Daten", siehe
// renderDaten()/renderDatenEingeschraenkt()).
const ERFASSEN_GESPERRT_FUER = ["Einsatzleitung", "Stadtwerke", "Wehrführung"];
// Das Ändern der Stammdaten (Name, Hydrantennummern, Bezirk) und die Neuanlage sind bewusst enger
// als der übrige Vollzugriff - nur diese zwei Rollen dürfen das.
const STAMMDATEN_ERLAUBT_FUER = ["Stadtwerke", "App-Admin"];
// Löschen ist nochmal enger gefasst als Stammdaten-Bearbeitung - nur noch App-Admin.
const LOESCHEN_ERLAUBT_FUER = ["App-Admin"];
function isSonderrolle(role) { return SONDERROLLEN.includes(role); }
function canEditHydrant(h, role) { return isSonderrolle(role) || h.einheit === role; }
function canDeleteHydrant(role) { return LOESCHEN_ERLAUBT_FUER.includes(role); }
function canEditStammdaten(role) { return STAMMDATEN_ERLAUBT_FUER.includes(role); }
function hatErfassenZugriff(role) { return !ERFASSEN_GESPERRT_FUER.includes(role); }
const STATISTIK_ERLAUBT_FUER = ["App-Admin"]; // eigene Kopf-Symbol-Seite bleibt bewusst nur App-Admin
// Der INHALT der Statistik (Kontrollrunde/Gesamtübersicht/Koordinaten-Lücken) ist zusätzlich für
// die Stadtwerke zugänglich, aber eingebettet im Reiter "Daten" statt über ein eigenes Kopf-Symbol.
const STATISTIK_INHALT_ERLAUBT_FUER = ["App-Admin", "Stadtwerke"];
function hatStatistikZugriff(role) { return STATISTIK_ERLAUBT_FUER.includes(role); }
function hatStatistikInhaltZugriff(role) { return STATISTIK_INHALT_ERLAUBT_FUER.includes(role); }

const ZUSTAENDE = [
  { value: "ok", label: "In Ordnung" },
  { value: "defekt", label: "Defekt" },
];
// Defekt-Auswahlliste – Standard-Prüfpunkte
const DEFEKT_OPTIONEN = [
  "0. Zugeparkt",
  "1. Schild fehlt/defekt",
  "2. Bemaßung Hydrant falsch",
  "3. Nummer fehlt/falsch",
  "4. Entwässert nicht",
  "5. Deckel nicht zu öffnen",
  "6. Nicht auffindbar",
  "7. Deckel defekt",
  "8. Kappe versandet",
  "9. Kappendeckel fehlt",
  "10. Kappe defekt/schief",
  "11. Undicht",
  "12. Klaue/Nuss defekt",
];

/* ---------- Straßenkarte (Leaflet + OpenStreetMap) ---------- */
// Bewusst FESTE Subdomain "a" statt Rotation a/b/c: so ist die Kachel-URL beim
// Offline-Vorab-Download exakt identisch mit der URL, die Leaflet später beim
// Kartenrendern anfragt. Nur so findet der Service Worker die gecachte Kachel wieder.
const TILE_URL_TEMPLATE = "https://a.tile.openstreetmap.org/{z}/{x}/{y}.png";
const tileUrl = (z, x, y) => `https://a.tile.openstreetmap.org/${z}/${x}/${y}.png`;
const TILES_CACHE_NAME = "osm-tiles-v1";
const OFFLINE_ZOOM_MIN = 13;
const OFFLINE_ZOOM_MAX = 17;
const MAX_OFFLINE_TILES = 3000;

let leafletMap = null;
let leafletMarkersLayer = null;
let positionPickerMap = null;
let positionPickerMarker = null;

function tileXY(lat, lng, zoom) {
  const latRad = (lat * Math.PI) / 180;
  const n = Math.pow(2, zoom);
  const x = Math.floor(((lng + 180) / 360) * n);
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
  return { x: Math.min(Math.max(x, 0), n - 1), y: Math.min(Math.max(y, 0), n - 1) };
}

function computeBounds(list) {
  const pts = list.filter((h) => typeof h.lat === "number" && typeof h.lng === "number");
  if (pts.length === 0) return null;
  const lats = pts.map((p) => p.lat), lngs = pts.map((p) => p.lng);
  return { minLat: Math.min(...lats), maxLat: Math.max(...lats), minLng: Math.min(...lngs), maxLng: Math.max(...lngs) };
}

function zustandColor(z) {
  return { ok: "#2E7D46", defekt: "#C22E2E" }[z] || "#2E7D46";
}

// Kartenfarbe je nach konkret ausgewählter(n) Defekt-Art(en), nicht nur nach grobem Zustand:
// "0. Zugeparkt" -> grau
// 1, 2, 3, 4, 7, 9 -> gelb
// 5, 6, 8, 10, 11, 12 -> rot
// Sind mehrere Kategorien gleichzeitig angekreuzt, hat grau Vorrang vor rot vor gelb.
// Frühere Schreibweisen von Defekt-Texten: werden beim Laden/Import automatisch auf den aktuellen Text umgestellt
const DEFEKT_ALIASE = [["9. Klappendeckel fehlt", "9. Kappendeckel fehlt"], ["0. Hydrant nicht kontrolliert – zugeparkt", "0. Zugeparkt"]];
function normalisiereBesonderheiten(text) {
  let t = text || "";
  for (const [alt, neu] of DEFEKT_ALIASE) if (t.includes(alt)) t = t.split(alt).join(neu);
  return t;
}
function normalisiereHydranten(liste) {
  liste.forEach((h) => { if (h && h.besonderheiten) h.besonderheiten = normalisiereBesonderheiten(h.besonderheiten); });
  return liste;
}
const DEFEKT_GELB_NUMMERN = [1, 2, 3, 4, 7, 9];
const DEFEKT_ROT_NUMMERN = [5, 6, 8, 10, 11, 12];

// Baut den gespeicherten Text aus Formular: angekreuzte Defekt-Arten stehen immer als eigene Zeile,
// frei getippter Text steht in weiteren Zeilen. Wurde direkt hinter einen Defekt-Text weitergetippt
// (ohne Zeilenumbruch), wird der Defekt wieder abgetrennt, damit er erkannt wird und nicht verloren geht.
function baueBesonderheiten(angekreuzt, freitext) {
  const gewaehlt = new Set(angekreuzt);
  const rest = [];
  (freitext || "").split("\n").map((l) => l.trim()).filter(Boolean).forEach((zeile) => {
    let l = zeile;
    let gefunden = true;
    while (gefunden && l) {
      gefunden = false;
      for (const opt of DEFEKT_OPTIONEN) {
        if (l.startsWith(opt)) { gewaehlt.add(opt); l = l.slice(opt.length).trim(); gefunden = true; break; }
      }
    }
    if (l) rest.push(l);
  });
  return [...DEFEKT_OPTIONEN.filter((o) => gewaehlt.has(o)), ...rest].join("\n");
}

// Diese Defekt-Arten sind Mängel, die den Betrieb nicht verhindern: der Hydrant darf dabei "In Ordnung" bleiben.
// Er wird dann grün mit gelbem Hinweis angezeigt und zählt weiterhin als "bedingt defekt" (Filter "Defekt").
const DEFEKT_BEI_OK_NUMMERN = [1, 2, 3, 7, 9];
function istMangelBeiOk(opt) { return DEFEKT_BEI_OK_NUMMERN.includes(parseInt(opt, 10)); }
function hatMangelBeiOk(h) {
  return h.zustand === "ok" && ausgewaehlteDefektNummern(h).some((n) => DEFEKT_BEI_OK_NUMMERN.includes(n));
}
// Entfernt alle Defekt-Arten, die mit "In Ordnung" nicht zusammenpassen (freier Text bleibt stehen).
function behalteNurMaengelBeiOk(text) {
  return (text || "").split("\n").map((l) => l.trim()).filter((l) => l && (!DEFEKT_OPTIONEN.includes(l) || istMangelBeiOk(l))).join("\n");
}
function mangelPillHTML() {
  return `<span class="pill" style="color:#8A6D00;background:#FBF3D9;">⚠ Bedingt defekt</span>`;
}

function ausgewaehlteDefektNummern(h) {
  const lines = (h.besonderheiten || "").split("\n").map((l) => l.trim());
  return DEFEKT_OPTIONEN
    .filter((opt) => lines.includes(opt))
    .map((opt) => parseInt(opt, 10));
}

function kartenFarbeFuerHydrant(h) {
  if (h.zustand !== "defekt") return "#2E7D46"; // In Ordnung -> grün
  const nummern = ausgewaehlteDefektNummern(h);
  if (nummern.some((n) => DEFEKT_ROT_NUMMERN.includes(n))) return "#C22E2E"; // rot
  if (nummern.some((n) => DEFEKT_GELB_NUMMERN.includes(n))) return "#D9A400"; // gelb
  if (nummern.includes(0)) return "#9CA3AF"; // nicht kontrolliert/zugeparkt -> grau
  return "#C22E2E"; // Defekt ohne konkret angekreuzte Art -> weiterhin rot als Fallback
}

// Liefert Textfarbe + Hintergrund für den Status-Pill in Liste/Detailansicht, passend zur
// gleichen Kategorie (grau/gelb/rot), die auch für den Kartenmarker verwendet wird.
function statusPillFarben(h) {
  if (h.zustand !== "defekt") return { color: "#2E7D46", bg: "#EAF6EE" }; // In Ordnung -> grün
  const nummern = ausgewaehlteDefektNummern(h);
  if (nummern.some((n) => DEFEKT_ROT_NUMMERN.includes(n))) return { color: "#C22E2E", bg: "#FBE9E9" };
  if (nummern.some((n) => DEFEKT_GELB_NUMMERN.includes(n))) return { color: "#8A6D00", bg: "#FBF3D9" };
  if (nummern.includes(0)) return { color: "#4B5563", bg: "#F3F4F6" };
  return { color: "#C22E2E", bg: "#FBE9E9" }; // Fallback wie oben
}

// Beschriftung des Status-Pills passend zur Farbkategorie: rot = Defekt, gelb = Bedingt defekt, grau = Zugeparkt.
// Der gespeicherte Zustand bleibt unverändert "defekt" (nur die Anzeige ist feiner).
function statusLabel(h) {
  if (h.zustand !== "defekt") return zustandLabel(h.zustand);
  const nummern = ausgewaehlteDefektNummern(h);
  if (nummern.some((n) => DEFEKT_ROT_NUMMERN.includes(n))) return "Defekt";
  if (nummern.some((n) => DEFEKT_GELB_NUMMERN.includes(n))) return "Bedingt defekt";
  if (nummern.includes(0)) return "Zugeparkt";
  return "Defekt";
}

// Hydranten im (selbst angelegten) Bezirk "Sonder" zählen in keiner Statistik als Hydrant mit.
function istSonderBezirk(h) { return (h.bezirk || "").trim().toLowerCase() === "sonder"; }

/* ---------- IndexedDB Wrapper (rein lokal, funktioniert offline) ---------- */
function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(SETTINGS_STORE)) {
        db.createObjectStore(SETTINGS_STORE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(ARCHIVE_STORE)) {
        db.createObjectStore(ARCHIVE_STORE, { keyPath: "jahr" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function getSetting(id, fallback) {
  const db = await openDB();
  return new Promise((resolve) => {
    const tx = db.transaction(SETTINGS_STORE, "readonly");
    const req = tx.objectStore(SETTINGS_STORE).get(id);
    req.onsuccess = () => resolve(req.result ? req.result.value : fallback);
    req.onerror = () => resolve(fallback);
  });
}
async function setSettingLokal(id, value) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SETTINGS_STORE, "readwrite");
    tx.objectStore(SETTINGS_STORE).put({ id, value });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
async function setSetting(id, value) {
  await setSettingLokal(id, value);
  if (SYNC_SETTING_KEYS.includes(id)) {
    const dirty = await getSetting("_dirtySettings", []);
    if (!dirty.includes(id)) { dirty.push(id); await setSettingLokal("_dirtySettings", dirty); }
    syncAlles();
  }
}
async function saveArchivJahr(jahr, hydranten) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(ARCHIVE_STORE, "readwrite");
    // Fotos (Blobs) werden bewusst NICHT mit archiviert, um den Speicher nicht zu sprengen -
    // das Archiv ist als Datenstand (Excel-Grundlage), nicht als vollständiges Backup gedacht.
    const schlankeListe = hydranten.map((h) => { const { foto, lageFoto, ...rest } = h; return rest; });
    tx.objectStore(ARCHIVE_STORE).put({ jahr, erstelltAm: new Date().toISOString(), hydranten: schlankeListe });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
async function getAlleArchive() {
  const db = await openDB();
  return new Promise((resolve) => {
    const tx = db.transaction(ARCHIVE_STORE, "readonly");
    const req = tx.objectStore(ARCHIVE_STORE).getAll();
    req.onsuccess = () => resolve((req.result || []).sort((a, b) => b.jahr - a.jahr));
    req.onerror = () => resolve([]);
  });
}

// Läuft bei jedem App-Start (unabhängig vom Login): sobald das Gerät zum ersten Mal am oder nach
// dem 30.09. eines Jahres geöffnet wird und für dieses Jahr noch kein Archiv existiert, wird
// automatisch ein Datenstand-Snapshot im Archiv der App abgelegt. Ein Browser kann nicht wirklich
// im Hintergrund an einem festen Datum aktiv werden, wenn die App gerade geschlossen ist - das
// Archiv entsteht deshalb beim nächsten tatsächlichen Öffnen der App, nicht exakt am Stichtag.
async function pruefeUndErstelleJahresarchiv() {
  // Das Jahresarchiv entsteht jetzt automatisch auf dem Server (30.09.) und wird per Abgleich geladen.
}
async function dbGetAll() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}
async function dbPut(item) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
async function dbPutMany(items) {
  if (items.length === 0) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    items.forEach((item) => store.put(item));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
async function dbDelete(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/* ---------- Hilfsfunktionen ---------- */
function uid() {
  return crypto.randomUUID ? crypto.randomUUID() : "h-" + Date.now() + "-" + Math.random().toString(16).slice(2);
}
function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371000, toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
function fmtDist(m) {
  if (m == null || Number.isNaN(m)) return "–";
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(2)} km`;
}
// Datum des Geräts, nicht toISOString(): das rechnet in Weltzeit und liefert nach Mitternacht noch den Vortag.
function todayStr() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
function zustandLabel(v) { return (ZUSTAENDE.find((z) => z.value === v) || ZUSTAENDE[0]).label; }
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function showToast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add("hidden"), 2200);
}

// Eigenes Ja/Nein-Bestätigungs-Popup für alle Löschen-Aktionen (der native Browser-confirm() lässt
// sich nicht mit "Ja"/"Nein" statt "OK"/"Abbrechen" beschriften). Ruft aufJa() nur bei "Ja" auf; bei
// "Nein" oder Klick auf den Hintergrund passiert nichts (Abbruch).
function zeigeJaNeinDialog(frage, aufJa, aufNein) {
  const overlay = document.createElement("div");
  overlay.className = "janein-overlay";
  overlay.innerHTML = `
    <div class="janein-box">
      <p class="janein-frage">${esc(frage)}</p>
      <div class="janein-btns">
        <button type="button" class="btn btn-outline janein-nein">Nein</button>
        <button type="button" class="btn btn-outline-danger janein-ja">Ja</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) overlay.remove(); });
  overlay.querySelector(".janein-nein").addEventListener("click", () => { overlay.remove(); if (aufNein) aufNein(); });
  overlay.querySelector(".janein-ja").addEventListener("click", () => { overlay.remove(); aufJa(); });
}

/* ---------- App-Status ---------- */
const state = {
  session: null, // aktuell angemeldete Rolle (Einheit oder Sonderrolle), null = nicht angemeldet
  hydranten: [],
  tab: "karte",
  selectedId: null,
  search: "",
  losJahr: new Date().getFullYear(),
  losBildT: 0,
  zustandFilter: "alle",
  pruefhinweise: {}, // { <hydrant.id>: { felder, quelle, seit } } - nur beim App-Admin gefüllt
  bezirkFilter: "alle",
  userLoc: null,
  editingId: undefined, // undefined = kein Formular, null = neu, id = bearbeiten
  hkBezirk: "alle", // Bezirksauswahl im Hydrantenkontrolle-Einstieg
  hkAktiv: false, // false = Einstiegsseite (Bezirkswahl+Karte), true = aktive Kontrollrunde
  hkFilter: "offen", // "offen" | "kontrolliert" - Auswahl auf der aktiven Kontrollrunden-Seite
  formContext: "erfassen", // "erfassen" | "detail-edit" | "hydrantenkontrolle"
  mapView: null, // { lat, lng, zoom } - bleibt über Re-Renders hinweg erhalten
  lageFotoFreigegeben: false, // globaler Schalter, nur durch Vollzugriffs-Rollen änderbar
  infoText: "", // frei bearbeitbares Hinweisfeld
  impressumText: "",
  disclaimerText: "",
  infoDocKind: null, // "impressum" | "disclaimer" - welches Dokument gerade offen ist
  infoEditMode: false,
  grossBezirke: true, grossNummern: false, grossOhnePos: true, grossListe: false, grossEinheit: "alle", grossAuswahl: null, grossMehrfach: false, grossSet: new Set(), grossView: null, grossZurueck: false, grossHerkunft: "karte", // Große Karte (App-Admin)
  bezirksgrenzen: null, // Bezirksgrenzen auf der Karte (nur App-Admin); null = gemerkte Einstellung noch nicht gelesen
  karteEinheit: "alle", // wird beim Login auf die eigene Einheit gesetzt (Sonderrollen: "alle")
  kontrollStartdatum: null, // Bezugsdatum für die Statistik-Seite ("fertig" = letzteKontrolle >= dieses Datum)
  kontrollEnddatum1: null, // rein informativ, kein Einfluss auf die Berechnung
  kontrollEnddatum2: null, // rein informativ, kein Einfluss auf die Berechnung
  kontrollGesamtAbschlussdatum: null, // wird automatisch gesetzt, sobald wirklich alle Bezirke fertig sind
  neuesArchivJahr: null, // gesetzt, wenn beim App-Start automatisch ein neues Jahresarchiv erstellt wurde
  archivListe: [], // im Reiter "Daten" angezeigte Liste vorhandener Jahresarchive
  statistikEinheit: null, // gewählte Einheit auf der Statistik-Seite (null = Standard: LZ Kleve)
  statistikExpandedBezirk: null, // welcher Bezirk in der Statistik gerade aufgeklappt ist
  koordinatenExpandedBezirk: null, // eigener Aufklapp-State für die Koordinaten-Lücken-Übersicht
  statistikAbschnitte: {}, // { <schlüssel>: true/false } - aufklappbare Abschnitte (Statistik UND der neu strukturierte Daten-Tab der Stadtwerke teilen sich diese generische Struktur, eindeutige Schlüssel pro Abschnitt)
  statistikKoordinatenHerkunft: null, // "statistik" oder "daten" - von wo die Koordinaten-Übersicht geöffnet wurde, für die Zurück-Navigation
  einsatzleitungLivePin: null, // { lat, lng } - automatischer Standort-Pin beim Login der Einsatzleitung
  einsatzplanungModus: false, // true = "bitte auf Karte tippen, um Einsatzort zu setzen"
  einsatzplanungPin: null, // { lat, lng } - manuell gesetzter Einsatzort
  einsatzplanungRadius: null, // null = "Alle", sonst Meter (100/200/300/500/1000/2000); beim Setzen des Einsatzorts bleibt zunächst "Alle"
};

async function loadData() {
  state.hydranten = normalisiereHydranten(await dbGetAll());
}

async function saveHydrant(h) {
  const alt = state.hydranten.find((x) => x.id === h.id);
  h.fotoPfad = alt ? alt.fotoPfad || null : null;
  h.lageFotoPfad = alt ? alt.lageFotoPfad || null : null;
  h._serverTs = alt ? alt._serverTs || null : null;
  h._fotoGeaendert = !!(alt && alt._fotoGeaendert) || (h.foto || null) !== ((alt && alt.foto) || null);
  h._lageFotoGeaendert = !!(alt && alt._lageFotoGeaendert) || (h.lageFoto || null) !== ((alt && alt.lageFoto) || null);
  h._dirty = true;
  h._v = ((alt && alt._v) || 0) + 1;
  delete h.historie; // Änderungshistorie führt jetzt der Server
  await dbPut(h);
  const i = state.hydranten.findIndex((x) => x.id === h.id);
  if (i >= 0) state.hydranten[i] = h; else state.hydranten.push(h);
  syncAlles();
}

async function deleteHydrant(id, ohneSync) {
  const h = state.hydranten.find((x) => x.id === id);
  await dbDelete(id);
  state.hydranten = state.hydranten.filter((x) => x.id !== id);
  if (h && h._serverTs && h._serverTs !== "verworfen") {
    const q = await getSetting("_loeschQueue", []);
    q.push(id);
    await setSettingLokal("_loeschQueue", q);
  }
  if (!ohneSync) syncAlles();
}

/* ---------- Prüfhinweise: nachträglich ergänzte Werte, die der App-Admin noch kontrollieren will ----------
   Liegen in einer eigenen Tabelle (nur für den App-Admin lesbar), nicht am Hydranten selbst. Einheiten sehen
   davon nichts, und Zustand/Kontrolle des Hydranten bleiben unberührt. */
const PRUEF_CACHE_KEY = "_pruefhinweise";
function istAppAdmin() { return state.session === "App-Admin"; }
function pruefHinweis(h) { return istAppAdmin() && h ? state.pruefhinweise[h.id] || null : null; }
function pruefAnzahl() { return istAppAdmin() ? state.hydranten.filter((h) => state.pruefhinweise[h.id]).length : 0; }

// Holt die offenen Hinweise vom Server. Fehlt die Verbindung (oder die Tabelle), bleibt der letzte Stand stehen.
async function ladePruefhinweise() {
  if (!istAppAdmin() || !sb || !navigator.onLine) return;
  let zeilen;
  try { zeilen = await holeAlleZeilen("pruefhinweise", "hydrant_id, felder, quelle, erstellt_am", "hydrant_id", (q) => q.is("geprueft_am", null)); }
  catch (e) { console.warn("Prüfhinweise nicht geladen", e); return; }
  if (!istAppAdmin()) return;
  const neu = {};
  zeilen.forEach((z) => { neu[z.hydrant_id] = { felder: z.felder || [], quelle: z.quelle || "", seit: z.erstellt_am }; });
  const geaendert = JSON.stringify(neu) !== JSON.stringify(state.pruefhinweise);
  state.pruefhinweise = neu;
  await setSettingLokal(PRUEF_CACHE_KEY, neu);
  if (geaendert && renderNachSyncErlaubt()) render();
}

// eintraege: Map hydrant.id -> { felder: ["Position", "Nennweite"], quelle }. Liefert false, wenn nicht alles gespeichert wurde.
async function schreibePruefhinweise(eintraege) {
  if (!eintraege.size) return true;
  if (!istAppAdmin() || !sb || !navigator.onLine) { showToast("Nicht eingelesen: für die Prüf-Markierung ist eine Internetverbindung nötig"); return false; }
  const jetzt = new Date().toISOString();
  const zeilen = [...eintraege].map(([id, e]) => ({
    hydrant_id: id, felder: [...new Set([...((state.pruefhinweise[id] || {}).felder || []), ...e.felder])],
    quelle: e.quelle, erstellt_am: jetzt, geprueft_am: null,
  }));
  for (let i = 0; i < zeilen.length; i += 200) {
    const { error } = await sb.from("pruefhinweise").upsert(zeilen.slice(i, i + 200));
    if (error) { console.error(error); showToast("Nicht eingelesen: Prüf-Markierung konnte nicht gespeichert werden"); return false; }
  }
  zeilen.forEach((z) => { state.pruefhinweise[z.hydrant_id] = { felder: z.felder, quelle: z.quelle, seit: jetzt }; });
  await setSettingLokal(PRUEF_CACHE_KEY, state.pruefhinweise);
  return true;
}

async function markiereAlsGeprueft(id) {
  if (!istAppAdmin()) return;
  if (!sb || !navigator.onLine) { showToast("Dafür ist eine Internetverbindung nötig"); return; }
  const { data, error } = await sb.from("pruefhinweise").update({ geprueft_am: new Date().toISOString() }).eq("hydrant_id", id).select("hydrant_id");
  if (error || !data || !data.length) { console.error(error); showToast("Konnte nicht als geprüft gespeichert werden"); return; }
  delete state.pruefhinweise[id];
  await setSettingLokal(PRUEF_CACHE_KEY, state.pruefhinweise);
  showToast("Als geprüft gespeichert");
  render();
}

/* ---------- Server-Synchronisierung (Supabase) ---------- */
const SYNC_SETTING_KEYS = ["infoText", "impressumText", "disclaimerText", "kontrollStartdatum", "kontrollEnddatum1", "kontrollEnddatum2", "kontrollGesamtAbschlussdatum", "lageFotoFreigegeben"];
const SYNC_DEFAULTS = { infoText: "", impressumText: "", disclaimerText: "", kontrollStartdatum: null, kontrollEnddatum1: null, kontrollEnddatum2: null, kontrollGesamtAbschlussdatum: null, lageFotoFreigegeben: false };
const FOTO_BUCKET = "hydranten-fotos";
let syncLaeuft = false, syncNochmal = false;

function datumFuerServer(v) {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v || ""));
  return m ? m[1] : null;
}
function hydrantZuZeile(h) {
  return {
    id: h.id, name: h.name, einheit: h.einheit || null,
    nr_neu: String(h.nrNeu ?? ""), nr_alt: String(h.nrAlt ?? ""), nennweite: String(h.durchfluss ?? ""),
    bezirk: String(h.bezirk ?? ""), lat: h.lat ?? null, lng: h.lng ?? null,
    lage: String(h.lage ?? ""), zustand: h.zustand || "ok", besonderheiten: String(h.besonderheiten ?? ""),
    letzte_kontrolle: datumFuerServer(h.letzteKontrolle),
    foto_pfad: h.fotoPfad || null, lage_foto_pfad: h.lageFotoPfad || null,
  };
}
function zeileZuHydrant(r) {
  return {
    id: r.id, name: r.name, einheit: r.einheit || "", nrNeu: r.nr_neu, nrAlt: r.nr_alt, durchfluss: r.nennweite,
    bezirk: r.bezirk, lat: r.lat, lng: r.lng, lage: r.lage, zustand: r.zustand, besonderheiten: normalisiereBesonderheiten(r.besonderheiten),
    letzteKontrolle: r.letzte_kontrolle || "", geaendertVon: r.geaendert_von || "",
    fotoPfad: r.foto_pfad || null, lageFotoPfad: r.lage_foto_pfad || null,
    foto: null, lageFoto: null, _serverTs: r.geaendert_am, _dirty: false, _v: 0,
  };
}
// Dauerhafter Fehler (z.B. keine Berechtigung) = erneutes Versuchen sinnlos; Netzwerkfehler = später nochmal.
function istDauerhafterFehler(err) {
  if (!err) return false;
  if (err.code) return true;
  const st = Number(err.status || err.statusCode);
  return st >= 400 && st < 500;
}
async function holeAlleZeilen(tabelle, spalten, ordnung, filterFn) {
  const alle = [];
  for (let von = 0; ; von += 1000) {
    let q = sb.from(tabelle).select(spalten).order(ordnung).range(von, von + 999);
    if (filterFn) q = filterFn(q);
    const { data, error } = await q;
    if (error) throw error;
    alle.push(...data);
    if (data.length < 1000) break;
  }
  return alle;
}
function syncKannLaufen() {
  return !!(sb && state.session && navigator.onLine);
}
async function ladeEinstellungenInState() {
  state.lageFotoFreigegeben = await getSetting("lageFotoFreigegeben", false);
  state.infoText = await getSetting("infoText", "");
  state.impressumText = await getSetting("impressumText", "");
  state.disclaimerText = await getSetting("disclaimerText", "");
  state.kontrollStartdatum = await getSetting("kontrollStartdatum", null);
  state.kontrollEnddatum1 = await getSetting("kontrollEnddatum1", null);
  state.kontrollEnddatum2 = await getSetting("kontrollEnddatum2", null);
  state.kontrollGesamtAbschlussdatum = await getSetting("kontrollGesamtAbschlussdatum", null);
}

function findeStateHydrant(id) { return state.hydranten.find((x) => x.id === id); }

async function markiereHydrantSynchron(gesendet, serverTs, pfade) {
  const cur = findeStateHydrant(gesendet.id);
  if (!cur) return;
  cur._serverTs = serverTs;
  cur.fotoPfad = pfade.foto; cur.lageFotoPfad = pfade.lage;
  if (cur._v === gesendet._v) { cur._dirty = false; cur._fotoGeaendert = false; cur._lageFotoGeaendert = false; }
  await dbPut(cur);
}
async function verwerfeHydrant(h) {
  // Server hat die Änderung abgelehnt: lokale Version wird beim nächsten Abgleich durch den Serverstand ersetzt.
  const cur = findeStateHydrant(h.id);
  if (!cur) return;
  cur._dirty = false; cur._fotoGeaendert = false; cur._lageFotoGeaendert = false; cur._serverTs = "verworfen";
  await dbPut(cur);
  state.syncVerworfen = (state.syncVerworfen || 0) + 1;
}

async function pushEinHydrant(h) {
  const gesendet = { id: h.id, _v: h._v };
  let serverTs = h._serverTs && h._serverTs !== "verworfen" ? h._serverTs : null;
  const zeile = hydrantZuZeile(h);
  if (!serverTs) {
    const { data, error } = await sb.from("hydranten").insert(zeile).select("geaendert_am");
    if (error) throw error;
    serverTs = data[0].geaendert_am;
  } else {
    const { id, ...ohneId } = zeile;
    const { data, error } = await sb.from("hydranten").update(ohneId).eq("id", h.id).select("geaendert_am");
    if (error) throw error;
    if (!data || data.length === 0) throw { code: "KEIN_ZUGRIFF", message: "Änderung nicht erlaubt" };
    serverTs = data[0].geaendert_am;
  }
  const pfade = { foto: h.fotoPfad || null, lage: h.lageFotoPfad || null };
  let pfadeGeaendert = false;
  for (const art of ["foto", "lage"]) {
    const flag = art === "foto" ? h._fotoGeaendert : h._lageFotoGeaendert;
    if (!flag) continue;
    const blob = art === "foto" ? h.foto : h.lageFoto;
    const objekt = `${h.id}/${art}.jpg`;
    if (blob instanceof Blob) {
      const { error } = await sb.storage.from(FOTO_BUCKET).upload(objekt, blob, { upsert: true, contentType: blob.type || "image/jpeg" });
      if (error) {
        // Der Hydrant selbst ist schon auf dem Server; nur das Foto bleibt zur erneuten Übertragung vorgemerkt.
        const cur = findeStateHydrant(h.id);
        if (cur) { cur._serverTs = serverTs; await dbPut(cur); }
        const fe = new Error("Foto konnte nicht hochgeladen werden: " + (error.message || error));
        fe.fotoFehler = true; fe.istNetz = !istDauerhafterFehler(error);
        throw fe;
      }
      pfade[art] = objekt;
    } else {
      if (pfade[art]) await sb.storage.from(FOTO_BUCKET).remove([objekt]);
      pfade[art] = null;
    }
    pfadeGeaendert = true;
  }
  if (pfadeGeaendert) {
    const { data, error } = await sb.from("hydranten").update({ foto_pfad: pfade.foto, lage_foto_pfad: pfade.lage }).eq("id", h.id).select("geaendert_am");
    if (error) throw error;
    if (data && data[0]) serverTs = data[0].geaendert_am;
  }
  await markiereHydrantSynchron(gesendet, serverTs, pfade);
}

async function pushAlles() {
  // 1) Löschungen
  let q = await getSetting("_loeschQueue", []);
  while (q.length > 0) {
    const teil = q.slice(0, 100);
    const pfade = teil.flatMap((id) => [`${id}/foto.jpg`, `${id}/lage.jpg`]);
    try { await sb.storage.from(FOTO_BUCKET).remove(pfade); } catch (e) {}
    const { error } = await sb.from("hydranten").delete().in("id", teil);
    if (error && !istDauerhafterFehler(error)) throw error;
    q = q.slice(100);
    await setSettingLokal("_loeschQueue", q);
  }
  // 2) Einstellungen
  let dirty = await getSetting("_dirtySettings", []);
  for (const k of dirty.slice()) {
    const wert = await getSetting(k, SYNC_DEFAULTS[k]);
    const { error } = await sb.from("einstellungen").upsert({ schluessel: k, wert: wert === undefined ? null : wert, geaendert_am: new Date().toISOString() });
    if (error && !istDauerhafterFehler(error)) throw error;
    dirty = dirty.filter((x) => x !== k);
    await setSettingLokal("_dirtySettings", dirty);
  }
  // 3) Hydranten (neue ohne Fotos gebündelt, Rest einzeln)
  const offen = state.hydranten.filter((h) => h._dirty);
  const neuOhneFoto = offen.filter((h) => !(h._serverTs && h._serverTs !== "verworfen") && !h._fotoGeaendert && !h._lageFotoGeaendert);
  const rest = offen.filter((h) => !neuOhneFoto.includes(h));
  for (let i = 0; i < neuOhneFoto.length; i += 200) {
    const chunk = neuOhneFoto.slice(i, i + 200);
    const { data, error } = await sb.from("hydranten").insert(chunk.map(hydrantZuZeile)).select("id, geaendert_am");
    if (!error) {
      for (const h of chunk) {
        const r = data.find((x) => x.id === h.id);
        await markiereHydrantSynchron({ id: h.id, _v: h._v }, r ? r.geaendert_am : null, { foto: null, lage: null });
      }
    } else if (!istDauerhafterFehler(error)) {
      throw error;
    } else {
      rest.push(...chunk); // Einzelversuch, damit nur fehlerhafte Zeilen verworfen werden
    }
  }
  for (const h of rest) {
    try { await pushEinHydrant(h); }
    catch (e) {
      if (e && e.fotoFehler) { state.syncFehler = e.message; if (e.istNetz) throw e; }
      else if (istDauerhafterFehler(e)) { state.syncFehler = "Änderung vom Server abgelehnt: " + (e.message || e.code); await verwerfeHydrant(h); }
      else throw e;
    }
  }
}

async function pullAlles() {
  const lastTs = await getSetting("_lastPullTs", null);
  const vollstaendig = !lastTs;

  // 1) Alles vom Server holen (Netzwerk)
  const idZeilen = await holeAlleZeilen("hydranten", "id", "id");
  const serverIds = new Set(idZeilen.map((r) => r.id));
  const geaendert = await holeAlleZeilen("hydranten", "*", "id", vollstaendig ? null : (q) => q.gte("geaendert_am", lastTs));
  const einst = await holeAlleZeilen("einstellungen", "schluessel, wert", "schluessel");

  // 2) Mit frischem lokalen Stand abgleichen (nur noch lokale Zugriffe, damit zwischenzeitliche Eingaben nicht verloren gehen)
  const lokal = new Map((await dbGetAll()).map((h) => [h.id, h]));
  let maxTs = lastTs;
  const neuIds = new Set();
  const zuSchreiben = [];
  for (const r of geaendert) {
    if (!maxTs || r.geaendert_am > maxTs) maxTs = r.geaendert_am;
    const l = lokal.get(r.id);
    if (l && l._dirty) { l._serverTs = r.geaendert_am; zuSchreiben.push(l); continue; }
    if (l && l._serverTs === r.geaendert_am) continue;
    const n = zeileZuHydrant(r);
    if (l) { n.foto = l.foto || null; n.lageFoto = l.lageFoto || null; }
    if (!r.foto_pfad) n.foto = null;
    if (!r.lage_foto_pfad) n.lageFoto = null;
    zuSchreiben.push(n);
    lokal.set(n.id, n);
    neuIds.add(n.id);
  }
  const entfernen = [];
  const altBackup = [];
  for (const l of lokal.values()) {
    if (serverIds.has(l.id) || l._dirty) continue;
    entfernen.push(l.id);
    if (!l._serverTs) altBackup.push(l); // Altbestand aus der Zeit vor dem Server: als lokale Sicherung aufbewahren
  }
  if (altBackup.length > 0) {
    const bisher = await getSetting("altDatenBackup", []);
    await setSettingLokal("altDatenBackup", bisher.concat(altBackup));
  }
  await dbPutMany(zuSchreiben);
  for (const id of entfernen) { await dbDelete(id); lokal.delete(id); }
  if (maxTs) await setSettingLokal("_lastPullTs", maxTs);

  // 3) Einstellungen
  const dirtyKeys = await getSetting("_dirtySettings", []);
  const serverWerte = new Map(einst.map((e) => [e.schluessel, e.wert]));
  let einstellungenGeaendert = false;
  for (const k of SYNC_SETTING_KEYS) {
    if (dirtyKeys.includes(k)) continue;
    const neu = serverWerte.has(k) && serverWerte.get(k) !== null ? serverWerte.get(k) : SYNC_DEFAULTS[k];
    const alt = await getSetting(k, SYNC_DEFAULTS[k]);
    if (JSON.stringify(neu) !== JSON.stringify(alt)) { await setSettingLokal(k, neu); einstellungenGeaendert = true; }
  }
  if (einstellungenGeaendert) await ladeEinstellungenInState();

  state.hydranten = normalisiereHydranten(await dbGetAll());

  // 4) Fotos, die noch geladen werden müssen
  const fotoQueue = [];
  for (const l of state.hydranten) {
    if (l.fotoPfad && (!(l.foto instanceof Blob) || neuIds.has(l.id))) fotoQueue.push({ id: l.id, art: "foto" });
    if (l.lageFotoPfad && (!(l.lageFoto instanceof Blob) || neuIds.has(l.id))) fotoQueue.push({ id: l.id, art: "lage" });
  }
  return { fotoQueue, aenderungen: neuIds.size + entfernen.length > 0 || einstellungenGeaendert };
}

async function ladeFotos(fotoQueue) {
  let geladen = 0;
  const arbeiter = async () => {
    while (fotoQueue.length > 0) {
      const { id, art } = fotoQueue.shift();
      const h = findeStateHydrant(id);
      if (!h || h._dirty) continue;
      const pfad = art === "foto" ? h.fotoPfad : h.lageFotoPfad;
      if (!pfad) continue;
      try {
        const { data, error } = await sb.storage.from(FOTO_BUCKET).download(pfad);
        if (error || !data) continue;
        const cur = findeStateHydrant(id);
        if (!cur || cur._dirty) continue;
        if (art === "foto") cur.foto = data; else cur.lageFoto = data;
        await dbPut(cur);
        geladen++;
      } catch (e) {}
    }
  };
  await Promise.all([arbeiter(), arbeiter(), arbeiter()]);
  return geladen;
}

function renderNachSyncErlaubt() {
  if (document.getElementById("hydrant-form")) return false; // offenes Formular nicht zerstören
  const a = document.activeElement;
  if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return false;
  if (state.tab === "kartegross" && (state.grossAuswahl || state.grossSet.size)) return false; // offenes Bearbeiten-Fenster nicht zerstören
  if (state.tab === "konten" || state.tab === "daten-loeschen" || state.tab === "helfer" || state.tab === "los") return false;
  return true;
}

async function syncAlles() {
  if (!syncKannLaufen()) return;
  if (syncLaeuft) { syncNochmal = true; return; }
  state.syncGestartet = Date.now();
  syncLaeuft = true;
  try {
    do {
      syncNochmal = false;
      await pushAlles();
      const { fotoQueue, aenderungen } = await pullAlles();
      if (aenderungen && renderNachSyncErlaubt() && state.session) render();
      await ladePruefhinweise();
      try { await syncArchiv(); } catch (e) { console.warn("Archiv-Abgleich fehlgeschlagen", e); }
      const n = await ladeFotos(fotoQueue);
      if (n > 0 && renderNachSyncErlaubt() && state.session) render();
    } while (syncNochmal);
    if (state.syncVerworfen) {
      showToast(`${state.syncVerworfen} Änderung(en) wurden vom Server abgelehnt (keine Berechtigung)`);
      state.syncVerworfen = 0;
      await setSettingLokal("_lastPullTs", null); // vollständiger Abgleich, damit abgelehnte lokale Stände ersetzt werden
      await pullAlles();
      if (renderNachSyncErlaubt() && state.session) render();
    }
    state.letzterSync = Date.now();
    if (!state.hydranten.some((x) => x._dirty)) state.syncFehler = null;
    const ind = document.getElementById("sync-indicator");
    if (ind) ind.classList.add("hidden");
  } catch (e) {
    console.warn("Sync fehlgeschlagen", e);
    state.syncFehler = (e && (e.message || e.code)) ? String(e.message || e.code) : "Unbekannter Fehler";
    const ind = document.getElementById("sync-indicator");
    if (ind) ind.classList.remove("hidden");
  } finally {
    syncLaeuft = false;
    if (syncNochmal && syncKannLaufen()) { syncNochmal = false; setTimeout(syncAlles, 500); }
  }
}

async function syncArchiv() {
  if (!isSonderrolle(state.session)) return;
  const { data, error } = await sb.from("archiv").select("jahr, erstellt_am").order("jahr", { ascending: false });
  if (error) throw error;
  const lokal = await getAlleArchive();
  const lokalJahre = new Map(lokal.map((a) => [a.jahr, a]));
  let neuGeladen = 0;
  for (const z of data) {
    const l = lokalJahre.get(z.jahr);
    if (l && l.erstelltAm === z.erstellt_am) continue;
    const { data: voll, error: e2 } = await sb.from("archiv").select("jahr, erstellt_am, daten").eq("jahr", z.jahr).maybeSingle();
    if (e2 || !voll) continue;
    await archivLokalSpeichern({ jahr: voll.jahr, erstelltAm: voll.erstellt_am, hydranten: voll.daten });
    if (!l) neuGeladen++;
  }
  const serverJahre = new Set(data.map((z) => z.jahr));
  for (const l of lokal) { if (!serverJahre.has(l.jahr)) await archivLokalLoeschen(l.jahr); }
  state.archivListe = await getAlleArchive();
  if (neuGeladen > 0 && lokal.length > 0 && isSonderrolle(state.session)) showToast("📦 Neues Jahresarchiv verfügbar – im Reiter \"Daten\" herunterladen");
}
async function archivLokalSpeichern(eintrag) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(ARCHIVE_STORE, "readwrite");
    tx.objectStore(ARCHIVE_STORE).put(eintrag);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
async function archivLokalLoeschen(jahr) {
  const db = await openDB();
  return new Promise((resolve) => {
    const tx = db.transaction(ARCHIVE_STORE, "readwrite");
    tx.objectStore(ARCHIVE_STORE).delete(jahr);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

async function alleHydrantenLoeschen() {
  const q = await getSetting("_loeschQueue", []);
  for (const h of state.hydranten) {
    if (h._serverTs && h._serverTs !== "verworfen") q.push(h.id);
    await dbDelete(h.id);
  }
  await setSettingLokal("_loeschQueue", q);
  state.hydranten = [];
  syncAlles();
}

function withDistance(list) {
  if (!state.userLoc) return list.map((h) => ({ ...h, dist: null }));
  return list
    .map((h) => ({
      ...h,
      dist: (typeof h.lat === "number" && typeof h.lng === "number")
        ? haversine(state.userLoc.lat, state.userLoc.lng, h.lat, h.lng)
        : null,
    }))
    .sort((a, b) => (a.dist ?? Infinity) - (b.dist ?? Infinity));
}

// Trennt "Ackerstraße 63" in Straßenname und Hausnummer, damit nach Straße (alphabetisch)
// und erst danach nach Hausnummer (numerisch) sortiert werden kann.
function splitStrasseHausnummer(name) {
  const match = String(name || "").trim().match(/^(.*?)\s+(\d+\S*)$/);
  if (match) return { strasse: match[1].trim(), hausnr: match[2] };
  return { strasse: String(name || "").trim(), hausnr: "" };
}

function vergleicheStrasseHausnummer(a, b) {
  const pa = splitStrasseHausnummer(a.name);
  const pb = splitStrasseHausnummer(b.name);
  const strCompare = pa.strasse.localeCompare(pb.strasse, "de", { sensitivity: "base" });
  if (strCompare !== 0) return strCompare;
  const na = parseInt(pa.hausnr, 10);
  const nb = parseInt(pb.hausnr, 10);
  if (!Number.isNaN(na) && !Number.isNaN(nb) && na !== nb) return na - nb;
  return pa.hausnr.localeCompare(pb.hausnr, "de", { numeric: true });
}

/* ---------- Suche mit Toleranz für kleine Tippfehler (nur bei Straßennamen, nicht bei Zahlen) ---------- */
function sucheNorm(t) {
  return String(t || "").toLowerCase().replace(/ß/g, "ss").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/stra(?:ss|s)e\b|str\./g, "str");
}
function editDistanz(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let min = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < min) min = cur[j];
    }
    if (min > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}
function passtZurSuche(h, q) {
  const felder = [h.name, h.lage, h.nrAlt, h.nrNeu, h.durchfluss].map(sucheNorm);
  const gesamt = felder.join(" | ");
  const woerter = sucheNorm(h.name + " " + (h.lage || "")).split(/[^a-z0-9]+/).filter(Boolean);
  return sucheNorm(q).split(/\s+/).filter(Boolean).every((tok) => {
    if (gesamt.includes(tok)) return true;
    if (/\d/.test(tok)) return false; // Zahlen und Nummern müssen genau passen
    const max = tok.length >= 7 ? 2 : tok.length >= 4 ? 1 : 0;
    if (!max) return false;
    // ganzes Wort oder (bei noch unvollständiger Eingabe) Wortanfang gleicher Länge
    return woerter.some((w) => editDistanz(tok, w, max) <= max || (w.length > tok.length && editDistanz(tok, w.slice(0, tok.length), max) <= max));
  });
}

function filteredList(ohneBezirk) {
  const q = state.search.trim().toLowerCase();
  let list = state.hydranten;
  if (q) list = list.filter((h) => passtZurSuche(h, q));
  if (state.zustandFilter === "pruefen") list = list.filter((h) => pruefHinweis(h));
  else if (state.zustandFilter !== "alle") list = list.filter((h) => h.zustand === state.zustandFilter || (state.zustandFilter === "defekt" && hatMangelBeiOk(h)));
  if (!ohneBezirk && state.bezirkFilter !== "alle") list = list.filter((h) => (h.bezirk || "") === state.bezirkFilter);
  return withDistance(list);
}

function alleBezirke() {
  const set = new Set(state.hydranten.map((h) => (h.bezirk || "").trim()).filter(Boolean));
  return Array.from(set).sort((a, b) => a.localeCompare(b, "de", { numeric: true }));
}

/* ---------- Statistik (aktuell nur LZ Kleve, siehe Anforderung) ---------- */
// Die gespeicherten Abschluss-Meldungen ("Bezirk komplett", "Alle Bezirke komplett" mit Datum) beziehen sich weiterhin
// nur auf diese Einheit. Die Statistik-Seite selbst kann für jede Einheit angezeigt werden (siehe statistikEinheit()).
const ABSCHLUSS_EINHEIT = "LZ Kleve";
let bereitsBenachrichtigteBezirke = new Set();

function istHydrantFertig(h, startdatum) {
  if (!startdatum || !h.letzteKontrolle) return false;
  return h.letzteKontrolle >= startdatum;
}

// Neutrale Anzeige in der Hydrantenkontrolle: solange eine Kontrollrunde läuft (Startdatum gesetzt)
// und ein Hydrant seitdem noch nicht neu geprüft wurde, wird sein Status dort ausgeblendet/neutral
// angezeigt statt des ggf. veralteten Zustands aus einer vorherigen Runde. Die gespeicherten Daten
// selbst (Excel, Karte, Statistik) bleiben davon unberührt - nur diese eine Anzeige wird maskiert.
function zeigeNeutralInHk(h) {
  return !!state.kontrollStartdatum && !istHydrantFertig(h, state.kontrollStartdatum);
}

// Einheiten, für die es eine Statistik gibt: alle, die mindestens einen (zählenden) Hydranten haben.
function statistikEinheiten() {
  const anzahl = {};
  state.hydranten.forEach((h) => { if (h.einheit && !istSonderBezirk(h)) anzahl[h.einheit] = (anzahl[h.einheit] || 0) + 1; });
  const liste = EINHEITEN.filter((e) => anzahl[e]);
  Object.keys(anzahl).forEach((e) => { if (!liste.includes(e)) liste.push(e); });
  return { liste, anzahl };
}
function statistikEinheit() {
  const { liste } = statistikEinheiten();
  if (state.statistikEinheit && liste.includes(state.statistikEinheit)) return state.statistikEinheit;
  return liste.includes(ABSCHLUSS_EINHEIT) ? ABSCHLUSS_EINHEIT : (liste[0] || ABSCHLUSS_EINHEIT);
}

function berechneStatistik(einheit) {
  einheit = einheit || ABSCHLUSS_EINHEIT;
  const startdatum = state.kontrollStartdatum;
  const hydranten = state.hydranten.filter((h) => h.einheit === einheit && !istSonderBezirk(h));
  const bezirke = {};
  hydranten.forEach((h) => {
    const b = (h.bezirk || "").trim() || "(ohne Bezirk)";
    if (!bezirke[b]) bezirke[b] = { fertig: 0, offen: 0, hydranten: [] };
    const istFertig = istHydrantFertig(h, startdatum);
    bezirke[b][istFertig ? "fertig" : "offen"]++;
    bezirke[b].hydranten.push({ ...h, istFertig });
  });
  Object.values(bezirke).forEach((b) => b.hydranten.sort(vergleicheStrasseHausnummer));
  const gesamtFertig = hydranten.filter((h) => istHydrantFertig(h, startdatum)).length;
  return {
    startdatum,
    einheit,
    gesamt: hydranten.length,
    gesamtFertig,
    gesamtOffen: hydranten.length - gesamtFertig,
    bezirke,
    bezirkNamen: Object.keys(bezirke).sort((a, b) => a.localeCompare(b, "de", { numeric: true })),
  };
}

// Einheitenübergreifend (nicht auf LZ Kleve beschränkt) - fehlende Koordinaten sind ein
// Datenqualitätsthema für die gesamte Wehr, nicht nur für eine Einheit.
function berechneKoordinatenLuecken() {
  const zaehlbar = state.hydranten.filter((h) => !istSonderBezirk(h));
  const fehlend = zaehlbar.filter((h) => typeof h.lat !== "number" || typeof h.lng !== "number");
  const bezirke = {};
  const gesamtJeBezirk = {};
  zaehlbar.forEach((h) => { const b = (h.bezirk || "").trim() || "(ohne Bezirk)"; gesamtJeBezirk[b] = (gesamtJeBezirk[b] || 0) + 1; });
  fehlend.forEach((h) => {
    const b = (h.bezirk || "").trim() || "(ohne Bezirk)";
    if (!bezirke[b]) bezirke[b] = [];
    bezirke[b].push(h);
  });
  Object.values(bezirke).forEach((liste) => liste.sort(vergleicheStrasseHausnummer));
  const sortiert = (arr) => arr.sort((a, b) => a.localeCompare(b, "de", { numeric: true }));
  return {
    gesamt: zaehlbar.length,
    anzahlFehlend: fehlend.length,
    bezirke,
    bezirkNamen: sortiert(Object.keys(bezirke)),
    // alle Bezirke (auch vollständig erfasste) für die Übersicht: vollständige werden grün angezeigt
    gesamtJeBezirk,
    alleBezirkNamen: sortiert(Object.keys(gesamtJeBezirk)),
  };
}

// Wird nach jedem Speichern aufgerufen: prüft, ob ein Bezirk der Statistik-Einheit gerade
// durch diese Speicherung vollständig abgeschlossen wurde, und zeigt dann eine Benachrichtigung.
// Läuft unabhängig davon, wer gerade angemeldet ist (die Statistik-SEITE selbst bleibt trotzdem
// nur für App-Admin einsehbar) - technisch bedingt kann diese Benachrichtigung nur auf dem Gerät
// erscheinen, auf dem gerade gespeichert wird, nicht auf einem separaten Admin-Gerät.
function pruefeBezirkAbschluss(h) {
  if (h.einheit !== ABSCHLUSS_EINHEIT || !h.bezirk || !state.kontrollStartdatum || istSonderBezirk(h)) return;
  const bezirk = h.bezirk.trim();
  if (!bezirk) return;
  const bezirkHydranten = state.hydranten.filter((x) => x.einheit === ABSCHLUSS_EINHEIT && (x.bezirk || "").trim() === bezirk);
  const alleFertig = bezirkHydranten.length > 0 && bezirkHydranten.every((x) => istHydrantFertig(x, state.kontrollStartdatum));
  if (alleFertig && !bereitsBenachrichtigteBezirke.has(bezirk)) {
    bereitsBenachrichtigteBezirke.add(bezirk);
    zeigeBezirkFertigBenachrichtigung(bezirk);
  } else if (!alleFertig) {
    bereitsBenachrichtigteBezirke.delete(bezirk);
  }
}

function zeigeBezirkFertigBenachrichtigung(bezirk) {
  const el = document.createElement("div");
  el.className = "bezirk-fertig-banner";
  el.innerHTML = `🎉 <strong>Bezirk ${esc(bezirk)}</strong> ist komplett abgearbeitet!`;
  el.addEventListener("click", () => el.remove());
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 5000);
}

// Wird nach jedem Speichern zusätzlich zu pruefeBezirkAbschluss() aufgerufen: prüft, ob durch
// diese Speicherung WIRKLICH ALLE Bezirke von LZ Kleve fertig geworden sind, und setzt dann
// automatisch ein Abschlussdatum (einmalig, bleibt bis zum Start einer neuen Runde bestehen).
async function pruefeGesamtAbschluss() {
  if (!state.kontrollStartdatum || state.kontrollGesamtAbschlussdatum) return;
  const stat = berechneStatistik();
  if (stat.gesamt > 0 && stat.gesamtOffen === 0) {
    state.kontrollGesamtAbschlussdatum = todayStr();
    await setSetting("kontrollGesamtAbschlussdatum", state.kontrollGesamtAbschlussdatum);
    zeigeGesamtAbschlussBenachrichtigung();
  }
}

function zeigeGesamtAbschlussBenachrichtigung() {
  const el = document.createElement("div");
  el.className = "bezirk-fertig-banner bezirk-fertig-banner-gross";
  el.innerHTML = `🏆 <strong>Alle Bezirke von ${esc(ABSCHLUSS_EINHEIT)}</strong> sind komplett abgearbeitet!`;
  el.addEventListener("click", () => el.remove());
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 6000);
}

function zeigeHydrantenOhneBezirkBenachrichtigung(anzahl) {
  const el = document.createElement("div");
  el.className = "bezirk-fertig-banner bezirk-fertig-banner-info";
  el.innerHTML = `ℹ️ <strong>${anzahl} Hydrant${anzahl === 1 ? "" : "en"} ohne Bezirk</strong> – bitte im Reiter "Karte" zuordnen.`;
  el.addEventListener("click", () => el.remove());
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 6000);
}

// Hydranten, die für die aktuelle Rolle in der Hydrantenkontrolle grundsätzlich sichtbar/bearbeitbar
// sind: Einheiten sehen nur ihre eigenen, Vollzugriffs-Rollen sehen alle.
function getHkRollenListe() {
  return isSonderrolle(state.session) ? state.hydranten.slice() : state.hydranten.filter((h) => h.einheit === state.session);
}

// Bezirke, die in der Bezirksauswahl der Hydrantenkontrolle zur Auswahl stehen (nur Bezirke mit
// für die Rolle sichtbaren Hydranten).
function alleBezirkeFuerHk() {
  const set = new Set(getHkRollenListe().map((h) => (h.bezirk || "").trim()).filter(Boolean));
  return Array.from(set).sort((a, b) => a.localeCompare(b, "de", { numeric: true }));
}

// Basisliste für die aktive Kontrollrunde: eigene/alle Hydranten, gefiltert auf den gewählten Bezirk.
function getHkBasisListe() {
  let list = getHkRollenListe();
  if (state.hkBezirk !== "alle") list = list.filter((h) => (h.bezirk || "") === state.hkBezirk);
  list.sort(vergleicheStrasseHausnummer);
  return list;
}

// "Kontrolliert" bedeutet hier bewusst: heute schon gespeichert/geprüft - unabhängig vom
// Kontrollrunden-Startdatum der Statistik-Seite (das ist eine längerfristige Admin-Kampagne,
// dies hier ist die tagesaktuelle Abarbeitung einer einzelnen Kontrollrunde).
function istHeuteKontrolliert(h) {
  return h.letzteKontrolle === todayStr();
}

/* ---------- Geolocation ---------- */
function locate(onDone) {
  if (!navigator.geolocation) { onDone && onDone("Standortdienste werden nicht unterstützt."); return; }
  navigator.geolocation.getCurrentPosition(
    (pos) => { state.userLoc = { lat: pos.coords.latitude, lng: pos.coords.longitude }; onDone && onDone(null); },
    (err) => onDone && onDone("Standort nicht verfügbar: " + err.message),
    { enableHighAccuracy: true, timeout: 10000 }
  );
}

/* ---------- Rendering: Bausteine ---------- */
function hydrantRowHTML(h, opts) {
  opts = opts || {};
  const attrName = opts.directEdit ? "data-hk-edit" : "data-open";
  const locked = !canEditHydrant(h, state.session);
  const keineKoordinaten = !(typeof h.lat === "number" && typeof h.lng === "number");
  // In der Hydrantenkontrolle (directEdit) wird der Status neutral angezeigt, solange der Hydrant
  // seit Beginn der laufenden Kontrollrunde noch nicht neu geprüft wurde - siehe zeigeNeutralInHk().
  const neutral = opts.directEdit && zeigeNeutralInHk(h);
  const pillFarbe = neutral ? { color: "#6b7280", bg: "#F3F4F6" } : statusPillFarben(h);
  const pillLabel = neutral ? "Nicht kontrolliert" : statusLabel(h);
  // Bei "Defekt" (und solange der Status nicht neutral ausgeblendet ist) wird nach dem Bezirk
  // zusätzlich angezeigt, welche konkrete(n) Defekt-Art(en) angekreuzt wurden.
  const mangelOk = !neutral && hatMangelBeiOk(h);
  const defektDetails = (!neutral && (h.zustand === "defekt" || mangelOk))
    ? ausgewaehlteDefektNummern(h).map((n) => DEFEKT_OPTIONEN.find((opt) => opt.startsWith(n + "."))).filter(Boolean)
    : [];
  // Reihenfolge der Zeilen: Nummer (neu/alt) -> Defekt -> Bezirk · Einheit -> Lage
  const nrLine = [h.nrNeu ? `Nr. ${esc(h.nrNeu)}` : null, h.nrAlt ? `(alt: ${esc(h.nrAlt)})` : null].filter(Boolean).join(" ");
  const defektHTML = defektDetails.length > 0 ? `<div class="hydrant-sub hydrant-sub-wrap" style="color:${mangelOk ? "#8A6D00" : pillFarbe.color};font-weight:600;">⚠ ${defektDetails.map(esc).join(", ")}</div>` : "";
  const ortLine = [h.bezirk ? `Bez. ${esc(h.bezirk)}` : null, h.einheit ? esc(h.einheit) : null, h.durchfluss ? esc(h.durchfluss) : null].filter(Boolean).join(" · ");
  return `
  <button class="hydrant-row" ${attrName}="${h.id}">
    <div class="hydrant-icon">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2s6 6.5 6 11a6 6 0 1 1-12 0c0-4.5 6-11 6-11z"/></svg>
    </div>
    <div class="hydrant-main">
      <div class="hydrant-name">${esc(h.name)} ${locked ? '<span class="lock-icon" title="Nur Ansicht">🔒</span>' : ""}${keineKoordinaten ? '<span class="lock-icon" title="Keine Koordinaten hinterlegt">📍</span>' : ""}</div>
      ${nrLine ? `<div class="hydrant-sub">${nrLine}</div>` : ""}
      ${defektHTML}
      ${ortLine ? `<div class="hydrant-sub">${ortLine}</div>` : ""}
      ${h.lage ? `<div class="hydrant-sub">${esc(h.lage)}</div>` : ""}
    </div>
    <div class="hydrant-meta">
      ${h.dist != null ? `<span class="dist">${fmtDist(h.dist)}</span>` : ""}
      <span class="pill" style="color:${pillFarbe.color};background:${pillFarbe.bg};">${esc(pillLabel)}</span>
      ${mangelOk ? mangelPillHTML() : ""}
      ${pruefHinweis(h) ? `<span class="pill pill-pruefen">Zu prüfen</span>` : ""}
    </div>
  </button>`;
}

function ensureLeafletMap(list, containerId, neutralModus) {
  containerId = containerId || "leaflet-map";
  const istHauptkarte = containerId === "leaflet-map";
  const container = document.getElementById(containerId);
  if (!container) return;

  if (typeof L === "undefined") {
    container.innerHTML = `<div class="empty-state" style="padding:36px 12px;">
      Kartenbibliothek konnte nicht geladen werden.<br>Einmalig ist dafür eine Internetverbindung nötig – danach wird sie offline gecacht.
    </div>`;
    return;
  }

  // Container wurde durch innerHTML komplett neu erzeugt -> alte Kartenintanz sauber entfernen
  if (leafletMap) { leafletMap.remove(); leafletMap = null; leafletMarkersLayer = null; }

  const hatteGespeicherteAnsicht = istHauptkarte && !!state.mapView;
  const bounds = computeBounds(list.length ? list : state.hydranten);
  const start = (istHauptkarte && state.mapView) || (bounds
    ? { lat: (bounds.minLat + bounds.maxLat) / 2, lng: (bounds.minLng + bounds.maxLng) / 2, zoom: 14 }
    : { lat: 51.1657, lng: 10.4515, zoom: 6 }); // Fallback: Mitte Deutschlands, falls keine Daten vorhanden

  leafletMap = L.map(container, { attributionControl: true }).setView([start.lat, start.lng], start.zoom);

  L.tileLayer(TILE_URL_TEMPLATE, {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>-Mitwirkende',
  }).addTo(leafletMap);

  leafletMarkersLayer = L.layerGroup().addTo(leafletMap);

  if (istHauptkarte) {
    leafletMap.on("moveend zoomend", () => {
      const c = leafletMap.getCenter();
      state.mapView = { lat: c.lat, lng: c.lng, zoom: leafletMap.getZoom() };
    });

    leafletMap.on("click", (e) => {
      if (state.session === "Einsatzleitung" && state.einsatzplanungModus) {
        state.einsatzplanungPin = { lat: e.latlng.lat, lng: e.latlng.lng };
        state.einsatzplanungModus = false;
        render();
      }
    });
  }

  if (istHauptkarte) { zeigeGebiete(); zeigeBezirke(); }
  updateLeafletMarkers(list, neutralModus);

  // Übersichtskarten der Hydrantenkontrolle merken sich keine Position, sondern passen sich immer
  // auf die aktuell gewählte Auswahl an. Die Hauptkarte tut das nur beim allerersten Aufruf (noch
  // keine gemerkte Position vorhanden) - danach bleibt eine vom Nutzer selbst gewählte Position
  // erhalten, Änderungen der Auswahl lösen die Einpassung gezielt über die jeweiligen
  // Auswahl-Handler aus (siehe attachHandlers).
  if (!istHauptkarte || !hatteGespeicherteAnsicht) fitLeafletToList(list, istHauptkarte);

  // Leaflet berechnet seine Größe beim ersten Init manchmal falsch (Layout noch nicht final) -> nachjustieren
  setTimeout(() => { if (leafletMap) leafletMap.invalidateSize(); }, 80);
}

/* ---------- Ungefähre Gebiete der Einheiten (Karte bei "Alle Einheiten") ----------
   Keine amtlichen Grenzen: Jeder Punkt der Karte gehört zu der Einheit mit dem nächstgelegenen Hydranten. Lücken und
   Buchten ohne Hydranten werden mitgenommen (GEBIET_LUECKE_M). Wird aus dem vorhandenen Bestand berechnet (auch
   offline) und passt sich deshalb von selbst an, sobald Hydranten dazukommen. */
const GEBIET_RADIUS_M = 300, GEBIET_LUECKE_M = 500, GEBIET_ZELLE_M = 30, GEBIET_MIN_FLAECHE_M2 = 60000;
const GEBIET_FARBEN = ["#1565C0", "#8E24AA", "#00838F", "#EF6C00", "#5D4037", "#AD1457", "#283593", "#558B2F", "#00695C", "#6A1B9A", "#A66A00", "#37474F"];
// Platzhalter für Einheiten, deren Hydranten noch nicht (oder erst teilweise) eingetragen sind: grober Umriss, damit die
// Nachbarn dort schon enden. Wird ignoriert, sobald "ab" Hydranten der Einheit eine Position haben. Wird nicht angezeigt.
const GEBIET_PLATZHALTER = {
  "LZ Materborn": { ab: 298, ringe: [[[51.7582,6.1172],[51.7586,6.1158],[51.7601,6.1129],[51.7612,6.1093],[51.7637,6.1084],[51.7648,6.1073],[51.7658,6.1067],[51.7661,6.1053],[51.7672,6.1029],[51.7673,6.1011],[51.7676,6.0998],[51.7683,6.0995],[51.7689,6.0985],[51.769,6.0981],[51.7687,6.095],[51.7677,6.0933],[51.7669,6.0907],[51.7683,6.0898],[51.7696,6.0887],[51.771,6.0886],[51.7728,6.0892],[51.7761,6.0877],[51.7774,6.0876],[51.7796,6.0894],[51.7831,6.0936],[51.785,6.0944],[51.7869,6.0936],[51.7882,6.0922],[51.7885,6.0924],[51.7904,6.0966],[51.7921,6.0981],[51.7934,6.1002],[51.7934,6.1007],[51.7926,6.1029],[51.7922,6.105],[51.7923,6.1076],[51.7924,6.1081],[51.7917,6.1098],[51.7904,6.1109],[51.7905,6.112],[51.7899,6.1129],[51.7898,6.1133],[51.7901,6.1142],[51.7896,6.1153],[51.7893,6.1151],[51.7885,6.1129],[51.788,6.1107],[51.7874,6.1099],[51.7871,6.1091],[51.7863,6.1092],[51.7861,6.1087],[51.7858,6.1087],[51.7855,6.1081],[51.785,6.1083],[51.7836,6.1071],[51.7828,6.108],[51.7822,6.1076],[51.7821,6.1081],[51.7822,6.109],[51.7817,6.1091],[51.7812,6.1098],[51.7809,6.1095],[51.7807,6.1097],[51.7803,6.1103],[51.7801,6.1124],[51.7802,6.1129],[51.7796,6.1134],[51.7795,6.1146],[51.7793,6.115],[51.779,6.1151],[51.7785,6.1147],[51.7779,6.1159],[51.778,6.1164],[51.7774,6.1166],[51.7768,6.1181],[51.7768,6.1185],[51.777,6.119],[51.7769,6.1194],[51.7761,6.119],[51.7754,6.1203],[51.7751,6.1216],[51.7747,6.1217],[51.7744,6.1229],[51.7738,6.1238],[51.7739,6.1242],[51.7748,6.1246],[51.7747,6.1259],[51.7739,6.1257],[51.7734,6.1251],[51.7731,6.1255],[51.7729,6.1264],[51.7729,6.1273],[51.7733,6.1281],[51.7723,6.1284],[51.772,6.1283],[51.7717,6.1286],[51.7715,6.1293],[51.771,6.129],[51.7709,6.1286],[51.7704,6.128],[51.7699,6.1277],[51.7696,6.1277],[51.7691,6.1288],[51.7688,6.1289],[51.7658,6.1282],[51.7652,6.1251],[51.7644,6.1233],[51.7634,6.1221],[51.7615,6.1214],[51.7586,6.1219],[51.7584,6.1216],[51.7582,6.1185]]] },
  "LZ Kellen": { ab: 263, ringe: [[[51.7814,6.1686],[51.782,6.166],[51.7831,6.1634],[51.782,6.1604],[51.7816,6.1578],[51.7821,6.1564],[51.7832,6.1547],[51.7834,6.1534],[51.7844,6.1513],[51.7855,6.1502],[51.7863,6.1486],[51.7869,6.1484],[51.7879,6.1485],[51.7885,6.1477],[51.7893,6.1472],[51.7901,6.1453],[51.7913,6.1442],[51.7931,6.142],[51.7944,6.1445],[51.7955,6.1442],[51.7974,6.1455],[51.7977,6.1459],[51.7985,6.1456],[51.7995,6.1446],[51.8004,6.1448],[51.8009,6.1442],[51.8033,6.1429],[51.8041,6.1437],[51.806,6.1447],[51.809,6.1441],[51.8101,6.1443],[51.8106,6.1438],[51.8119,6.1436],[51.8133,6.1446],[51.814,6.1447],[51.8144,6.149],[51.8147,6.1499],[51.8147,6.1512],[51.8139,6.1551],[51.8142,6.1569],[51.814,6.1582],[51.8138,6.1588],[51.8133,6.1593],[51.8109,6.1604],[51.8106,6.1665],[51.8109,6.1672],[51.8119,6.1675],[51.8136,6.1684],[51.8155,6.1703],[51.8153,6.173],[51.8136,6.1776],[51.8121,6.18],[51.809,6.1824],[51.8052,6.1828],[51.8021,6.1808],[51.8014,6.1807],[51.7995,6.1786],[51.7958,6.1797],[51.7942,6.1817],[51.7939,6.1824],[51.7933,6.1819],[51.7915,6.1812],[51.7896,6.1811],[51.7887,6.1804],[51.7881,6.1795],[51.7874,6.1774],[51.7865,6.1756],[51.7828,6.1714],[51.7814,6.1708]]] },
  "LZ Rindern": { ab: 125, ringe: [[[51.7976,6.1329],[51.7987,6.1316],[51.7998,6.1312],[51.8001,6.1307],[51.8003,6.1299],[51.8003,6.1286],[51.8,6.1273],[51.7999,6.1238],[51.8014,6.1217],[51.8024,6.1194],[51.8035,6.1151],[51.8043,6.1129],[51.8059,6.1111],[51.8066,6.1079],[51.809,6.1049],[51.8101,6.1032],[51.8106,6.1037],[51.8125,6.1044],[51.8146,6.1042],[51.8165,6.1048],[51.8184,6.1041],[51.8192,6.1031],[51.8194,6.1033],[51.8197,6.1042],[51.8197,6.105],[51.8249,6.119],[51.8248,6.1212],[51.8248,6.122],[51.8253,6.1229],[51.8252,6.1233],[51.8228,6.1281],[51.8203,6.1339],[51.8198,6.134],[51.8179,6.1322],[51.8146,6.1316],[51.8136,6.132],[51.813,6.1347],[51.8117,6.1359],[51.8098,6.1351],[51.8084,6.1351],[51.8075,6.136],[51.8072,6.1368],[51.8074,6.1399],[51.8072,6.1408],[51.8066,6.1412],[51.8052,6.1442],[51.8041,6.1437],[51.8033,6.1429],[51.8009,6.1442],[51.8004,6.1448],[51.7997,6.1447],[51.7993,6.1442],[51.7982,6.1421],[51.7984,6.1416],[51.7998,6.1403],[51.7999,6.1399],[51.7997,6.1381],[51.7994,6.1368],[51.7985,6.1355],[51.7979,6.1358],[51.7977,6.1355],[51.7974,6.1334]]] },
  "LG Donsbrüggen": { ab: 62, ringe: [[[51.7884,6.092],[51.7912,6.0889],[51.7921,6.0867],[51.7926,6.0824],[51.7929,6.0815],[51.7936,6.0795],[51.7947,6.0782],[51.7952,6.0779],[51.7963,6.0779],[51.799,6.0791],[51.8004,6.0792],[51.8028,6.079],[51.8052,6.0779],[51.8063,6.0779],[51.8074,6.0787],[51.8078,6.0793],[51.8085,6.0815],[51.8085,6.0833],[51.8079,6.085],[51.8074,6.0885],[51.8074,6.0907],[51.8084,6.0985],[51.8087,6.1007],[51.81,6.1033],[51.809,6.1049],[51.8066,6.1079],[51.8057,6.1115],[51.8044,6.1127],[51.8041,6.1127],[51.7971,6.1097],[51.797,6.1094],[51.7973,6.1024],[51.7968,6.1009],[51.7934,6.1002],[51.7921,6.0981],[51.7904,6.0966]]] },
  "LG Wardhausen-Brienen": { ab: 54, ringe: [[[51.8053,6.1442],[51.8063,6.1418],[51.8066,6.1412],[51.8072,6.1408],[51.8074,6.1399],[51.8072,6.1368],[51.8076,6.1358],[51.809,6.135],[51.8098,6.1351],[51.8114,6.1359],[51.8119,6.1357],[51.813,6.1347],[51.8136,6.132],[51.8146,6.1316],[51.8179,6.1322],[51.8198,6.134],[51.8203,6.1339],[51.8228,6.1281],[51.8254,6.1231],[51.8287,6.1242],[51.8292,6.1246],[51.8296,6.1281],[51.8309,6.1342],[51.8317,6.1368],[51.8291,6.1395],[51.8284,6.1412],[51.8282,6.1442],[51.8298,6.149],[51.8282,6.156],[51.8244,6.1567],[51.8219,6.1577],[51.8203,6.158],[51.8189,6.1599],[51.8168,6.1622],[51.8163,6.1622],[51.8152,6.1611],[51.814,6.1586],[51.8142,6.1569],[51.8139,6.1551],[51.8147,6.1508],[51.8146,6.1494],[51.8144,6.149],[51.814,6.1447],[51.8133,6.1446],[51.8119,6.1436],[51.8106,6.1438],[51.8101,6.1443],[51.809,6.1441],[51.8063,6.1447]]] },
  "LG Griethausen": { ab: 45, ringe: [[[51.8108,6.1621],[51.8109,6.1604],[51.8138,6.1588],[51.8155,6.1615],[51.8163,6.1622],[51.8168,6.1622],[51.8189,6.1599],[51.8203,6.158],[51.8219,6.1577],[51.8244,6.1567],[51.8281,6.1561],[51.8301,6.1604],[51.8301,6.1608],[51.8281,6.1643],[51.8267,6.1756],[51.8272,6.1765],[51.8269,6.1774],[51.8265,6.1796],[51.8264,6.1826],[51.826,6.1843],[51.8233,6.1879],[51.8208,6.1849],[51.8198,6.1841],[51.8165,6.1862],[51.8146,6.1851],[51.8121,6.18],[51.8135,6.1778],[51.8152,6.1734],[51.8155,6.1704],[51.8136,6.1684],[51.8119,6.1675],[51.8109,6.1672],[51.8106,6.1665]]] },
  "LG Düffelward": { ab: 35, ringe: [[[51.8195,6.1029],[51.8203,6.1011],[51.8207,6.0981],[51.8202,6.0946],[51.8202,6.0928],[51.8204,6.092],[51.8212,6.0902],[51.8234,6.088],[51.8242,6.0863],[51.8247,6.0833],[51.8244,6.0811],[51.8245,6.0789],[51.8249,6.0776],[51.8254,6.0768],[51.8265,6.0759],[51.8279,6.0759],[51.8292,6.0764],[51.8306,6.0759],[51.8308,6.0763],[51.8311,6.078],[51.8293,6.0859],[51.8309,6.088],[51.8322,6.0915],[51.8327,6.0939],[51.833,6.0942],[51.8346,6.0942],[51.8359,6.0927],[51.8368,6.0929],[51.8373,6.0934],[51.8386,6.0957],[51.8392,6.0968],[51.8382,6.0989],[51.8378,6.102],[51.8379,6.1029],[51.8354,6.1038],[51.8343,6.1038],[51.8341,6.1041],[51.8322,6.1103],[51.8321,6.112],[51.8329,6.1146],[51.8338,6.1203],[51.8338,6.1212],[51.8292,6.1244],[51.8254,6.1231],[51.8248,6.122],[51.8249,6.119],[51.8197,6.105]]] },
  "LG Keeken": { ab: 74, ringe: [[[51.8294,6.0854],[51.8311,6.078],[51.8307,6.0758],[51.8324,6.0741],[51.8333,6.0724],[51.8349,6.0706],[51.8356,6.0689],[51.8361,6.0654],[51.8357,6.0623],[51.8345,6.0593],[51.8345,6.0571],[51.8349,6.0558],[51.8357,6.0545],[51.8368,6.0538],[51.8378,6.0539],[51.8403,6.055],[51.8419,6.0544],[51.8431,6.0532],[51.8439,6.0514],[51.8444,6.048],[51.844,6.0453],[51.8436,6.0432],[51.8424,6.0406],[51.842,6.0388],[51.842,6.0375],[51.8423,6.0362],[51.8432,6.0345],[51.844,6.0339],[51.8446,6.0339],[51.8454,6.034],[51.846,6.0345],[51.8467,6.0354],[51.8486,6.0392],[51.849,6.041],[51.8492,6.0432],[51.8491,6.0445],[51.8487,6.0462],[51.8483,6.0488],[51.8487,6.0514],[51.8495,6.0536],[51.8505,6.0551],[51.8517,6.058],[51.8529,6.0595],[51.8548,6.0603],[51.8567,6.0595],[51.8585,6.0571],[51.8594,6.0563],[51.8608,6.0563],[51.8616,6.057],[51.8622,6.058],[51.8628,6.0597],[51.8625,6.065],[51.8625,6.068],[51.8609,6.0728],[51.8604,6.0737],[51.8594,6.0745],[51.8562,6.0758],[51.8549,6.0772],[51.8541,6.0789],[51.8532,6.082],[51.8524,6.0831],[51.8508,6.084],[51.8495,6.0854],[51.8484,6.0876],[51.847,6.0894],[51.8454,6.0927],[51.8443,6.0936],[51.8432,6.0936],[51.8413,6.0944],[51.8392,6.0966],[51.8373,6.0934],[51.8368,6.0929],[51.8359,6.0927],[51.8346,6.0942],[51.833,6.0942],[51.8326,6.0937],[51.8322,6.0915],[51.8309,6.088],[51.8295,6.0862],[51.8293,6.0859]]] },
  "LG Schenkenschanz": { ab: 11, ringe: [[[51.8268,6.1752],[51.8282,6.1639],[51.8301,6.1608],[51.8301,6.1604],[51.8283,6.156],[51.8298,6.149],[51.8282,6.1442],[51.8284,6.1412],[51.8292,6.1393],[51.8317,6.1368],[51.8309,6.1342],[51.8296,6.1281],[51.8292,6.1246],[51.8295,6.1242],[51.8335,6.1215],[51.8337,6.1216],[51.8336,6.1225],[51.8341,6.1255],[51.8351,6.1276],[51.8357,6.1286],[51.8363,6.1303],[51.8361,6.1338],[51.8368,6.1373],[51.8373,6.1386],[51.8384,6.1399],[51.8403,6.1408],[51.8412,6.1416],[51.8419,6.1427],[51.8424,6.1442],[51.8425,6.1464],[51.8422,6.1495],[51.8425,6.153],[51.8423,6.1556],[51.8417,6.1573],[51.8408,6.1586],[51.8399,6.1608],[51.8394,6.1639],[51.8394,6.1682],[51.8391,6.1713],[51.8386,6.1727],[51.8381,6.1737],[51.837,6.1746],[51.8365,6.1746],[51.8346,6.1743],[51.8327,6.1744],[51.8306,6.1737],[51.8287,6.1744],[51.8273,6.1763],[51.8267,6.1756]],[[51.8321,6.1107],[51.8327,6.1081],[51.8341,6.1041],[51.8343,6.1038],[51.8354,6.1038],[51.8378,6.103],[51.8382,6.105],[51.8393,6.1081],[51.8393,6.1103],[51.8389,6.1117],[51.8378,6.1145],[51.8373,6.1152],[51.8359,6.1162],[51.835,6.1172],[51.8338,6.1201],[51.8329,6.1146],[51.8321,6.112]]] },
  "LG Warbeyen": { ab: 47, ringe: [[[51.7936,6.1978],[51.794,6.1961],[51.7956,6.193],[51.7962,6.1896],[51.7954,6.1852],[51.7946,6.1835],[51.794,6.1826],[51.7942,6.1817],[51.7958,6.1797],[51.7995,6.1786],[51.8014,6.1807],[51.8021,6.1808],[51.8052,6.1828],[51.809,6.1824],[51.8119,6.1802],[51.8146,6.1851],[51.8163,6.1861],[51.8165,6.1862],[51.8198,6.1841],[51.8207,6.1848],[51.8232,6.1878],[51.8228,6.1891],[51.8221,6.1935],[51.8226,6.1965],[51.8238,6.1995],[51.826,6.2021],[51.8265,6.2039],[51.8262,6.2079],[51.8267,6.2109],[51.8267,6.2131],[51.8261,6.2148],[51.8238,6.2183],[51.823,6.2201],[51.8227,6.2222],[51.8226,6.2231],[51.8231,6.227],[51.823,6.2292],[51.8222,6.2312],[51.8203,6.2333],[51.8196,6.2349],[51.8192,6.2375],[51.8185,6.2392],[51.8179,6.2401],[51.8168,6.2407],[51.8138,6.2403],[51.8122,6.2397],[51.8114,6.2387],[51.8109,6.2375],[51.8108,6.2366],[51.8108,6.2349],[51.8113,6.2331],[51.8125,6.2311],[51.8133,6.2292],[51.8137,6.2262],[51.8136,6.2231],[51.8139,6.2218],[51.8146,6.2205],[51.8157,6.2192],[51.8165,6.2174],[51.817,6.214],[51.8165,6.2109],[51.8157,6.2091],[51.8141,6.2073],[51.8122,6.2065],[51.8106,6.2065],[51.8083,6.2074],[51.8072,6.2087],[51.8061,6.2113],[51.8055,6.2124],[51.8047,6.213],[51.8033,6.213],[51.8022,6.2121],[51.8002,6.2087],[51.7982,6.206],[51.796,6.2039],[51.7944,6.2018],[51.7939,6.2009],[51.7936,6.1996]]] },
};
let gebieteCache = { schluessel: null, gebiete: [] };

function gebietFarbe(einheit) { return GEBIET_FARBEN[Math.max(0, EINHEITEN.indexOf(einheit)) % GEBIET_FARBEN.length]; }

function berechneGebiete(hydranten) {
  const alle = hydranten.filter((h) => typeof h.lat === "number" && typeof h.lng === "number" && EINHEITEN.includes(h.einheit)
    && h.lat > 51.6 && h.lat < 52 && h.lng > 5.8 && h.lng < 6.5); // grobe Tippfehler sollen das Raster nicht sprengen
  const anzahl = {};
  alle.forEach((h) => { anzahl[h.einheit] = (anzahl[h.einheit] || 0) + 1; });
  const platzhalter = Object.keys(GEBIET_PLATZHALTER).filter((e) => (anzahl[e] || 0) < GEBIET_PLATZHALTER[e].ab);
  const pts = alle.filter((h) => !platzhalter.includes(h.einheit));
  if (!pts.length) return [];
  const mLat = 111250, mLng = 111320 * Math.cos((51.79 * Math.PI) / 180), Z = GEBIET_ZELLE_M, R = GEBIET_RADIUS_M, C = GEBIET_LUECKE_M, FERN = 1e5;
  const xs = pts.map((p) => p.lng * mLng), ys = pts.map((p) => p.lat * mLat);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) { minX = Math.min(minX, xs[i]); maxX = Math.max(maxX, xs[i]); minY = Math.min(minY, ys[i]); maxY = Math.max(maxY, ys[i]); }
  const reichM = R + C, rand = reichM + 3 * Z;
  minX -= rand; minY -= rand;
  const B = Math.ceil((maxX + rand - minX) / Z) + 1, H = Math.ceil((maxY + rand - minY) / Z) + 1;
  const einheiten = EINHEITEN.filter((e) => pts.some((p) => p.einheit === e));
  // 1) Abstand jedes Rasterpunkts zum nächsten Hydranten, je Einheit und insgesamt
  const abst = einheiten.map(() => new Float32Array(B * H).fill(FERN)), naechster = new Float32Array(B * H).fill(FERN);
  const reich = Math.ceil(reichM / Z) + 1;
  for (let i = 0; i < pts.length; i++) {
    const f = abst[einheiten.indexOf(pts[i].einheit)], cx = Math.round((xs[i] - minX) / Z), cy = Math.round((ys[i] - minY) / Z);
    for (let y = Math.max(0, cy - reich); y <= Math.min(H - 1, cy + reich); y++) for (let x = Math.max(0, cx - reich); x <= Math.min(B - 1, cx + reich); x++) {
      const dx = minX + x * Z - xs[i], dy = minY + y * Z - ys[i], d = Math.sqrt(dx * dx + dy * dy), k = y * B + x;
      if (d < f[k]) f[k] = d;
      if (d < naechster[k]) naechster[k] = d;
    }
  }
  // 2) Außenrand: erst weit ausdehnen (R + C), dann um C zurücknehmen - so schließen sich Lücken und Buchten
  const innen = new Float32Array(B * H);
  for (let k = 0; k < innen.length; k++) innen[k] = naechster[k] >= reichM ? 0 : naechster[k] > reichM - 1.5 * Z ? reichM - naechster[k] : FERN;
  const D = Z * Math.SQRT2, S = Z * Math.sqrt(5);
  const vor = [[-1, 0, Z], [0, -1, Z], [-1, -1, D], [1, -1, D], [-2, -1, S], [-1, -2, S], [1, -2, S], [2, -1, S]];
  for (const r of [1, -1]) for (let n = 0; n < B * H; n++) {
    const k = r > 0 ? n : B * H - 1 - n, x = k % B, y = (k - x) / B;
    for (const [dx, dy, l] of vor) {
      const X = x + r * dx, Y = y + r * dy;
      const v = (X < 0 || Y < 0 || X >= B || Y >= H ? 0 : innen[Y * B + X]) + l;
      if (v < innen[k]) innen[k] = v;
    }
  }
  // 3) Platzhalter-Umrisse als Strecken in Metern
  const umrisse = platzhalter.map((e) => GEBIET_PLATZHALTER[e].ringe.map((r) => r.map((p) => [p[1] * mLng, p[0] * mLat])));
  const fremd = new Float32Array(B * H).fill(FERN);
  if (umrisse.length) for (let k = 0; k < fremd.length; k++) {
    if (innen[k] <= C - 2 * Z) continue;
    const px = minX + (k % B) * Z, py = minY + Math.floor(k / B) * Z;
    for (const u of umrisse) fremd[k] = Math.min(fremd[k], abstandUmriss(px, py, u));
  }
  const zuLatLng = (x, y) => [(minY + y * Z) / mLat, (minX + x * Z) / mLng];
  // 4) Je Einheit die Linie ziehen, an der eine andere Einheit näher ist oder das Gebiet endet
  return einheiten.map((einheit, e) => {
    const w = new Float32Array(B * H);
    for (let k = 0; k < w.length; k++) {
      let andere = FERN;
      for (let j = 0; j < abst.length; j++) if (j !== e && abst[j][k] < andere) andere = abst[j][k];
      w[k] = Math.min((andere - abst[e][k]) / 2, innen[k] - C, fremd[k]);
      if (w[k] === 0) w[k] = -1e-3;
    }
    const linien = konturRinge(w, B, H).filter((r) => Math.abs(ringFlaeche(r)) * Z * Z >= GEBIET_MIN_FLAECHE_M2);
    // Löcher, in denen niemand sonst liegt, gehören dazu
    const ringe = linien.filter((r) => {
      if (!linien.some((a) => a !== r && Math.abs(ringFlaeche(a)) > Math.abs(ringFlaeche(r)) && imRing(r[0], a))) return true;
      for (let k = 0; k < w.length; k++) {
        const x = k % B, y = Math.floor(k / B);
        if (w[k] < 0 && (fremd[k] < 0 || abst.some((f, j) => j !== e && f[k] < Z)) && imRing([x, y], r)) return true;
      }
      return false;
    });
    if (!ringe.length) return null;
    // Beschriftung: Punkt im größten Teilgebiet, der am nächsten an dessen Mitte liegt
    const gross = ringe.reduce((a, b) => (Math.abs(ringFlaeche(b)) > Math.abs(ringFlaeche(a)) ? b : a));
    const mx = gross.reduce((a, p) => a + p[0], 0) / gross.length, my = gross.reduce((a, p) => a + p[1], 0) / gross.length;
    let best = null, bestD = Infinity;
    for (let y = 0; y < H; y++) for (let x = 0; x < B; x++) {
      if (w[y * B + x] <= 60) continue;
      const d = (x - mx) ** 2 + (y - my) ** 2;
      if (d < bestD) { bestD = d; best = [x, y]; }
    }
    return { einheit, ringe: ringe.map((r) => r.map((p) => zuLatLng(p[0], p[1]))), mitte: zuLatLng(...(best || [mx, my])) };
  }).filter(Boolean);
}
function abstandUmriss(px, py, ringe) { // Meter zur Linie, positiv = außerhalb
  let min = Infinity, drin = false;
  for (const r of ringe) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [ax, ay] = r[i], [bx, by] = r[j], vx = bx - ax, vy = by - ay;
    const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy || 1)));
    const q = (px - ax - t * vx) ** 2 + (py - ay - t * vy) ** 2;
    if (q < min) min = q;
    if ((ay > py) !== (by > py) && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) drin = !drin;
  }
  return drin ? -Math.sqrt(min) : Math.sqrt(min);
}
function imRing(p, r) {
  let drin = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    if ((r[i][1] > p[1]) !== (r[j][1] > p[1]) && p[0] < ((r[j][0] - r[i][0]) * (p[1] - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) drin = !drin;
  }
  return drin;
}
function ringFlaeche(r) {
  let a = 0;
  for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; a += p[0] * q[1] - q[0] * p[1]; }
  return a / 2;
}
// Marching Squares: geschlossene Linien, an denen w das Vorzeichen wechselt (Rasterkoordinaten)
function konturRinge(w, B, H) {
  const weiter = new Map(), punkt = new Map();
  const waag = (x, y) => { const k = `w${x},${y}`; if (!punkt.has(k)) { const a = w[y * B + x], b = w[y * B + x + 1]; punkt.set(k, [x + a / (a - b), y]); } return k; };
  const senk = (x, y) => { const k = `s${x},${y}`; if (!punkt.has(k)) { const a = w[y * B + x], b = w[(y + 1) * B + x]; punkt.set(k, [x, y + a / (a - b)]); } return k; };
  const verbinde = (a, b) => { weiter.set(a, [...(weiter.get(a) || []), b]); weiter.set(b, [...(weiter.get(b) || []), a]); };
  for (let y = 0; y < H - 1; y++) for (let x = 0; x < B - 1; x++) {
    const n = (w[y * B + x] > 0 ? 1 : 0) | (w[y * B + x + 1] > 0 ? 2 : 0) | (w[(y + 1) * B + x + 1] > 0 ? 4 : 0) | (w[(y + 1) * B + x] > 0 ? 8 : 0);
    if (n === 0 || n === 15) continue;
    const u = () => waag(x, y), o = () => waag(x, y + 1), l = () => senk(x, y), r = () => senk(x + 1, y);
    if (n === 1 || n === 14) verbinde(l(), u());
    else if (n === 2 || n === 13) verbinde(u(), r());
    else if (n === 4 || n === 11) verbinde(r(), o());
    else if (n === 8 || n === 7) verbinde(o(), l());
    else if (n === 3 || n === 12) verbinde(l(), r());
    else if (n === 6 || n === 9) verbinde(u(), o());
    else if (n === 5) { verbinde(l(), u()); verbinde(r(), o()); }
    else { verbinde(u(), r()); verbinde(o(), l()); }
  }
  const ringe = [], benutzt = new Set();
  for (const start of weiter.keys()) {
    if (benutzt.has(start)) continue;
    const ring = [];
    let k = start;
    while (k && !benutzt.has(k)) { benutzt.add(k); ring.push(punkt.get(k)); k = (weiter.get(k) || []).find((n) => !benutzt.has(n)); }
    if (ring.length > 3) ringe.push(ring);
  }
  return ringe;
}

/* ---------- Ungefähre Bezirksgrenzen des LZ Kleve (nur App-Admin, per Knopf ein-/ausblendbar) ----------
   Gleiche Idee wie bei den Einheiten: Innerhalb des Gebiets gehört jeder Punkt zum Bezirk des nächstgelegenen
   Hydranten. Wird aus dem Bestand berechnet und passt sich an, sobald sich Bezirk oder Position ändern. */
// Je größer die GLATT-Werte (m²), desto gerader die Linien; am Außenrand kleiner, damit er zur Einheitengrenze passt
const BEZIRK_GLATT_M2 = 9000, BEZIRK_GLATT_RAND_M2 = 1500, BEZIRK_MIN_ZELLEN = 6;
const BEZIRKE_EINHEIT = "LZ Kleve", BEZIRK_ZELLE_M = 20, BEZIRKE_KEY = "bezirksgrenzenSichtbar";
const BEZIRK_FARBEN = ["#C62828", "#1565C0", "#2E7D32", "#8E24AA", "#E65100", "#00838F", "#5D4037", "#AD1457"];
let bezirkeCache = { schluessel: null, bezirke: [] };

function kannBezirksgrenzen() { return istAppAdmin() && (state.karteEinheit === "alle" || state.karteEinheit === BEZIRKE_EINHEIT); }
function bezirksgrenzenAn() {
  if (!kannBezirksgrenzen()) return false;
  if (state.bezirksgrenzen === null) { try { state.bezirksgrenzen = localStorage.getItem(BEZIRKE_KEY) === "1"; } catch (e) { state.bezirksgrenzen = false; } }
  return state.bezirksgrenzen;
}

function berechneBezirke(hydranten, umriss) {
  const pts = hydranten.filter((h) => h.einheit === BEZIRKE_EINHEIT && typeof h.lat === "number" && typeof h.lng === "number"
    && (h.bezirk || "").trim() && !istSonderBezirk(h));
  if (!pts.length || !umriss) return [];
  const mLat = 111250, mLng = 111320 * Math.cos((51.79 * Math.PI) / 180), Z = BEZIRK_ZELLE_M;
  const ringeM = umriss.ringe.map((r) => r.map((p) => [p[1] * mLng, p[0] * mLat]));
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  ringeM.forEach((r) => r.forEach(([x, y]) => { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }));
  minX -= 2 * Z; minY -= 2 * Z;
  const B = Math.ceil((maxX - minX) / Z) + 3, H = Math.ceil((maxY - minY) / Z) + 3;
  const namen = [...new Set(pts.map((h) => h.bezirk.trim()))].sort((a, b) => a.localeCompare(b, "de", { numeric: true }));
  const xs = pts.map((h) => h.lng * mLng), ys = pts.map((h) => h.lat * mLat), nr = pts.map((h) => namen.indexOf(h.bezirk.trim()));
  // Je Rasterpunkt: Abstand zu jedem Bezirk, nächster und zweitnächster Bezirk, Abstand zum Außenrand
  const N = namen.length, abst = new Float32Array(B * H * N).fill(1e10);
  const erster = new Int16Array(B * H).fill(-1), d1 = new Float32Array(B * H), d2 = new Float32Array(B * H), rand = new Float32Array(B * H);
  for (let k = 0; k < B * H; k++) {
    const px = minX + (k % B) * Z, py = minY + Math.floor(k / B) * Z, o = k * N;
    rand[k] = -abstandUmriss(px, py, ringeM);
    if (rand[k] < -2 * Z) continue;
    for (let i = 0; i < pts.length; i++) {
      const dx = px - xs[i], dy = py - ys[i], q = dx * dx + dy * dy, z = o + nr[i];
      if (q < abst[z]) abst[z] = q;
    }
    let a = -1, m1 = Infinity, m2 = Infinity;
    for (let e = 0; e < N; e++) { const d = (abst[o + e] = Math.sqrt(abst[o + e])); if (d < m1) { m2 = m1; m1 = d; a = e; } else if (d < m2) m2 = d; }
    erster[k] = a; d1[k] = m1; d2[k] = m2;
  }
  // Benachbarte Bezirke bekommen unterschiedliche Farben
  const nachbarn = namen.map(() => new Set());
  for (let k = 0; k < B * H; k++) for (const n of [k + 1, k + B]) {
    if (n >= B * H || rand[k] <= 0 || rand[n] <= 0 || erster[k] === erster[n]) continue;
    nachbarn[erster[k]].add(erster[n]); nachbarn[erster[n]].add(erster[k]);
  }
  const farbe = [];
  namen.forEach((_, e) => {
    const belegt = [...nachbarn[e]].map((n) => farbe[n]);
    const frei = BEZIRK_FARBEN.map((_, i) => (e + i) % BEZIRK_FARBEN.length).find((i) => !belegt.includes(i));
    farbe[e] = frei === undefined ? e % BEZIRK_FARBEN.length : frei;
  });
  // Winzige Splitter dem angrenzenden Bezirk zuschlagen, sonst wird das Bild unruhig
  const feld = new Int16Array(B * H);
  for (let k = 0; k < feld.length; k++) feld[k] = rand[k] > 0 ? erster[k] : -1;
  verbindeGleicheBezirke(feld, B, H, rand, xs, ys, nr, minX, minY, Z);
  const gesehen = new Uint8Array(B * H);
  for (let k = 0; k < feld.length; k++) {
    if (gesehen[k] || feld[k] < 0) continue;
    const teil = [k], um = {};
    gesehen[k] = 1;
    for (let i = 0; i < teil.length; i++) for (const n of [teil[i] - 1, teil[i] + 1, teil[i] - B, teil[i] + B]) {
      if (feld[n] === feld[k]) { if (!gesehen[n]) { gesehen[n] = 1; teil.push(n); } }
      else um[feld[n]] = (um[feld[n]] || 0) + 1;
    }
    if (teil.length >= BEZIRK_MIN_ZELLEN) continue;
    const ziel = Number(Object.keys(um).reduce((p, q) => (um[q] > um[p] ? q : p)));
    teil.forEach((n) => { feld[n] = ziel; });
  }
  const linien = begradigteLinien(feld, B, H, pts.map((_, i) => [(xs[i] - minX) / Z, (ys[i] - minY) / Z, nr[i]]),
    (l, r) => (l < 0 || r < 0 ? BEZIRK_GLATT_RAND_M2 : BEZIRK_GLATT_M2) / (Z * Z));
  const zuLatLng = (p) => [(minY + p[1] * Z) / mLat, (minX + p[0] * Z) / mLng];
  return namen.map((name, e) => {
    let mitte = null, tief = 0;
    for (let k = 0; k < feld.length; k++) {
      if (feld[k] !== e || erster[k] !== e) continue;
      const w = Math.min((d2[k] - d1[k]) / 2, rand[k]);
      if (w > tief) { tief = w; mitte = [k % B, Math.floor(k / B)]; } // Nummer dort, wo am meisten Platz ist
    }
    const ringe = fuegeRinge(linien.filter((l) => l.seiten.includes(e)).map((l) => l.punkte));
    if (!ringe.length || !mitte) return null;
    return { name, farbe: BEZIRK_FARBEN[farbe[e]], ringe: ringe.map((r) => r.map(zuLatLng)), mitte: zuLatLng(mitte) };
  }).filter(Boolean);
}

// Teile desselben Bezirks, zwischen denen kein Hydrant eines anderen Bezirks liegt, werden durch einen schmalen Streifen
// verbunden (statt in Stücke zu zerfallen, nur weil dazwischen Hydranten anderer Bezirke die Rasterzellen "wegnehmen").
const VERBINDUNG_MAX_M = 130, VERBINDUNG_FREI_M = 14;
function verbindeGleicheBezirke(feld, B, H, rand, xs, ys, nr, minX, minY, Z) {
  const comp = new Int32Array(B * H).fill(-1);
  let n = 0;
  for (let k = 0; k < feld.length; k++) {
    if (comp[k] >= 0 || feld[k] < 0) continue;
    const st = [k]; comp[k] = n;
    while (st.length) { const c = st.pop(); for (const q of [c - 1, c + 1, c - B, c + B]) if (q >= 0 && q < feld.length && comp[q] < 0 && feld[q] === feld[k]) { comp[q] = n; st.push(q); } }
    n++;
  }
  const eltern = Array.from({ length: n }, (_, i) => i);
  const wurzel = (a) => { while (eltern[a] !== a) a = eltern[a] = eltern[eltern[a]]; return a; };
  const zelle = (i) => { const cx = Math.round((xs[i] - minX) / Z), cy = Math.round((ys[i] - minY) / Z); return cy * B + cx; };
  const abstandStrecke = (px, py, ax, ay, bx, by) => {
    const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(px - ax - t * dx, py - ay - t * dy);
  };
  const kandidaten = [];
  for (let i = 0; i < xs.length; i++) for (let j = i + 1; j < xs.length; j++) {
    if (nr[i] !== nr[j]) continue;
    const d = Math.hypot(xs[i] - xs[j], ys[i] - ys[j]);
    if (d > VERBINDUNG_MAX_M) continue;
    const ci = comp[zelle(i)], cj = comp[zelle(j)];
    if (ci < 0 || cj < 0 || ci === cj || feld[zelle(i)] !== nr[i] || feld[zelle(j)] !== nr[j]) continue;
    kandidaten.push({ i, j, d, ci, cj });
  }
  kandidaten.sort((a, b) => a.d - b.d);
  for (const c of kandidaten) {
    if (wurzel(c.ci) === wurzel(c.cj)) continue;
    let frei = true;
    for (let q = 0; q < xs.length && frei; q++) {
      if (nr[q] === nr[c.i]) continue;
      if (Math.hypot(xs[q] - xs[c.i], ys[q] - ys[c.i]) < VERBINDUNG_FREI_M || Math.hypot(xs[q] - xs[c.j], ys[q] - ys[c.j]) < VERBINDUNG_FREI_M) continue; // direkt neben dem Hydranten selbst: liegt nicht dazwischen
      if (abstandStrecke(xs[q], ys[q], xs[c.i], ys[c.i], xs[c.j], ys[c.j]) < VERBINDUNG_FREI_M) frei = false;
    }
    if (!frei) continue;
    eltern[wurzel(c.ci)] = wurzel(c.cj);
    const schritte = Math.ceil(c.d / (Z / 3));
    for (let s = 0; s <= schritte; s++) {
      const x = (xs[c.i] + (xs[c.j] - xs[c.i]) * s / schritte - minX) / Z, y = (ys[c.i] + (ys[c.j] - ys[c.i]) * s / schritte - minY) / Z;
      for (let cy = Math.floor(y - 0.75); cy <= Math.ceil(y + 0.75); cy++) for (let cx = Math.floor(x - 0.75); cx <= Math.ceil(x + 0.75); cx++) {
        if (cx < 0 || cy < 0 || cx >= B || cy >= H || (cx - x) ** 2 + (cy - y) ** 2 > 0.5625) continue;
        const k = cy * B + cx;
        if (rand[k] <= 0) continue;
        const px = minX + cx * Z, py = minY + cy * Z; // Zelle nicht abtreten, wenn ein fremder Hydrant in oder direkt neben ihr liegt
        let fremd = false;
        for (let q = 0; q < xs.length && !fremd; q++) if (nr[q] !== nr[c.i] && Math.hypot(xs[q] - px, ys[q] - py) < 1.1 * Z) fremd = true;
        if (!fremd) feld[k] = nr[c.i];
      }
    }
  }
}

// Trennlinien zwischen den Feldern, je Nachbarpaar nur einmal, damit beide Seiten genau dieselbe Linie bekommen. Danach
// werden Knicke entfernt, solange dabei kein Hydrant und kein Eckpunkt die Seite wechselt. Koordinaten = Rasterpunkte.
function begradigteLinien(feld, B, H, hydranten, grenzwert) {
  const W = B + 1, kanten = new Map(); // Ecke -> [{ nach, seiten }], Ecke (x,y) liegt bei Rasterpunkt (x-0.5, y-0.5)
  const kante = (a, b, l, r) => {
    const seiten = l < r ? [l, r] : [r, l];
    for (const [v, n] of [[a, b], [b, a]]) { if (!kanten.has(v)) kanten.set(v, []); kanten.get(v).push({ nach: n, seiten, id: Math.min(a, b) * 2 + (Math.abs(a - b) === 1 ? 0 : 1) }); }
  };
  for (let y = 0; y < H; y++) for (let x = 0; x < B; x++) {
    const f = feld[y * B + x];
    if (x + 1 < B && feld[y * B + x + 1] !== f) kante(y * W + x + 1, (y + 1) * W + x + 1, f, feld[y * B + x + 1]);
    if (y + 1 < H && feld[(y + 1) * B + x] !== f) kante((y + 1) * W + x, (y + 1) * W + x + 1, f, feld[(y + 1) * B + x]);
  }
  const benutzt = new Set(), linien = [], ort = (v) => [(v % W) - 0.5, Math.floor(v / W) - 0.5];
  const laufe = (start, erste) => {
    const punkte = [ort(start)];
    let k = erste, v = start;
    for (;;) {
      benutzt.add(k.id); v = k.nach; punkte.push(ort(v));
      if (v === start || kanten.get(v).length !== 2) break;
      const n = kanten.get(v).find((q) => !benutzt.has(q.id));
      if (!n) break;
      k = n;
    }
    linien.push({ seiten: k.seiten, punkte });
  };
  const ecken = [...kanten.keys()].filter((v) => kanten.get(v).length !== 2);
  for (const v of [...ecken, ...kanten.keys()]) for (const k of kanten.get(v)) if (!benutzt.has(k.id)) laufe(v, k);
  const fest = [...hydranten, ...ecken.map(ort)];
  linien.forEach((l) => {
    const p = l.punkte, max = grenzwert(...l.seiten), flaeche = (i) => Math.abs((p[i][0] - p[i - 1][0]) * (p[i + 1][1] - p[i - 1][1]) - (p[i + 1][0] - p[i - 1][0]) * (p[i][1] - p[i - 1][1])) / 2;
    const min = p[0][0] === p[p.length - 1][0] && p[0][1] === p[p.length - 1][1] ? 5 : 2;
    const frei = (a, b, c) => {
      const x0 = Math.min(a[0], b[0], c[0]), x1 = Math.max(a[0], b[0], c[0]), y0 = Math.min(a[1], b[1], c[1]), y1 = Math.max(a[1], b[1], c[1]);
      return !fest.some((q) => q[0] >= x0 && q[0] <= x1 && q[1] >= y0 && q[1] <= y1 && q !== a && q !== c
        && !(q[0] === a[0] && q[1] === a[1]) && !(q[0] === c[0] && q[1] === c[1]) && imRing(q, [a, b, c]));
    };
    while (p.length > min) {
      let best = -1, bestF = max;
      for (let i = 1; i < p.length - 1; i++) { const f = flaeche(i); if (f < bestF && (f === 0 || frei(p[i - 1], p[i], p[i + 1]))) { bestF = f; best = i; } }
      if (best < 0) break;
      p.splice(best, 1);
    }
    strassenMitte(p, l.seiten, hydranten);
  });
  return linien;
}

// Liegt eine Grenze in einer Straße, deren eine Seite zum einen und die andere zum anderen Bezirk gehört, soll sie in der
// Straßenmitte verlaufen: Jeder Zwischenpunkt wird quer zur Linie auf die Mitte zwischen den nächsten Hydranten der
// einen Seite und denen der anderen Seite geschoben (Mittelwert aus bis zu drei je Seite, damit versetzte Hydranten die Linie
// nicht schief ziehen). Die Lage entlang der Straße und die Endpunkte bleiben, so schließen die Ringe weiter.
// Maße in Rasterzellen (1 Zelle = BEZIRK_ZELLE_M). Der nächste Hydrant jeder Seite muss höchstens STRASSE_MAX_M entfernt sein, sonst ist es keine Straße.
const STRASSE_MAX_M = 30, STRASSE_ANZAHL = 3;
function strassenMitte(p, seiten, hydranten) {
  if (seiten[0] < 0 || seiten[1] < 0) return; // Außenrand: nicht anfassen
  const max2 = (STRASSE_MAX_M / BEZIRK_ZELLE_M) ** 2;
  const seite = (pt, e) => {
    const n = hydranten.filter((h) => h[2] === e).map((h) => ({ x: h[0], y: h[1], d: (h[0] - pt[0]) ** 2 + (h[1] - pt[1]) ** 2 }))
      .sort((u, v) => u.d - v.d).slice(0, STRASSE_ANZAHL);
    if (!n.length || n[0].d > max2) return null;
    return { x: n.reduce((u, h) => u + h.x, 0) / n.length, y: n.reduce((u, h) => u + h.y, 0) / n.length };
  };
  for (let i = 1; i < p.length - 1; i++) {
    const a = seite(p[i], seiten[0]), b = seite(p[i], seiten[1]);
    if (!a || !b) continue;
    // Mitte zwischen beiden Seiten; die Linie wird nur quer zu ihrer eigenen Richtung dorthin verschoben
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    const ux = p[i + 1][0] - p[i - 1][0], uy = p[i + 1][1] - p[i - 1][1], len = Math.hypot(ux, uy);
    if (!len) continue;
    const nx = -uy / len, ny = ux / len, k = (mx - p[i][0]) * nx + (my - p[i][1]) * ny;
    // Kein Hydrant darf dabei die Seite wechseln: sonst nur einen Teil der Strecke verschieben (halbieren), notfalls gar nicht
    for (let f = 1, versuch = 0; versuch < 4; f /= 2, versuch++) {
      const q = [p[i][0] + k * f * nx, p[i][1] + k * f * ny];
      if (hydranten.some((h) => imRing(h, [p[i - 1], p[i], q]) || imRing(h, [p[i + 1], p[i], q]))) continue;
      p[i] = q;
      break;
    }
  }
}

// Setzt Linienstücke an ihren Enden zu geschlossenen Ringen zusammen
function fuegeRinge(stuecke) {
  const rest = stuecke.map((s) => s.slice()), gleich = (a, b) => a[0] === b[0] && a[1] === b[1], ringe = [];
  while (rest.length) {
    const ring = rest.pop();
    while (!gleich(ring[0], ring[ring.length - 1])) {
      const ende = ring[ring.length - 1], i = rest.findIndex((s) => gleich(s[0], ende) || gleich(s[s.length - 1], ende));
      if (i < 0) break;
      const s = rest.splice(i, 1)[0];
      if (!gleich(s[0], ende)) s.reverse();
      ring.push(...s.slice(1));
    }
    if (ring.length > 3) ringe.push(ring);
  }
  return ringe;
}

function holeBezirkeBerechnet() {
  const schluessel = state.hydranten.map((h) => `${h.lat},${h.lng},${h.einheit},${h.bezirk}`).join("|");
  if (bezirkeCache.schluessel !== schluessel) {
    bezirkeCache = { schluessel, bezirke: berechneBezirke(state.hydranten, holeGebiete().find((g) => g.einheit === BEZIRKE_EINHEIT)) };
  }
  return bezirkeCache.bezirke;
}

function zeigeBezirke() {
  if (!leafletMap || !bezirksgrenzenAn()) return;
  let bezirke = [];
  try { bezirke = holeBezirkeBerechnet(); } catch (e) { console.warn("Bezirke nicht berechnet", e); return; }
  leafletMap.createPane("bezirke").style.zIndex = 360;
  const namen = leafletMap.createPane("bezirksnamen");
  namen.style.zIndex = 610;
  namen.style.pointerEvents = "none";
  bezirke.forEach((b) => {
    L.polygon(b.ringe, { pane: "bezirke", interactive: false, color: b.farbe, weight: 2, opacity: 0.9, fillColor: b.farbe, fillOpacity: 0.12, smoothFactor: 0 }).addTo(leafletMap);
    L.marker(b.mitte, {
      pane: "bezirksnamen", interactive: false, keyboard: false,
      icon: L.divIcon({ className: "gebiet-name bezirk-name", iconSize: [0, 0], html: `<span style="color:${b.farbe};">${esc(b.name)}</span>` }),
    }).addTo(leafletMap);
  });
}

/* Schätzt für Hydranten ohne Position eine ungefähre Lage anhand von Straße und Hausnummer: zwischen den Nachbar-Hausnummern
   derselben Straße (bevorzugt auf derselben Straßenseite = gleiche gerade/ungerade Nummer), sonst bei der Straße. Kennt die App die Straße
   nicht (noch kein Hydrant dort mit Position), wird nichts geraten. Reine Anzeigehilfe: gespeichert wird davon nichts, erst eine bewusst gesetzte Position wird zur echten Position. */
function schaetzePositionen(hydranten) {
  const norm = (t) => sucheNorm(t).replace(/[^a-z0-9]+/g, "");
  const mitPos = hydranten.filter((h) => typeof h.lat === "number" && typeof h.lng === "number");
  const strassen = new Map(), bezirke = new Map();
  mitPos.forEach((h) => {
    const t = splitStrasseHausnummer(h.name), k = norm(t.strasse), n = parseInt(t.hausnr, 10);
    if (k) { if (!strassen.has(k)) strassen.set(k, []); strassen.get(k).push({ h, n: Number.isNaN(n) ? null : n }); }
    const bk = `${h.einheit}|${(h.bezirk || "").trim()}`;
    if ((h.bezirk || "").trim()) { if (!bezirke.has(bk)) bezirke.set(bk, []); bezirke.get(bk).push(h); }
  });
  const mittel = (l) => ({ lat: l.reduce((a, h) => a + h.lat, 0) / l.length, lng: l.reduce((a, h) => a + h.lng, 0) / l.length });
  const belegt = new Map(); // gleiche Schätzpunkte leicht versetzen, damit sich nichts exakt überdeckt
  const erg = new Map();
  hydranten.filter((h) => typeof h.lat !== "number" || typeof h.lng !== "number").forEach((h) => {
    const t = splitStrasseHausnummer(h.name), k = norm(t.strasse), n = parseInt(t.hausnr, 10), nb = (h.bezirk || "").trim();
    let pos = null, art = null;
    const liste = k ? strassen.get(k) : null;
    if (liste && liste.length) {
      const mitNr = liste.filter((x) => x.n !== null);
      if (!Number.isNaN(n) && mitNr.length) {
        const gleich = mitNr.filter((x) => x.n % 2 === n % 2), pool = gleich.length >= 2 ? gleich : mitNr;
        const unten = pool.filter((x) => x.n <= n).sort((a, b) => b.n - a.n)[0], oben = pool.filter((x) => x.n >= n).sort((a, b) => a.n - b.n)[0];
        if (unten && oben && unten.n !== oben.n) {
          const f = (n - unten.n) / (oben.n - unten.n);
          pos = { lat: unten.h.lat + (oben.h.lat - unten.h.lat) * f, lng: unten.h.lng + (oben.h.lng - unten.h.lng) * f };
        } else { const x = unten || oben; pos = { lat: x.h.lat, lng: x.h.lng }; }
        art = "Straße";
      } else { pos = mittel(liste.map((x) => x.h)); art = "Straße"; }
    }
    if (!pos) return;
    const key = `${pos.lat.toFixed(5)},${pos.lng.toFixed(5)}`, c = belegt.get(key) || 0;
    belegt.set(key, c + 1);
    if (c) { const w = c * 1.2, r = 0.00004 * Math.ceil(c / 6); pos = { lat: pos.lat + r * Math.sin(w * 5), lng: pos.lng + r * 1.6 * Math.cos(w * 5) }; }
    erg.set(h.id, { ...pos, art });
  });
  return erg;
}

/* ---------- Große Karte mit Schnellbearbeitung (nur App-Admin) ----------
   Vollbild-Karte mit ein-/ausblendbaren Bezirksgrenzen. Ein Klick auf einen Hydranten öffnet ein kleines Fenster, in dem
   Bezirk, Einheit, Nennweite, Lage und Position direkt geändert werden - ohne die Karte zu verlassen. Gespeichert wird
   wie im normalen Formular über saveHydrant() (Sync, Historie), die Kontrolle/Zustand des Hydranten bleibt unberührt. */
let grossKarte = null, grossSchaetz = new Map(), grossMarker = new Map(), grossMarkerLayer = null, grossBezirkLayer = null, grossPinMarker = null, grossBezirkTimer = null;

function renderKartegross() {
  if (!istAppAdmin()) return `<div class="empty-state">Nur für den App-Admin.</div>`;
  const einheiten = [...new Set(state.hydranten.map((h) => h.einheit).filter(Boolean))].sort((a, b) => a.localeCompare(b, "de"));
  const chip = (id, an, text) => `<button type="button" id="${id}" class="chip gross-chip" data-active="${an}" aria-pressed="${an}">${text}</button>`;
  return `
    <button class="back-link" id="btn-gross-back">‹ Zurück</button>
    <div class="gross-tools">
      ${chip("gross-bezirke", state.grossBezirke, "Bezirksgrenzen")}
      ${chip("gross-nummern", state.grossNummern, "Bezirksnummern")}
      ${chip("gross-mehrfach", state.grossMehrfach, "Mehrere markieren")}
      <button type="button" id="gross-liste" class="chip gross-chip" data-active="false" style="display:none;"></button>
      ${chip("gross-ohnepos", state.grossOhnePos, `Ohne Position (${state.hydranten.filter((h) => typeof h.lat !== "number" || typeof h.lng !== "number").length})`)}
      <select id="gross-einheit" class="bezirk-select" style="margin:0;max-width:200px;">
        <option value="alle">Alle Einheiten</option>
        ${einheiten.map((e) => `<option value="${esc(e)}" ${state.grossEinheit === e ? "selected" : ""}>${esc(e)}</option>`).join("")}
      </select>
    </div>
    <div class="gross-wrap">
      <div id="gross-map"></div>
      <div id="gross-panel" class="gross-panel hidden"></div>
    </div>
    <p class="map-note" style="margin:6px 2px 0;">© OpenStreetMap-Mitwirkende${state.grossBezirke ? " · Grenzen ungefähr, aus den Hydranten berechnet" : ""} · Gestrichelte Punkte = noch keine Position, Lage nur geschätzt nach Straße/Hausnummer.</p>
  `;
}

function grossOhnePosition(h) { return typeof h.lat !== "number" || typeof h.lng !== "number"; }

function grossMarkerStil(h) {
  const nr = state.grossNummern;
  if (grossOhnePosition(h)) { // geschätzte Lage: hell mit gestricheltem Rand, so klar von echten Positionen zu unterscheiden
    const ausgewaehlt = state.grossAuswahl === h.id || state.grossSet.has(h.id);
    return { radius: nr ? 11 : 8, color: ausgewaehlt ? "#111827" : "#6B7280", weight: ausgewaehlt ? 4 : 2, dashArray: ausgewaehlt ? null : "3 3", fillColor: "#FFFFFF", fillOpacity: 0.75 };
  }
  const ausgewaehlt = state.grossAuswahl === h.id || state.grossSet.has(h.id);
  const mangel = hatMangelBeiOk(h);
  return {
    radius: nr ? 11 : 8,
    color: ausgewaehlt ? "#111827" : mangel ? "#D9A400" : "white",
    weight: ausgewaehlt ? 4 : mangel ? 4 : 2,
    fillColor: kartenFarbeFuerHydrant(h), fillOpacity: 1,
  };
}

function grossMarkerBeschriften(m, h) {
  m.unbindTooltip();
  if (state.grossNummern) m.bindTooltip(esc((h.bezirk || "").trim() || "–"), { permanent: true, direction: "center", className: "gross-nr", interactive: false });
}

// Hydranten ohne Position, für die sich auch keine Lage schätzen lässt (Straße unbekannt): stehen nur in einer Liste
function grossUnverortbar() {
  return state.hydranten.filter((h) => grossOhnePosition(h) && !grossSchaetz.has(h.id) && (state.grossEinheit === "alle" || h.einheit === state.grossEinheit))
    .sort((a, b) => vergleicheStrasseHausnummer(a, b));
}

function grossHydrantenListe() {
  return state.hydranten.filter((h) => typeof h.lat === "number" && typeof h.lng === "number" && (state.grossEinheit === "alle" || h.einheit === state.grossEinheit));
}

function grossZeichneMarker() {
  if (!grossKarte) return;
  grossMarkerLayer.clearLayers();
  grossMarker = new Map();
  grossSchaetz = state.grossOhnePos ? schaetzePositionen(state.hydranten) : new Map();
  const ohne = state.hydranten.filter((h) => grossOhnePosition(h) && grossSchaetz.has(h.id) && (state.grossEinheit === "alle" || h.einheit === state.grossEinheit));
  const chipOhne = document.getElementById("gross-ohnepos");
  if (chipOhne) chipOhne.textContent = `Ohne Position (${state.hydranten.filter(grossOhnePosition).length})`;
  const listBtn = document.getElementById("gross-liste"), unverortbar = grossUnverortbar();
  if (listBtn) { listBtn.style.display = unverortbar.length ? "" : "none"; listBtn.textContent = `Nicht auf der Karte (${unverortbar.length})`; }
  [...grossHydrantenListe(), ...ohne].forEach((h) => {
    const sp = grossOhnePosition(h) ? grossSchaetz.get(h.id) : null;
    const m = L.circleMarker(sp ? [sp.lat, sp.lng] : [h.lat, h.lng], grossMarkerStil(h)).addTo(grossMarkerLayer);
    grossMarkerBeschriften(m, h);
    m.on("click", (e) => { if (e && e.originalEvent) L.DomEvent.stopPropagation(e); if (state.grossMehrfach) grossToggle(h.id); else grossWaehle(h.id); });
    grossMarker.set(h.id, m);
  });
}

function grossZeichneBezirke() {
  if (!grossKarte) return;
  grossBezirkLayer.clearLayers();
  if (!state.grossBezirke) return;
  let bezirke = [];
  try { bezirke = holeBezirkeBerechnet(); } catch (e) { console.warn("Bezirke nicht berechnet", e); return; }
  bezirke.forEach((b) => {
    L.polygon(b.ringe, { pane: "grossBezirke", interactive: false, color: b.farbe, weight: 2, opacity: 0.9, fillColor: b.farbe, fillOpacity: 0.12, smoothFactor: 0 }).addTo(grossBezirkLayer);
    L.marker(b.mitte, {
      pane: "grossBezirksnamen", interactive: false, keyboard: false,
      icon: L.divIcon({ className: "gebiet-name bezirk-name", iconSize: [0, 0], html: `<span style="color:${b.farbe};">${esc(b.name)}</span>` }),
    }).addTo(grossBezirkLayer);
  });
}

function setupKartegross() {
  const container = document.getElementById("gross-map");
  if (!container) return;
  if (typeof L === "undefined") { container.innerHTML = `<div class="empty-state" style="padding:36px 12px;">Kartenbibliothek konnte nicht geladen werden.</div>`; return; }
  if (grossKarte) { grossKarte.remove(); grossKarte = null; }
  grossPinMarker = null;
  const liste = grossHydrantenListe();
  const bounds = computeBounds(liste.length ? liste : state.hydranten);
  const start = state.grossView || (bounds ? { lat: (bounds.minLat + bounds.maxLat) / 2, lng: (bounds.minLng + bounds.maxLng) / 2, zoom: 14 } : { lat: 51.79, lng: 6.13, zoom: 13 });
  grossKarte = L.map(container, { attributionControl: false }).setView([start.lat, start.lng], start.zoom);
  L.tileLayer(TILE_URL_TEMPLATE, { maxZoom: 19 }).addTo(grossKarte);
  grossKarte.createPane("grossBezirke").style.zIndex = 360;
  const namen = grossKarte.createPane("grossBezirksnamen");
  namen.style.zIndex = 610; namen.style.pointerEvents = "none";
  grossBezirkLayer = L.layerGroup().addTo(grossKarte);
  grossMarkerLayer = L.layerGroup().addTo(grossKarte);
  grossKarte.on("moveend zoomend", () => { const c = grossKarte.getCenter(); state.grossView = { lat: c.lat, lng: c.lng, zoom: grossKarte.getZoom() }; });
  grossKarte.on("click", (e) => {
    if (grossPinMarker && e && e.latlng) { grossPinMarker.setLatLng(e.latlng); grossPinMarker.fire("dragend"); return; } // Position per Antippen setzen
    if (!state.grossMehrfach) grossSchliesse();
  });
  grossZeichneMarker();
  grossZeichneBezirke();
  if (!state.grossView && liste.length) grossKarte.fitBounds(L.latLngBounds(liste.map((h) => [h.lat, h.lng])), { padding: [24, 24], maxZoom: 16 });
  // Kartenhöhe an den tatsächlich freien Platz anpassen: bis knapp über die untere Navigationsleiste (und den Hinweis darunter)
  const passeHoeheAn = () => {
    const c = document.getElementById("gross-map"), nav = document.getElementById("bottom-nav");
    if (!c || !grossKarte) return;
    const oben = c.getBoundingClientRect().top, navOben = nav ? nav.getBoundingClientRect().top : window.innerHeight;
    const hinweis = c.parentElement && c.parentElement.nextElementSibling ? c.parentElement.nextElementSibling.offsetHeight + 12 : 30;
    c.style.height = Math.max(240, Math.floor(navOben - oben - hinweis - 10)) + "px";
    grossKarte.invalidateSize();
  };
  passeHoeheAn();
  setTimeout(passeHoeheAn, 120);
  window.removeEventListener("resize", setupKartegross._resize);
  setupKartegross._resize = () => { if (state.tab === "kartegross") passeHoeheAn(); };
  window.addEventListener("resize", setupKartegross._resize);

  const zurueck = document.getElementById("btn-gross-back");
  if (zurueck) zurueck.addEventListener("click", () => navZurueck());
  const bezBtn = document.getElementById("gross-bezirke");
  if (bezBtn) bezBtn.addEventListener("click", () => {
    state.grossBezirke = !state.grossBezirke;
    bezBtn.dataset.active = bezBtn.ariaPressed = String(state.grossBezirke);
    grossZeichneBezirke();
  });
  const nrBtn = document.getElementById("gross-nummern");
  if (nrBtn) nrBtn.addEventListener("click", () => {
    state.grossNummern = !state.grossNummern;
    nrBtn.dataset.active = nrBtn.ariaPressed = String(state.grossNummern);
    grossMarker.forEach((m, id) => { const h = state.hydranten.find((x) => x.id === id); if (h) { m.setStyle(grossMarkerStil(h)); m.setRadius(grossMarkerStil(h).radius); grossMarkerBeschriften(m, h); } });
  });
  const mehrBtn = document.getElementById("gross-mehrfach");
  if (mehrBtn) mehrBtn.addEventListener("click", () => {
    const vorher = new Set(state.grossSet);
    if (grossPinMarker) { grossKarte.removeLayer(grossPinMarker); grossPinMarker = null; }
    state.grossMehrfach = !state.grossMehrfach;
    mehrBtn.dataset.active = mehrBtn.ariaPressed = String(state.grossMehrfach);
    if (state.grossMehrfach) { state.grossSet = new Set(state.grossAuswahl ? [state.grossAuswahl] : []); state.grossAuswahl = null; }
    else { state.grossSet = new Set(); }
    grossStilNeu([...vorher, ...state.grossSet, state.grossAuswahl]);
    grossPanelZeigen();
    if (state.grossMehrfach) showToast("Hydranten antippen, um sie zu markieren oder die Markierung zu entfernen.");
  });
  const listeBtn = document.getElementById("gross-liste");
  if (listeBtn) listeBtn.addEventListener("click", () => {
    state.grossListe = !state.grossListe;
    if (state.grossListe) { state.grossAuswahl = null; state.grossSet = new Set(); grossStilNeu([...grossMarker.keys()]); }
    grossPanelZeigen();
  });
  const opBtn = document.getElementById("gross-ohnepos");
  if (opBtn) opBtn.addEventListener("click", () => {
    state.grossOhnePos = !state.grossOhnePos;
    opBtn.dataset.active = opBtn.ariaPressed = String(state.grossOhnePos);
    if (!state.grossOhnePos) {
      const wegIds = [...(state.grossAuswahl ? [state.grossAuswahl] : []), ...state.grossSet];
      wegIds.forEach((id) => { const h = state.hydranten.find((x) => x.id === id); if (h && grossOhnePosition(h)) { state.grossSet.delete(id); if (state.grossAuswahl === id) state.grossAuswahl = null; } });
    }
    grossZeichneMarker();
    grossPanelZeigen();
  });
  const einSel = document.getElementById("gross-einheit");
  if (einSel) einSel.addEventListener("change", () => {
    state.grossEinheit = einSel.value;
    state.grossAuswahl = null;
    state.grossSet = new Set();
    grossPanelZeigen();
    grossZeichneMarker();
    const l = grossHydrantenListe();
    if (l.length) grossKarte.fitBounds(L.latLngBounds(l.map((h) => [h.lat, h.lng])), { padding: [24, 24], maxZoom: 17 });
  });
  grossPanelZeigen();
}

function grossStilNeu(ids) {
  new Set(ids.filter(Boolean)).forEach((x) => {
    const m = grossMarker.get(x), h = state.hydranten.find((q) => q.id === x);
    if (m && h) m.setStyle(grossMarkerStil(h));
  });
}

function grossToggle(id) {
  if (state.grossSet.has(id)) state.grossSet.delete(id); else state.grossSet.add(id);
  grossStilNeu([id]);
  const m = grossMarker.get(id); if (m && state.grossSet.has(id)) m.bringToFront();
  grossPanelZeigen();
}

// Zahl der Hydranten in einem Bezirk (innerhalb derselben Einheit); "ohnePos" = davon ohne Position auf der Karte
function grossBezirkAnzahl(bezirk, einheit) {
  const b = (bezirk || "").trim();
  if (!b) return null;
  const l = state.hydranten.filter((x) => (x.bezirk || "").trim() === b && x.einheit === einheit);
  return { gesamt: l.length, ohnePos: l.filter((x) => typeof x.lat !== "number" || typeof x.lng !== "number").length };
}
function grossAnzahlText(bezirk, einheit, dazu) {
  const z = grossBezirkAnzahl(bezirk, einheit);
  if (!z) return "Kein Bezirk eingetragen";
  const pos = z.ohnePos ? `, ${z.ohnePos} ohne Position` : "";
  return `Bezirk ${esc(bezirk.trim())} (${esc(einheit)}): <b>${z.gesamt}</b> Hydrant${z.gesamt === 1 ? "" : "en"}${pos}${dazu ? ` → mit dieser Änderung <b>${z.gesamt + dazu}</b>` : ""}`;
}

function grossWaehle(id) {
  const alt = state.grossAuswahl;
  state.grossAuswahl = id;
  state.grossListe = false;
  [alt, id].forEach((x) => {
    const m = grossMarker.get(x), h = state.hydranten.find((q) => q.id === x);
    if (m && h) { m.setStyle(grossMarkerStil(h)); if (x === id) m.bringToFront(); }
  });
  grossPanelZeigen();
}

function grossSchliesse() {
  if (grossPinMarker) { grossKarte.removeLayer(grossPinMarker); grossPinMarker = null; }
  const alt = state.grossAuswahl, set = [...state.grossSet];
  state.grossAuswahl = null;
  state.grossListe = false;
  state.grossSet = new Set();
  grossStilNeu([alt, ...set]);
  grossPanelZeigen();
}

function grossListePanel(panel) {
  const l = grossUnverortbar();
  panel.classList.remove("hidden");
  panel.innerHTML = `
    <div class="gross-panel-kopf">
      <div><strong>Nicht auf der Karte (${l.length})</strong><div class="gross-sub">Ohne Position, und die Straße ist noch bei keinem Hydranten mit Position bekannt. Antippen, dann „Position setzen“.</div></div>
      <button type="button" id="gp-zu" class="gross-x" aria-label="Schließen">✕</button>
    </div>
    <div class="gross-liste">${l.map((h) => `<button type="button" class="gross-zeile" data-id="${esc(h.id)}"><span>${esc(h.name)}</span><span class="gross-sub">${h.bezirk ? "Bez. " + esc(h.bezirk) : "ohne Bezirk"}</span></button>`).join("") || `<p class="gross-sub">Keine.</p>`}</div>`;
  document.getElementById("gp-zu").addEventListener("click", () => { state.grossListe = false; grossPanelZeigen(); });
  panel.querySelectorAll(".gross-zeile").forEach((b) => b.addEventListener("click", () => { state.grossAuswahl = b.dataset.id; state.grossListe = false; grossPanelZeigen(); }));
}

function grossMehrfachPanel(panel) {
  const ids = [...state.grossSet], liste = ids.map((id) => state.hydranten.find((x) => x.id === id)).filter(Boolean);
  const bezirke = alleBezirke(), nennweiten = [...new Set(["H-80", "H-100", "H-150", ...state.hydranten.map((x) => x.durchfluss).filter(Boolean)])];
  panel.classList.remove("hidden");
  const vorhanden = [...new Set(liste.map((h) => (h.bezirk || "").trim() || "–"))].join(", ");
  panel.innerHTML = `
    <div class="gross-panel-kopf">
      <div><strong>${liste.length} Hydrant${liste.length === 1 ? "" : "en"} markiert</strong><div class="gross-sub">${liste.length ? `Bisher in Bezirk: ${esc(vorhanden)}` : "Hydranten auf der Karte antippen"}</div></div>
      <button type="button" id="gp-zu" class="gross-x" aria-label="Markierung aufheben">✕</button>
    </div>
    ${liste.length ? `
    <p class="gross-sub" style="margin:0 0 8px;">Nur ausgefüllte Felder werden bei allen markierten Hydranten geändert.</p>
    <div class="gross-grid">
      <label>Bezirk<input id="gp-bezirk" list="gp-bezirke" autocomplete="off" placeholder="unverändert" enterkeyhint="done"></label>
      <label>Nennweite<input id="gp-nw" list="gp-nws" autocomplete="off" placeholder="unverändert"></label>
      <label style="grid-column:1/-1;">Einheit<select id="gp-einheit"><option value="">unverändert</option>${EINHEITEN.map((e) => `<option>${esc(e)}</option>`).join("")}</select></label>
    </div>
    <datalist id="gp-bezirke">${bezirke.map((b) => `<option value="${esc(b)}">`).join("")}</datalist>
    <datalist id="gp-nws">${nennweiten.map((n) => `<option value="${esc(n)}">`).join("")}</datalist>
    <div class="gross-anzahl" id="gp-anzahl"></div>
    <div id="gp-fehler" class="error-text" style="min-height:0;"></div>
    <div class="gross-btns"><button type="button" id="gp-speichern" class="btn" style="flex:1;">Für alle speichern</button></div>` : ""}`;
  document.getElementById("gp-zu").addEventListener("click", () => { state.grossSet = new Set(); grossStilNeu(ids); grossPanelZeigen(); });
  if (!liste.length) return;
  const ziel = () => {
    const b = document.getElementById("gp-bezirk").value.trim(), e = document.getElementById("gp-einheit").value || null;
    return { b, e, einheitZiel: e || (liste.every((h) => h.einheit === liste[0].einheit) ? liste[0].einheit : null) };
  };
  const anzahlNeu = () => {
    const z = ziel(), el = document.getElementById("gp-anzahl");
    if (!z.b) { el.innerHTML = ""; return; }
    if (!z.einheitZiel) { el.innerHTML = `Bezirk ${esc(z.b)}: bitte eine Einheit wählen, um die Anzahl zu sehen`; return; }
    const neuDazu = liste.filter((h) => (h.bezirk || "").trim() !== z.b || h.einheit !== z.einheitZiel).length;
    el.innerHTML = grossAnzahlText(z.b, z.einheitZiel, neuDazu);
  };
  document.getElementById("gp-bezirk").addEventListener("input", anzahlNeu);
  document.getElementById("gp-einheit").addEventListener("change", anzahlNeu);
  document.getElementById("gp-speichern").addEventListener("click", async () => {
    if (!istAppAdmin()) return;
    const fehler = document.getElementById("gp-fehler");
    const bez = document.getElementById("gp-bezirk").value.trim(), ein = document.getElementById("gp-einheit").value;
    const nwRaw = document.getElementById("gp-nw").value.trim(), nwRoh = nwRaw.replace(/^H-?/i, "").replace(/[^0-9]/g, "");
    if (nwRaw && !nwRoh) { fehler.textContent = "Nennweite bitte als Zahl angeben, z. B. H-100."; return; }
    if (!bez && !ein && !nwRoh) { fehler.textContent = "Bitte mindestens ein Feld ausfüllen."; return; }
    const btn = document.getElementById("gp-speichern");
    btn.disabled = true;
    let n = 0;
    for (const h of liste) {
      const alt = state.hydranten.find((x) => x.id === h.id);
      if (!alt) continue;
      const neu = { ...alt, geaendertVon: state.session };
      if (bez) neu.bezirk = bez;
      if (ein) neu.einheit = ein;
      if (nwRoh) neu.durchfluss = `H-${nwRoh}`;
      if (neu.bezirk === alt.bezirk && neu.einheit === alt.einheit && neu.durchfluss === alt.durchfluss) continue;
      await saveHydrant(neu);
      n++;
      const m = grossMarker.get(h.id);
      if (m) { m.setStyle(grossMarkerStil(neu)); grossMarkerBeschriften(m, neu); }
    }
    showToast(n ? `${n} Hydrant${n === 1 ? "" : "en"} geändert` : "Nichts geändert");
    state.grossSet = new Set();
    grossStilNeu(ids);
    if (n && (bez || ein) && state.grossBezirke) { clearTimeout(grossBezirkTimer); grossBezirkTimer = setTimeout(grossZeichneBezirke, 50); }
    if (n && ein && state.grossEinheit !== "alle") grossZeichneMarker();
    grossPanelZeigen();
  });
}

function grossPanelZeigen() {
  const panel = document.getElementById("gross-panel");
  if (!panel) return;
  if (state.grossMehrfach) { grossMehrfachPanel(panel); return; }
  if (state.grossListe && !state.grossAuswahl) { grossListePanel(panel); return; }
  const h = state.hydranten.find((x) => x.id === state.grossAuswahl);
  if (!h) { panel.classList.add("hidden"); panel.innerHTML = ""; return; }
  const bezirke = alleBezirke(), nennweiten = [...new Set(["H-80", "H-100", "H-150", ...state.hydranten.map((x) => x.durchfluss).filter(Boolean)])];
  const einheitenListe = EINHEITEN.includes(h.einheit) || !h.einheit ? EINHEITEN : [h.einheit, ...EINHEITEN];
  panel.classList.remove("hidden");
  panel.innerHTML = `
    <div class="gross-panel-kopf">
      <div><strong>${esc(h.name)}</strong><div class="gross-sub">Nr. ${esc(h.nrNeu || "–")}${h.nrAlt ? ` (alt: ${esc(h.nrAlt)})` : ""}</div></div>
      <button type="button" id="gp-zu" class="gross-x" aria-label="Schließen">✕</button>
    </div>
    <div class="gross-grid">
      <label>Bezirk<input id="gp-bezirk" list="gp-bezirke" value="${esc(h.bezirk || "")}" autocomplete="off" enterkeyhint="done"></label>
      <label>Nennweite<input id="gp-nw" list="gp-nws" value="${esc(h.durchfluss || "")}" autocomplete="off" placeholder="z. B. H-100"></label>
      <label style="grid-column:1/-1;">Einheit<select id="gp-einheit">${einheitenListe.map((e) => `<option ${h.einheit === e ? "selected" : ""}>${esc(e)}</option>`).join("")}</select></label>
      <label style="grid-column:1/-1;">Lage<input id="gp-lage" value="${esc(h.lage || "")}" autocomplete="off"></label>
    </div>
    <datalist id="gp-bezirke">${bezirke.map((b) => `<option value="${esc(b)}">`).join("")}</datalist>
    <datalist id="gp-nws">${nennweiten.map((n) => `<option value="${esc(n)}">`).join("")}</datalist>
    <div class="gross-anzahl" id="gp-anzahl">${grossAnzahlText(h.bezirk, h.einheit, 0)}</div>
    <div class="gross-pos"><span id="gp-pos">${grossOhnePosition(h) ? (grossSchaetz.has(h.id) ? "Noch keine Position<br>(Punkt = geschätzte Lage)" : "Noch keine Position<br>(Punkt setzen: Karte antippen)") : `${esc(h.lat.toFixed(6))}, ${esc(h.lng.toFixed(6))}`}</span><button type="button" id="gp-move" class="btn btn-outline" style="padding:6px 10px;">${grossOhnePosition(h) ? "Position setzen" : "Position verschieben"}</button></div>
    <div id="gp-fehler" class="error-text" style="min-height:0;"></div>
    <div class="gross-btns">
      <button type="button" id="gp-speichern" class="btn" style="flex:1;">Speichern</button>
      <button type="button" id="gp-detail" class="btn btn-outline">Alle Daten ›</button>
    </div>`;
  let neuePos = null;
  const anzahlNeu = () => {
    const b = document.getElementById("gp-bezirk").value, e = document.getElementById("gp-einheit").value;
    const gleich = (b.trim() === (h.bezirk || "").trim()) && e === h.einheit;
    document.getElementById("gp-anzahl").innerHTML = grossAnzahlText(b, e, gleich ? 0 : 1);
  };
  document.getElementById("gp-bezirk").addEventListener("input", anzahlNeu);
  document.getElementById("gp-einheit").addEventListener("change", anzahlNeu);
  document.getElementById("gp-zu").addEventListener("click", grossSchliesse);
  document.getElementById("gp-detail").addEventListener("click", () => {
    navVor();
    state.grossZurueck = true;
    state.selectedId = h.id;
    state.tab = "detail";
    render();
  });
  document.getElementById("gp-move").addEventListener("click", () => {
    const ohnePos = grossOhnePosition(h);
    if (grossPinMarker) {
      grossKarte.removeLayer(grossPinMarker); grossPinMarker = null; neuePos = null;
      document.getElementById("gp-move").textContent = ohnePos ? "Position setzen" : "Position verschieben";
      document.getElementById("gp-pos").innerHTML = ohnePos ? (grossSchaetz.has(h.id) ? "Noch keine Position<br>(Punkt = geschätzte Lage)" : "Noch keine Position<br>(Punkt setzen: Karte antippen)") : `${h.lat.toFixed(6)}, ${h.lng.toFixed(6)}`;
      return;
    }
    const sp = ohnePos ? grossSchaetz.get(h.id) : null, c = grossKarte.getCenter();
    const startPos = ohnePos ? (sp ? [sp.lat, sp.lng] : [c.lat, c.lng]) : [h.lat, h.lng];
    grossPinMarker = L.marker(startPos, { draggable: true, zIndexOffset: 1000, icon: L.divIcon({ className: "gross-pin", iconSize: [26, 26], iconAnchor: [13, 13] }) }).addTo(grossKarte);
    grossPinMarker.on("dragend", () => { const q = grossPinMarker.getLatLng(); neuePos = { lat: q.lat, lng: q.lng }; document.getElementById("gp-pos").textContent = `${q.lat.toFixed(6)}, ${q.lng.toFixed(6)} (neu)`; });
    document.getElementById("gp-move").textContent = "Verschieben abbrechen";
    showToast("Den schwarzen Punkt ziehen oder die richtige Stelle auf der Karte antippen, dann Speichern.");
  });
  document.getElementById("gp-speichern").addEventListener("click", async () => {
    const alt = state.hydranten.find((x) => x.id === h.id);
    const fehler = document.getElementById("gp-fehler");
    if (!alt || !istAppAdmin()) return;
    const nwRoh = document.getElementById("gp-nw").value.trim().replace(/^H-?/i, "").replace(/[^0-9]/g, "");
    if (document.getElementById("gp-nw").value.trim() && !nwRoh) { fehler.textContent = "Nennweite bitte als Zahl angeben, z. B. H-100."; return; }
    const neu = {
      ...alt,
      bezirk: document.getElementById("gp-bezirk").value.trim(),
      einheit: document.getElementById("gp-einheit").value,
      durchfluss: nwRoh ? `H-${nwRoh}` : "",
      lage: document.getElementById("gp-lage").value.trim(),
      lat: neuePos ? neuePos.lat : alt.lat, lng: neuePos ? neuePos.lng : alt.lng,
      geaendertVon: state.session,
    };
    const geaendert = ["bezirk", "einheit", "durchfluss", "lage", "lat", "lng"].some((k) => neu[k] !== alt[k]);
    if (!geaendert) { showToast("Nichts geändert"); return; }
    const bezirkOderPosition = neu.bezirk !== alt.bezirk || neu.einheit !== alt.einheit || neu.lat !== alt.lat || neu.lng !== alt.lng;
    await saveHydrant(neu);
    if (grossPinMarker) { grossKarte.removeLayer(grossPinMarker); grossPinMarker = null; }
    const m = grossMarker.get(h.id);
    if (grossOhnePosition(alt) && !grossOhnePosition(neu)) grossZeichneMarker(); // Position erfasst: ab jetzt normal, nicht mehr gestrichelt
    else if (m && !grossOhnePosition(neu)) { m.setLatLng([neu.lat, neu.lng]); m.setStyle(grossMarkerStil(neu)); grossMarkerBeschriften(m, neu); }
    else if (m) { m.setStyle(grossMarkerStil(neu)); grossMarkerBeschriften(m, neu); }
    showToast("Gespeichert");
    if (bezirkOderPosition && state.grossBezirke) { clearTimeout(grossBezirkTimer); grossBezirkTimer = setTimeout(grossZeichneBezirke, 50); }
    if (state.grossEinheit !== "alle" && neu.einheit !== state.grossEinheit) grossSchliesse();
    else grossPanelZeigen();
  });
}


function bezirksgrenzenKnopfHTML() {
  if (!kannBezirksgrenzen()) return "";
  const an = bezirksgrenzenAn();
  return `<button type="button" id="btn-bezirksgrenzen" class="btn btn-outline btn-full" aria-pressed="${an}" style="margin-bottom:12px;">${an ? "Bezirksgrenzen ausblenden" : "Bezirksgrenzen einblenden"}</button>`;
}

function holeGebiete() {
  const schluessel = state.hydranten.map((h) => `${h.lat},${h.lng},${h.einheit}`).join("|");
  if (gebieteCache.schluessel !== schluessel) gebieteCache = { schluessel, gebiete: berechneGebiete(state.hydranten) };
  return gebieteCache.gebiete;
}

function zeigeGebiete() {
  if (!leafletMap || state.karteEinheit !== "alle") return;
  let gebiete = [];
  try {
    gebiete = holeGebiete();
  } catch (e) { console.warn("Gebiete nicht berechnet", e); return; } // die Karte muss auch ohne Grenzen funktionieren
  // eigene Ebenen: Flächen unter den Hydranten, Namen darüber, beides nicht antippbar
  leafletMap.createPane("gebiete").style.zIndex = 350;
  const namen = leafletMap.createPane("gebietsnamen");
  namen.style.zIndex = 620;
  namen.style.pointerEvents = "none";
  gebiete.forEach((g) => {
    const farbe = gebietFarbe(g.einheit);
    L.polygon(g.ringe, { pane: "gebiete", interactive: false, color: farbe, weight: 3, opacity: 0.9, fillColor: farbe, fillOpacity: 0.07, smoothFactor: 1.5 }).addTo(leafletMap);
    L.marker(g.mitte, {
      pane: "gebietsnamen", interactive: false, keyboard: false,
      icon: L.divIcon({ className: "gebiet-name", iconSize: [0, 0], html: `<span style="color:${farbe};">${esc(g.einheit)}</span>` }),
    }).addTo(leafletMap);
  });
}

function updateLeafletMarkers(list, neutralModus) {
  if (!leafletMap || !leafletMarkersLayer) return;
  leafletMarkersLayer.clearLayers();

  list
    .filter((h) => typeof h.lat === "number" && typeof h.lng === "number")
    .forEach((h) => {
      // In der Hydrantenkontrolle (neutralModus) wird die Kartenfarbe ebenfalls maskiert, solange
      // der Hydrant seit Rundenstart noch nicht neu geprüft wurde - siehe zeigeNeutralInHk().
      const neutral = neutralModus && zeigeNeutralInHk(h);
      const marker = L.circleMarker([h.lat, h.lng], {
        radius: 8,
        color: !neutral && hatMangelBeiOk(h) ? "#D9A400" : "white", // grün mit gelbem Rand = In Ordnung mit Mangel
        weight: !neutral && hatMangelBeiOk(h) ? 4 : 2,
        fillColor: neutral ? "#D1D5DB" : kartenFarbeFuerHydrant(h),
        fillOpacity: 1,
      }).addTo(leafletMarkersLayer);
      marker.on("click", (e) => {
        if (e && e.originalEvent) L.DomEvent.stopPropagation(e); // verhindert, dass der Klick zusätzlich den Karten-Klick-Handler (z.B. Einsatzplanung) auslöst
        navVor();
        state.grossZurueck = false;
        state.selectedId = h.id;
        state.tab = "detail";
        render();
      });
    });

  if (state.userLoc) {
    L.circleMarker([state.userLoc.lat, state.userLoc.lng], {
      radius: 7, color: "white", weight: 2, fillColor: "#7C3AED", fillOpacity: 1,
    }).addTo(leafletMarkersLayer);
  }

  if (state.session === "Einsatzleitung" && state.einsatzleitungLivePin) {
    const p = state.einsatzleitungLivePin;
    const m = L.circleMarker([p.lat, p.lng], {
      radius: 9, color: "white", weight: 2, fillColor: "#111827", fillOpacity: 1,
    }).addTo(leafletMarkersLayer);
    m.bindTooltip("Einsatzleitung", { permanent: true, direction: "top", offset: [0, -8], className: "einsatzleitung-tooltip" });
  }

  if (state.session === "Einsatzleitung" && state.einsatzplanungPin) {
    const p = state.einsatzplanungPin;
    const m = L.circleMarker([p.lat, p.lng], {
      radius: 9, color: "white", weight: 2, fillColor: "#111827", fillOpacity: 1,
    }).addTo(leafletMarkersLayer);
    m.bindTooltip("Einsatzort", { permanent: true, direction: "top", offset: [0, -8], className: "einsatzleitung-tooltip" });
    if (state.einsatzplanungRadius) {
      L.circle([p.lat, p.lng], { radius: state.einsatzplanungRadius, color: "#111827", weight: 1.5, fillColor: "#111827", fillOpacity: 0.06, interactive: false }).addTo(leafletMarkersLayer);
    }
  }
}

function fitLeafletToList(list, persistAlsMapView = true) {
  if (!leafletMap || typeof L === "undefined") return;
  const pts = list.filter((h) => typeof h.lat === "number" && typeof h.lng === "number");
  if (pts.length === 0) return;

  if (pts.length === 1) {
    leafletMap.setView([pts[0].lat, pts[0].lng], 17);
  } else {
    const bounds = L.latLngBounds(pts.map((h) => [h.lat, h.lng]));
    leafletMap.fitBounds(bounds, { padding: [32, 32], maxZoom: 17 });
  }

  // state.mapView ist die gemerkte Position speziell der Hauptkarte (Reiter "Karte"). Wird diese
  // Funktion für eine der Nebenkarten (Hydrantenkontrolle-Übersicht/aktive Runde) aufgerufen, darf
  // sie state.mapView NICHT mit überschreiben - sonst "vergisst" die Hauptkarte beim nächsten
  // Öffnen ihre eigentlich korrekte Position und zeigt stattdessen die zuletzt von einer Nebenkarte
  // eingepasste (meist völlig andere) Position an.
  if (persistAlsMapView) {
    const c = leafletMap.getCenter();
    state.mapView = { lat: c.lat, lng: c.lng, zoom: leafletMap.getZoom() };
  }
}

/* ---------- Positions-Karte im Formular (GPS + verschiebbarer Marker) ---------- */
function setupPositionPicker(startLat, startLng) {
  const container = document.getElementById("position-map");
  if (!container) return;

  if (typeof L === "undefined") {
    container.innerHTML = `<div class="empty-state" style="padding:24px 12px;">Kartenbibliothek nicht verfügbar (Internetverbindung nötig, danach offline gecacht). Koordinaten können weiterhin manuell eingegeben werden.</div>`;
    return;
  }

  if (positionPickerMap) { positionPickerMap.remove(); positionPickerMap = null; positionPickerMarker = null; }

  const hatStart = typeof startLat === "number" && typeof startLng === "number";
  const center = hatStart ? [startLat, startLng] : (state.mapView ? [state.mapView.lat, state.mapView.lng] : [51.7869, 6.1387]);
  const zoom = hatStart ? 18 : 14;

  // War beim Öffnen bereits eine Position hinterlegt? Dann ist der Marker zum Schutz vor
  // versehentlichem Verschieben zunächst gesperrt - erst ein bewusster Klick auf "Entsperren"
  // erlaubt das Ziehen bzw. Antippen der Karte zum Neupositionieren.
  let positionLocked = hatStart;

  positionPickerMap = L.map(container).setView(center, zoom);
  L.tileLayer(TILE_URL_TEMPLATE, {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>-Mitwirkende',
  }).addTo(positionPickerMap);

  // Einheiten sehen nur die Lage des Hydranten (Marker nicht verschiebbar), solange EINHEITEN_FORM.pinVersetzen aus ist.
  const pinFrei = formFeature("pinVersetzen");
  positionPickerMarker = (pinFrei || hatStart) ? L.marker(center, { draggable: pinFrei && !positionLocked }).addTo(positionPickerMap) : null;

  function uebernehmen(latlng) {
    document.getElementById("f-lat").value = latlng.lat.toFixed(6);
    document.getElementById("f-lng").value = latlng.lng.toFixed(6);
  }

  const lockRow = document.getElementById("position-lock-row");
  function renderLockRow() {
    if (!lockRow) return;
    if (!pinFrei) { lockRow.innerHTML = ""; return; }
    lockRow.innerHTML = positionLocked
      ? `<div class="position-lock-note">🔒 Position gesperrt (bereits gesetzt) <button type="button" id="btn-position-unlock" class="btn btn-ghost" style="padding:4px 10px;font-size:11px;">Entsperren zum Verschieben</button></div>`
      : `<div class="position-lock-note position-lock-note-open">🔓 Position entsperrt – Marker kann gezogen/angetippt werden <button type="button" id="btn-position-lock" class="btn btn-ghost" style="padding:4px 10px;font-size:11px;">Sperren</button></div>`;
    const unlockBtn = document.getElementById("btn-position-unlock");
    if (unlockBtn) unlockBtn.addEventListener("click", () => {
      positionLocked = false;
      if (positionPickerMarker) positionPickerMarker.dragging.enable();
      renderLockRow();
    });
    const lockBtn = document.getElementById("btn-position-lock");
    if (lockBtn) lockBtn.addEventListener("click", () => {
      positionLocked = true;
      if (positionPickerMarker) positionPickerMarker.dragging.disable();
      renderLockRow();
    });
  }
  renderLockRow();

  if (positionPickerMarker && pinFrei) positionPickerMarker.on("dragend", () => uebernehmen(positionPickerMarker.getLatLng()));
  positionPickerMap.on("click", (e) => {
    if (!pinFrei) return;
    if (positionLocked) { showToast("Position ist gesperrt – erst \"Entsperren\" antippen, um sie zu verschieben."); return; }
    positionPickerMarker.setLatLng(e.latlng);
    uebernehmen(e.latlng);
  });

  let eigenDot = null, eigenKreis = null;
  positionPickerMap.on("locationfound", (e) => {
    if (!pinFrei) {
      // Nur den eigenen Standort anzeigen (blauer Punkt), damit man den Hydranten schneller findet. Nichts wird verändert.
      if (eigenDot) { eigenDot.setLatLng(e.latlng); eigenKreis.setLatLng(e.latlng).setRadius(e.accuracy); }
      else {
        eigenKreis = L.circle(e.latlng, { radius: e.accuracy, color: "#1E6FD9", weight: 1, fillColor: "#1E6FD9", fillOpacity: 0.12 }).addTo(positionPickerMap);
        eigenDot = L.circleMarker(e.latlng, { radius: 7, color: "#fff", weight: 2, fillColor: "#1E6FD9", fillOpacity: 1 }).addTo(positionPickerMap);
      }
      const pts = [e.latlng]; if (positionPickerMarker) pts.push(positionPickerMarker.getLatLng());
      positionPickerMap.fitBounds(L.latLngBounds(pts), { padding: [40, 40], maxZoom: 19 });
      showToast(`Dein Standort (±${Math.round(e.accuracy)} m)`);
      return;
    }
    positionPickerMarker.setLatLng(e.latlng);
    positionPickerMap.setView(e.latlng, 18);
    uebernehmen(e.latlng);
    showToast(`GPS-Genauigkeit: ±${Math.round(e.accuracy)} m – bei Bedarf Marker nachjustieren`);
  });
  positionPickerMap.on("locationerror", (e) => showToast("Standort nicht verfügbar: " + e.message));

  setTimeout(() => { if (positionPickerMap) positionPickerMap.invalidateSize(); }, 80);
}

/* ---------- Tabs ---------- */
function filterChipsHTML() {
  const options = [
    { value: "alle", label: "Alle" },
    { value: "ok", label: "In Ordnung" },
    { value: "defekt", label: "Defekt" },
  ];
  const offen = pruefAnzahl();
  if (offen > 0 || (istAppAdmin() && state.zustandFilter === "pruefen")) options.push({ value: "pruefen", label: `Zu prüfen (${offen})` });
  return `
    <div class="filter-chips">
      ${options.map((o) => `<button class="chip chip-${o.value} filter-chip" data-filter="${o.value}" data-active="${state.zustandFilter === o.value}">${o.label}</button>`).join("")}
    </div>`;
}

function bezirkSelectHTML() {
  const bezirke = alleBezirke();
  if (bezirke.length === 0) return "";
  return `
    <select id="bezirk-select" class="bezirk-select">
      <option value="alle" ${state.bezirkFilter === "alle" ? "selected" : ""}>Alle Bezirke</option>
      ${bezirke.map((b) => `<option value="${esc(b)}" ${state.bezirkFilter === b ? "selected" : ""}>Bezirk ${esc(b)}</option>`).join("")}
    </select>`;
}

function karteEinheitSelectHTML() {
  return `
    <select id="karte-einheit-select" class="bezirk-select" style="font-weight:700;">
      <option value="alle" ${state.karteEinheit === "alle" ? "selected" : ""}>Alle Einheiten</option>
      ${EINHEITEN.map((e) => `<option value="${esc(e)}" ${state.karteEinheit === e ? "selected" : ""}>${esc(e)}${e === state.session ? " (eigene)" : ""}</option>`).join("")}
    </select>`;
}

function karteZeigtBezirksfilter() {
  if (state.session === "App-Admin") return true; // App-Admin sieht den Bezirksfilter immer, unabhängig von der gewählten Einheit
  return state.karteEinheit === state.session; // sonst nur bei der eigenen Einheit, nicht bei "Alle" oder fremden Einheiten
}

function filteredListKarte() {
  let list = filteredList();
  if (state.karteEinheit !== "alle") list = list.filter((h) => h.einheit === state.karteEinheit);
  if (state.session === "Einsatzleitung" && state.einsatzplanungPin && state.einsatzplanungRadius) {
    const pin = state.einsatzplanungPin;
    list = list.filter((h) => {
      if (typeof h.lat !== "number" || typeof h.lng !== "number") return false;
      return haversine(pin.lat, pin.lng, h.lat, h.lng) <= state.einsatzplanungRadius;
    });
  }
  // Bewusst immer alphabetisch nach Straße/Hausnummer sortiert, auch wenn durch die Nähe-Funktion
  // bereits ein Standort bekannt ist (die Entfernung wird pro Zeile trotzdem weiter angezeigt).
  return list.slice().sort(vergleicheStrasseHausnummer);
}

function renderEinsatzplanungBlock() {
  if (state.session !== "Einsatzleitung") return "";
  const radien = [100, 200, 300, 500, 1000, 2000];
  if (state.einsatzplanungModus) {
    return `
      <div class="card einsatzplanung-karte">
        📍 Bitte auf die Karte tippen, um den Einsatzort zu setzen.
        <button type="button" id="btn-einsatzplanung-abbrechen" class="btn btn-ghost btn-full" style="margin-top:8px;">Abbrechen</button>
      </div>`;
  }
  if (state.einsatzplanungPin) {
    return `
      <div class="card">
        <div style="font-weight:600;font-size:14px;margin-bottom:8px;">📍 Einsatzplanung aktiv</div>
        <div class="filter-chips">
          <button type="button" class="chip einsatzplanung-radius-chip" data-radius="alle" data-active="${state.einsatzplanungRadius === null}">Alle</button>
          ${radien.map((r) => `<button type="button" class="chip einsatzplanung-radius-chip" data-radius="${r}" data-active="${state.einsatzplanungRadius === r}">${r >= 1000 ? (r / 1000) + " km" : r + " m"}</button>`).join("")}
        </div>
        <div class="btn-row" style="margin-top:8px;">
          <button type="button" id="btn-einsatzplanung-neu" class="btn btn-outline">Neu setzen</button>
          <button type="button" id="btn-einsatzplanung-beenden" class="btn btn-ghost">Beenden</button>
        </div>
      </div>`;
  }
  return `<button type="button" id="btn-einsatzplanung-start" class="btn btn-primary btn-full" style="margin-bottom:12px;">📍 Einsatzplanung</button>`;
}

function renderKarte() {
  const list = filteredListKarte();
  const showBezirk = karteZeigtBezirksfilter();
  return `
    ${karteEinheitSelectHTML()}
    ${showBezirk ? bezirkSelectHTML() : ""}
    ${renderEinsatzplanungBlock()}
    <div class="search-box">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
      <input id="search-input" placeholder="Straße, Lage oder Hydrantennummer suchen…" value="${esc(state.search)}" />
      ${state.search ? `<button type="button" id="search-clear" class="search-clear-btn" aria-label="Suche löschen">✕</button>` : ""}
    </div>
    ${filterChipsHTML()}
    ${bezirksgrenzenKnopfHTML()}
    ${istAppAdmin() ? `<button type="button" id="btn-kartegross-oeffnen" class="btn btn-outline btn-full" style="margin-bottom:12px;">🗺 Große Karte &amp; Bezirke bearbeiten</button>` : ""}
    <div class="card" style="padding:0;overflow:hidden;">
      <div id="leaflet-map"></div>
      <p class="map-note" style="padding:8px 12px 10px;margin:0;">© OpenStreetMap-Mitwirkende${state.karteEinheit === "alle" || bezirksgrenzenAn() ? " · Grenzen ungefähr, aus den Hydranten berechnet" : ""}</p>
    </div>
    ${list.length === 0 ? `<div class="empty-state">Keine Treffer.</div>` : list.map(hydrantRowHTML).join("")}
  `;
}

function renderNaehe() {
  const list = filteredList(true); // Bezirksfilter gilt hier nicht - es zählt allein die Entfernung
  const nearest = list[0];
  let hero;
  if (!state.userLoc) {
    hero = `
      <div class="hero-box hero-kompakt">
        <p style="font-size:13px;opacity:0.9;margin:0 0 10px;">Standort abrufen, um nahegelegene Hydranten zu sehen.</p>
        <button id="btn-locate" class="btn" style="background:white;color:#7A1B15;border-radius:999px;padding:9px 20px;">Standort abrufen</button>
        <p id="loc-error" class="error-text" style="color:#FCA5A5;"></p>
      </div>`;
  } else if (nearest) {
    hero = `
      <div class="hero-box hero-kompakt">
        <div class="hero-zeile">
          <div class="hero-big">${fmtDist(nearest.dist)}</div>
          <div class="hero-sub">nächster Hydrant:<br>${esc(nearest.name)}</div>
        </div>
        <button id="btn-locate" class="btn-ghost btn" style="margin-top:6px;background:transparent;border:none;color:white;text-decoration:underline;font-size:12px;padding:0;">Standort aktualisieren</button>
      </div>
      <div class="card" style="padding:0;overflow:hidden;"><div id="naehe-map" class="naehe-map"></div></div>`;
  } else {
    hero = `<div class="hero-box hero-kompakt"><p style="font-size:14px;margin:0;">Keine Hydranten gefunden.</p></div>`;
  }
  return hero + filterChipsHTML() + (state.userLoc ? (list.length === 0 ? `<div class="empty-state">Keine Treffer für diesen Filter.</div>` : list.map(hydrantRowHTML).join("")) : "");
}

function renderHydrantenkontrolle() {
  return state.hkAktiv ? renderHkAktiv() : renderHkEinstieg();
}

function renderHkEinstieg() {
  const bezirke = alleBezirkeFuerHk();
  const liste = getHkBasisListe();
  const kannNeuAnlegen = canEditStammdaten(state.session);

  return `
    <h2 style="font-weight:600;margin:0 0 4px;">Hydrantenkontrolle</h2>
    <p style="font-size:12px;color:#9CA3AF;margin:0 0 14px;">Bezirk auswählen, dann Kontrollrunde starten.</p>

    <select id="hk-bezirk-select" class="bezirk-select">
      <option value="alle" ${state.hkBezirk === "alle" ? "selected" : ""}>Alle Bezirke</option>
      ${bezirke.map((b) => `<option value="${esc(b)}" ${state.hkBezirk === b ? "selected" : ""}>Bezirk ${esc(b)}</option>`).join("")}
    </select>

    <div class="card" style="padding:0;overflow:hidden;margin-top:2px;">
      <div id="hk-uebersicht-map"></div>
      <p class="map-note" style="padding:8px 12px 10px;margin:0;">
        ${liste.length === 0 ? (isSonderrolle(state.session) ? "Keine Hydranten in dieser Auswahl." : "Keine eigenen Hydranten in dieser Auswahl.") : `${liste.length} Hydrant${liste.length === 1 ? "" : "en"} in dieser Auswahl.`}
      </p>
    </div>

    <button type="button" id="btn-hk-starten" class="btn btn-primary btn-full" style="margin-top:14px;" ${liste.length === 0 ? "disabled" : ""}>Hydrantenkontrolle starten</button>
    ${kannNeuAnlegen ? `<button type="button" id="btn-hk-neu" class="btn btn-outline btn-full" style="margin-top:8px;">+ Neuen Hydranten anlegen</button>` : ""}
  `;
}

function renderHkAktiv() {
  const basis = getHkBasisListe();
  let offenListe = basis.filter((h) => !istHeuteKontrolliert(h));
  const kontrolliertListe = basis.filter((h) => istHeuteKontrolliert(h));

  // Sobald ein Standort vorliegt, werden die noch offenen Hydranten nach Entfernung sortiert -
  // der nächste zuerst. Die Kontrolliert-Liste bleibt bewusst alphabetisch (Straße/Hausnummer).
  if (state.userLoc) offenListe = withDistance(offenListe);

  const liste = state.hkFilter === "kontrolliert" ? kontrolliertListe : offenListe;

  return `
    <button class="back-link" id="btn-hk-zurueck">‹ Bezirksauswahl</button>
    <h2 style="font-weight:600;margin:0 0 4px;">Hydrantenkontrolle${state.hkBezirk !== "alle" ? ` · Bezirk ${esc(state.hkBezirk)}` : ""}</h2>
    <p style="font-size:12px;color:#9CA3AF;margin:0 0 12px;">Hydrant antippen, um ihn direkt zu bearbeiten. Nach dem Speichern geht es automatisch zurück in diese Liste.</p>
    ${state.kontrollStartdatum ? `<p style="font-size:11.5px;color:#9CA3AF;margin:-8px 0 12px;background:#F3F4F6;padding:8px 10px;border-radius:8px;">🔄 Kontrollrunde seit ${esc(state.kontrollStartdatum)} aktiv: Hydranten, die seitdem noch nicht neu geprüft wurden, werden hier neutral ("Nicht kontrolliert") angezeigt statt mit ihrem alten Status.</p>` : ""}

    <div class="filter-chips">
      <button type="button" class="chip hk-filter-chip" data-filter="offen" data-active="${state.hkFilter !== "kontrolliert"}">Offen (${offenListe.length})</button>
      <button type="button" class="chip hk-filter-chip" data-filter="kontrolliert" data-active="${state.hkFilter === "kontrolliert"}">Kontrolliert (${kontrolliertListe.length})</button>
    </div>

    <button type="button" id="btn-hk-standort" class="btn btn-outline btn-full" style="margin-bottom:${state.userLoc ? "4px" : "12px"};">
      ${state.userLoc ? "📍 Standort aktualisieren" : "📍 Meinen Standort verwenden"}
    </button>
    ${state.userLoc ? `<p style="font-size:11px;color:#9CA3AF;margin:0 0 12px;text-align:center;">Offene Hydranten sind nach Entfernung sortiert – der nächste steht oben.</p>` : ""}

    <div class="card" style="padding:0;overflow:hidden;">
      <div id="hk-aktiv-map"></div>
    </div>

    ${liste.length === 0
      ? `<div class="empty-state">${state.hkFilter === "kontrolliert" ? "Noch keine Hydranten in dieser Runde kontrolliert." : "Alle Hydranten dieser Auswahl sind heute schon kontrolliert. 🎉"}</div>`
      : liste.map((h) => hydrantRowHTML(h, { directEdit: true })).join("")
    }
  `;
}

function fieldHTML(id, label, inner) {
  return `<label class="field"><span class="lbl">${label}</span>${inner}</label>`;
}

let formFotoUrl = null; // Object-URL der aktuell im Formular angezeigten Vorschau (wird bei Bedarf freigegeben)
let pendingFotoBlob = undefined; // undefined = unverändert, null = entfernt, Blob = neues Foto
let formLageFotoUrl = null;
let pendingLageFotoBlob = undefined; // undefined = unverändert, null = Löschversuch, Blob = neues/ersetztes Foto
let detailFotoUrl = null; // Object-URL des Fotos in der Detailansicht
let detailLageFotoUrl = null;

function openFotoLightbox(url) {
  const box = document.createElement("div");
  box.className = "foto-lightbox";
  box.innerHTML = `<img src="${url}" alt="Foto Vollansicht" />`;
  box.addEventListener("click", () => box.remove());
  document.body.appendChild(box);
}

/* Formular der Einheiten (Rollen ohne Vollzugriff): Was vorerfasst ist oder nur Vollzugriff braucht, ist ausgeblendet
   bzw. gesperrt. Vollzugriffs-Rollen sehen immer alles. Zum schnellen Wiedereinbauen einfach den Schalter auf true setzen. */
const EINHEITEN_FORM = {
  einheitSichtbar: false,        // Feld "Einheit" (steht schon oben in der Kopfzeile)
  nennweiteEditierbar: false,    // Nennweite (vorerfasst)
  koordinatenSichtbar: false,    // Felder Breiten-/Längengrad (vorerfasst)
  pinVersetzen: false,           // Marker ziehen/antippen und Entsperren-Schalter
  datumEditierbar: false,        // "Letzte Kontrolle" (zählt für die Statistik)
};
const formFeature = (name) => isSonderrolle(state.session) || EINHEITEN_FORM[name];

function renderForm(h) {
  const isEdit = !!h;
  h = h || { id: uid(), name: "", nrAlt: "", nrNeu: "", bezirk: "", einheit: isSonderrolle(state.session) ? "" : state.session, durchfluss: "", lat: "", lng: "", lage: "", zustand: "ok", besonderheiten: "", letzteKontrolle: todayStr() };
  const einheitLocked = !isSonderrolle(state.session);
  const stammdatenLocked = !canEditStammdaten(state.session);
  const lockedAttr = 'disabled style="background:#F4F5F6;color:#6b7280;"';
  const kompakt = !isSonderrolle(state.session);
  const schlank = state.session === "App-Admin"; // verschlankte Anordnung für den Administrator

  if (formFotoUrl) { URL.revokeObjectURL(formFotoUrl); formFotoUrl = null; }
  if (h.foto instanceof Blob) formFotoUrl = URL.createObjectURL(h.foto);
  pendingFotoBlob = undefined;

  if (formLageFotoUrl) { URL.revokeObjectURL(formLageFotoUrl); formLageFotoUrl = null; }
  if (h.lageFoto instanceof Blob) formLageFotoUrl = URL.createObjectURL(h.lageFoto);
  pendingLageFotoBlob = undefined;

  const lageFotoVorhanden = h.lageFoto instanceof Blob;
  const lageFotoDarfAendern = isSonderrolle(state.session) || state.lageFotoFreigegeben;
  const lageFotoDarfAufnehmen = lageFotoDarfAendern;
  const lageFotoDarfLoeschen = lageFotoVorhanden && lageFotoDarfAendern;

  return `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin:0 0 14px;">
      <h2 style="font-weight:600;margin:0;">${isEdit ? "Hydrant bearbeiten" : "Neuen Hydranten erfassen"}</h2>
      ${kompakt && h.bezirk ? `<span style="font-size:12px;color:#6b7280;background:#F4F5F6;border-radius:999px;padding:3px 10px;white-space:nowrap;">Bezirk ${esc(h.bezirk)}</span>` : ""}
    </div>
    <form id="hydrant-form" data-id="${h.id}">
      ${fieldHTML("f-name", "Bezeichnung / Standortname", `<input id="f-name" value="${esc(h.name)}" placeholder="z. B. Marktplatz" ${stammdatenLocked ? lockedAttr : ""} required />`)}
      ${schlank ? `<div class="row-2">` : ""}
      ${!formFeature("einheitSichtbar")
        ? `<input type="hidden" id="f-einheit-value" value="${esc(h.einheit)}" />`
        : fieldHTML("f-einheit", "Einheit", einheitLocked
          ? `<input id="f-einheit" value="${esc(h.einheit)}" disabled style="background:#F4F5F6;color:#6b7280;" /><input type="hidden" id="f-einheit-value" value="${esc(h.einheit)}" />`
          : `<select id="f-einheit">${EINHEITEN.map((e) => `<option value="${esc(e)}" ${h.einheit === e ? "selected" : ""}>${esc(e)}</option>`).join("")}</select>`
        )}
      ${schlank ? `${fieldHTML("f-bezirk", "Bezirk", `<input id="f-bezirk" value="${esc(h.bezirk)}" placeholder="z. B. 34" list="bezirk-vorschlaege" ${stammdatenLocked ? lockedAttr : ""} />`)}</div>` : ""}
      ${formFeature("nennweiteEditierbar")
        ? fieldHTML("f-durchfluss", "Nennweite", `
        <div class="prefix-input">
          <span class="prefix-tag">H-</span>
          <input id="f-durchfluss" value="${esc((h.durchfluss || "").replace(/^H-?/i, ""))}" inputmode="numeric" placeholder="100" />
        </div>
      `)
        : `<input type="hidden" id="f-durchfluss" value="${esc(h.durchfluss || "")}" />`}
      <div class="row-2">
        ${fieldHTML("f-nrneu", "Hydrantennummer (neu)", `<input id="f-nrneu" value="${esc(h.nrNeu)}" placeholder="z. B. 04-112" ${stammdatenLocked ? lockedAttr : ""} />`)}
        ${fieldHTML("f-nralt", "Hydrantennummer (alt)", `<input id="f-nralt" value="${esc(h.nrAlt)}" placeholder="z. B. 112" ${stammdatenLocked ? lockedAttr : ""} />`)}
      </div>
      ${kompakt
        ? `<input type="hidden" id="f-bezirk" value="${esc(h.bezirk)}" />`
        : schlank ? "" : fieldHTML("f-bezirk", "Bezirk", `<input id="f-bezirk" value="${esc(h.bezirk)}" placeholder="z. B. 34" list="bezirk-vorschlaege" ${stammdatenLocked ? lockedAttr : ""} />`)}
      <datalist id="bezirk-vorschlaege">${alleBezirke().map((b) => `<option value="${esc(b)}"></option>`).join("")}</datalist>
      ${kompakt && !formFeature("nennweiteEditierbar") && h.durchfluss ? `<p style="font-size:14px;color:#374151;margin:-4px 0 14px;">Nennweite: <b style="font-size:15px;color:#111827;">${esc(h.durchfluss)}</b></p>` : ""}
      ${stammdatenLocked ? `<p style="font-size:12px;color:#9CA3AF;margin:-8px 0 14px;">🔒 Bezeichnung, Hydrantennummern und Bezirk können nur von Stadtwerke/App-Admin geändert werden.</p>` : ""}
      ${formFeature("koordinatenSichtbar") ? `<div class="row-2">
        ${fieldHTML("f-lat", "Breitengrad (optional)", `<input id="f-lat" value="${esc(h.lat)}" inputmode="decimal" placeholder="50.1109" />`)}
        ${fieldHTML("f-lng", "Längengrad (optional)", `<input id="f-lng" value="${esc(h.lng)}" inputmode="decimal" placeholder="8.6821" />`)}
      </div>` : `<input type="hidden" id="f-lat" value="${esc(h.lat)}" /><input type="hidden" id="f-lng" value="${esc(h.lng)}" />`}
      ${schlank ? `<div style="display:flex;justify-content:flex-end;margin:-2px 0 12px;"><button type="submit" class="btn btn-primary" style="width:auto;margin:0;padding:7px 22px;font-size:14px;">Speichern</button></div>` : ""}
      <div class="field">
        <span class="lbl">${formFeature("pinVersetzen") ? "Position auf der Karte" : "Lage auf der Karte"}</span>
        <div id="position-map"></div>
        ${formFeature("pinVersetzen") ? `<div id="position-lock-row" class="position-lock-row"></div>` : ""}
        <button type="button" id="btn-gps-locate" class="btn btn-outline btn-full" style="margin-top:8px;">${formFeature("pinVersetzen") ? "🎯 GPS-Standort ermitteln" : "🎯 Meinen Standort anzeigen"}</button>
        ${schlank ? "" : `<p style="font-size:11px;color:#9CA3AF;margin-top:6px;">${formFeature("pinVersetzen") ? "GPS ist bauartbedingt oft 3–10 m ungenau – Marker danach exakt auf den Schachtdeckel/Gehweg ziehen oder antippen." : "Der blaue Punkt zeigt deinen aktuellen Standort und hilft, den Hydranten schneller zu finden. Die Position des Hydranten bleibt dabei unverändert."}</p>`}
      </div>
      <input type="hidden" id="f-position-hatte-start" value="${typeof h.lat === "number" && typeof h.lng === "number" ? "1" : "0"}" />
      ${fieldHTML("f-lage", "Lage / Beschreibung", `<textarea id="f-lage" rows="2" placeholder="z. B. Gehweg vor Hausnummer 12, Deckel gelb">${esc(h.lage)}</textarea>`)}
      <div class="field">
        <span class="lbl">Foto zur Lage (bei schwer auffindbaren Hydranten)</span>
        <div class="foto-block foto-block-row">
          <div id="lagefoto-preview" class="foto-preview foto-preview-sm">
            ${formLageFotoUrl ? `<img src="${formLageFotoUrl}" alt="Lage-Foto Vorschau" />` : `<span class="foto-empty">Kein Foto</span>`}
          </div>
          <div class="foto-btns-col">
            <button type="button" id="btn-lagefoto-take" class="btn btn-outline" style="${lageFotoDarfAufnehmen ? "" : "display:none;"}">📷 ${lageFotoVorhanden ? "Ersetzen" : "Aufnehmen"}</button>
            <button type="button" id="btn-lagefoto-remove" class="btn btn-ghost" style="${lageFotoDarfLoeschen ? "" : "display:none;"}">Entfernen</button>
          </div>
          <input type="file" id="f-lagefoto-input" accept="image/*" capture="environment" class="hidden" />
        </div>
        ${!lageFotoDarfAendern ? `<p style="font-size:12px;color:#9CA3AF;margin-top:6px;">🔒 ${lageFotoVorhanden ? "Freigabe wurde zurückgenommen – dieses Foto kann nur noch von Vollzugriffs-Rollen geändert oder gelöscht werden." : "Aufnahme aktuell nicht freigegeben (durch eine Vollzugriffs-Rolle aktivierbar)."}</p>` : ""}
      </div>
      <div class="field"><span class="lbl">Zustand</span>
        <div class="zustand-picker">
          ${ZUSTAENDE.map((z) => `<button type="button" class="zustand-btn zustand-opt" data-val="${z.value}" data-active="${z.value === h.zustand}">${z.label}</button>`).join("")}
        </div>
        <input type="hidden" id="f-zustand" value="${h.zustand}" />
      </div>
      <div id="defekt-optionen" class="field">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <span class="lbl" id="defekt-lbl" style="margin-bottom:0;">${h.zustand === "defekt" ? "Defekt-Art (Mehrfachauswahl möglich)" : "Mängel trotz In Ordnung (Mehrfachauswahl möglich)"}</span>
          <button type="button" id="btn-toggle-defekt" class="btn btn-ghost" style="padding:4px 10px;font-size:11px;">Anzeigen</button>
        </div>
        <div id="defekt-zusammenfassung" style="font-size:12.5px;color:#6b7280;margin-top:4px;">
          ${(() => {
            const ausgewaehlt = DEFEKT_OPTIONEN.filter((opt) => (h.besonderheiten || "").split("\n").map((l) => l.trim()).includes(opt));
            return ausgewaehlt.length > 0 ? `Ausgewählt: ${ausgewaehlt.map(esc).join(", ")}` : "Noch keine Defekt-Art ausgewählt.";
          })()}
        </div>
        <div id="defekt-chips-box" class="defekt-chips" style="display:none;margin-top:8px;">
          ${DEFEKT_OPTIONEN.map((opt) => `
            <label class="defekt-chip" style="${h.zustand !== "defekt" && !istMangelBeiOk(opt) ? "display:none;" : ""}">
              <input type="checkbox" class="defekt-checkbox" value="${esc(opt)}" ${(h.besonderheiten || "").split("\n").map((l) => l.trim()).includes(opt) ? "checked" : ""} />
              ${esc(opt)}
            </label>`).join("")}
        </div>
      </div>
      ${fieldHTML("f-bes", "Besonderheiten / Defekte", `<textarea id="f-bes" rows="${schlank ? 2 : 3}" placeholder="z. B. Kappe schwergängig, Zufahrt eingeschränkt…">${esc(h.besonderheiten)}</textarea>`)}
      <div class="field">
        <span class="lbl">Foto zur Beschädigung</span>
        <div class="foto-block foto-block-row">
          <div id="foto-preview" class="foto-preview foto-preview-sm">
            ${formFotoUrl ? `<img src="${formFotoUrl}" alt="Foto Vorschau" />` : `<span class="foto-empty">Kein Foto</span>`}
          </div>
          <div class="foto-btns-col">
            <button type="button" id="btn-foto-take" class="btn btn-outline">📷 Aufnehmen</button>
            <button type="button" id="btn-foto-remove" class="btn btn-ghost" style="${formFotoUrl ? "" : "display:none;"}">Entfernen</button>
          </div>
          <input type="file" id="f-foto-input" accept="image/*" capture="environment" class="hidden" />
        </div>
      </div>
      ${formFeature("datumEditierbar")
        ? fieldHTML("f-datum", "Letzte Kontrolle", `<input type="date" id="f-datum" value="${esc(todayStr())}" />`) + `<p style="font-size:11px;color:#9CA3AF;margin:-8px 0 14px;">Wird beim Öffnen automatisch auf heute gesetzt (zählt für die Statistik als "kontrolliert") – bei Bedarf manuell änderbar.</p>`
        : `<input type="hidden" id="f-datum" value="${esc(todayStr())}" />`}
      <p id="form-error" class="error-text"></p>
      <div class="btn-row">
        <button type="button" id="btn-cancel-form" class="btn btn-ghost">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>
  `;
}

function renderDetail(h) {
  const dist = state.userLoc ? haversine(state.userLoc.lat, state.userLoc.lng, h.lat, h.lng) : null;
  const editable = canEditHydrant(h, state.session);

  if (detailFotoUrl) { URL.revokeObjectURL(detailFotoUrl); detailFotoUrl = null; }
  if (h.foto instanceof Blob) detailFotoUrl = URL.createObjectURL(h.foto);
  if (detailLageFotoUrl) { URL.revokeObjectURL(detailLageFotoUrl); detailLageFotoUrl = null; }
  if (h.lageFoto instanceof Blob) detailLageFotoUrl = URL.createObjectURL(h.lageFoto);

  const hinweis = pruefHinweis(h);
  return `
    <button class="back-link" id="btn-back">‹ Zurück</button>
    ${hinweis ? `
    <div class="pruef-box">
      <div class="pruef-titel">Ergänzt – bitte prüfen</div>
      <p>${hinweis.felder.map((f) => f === "Nennweite" ? `Nennweite: ${esc(h.durchfluss || "–")}` : esc(f)).join(" · ")}</p>
      <p class="pruef-quelle">${hinweis.quelle ? `Quelle: ${esc(hinweis.quelle)} · ` : ""}ergänzt am ${new Date(hinweis.seit).toLocaleDateString("de-DE")}</p>
      <button type="button" id="btn-geprueft" class="btn btn-outline btn-full">Geprüft</button>
    </div>` : ""}
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;">
        <div>
          <h2 style="margin:0;font-size:17px;font-weight:600;">${esc(h.name)}</h2>
          <p style="margin:2px 0 0;font-size:13px;color:#6b7280;">
            ${h.einheit ? `${esc(h.einheit)} · ` : ""}${h.durchfluss ? `${esc(h.durchfluss)} · ` : ""}${h.nrNeu ? `Nr. ${esc(h.nrNeu)}` : "keine neue Nr."}${h.nrAlt ? ` · alt: ${esc(h.nrAlt)}` : ""}${h.bezirk ? ` · Bezirk ${esc(h.bezirk)}` : ""}
          </p>
        </div>
        <div style="display:flex;flex-direction:column;align-items:flex-end;gap:4px;">
          <span class="pill" style="color:${statusPillFarben(h).color};background:${statusPillFarben(h).bg};">${esc(statusLabel(h))}</span>
          ${hatMangelBeiOk(h) ? mangelPillHTML() : ""}
        </div>
      </div>
      ${dist != null ? `<p style="color:#A72920;font-weight:600;font-size:14px;margin:10px 0 0;">${fmtDist(dist)} von deinem Standort entfernt</p>` : ""}
      <p class="mono" style="margin:8px 0 0;">${typeof h.lat === "number" && typeof h.lng === "number" ? `${h.lat.toFixed(6)}, ${h.lng.toFixed(6)}` : "📍 Keine Koordinaten hinterlegt – über \"Bearbeiten\" → \"Aktuellen Standort verwenden\" ergänzen"}</p>
      ${detailFotoUrl ? `
        <div style="margin-top:12px;">
          <div style="font-size:11px;color:#9CA3AF;margin-bottom:4px;">Foto zur Beschädigung</div>
          <img id="detail-foto-img" src="${detailFotoUrl}" alt="Foto der Beschädigung" class="foto-thumb" />
        </div>` : ""
      }
      <div style="margin-top:12px;">
        <div style="font-size:11px;color:#9CA3AF;">Lage</div>
        <p style="margin:2px 0;font-size:14px;">${esc(h.lage) || "–"}</p>
      </div>
      ${detailLageFotoUrl ? `
        <div style="margin-top:8px;">
          <div style="font-size:11px;color:#9CA3AF;margin-bottom:4px;">Foto zur Lage${!isSonderrolle(state.session) && !state.lageFotoFreigegeben ? ' <span style="color:#9CA3AF;">🔒 nur durch Vollzugriff änderbar</span>' : ""}</div>
          <img id="detail-lagefoto-img" src="${detailLageFotoUrl}" alt="Foto zur Lage" class="foto-thumb" />
        </div>` : ""
      }
      <div style="margin-top:10px;">
        <div style="font-size:11px;color:#9CA3AF;">Besonderheiten / Defekte</div>
        <p style="margin:2px 0;font-size:14px;">${esc(h.besonderheiten) || "Keine Auffälligkeiten"}</p>
      </div>
      <div style="margin-top:10px;">
        <div style="font-size:11px;color:#9CA3AF;">Letzte Kontrolle</div>
        <p style="margin:2px 0;font-size:14px;">
          ${esc(h.letzteKontrolle) || "–"}${h.geaendertVon ? `<span style="color:#A72920;font-weight:600;"> · geändert von: ${esc(h.geaendertVon)}</span>` : ""}
        </p>
      </div>
    </div>
    <div class="btn-row">
      ${editable
        ? `<button id="btn-edit" class="btn btn-outline${canDeleteHydrant(state.session) ? "" : " btn-full"}">Bearbeiten</button>
           ${canDeleteHydrant(state.session) ? `<button id="btn-delete" class="btn btn-outline-danger">Löschen</button>` : ""}`
        : `<div class="readonly-note">🔒 Nur Ansicht – gehört zu ${esc(h.einheit || "einer anderen Einheit")}. Nur Vollzugriffs-Rollen dürfen fremde Hydranten bearbeiten.</div>`
      }
    </div>
  `;
}

function renderDaten() {
  if (state.session === "Stadtwerke" || state.session === "Wehrführung") return renderDatenEingeschraenkt();
  if (state.session === "Einsatzleitung") return renderDatenEinsatzleitung();
  if (state.session === "App-Admin") return renderDatenAppAdmin();
  // Einheiten (kein Vollzugriff)
  return `
    <h2 style="font-weight:600;margin:0 0 4px;">Daten verwalten</h2>
    <p style="font-size:13px;color:#6b7280;margin:0 0 16px;">${state.hydranten.length} Hydranten lokal gespeichert.</p>
    <div class="card">
      <div class="readonly-note">🔒 Excel-Import und -Export sind nur für den App-Admin verfügbar.</div>
    </div>
  `;
}

// App-Admin: Reiter "Daten" ebenfalls in zwei aufklappbare Abschnitte gegliedert - "Daten"
// (Export/Import) und "Funktionen" (Lage-Fotos, Fotoexport, Archiv, Offline-Kacheln). "Alle Daten
// löschen" bleibt bewusst außerhalb der Abschnitte sichtbar, da es eine kritische Aktion ist.
function renderDatenAppAdmin() {
  const datenInhalt = `
    <div class="card" style="box-shadow:none;border:1px solid #e5e7eb;">
      <div style="display:flex;gap:12px;align-items:center;margin-bottom:12px;">
        <div class="hydrant-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg></div>
        <div>
          <div style="font-weight:600;font-size:14px;">Als Excel exportieren</div>
          <div style="font-size:12px;color:#6b7280;">Alle Hydranten als .xlsx-Datei</div>
        </div>
      </div>
      <button id="btn-export" class="btn btn-primary btn-full">Export starten</button>
    </div>
    <div class="card" style="box-shadow:none;border:1px solid #e5e7eb;">
      <div style="display:flex;gap:12px;align-items:center;margin-bottom:12px;">
        <div class="hydrant-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg></div>
        <div>
          <div style="font-weight:600;font-size:14px;">Aus Excel importieren</div>
          <div style="font-size:12px;color:#6b7280;">Spalten: Name, HydrantennummerNeu, HydrantennummerAlt, Nennweite, Bezirk, Breitengrad, Laengengrad, Lage, Zustand, Besonderheiten, LetzteKontrolle</div>
        </div>
      </div>
      <button id="btn-import" class="btn btn-outline btn-full">Datei auswählen</button>
    </div>
    <div class="card" style="box-shadow:none;border:1px solid #e5e7eb;">
      <div style="display:flex;gap:12px;align-items:center;margin-bottom:12px;">
        <div class="hydrant-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg></div>
        <div>
          <div style="font-weight:600;font-size:14px;">Nachtrag importieren</div>
          <div style="font-size:12px;color:#6b7280;">Excel-Datei aus der Erfassungs-App (Position und Nennweite). Ergänzt nur, legt nichts an und löscht nichts.</div>
        </div>
      </div>
      <button id="btn-nachtrag" class="btn btn-outline btn-full">Nachtrag-Datei auswählen</button>
    </div>
  `;

  const funktionenInhalt = `
    <div class="card" style="box-shadow:none;border:1px solid #e5e7eb;">
      <div style="font-weight:600;font-size:14px;margin-bottom:4px;">Lage-Foto-Funktion</div>
      <div style="font-size:12px;color:#6b7280;margin-bottom:12px;">
        Steuert, ob Einheiten selbst ein Foto zur Lage eines Hydranten aufnehmen dürfen (für schwer
        auffindbare Hydranten). Einmal aufgenommen, kann dieses Foto nur noch von Vollzugriffs-Rollen
        geändert oder gelöscht werden – unabhängig von diesem Schalter.
      </div>
      <label style="display:flex;align-items:center;gap:10px;font-size:14px;font-weight:600;color:#374151;">
        <input type="checkbox" id="chk-lagefoto" ${state.lageFotoFreigegeben ? "checked" : ""} style="width:20px;height:20px;accent-color:var(--brand);flex-shrink:0;" />
        Lage-Foto-Aufnahme für Einheiten freigeben
      </label>
    </div>

    <div class="card" style="box-shadow:none;border:1px solid #e5e7eb;">
      <div style="display:flex;gap:12px;align-items:center;margin-bottom:12px;">
        <div class="hydrant-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg></div>
        <div>
          <div style="font-weight:600;font-size:14px;">Fotos exportieren</div>
          <div style="font-size:12px;color:#6b7280;">Alle bisher aufgenommenen Fotos gesammelt als ZIP-Datei, jede Datei benannt nach dem zugehörigen Hydranten. Manuelles Sicherungsnetz, bis ein Server-Upload mit automatischer Zuordnung existiert.</div>
        </div>
      </div>
      <button id="btn-export-fotos" class="btn btn-outline btn-full">Fotos als ZIP herunterladen</button>
    </div>

    <div class="card" style="box-shadow:none;border:1px solid #e5e7eb;">
      <div style="font-weight:600;font-size:14px;margin-bottom:4px;">Jahresarchiv</div>
      <div style="font-size:12px;color:#6b7280;margin-bottom:12px;">
        Am 30.09. eines Jahres legt der Server automatisch einen Datenstand-Snapshot an (ohne Fotos). Von hier aus als Excel-Datei herunterladen und selbst in eurem Archivordner ablegen.
      </div>
      ${state.archivListe.length === 0
        ? `<p style="font-size:13px;color:#9CA3AF;margin:0;">Noch kein Jahresarchiv vorhanden.</p>`
        : state.archivListe.map((a) => `
            <div class="archiv-zeile">
              <div>
                <div style="font-weight:600;font-size:14px;">Jahresarchiv ${a.jahr}</div>
                <div style="font-size:11.5px;color:#9CA3AF;">${a.hydranten.length} Hydranten · erstellt am ${esc(new Date(a.erstelltAm).toLocaleDateString("de-DE"))}</div>
              </div>
              <button type="button" class="btn btn-outline btn-archiv-download" data-jahr="${a.jahr}">Herunterladen</button>
            </div>
          `).join("")
      }
      <button type="button" id="btn-archiv-jetzt" class="btn btn-outline" style="margin-top:10px;">Archiv ${new Date().getFullYear()} jetzt erstellen</button>
    </div>

    <div class="card" style="box-shadow:none;border:1px solid #e5e7eb;">
      <div style="display:flex;gap:12px;align-items:center;margin-bottom:12px;">
        <div class="hydrant-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 6v16l7-4 8 4 7-4V2l-7 4-8-4-7 4z"/><path d="M8 2v16"/><path d="M16 6v16"/></svg></div>
        <div>
          <div style="font-weight:600;font-size:14px;">Kartenkacheln für Offline-Nutzung</div>
          <div style="font-size:12px;color:#6b7280;">Lädt Straßenkarten-Kacheln rund um eure Hydranten herunter (Zoomstufen ${OFFLINE_ZOOM_MIN}–${OFFLINE_ZOOM_MAX}), damit die Karte im Einsatz auch ohne Netz funktioniert. Einmalig mit Internetverbindung nötig, kann je nach Gebiet einige Minuten dauern.</div>
        </div>
      </div>
      <button id="btn-download-tiles" class="btn btn-primary btn-full">Kacheln jetzt herunterladen</button>
      <div id="tile-download-status" style="font-size:12px;color:#6b7280;margin-top:8px;"></div>
    </div>
  `;

  return `
    <h2 style="font-weight:600;margin:0 0 4px;">Daten verwalten</h2>
    <p style="font-size:13px;color:#6b7280;margin:0 0 16px;">${state.hydranten.length} Hydranten lokal gespeichert. Abschnitt antippen zum Auf-/Zuklappen.</p>

    <div style="margin-bottom:12px;">
    <div class="card" id="praesenz-karte" style="box-shadow:none;border:1px solid #e5e7eb;margin-bottom:12px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <div style="font-weight:600;font-size:14px;">🟢 Gerade online</div>
        <button type="button" id="btn-praesenz-neu" class="btn btn-outline" style="padding:4px 10px;font-size:12px;">Aktualisieren</button>
      </div>
      <div id="praesenz-inhalt" style="font-size:13px;color:#6b7280;margin-top:8px;">Lädt…</div>
      <div style="font-size:11px;color:#9CA3AF;margin-top:6px;line-height:1.4;">Gezählt werden Geräte mit geöffneter App in den letzten 2–3 Minuten. Alle Kameraden einer Einheit nutzen denselben Zugang, einzelne Personen sind daher nicht erkennbar. Namen werden nicht gespeichert.</div>
    </div>
    <div class="card" style="box-shadow:none;border:1px solid #e5e7eb;">
      <div style="display:flex;gap:12px;align-items:center;margin-bottom:12px;">
        <div class="hydrant-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg></div>
        <div>
          <div style="font-weight:600;font-size:14px;">Nachträge der Helfer</div>
          <div style="font-size:12px;color:#6b7280;">Holt alle neu erfassten Positionen und Nennweiten vom Server. Es werden nur leere Felder ergänzt, Abweichungen werden extra abgefragt.</div>
        </div>
      </div>
      <button id="btn-helfer-nachtrag" class="btn btn-outline btn-full">Offene Nachträge abholen</button>
    </div>
    <div class="card" id="links-karte" style="box-shadow:none;border:1px solid #e5e7eb;margin-top:12px;">
      <div style="display:flex;gap:12px;align-items:center;margin-bottom:12px;">
        <div class="hydrant-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></svg></div>
        <div>
          <div style="font-weight:600;font-size:14px;">Apps weitergeben</div>
          <div style="font-size:12px;color:#6b7280;">Links zu den Apps per Mail oder Messenger verschicken.</div>
        </div>
      </div>
      <button id="btn-haupt-link" class="btn btn-outline btn-full">Link zur Hydranten-App teilen</button>
      <button id="btn-install-link" class="btn btn-outline btn-full" style="margin-top:8px;">Installations-Link mit Anleitung teilen</button>
      <button id="btn-erfassung-link" class="btn btn-outline btn-full" style="margin-top:8px;">Link zur Erfassungs-App teilen</button>
      <div style="font-size:11px;color:#9CA3AF;margin-top:6px;line-height:1.4;">Passwörter werden nicht mitgesendet. Gib sie separat weiter.</div>
    </div>
    </div>
    ${statistikAbschnittHTML("adminDaten", "📁 Daten", null, datenInhalt)}
    ${statistikAbschnittHTML("adminFunktionen", "⚙️ Funktionen", null, funktionenInhalt)}

    <p style="font-size:11px;color:#9CA3AF;line-height:1.5;margin-top:14px;">
      Alle Daten liegen auf dem Server und werden auf jedem Gerät zwischengespeichert. Ohne Internet
      arbeitest du normal weiter, Änderungen werden später automatisch übertragen.
    </p>

    <button type="button" id="btn-helfer-oeffnen" class="info-link-row" style="border-radius:12px;box-shadow:0 1px 3px rgba(0,0,0,0.05);margin-top:14px;">
      <span>📍 Erfassungen der Helfer</span><span class="info-link-chevron">›</span>
    </button>

    <button type="button" id="btn-kartegross-oeffnen" class="info-link-row" style="border-radius:12px;box-shadow:0 1px 3px rgba(0,0,0,0.05);margin-top:6px;">
      <span>🗺 Große Karte &amp; Bezirke bearbeiten</span><span class="info-link-chevron">›</span>
    </button>

    <button type="button" id="btn-los-oeffnen" class="info-link-row" style="border-radius:12px;box-shadow:0 1px 3px rgba(0,0,0,0.05);margin-top:6px;">
      <span>🎟 Bezirkslosung &amp; QR-Codes</span><span class="info-link-chevron">›</span>
    </button>

    <button type="button" id="btn-konten-oeffnen" class="info-link-row" style="border-radius:12px;box-shadow:0 1px 3px rgba(0,0,0,0.05);margin-top:6px;">
      <span>👥 Konten &amp; Passwörter</span><span class="info-link-chevron">›</span>
    </button>

    <button type="button" id="btn-daten-loeschen-oeffnen" class="info-link-row" style="border-radius:12px;box-shadow:0 1px 3px rgba(0,0,0,0.05);margin-top:6px;color:#C22E2E;">
      <span>⚠️ Alle Daten löschen</span><span class="info-link-chevron">›</span>
    </button>
  `;
}

/* ---------- Konten (App-Admin) ---------- */
// Zufälliges, gut lesbares Passwort: 4 Gruppen à 4 Zeichen (ohne leicht verwechselbare Zeichen wie 0/O und 1/l/I)
function erzeugePasswort() {
  const alphabet = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const grenze = 256 - (256 % alphabet.length); // Werte darüber werden verworfen, damit jedes Zeichen gleich wahrscheinlich ist
  const zeichen = [];
  while (zeichen.length < 16) {
    const buf = new Uint8Array(32);
    crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length && zeichen.length < 16; i++) {
      if (buf[i] < grenze) zeichen.push(alphabet[buf[i] % alphabet.length]);
    }
  }
  return [0, 4, 8, 12].map((i) => zeichen.slice(i, i + 4).join("")).join("-");
}

async function textKopieren(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (e) {}
  try {
    const ta = document.createElement("textarea");
    ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch (e) { return false; }
}

// Zeigt Benutzername und Passwort EINMAL an (nach Anlegen oder Neuvergabe). Das Passwort wird nirgends
// gespeichert und ist danach nicht mehr abrufbar - wer es vergisst, bekommt ein neues.
function zeigeZugangsdaten(rolle, benutzername, passwort) {
  const link = location.origin;
  const overlay = document.createElement("div");
  overlay.className = "janein-overlay";
  overlay.innerHTML = `
    <div class="janein-box" style="max-width:360px;">
      <p class="janein-frage" style="font-weight:600;margin-bottom:10px;">Zugangsdaten für ${esc(rolle)}</p>
      <div class="zugang-zeile"><span class="zugang-label">Benutzername</span><code class="zugang-wert">${esc(benutzername)}</code></div>
      <div class="zugang-zeile"><span class="zugang-label">Passwort</span><code class="zugang-wert zugang-pw">${esc(passwort)}</code></div>
      <p style="font-size:12px;color:#B45309;background:#FFFBEB;border-radius:8px;padding:8px 10px;margin:12px 0;line-height:1.5;">Das Passwort wird nur jetzt angezeigt und ist danach nicht mehr abrufbar. Bitte jetzt kopieren und weitergeben.</p>
      <div class="janein-btns">
        <button type="button" class="btn btn-outline zugang-kopieren">Kopieren</button>
        <button type="button" class="btn btn-primary zugang-fertig">Fertig</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  overlay.querySelector(".zugang-kopieren").addEventListener("click", async () => {
    const ok = await textKopieren(`Hydranten-App\nLink: ${link}\nBenutzername: ${benutzername}\nPasswort: ${passwort}`);
    showToast(ok ? "Zugangsdaten kopiert" : "Kopieren nicht möglich - bitte abschreiben");
  });
  overlay.querySelector(".zugang-fertig").addEventListener("click", () => overlay.remove());
}

async function kontenAufruf(body) {
  const { data, error } = await sb.functions.invoke("konten-verwalten", { body });
  if (error) {
    let msg = "Server nicht erreichbar";
    try { const j = await error.context.json(); if (j && j.fehler) msg = j.fehler; } catch (e) {}
    throw new Error(msg);
  }
  return data;
}

function renderKonten() {
  const k = state.konten;
  let inhalt;
  if (state.kontenFehler) {
    inhalt = `<p class="error-text">${esc(state.kontenFehler)}</p><button class="btn btn-full" id="btn-konten-neu-laden">Erneut laden</button>`;
  } else if (!k) {
    inhalt = `<p style="color:#6B7280;">Konten werden geladen …</p>`;
  } else {
    const zeilen = k.konten.map((x) => `
      <div class="konto-zeile" style="background:#fff;border-radius:12px;padding:10px 12px;margin-bottom:8px;box-shadow:0 1px 3px rgba(0,0,0,0.05);">
        <div style="font-weight:600;">${esc(x.rolle)}</div>
        <div style="font-size:12px;color:#6B7280;margin-bottom:6px;">Benutzername: <code>${esc(x.benutzername)}</code></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-sm btn-primary konto-gen-btn" data-uid="${esc(x.user_id)}" data-rolle="${esc(x.rolle)}" data-name="${esc(x.benutzername)}">Neues Passwort erzeugen</button>
          <button type="button" class="btn btn-sm konto-pw-btn" data-uid="${esc(x.user_id)}" data-rolle="${esc(x.rolle)}">Eigenes Passwort setzen</button>
        </div>
      </div>`).join("");
    const opts = k.ohne_konto.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join("");
    const neu = k.ohne_konto.length === 0 ? `<p style="color:#6B7280;">Alle Rollen haben bereits ein Konto.</p>` : `
      <div class="field"><span class="lbl">Rolle / Einheit</span>
        <select id="konto-rolle">${opts}</select></div>
      <div class="field" style="margin-top:8px;"><span class="lbl">Benutzername (Beispiel: lz-kleve)</span>
        <input type="text" id="konto-name" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off" /></div>
      <div class="field" style="margin-top:8px;"><span class="lbl">Passwort (mind. 12 Zeichen)</span>
        <input type="password" id="konto-pass" autocomplete="new-password" />
        <button type="button" class="btn btn-sm" id="btn-konto-pw-erzeugen" style="margin-top:6px;">Passwort erzeugen</button></div>
      <p id="konto-fehler" class="error-text"></p>
      <button class="btn btn-primary btn-full" id="btn-konto-anlegen">Konto anlegen</button>`;
    inhalt = `
      <h3 style="margin:12px 0 8px;">Bestehende Konten</h3>${zeilen || "<p style='color:#6B7280;'>Noch keine Konten.</p>"}
      <h3 style="margin:16px 0 8px;">Neues Konto</h3>${neu}
      <p style="font-size:11px;color:#9CA3AF;line-height:1.5;margin-top:14px;">Passwörter werden nirgends gespeichert und lassen sich nicht nachlesen. Ein neu erzeugtes Passwort wird nur einmal angezeigt. Intern lautet die Anmeldeadresse <code>benutzername@${LOGIN_DOMAIN}</code>.</p>`;
  }
  return `
    <button class="back-link" id="btn-konten-back">‹ Zurück</button>
    <h2 style="font-weight:600;margin:0 0 4px;">👥 Konten &amp; Passwörter</h2>
    ${inhalt}`;
}

/* ---------- Erfassungen der Helfer (nur App-Admin): wer hat wann welchen Hydranten erfasst ---------- */
const HELFER_STATUS = { offen: "offen", uebernommen: "übernommen", verworfen: "verworfen" };
async function ladeHelferUebersicht() {
  try {
    if (!sb || !navigator.onLine) throw new Error("Dafür ist eine Internetverbindung nötig");
    const alle = [];
    for (let von = 0; ; von += 1000) {
      const { data, error } = await sb.from("nachtrag").select("*").order("erfasst_am", { ascending: false }).range(von, von + 999);
      if (error) throw error;
      alle.push(...data);
      if (data.length < 1000) break;
    }
    state.helferDaten = alle; state.helferFehler = null;
  } catch (e) { state.helferFehler = e.message || "Konnte nicht geladen werden"; }
  if (state.tab === "helfer") render();
}
function helferGefiltert() {
  return (state.helferDaten || []).filter((r) => (!state.helferFilterName || r.helfer === state.helferFilterName) && (!state.helferFilterStatus || r.status === state.helferFilterStatus));
}
/* ---------- Bezirkslosung (nur App-Admin) ----------
   Es wird nichts gespeichert (Datenschutz): Jahr eintragen, QR-Codes und eine leere Papierliste drucken.
   Die Namen werden ausschließlich auf Papier eingetragen. Der QR-Code öffnet beim Scannen die kleine eigene Seite
   /los/ (nicht die App) mit dem hochgeladenen Bild und der Bezirkszahl. Das Bild liegt öffentlich im Bucket "bezirkslosung". */
const losBildUrl = (ext) => SUPABASE_URL + "/storage/v1/object/public/bezirkslosung/bild." + (ext || "jpg");
/* Bild verkleinern. Hat es transparente Stellen (z. B. ein Logo), bleibt es als PNG erhalten - sonst würde
   die Umwandlung in JPEG die Transparenz schwarz machen. Fotos werden als JPEG gespeichert. */
function losBildVerkleinern(datei, maxSeite) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(datei), img = new Image();
    img.onload = () => {
      const f = Math.min(1, maxSeite / Math.max(img.width, img.height));
      const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(img.width * f)); c.height = Math.max(1, Math.round(img.height * f));
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      let transparent = false;
      try {
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        for (let i = 3; i < d.length; i += 4 * 97) if (d[i] < 250) { transparent = true; break; }
      } catch (e) {}
      const ext = transparent ? "png" : "jpg";
      c.toBlob((b) => (b ? resolve({ blob: b, ext }) : reject(new Error("Bild konnte nicht umgewandelt werden"))), transparent ? "image/png" : "image/jpeg", 0.88);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Bild konnte nicht gelesen werden (Format?)")); };
    img.src = url;
  });
}
const LOS_EINHEIT = "LZ Kleve";
function bezirkVergleich(a, b) { return String(a).localeCompare(String(b), "de", { numeric: true }); }
function losBezirke() {
  const set = new Set(state.hydranten.filter((h) => h.einheit === LOS_EINHEIT).map((h) => (h.bezirk || "").trim()).filter((b) => /^\d+$/.test(b)));
  return Array.from(set).sort(bezirkVergleich);
}
function renderLosung() {
  const n = losBezirke().length;
  return `
    <button class="back-link" id="btn-los-back">‹ Zurück</button>
    <h2 style="font-weight:600;margin:0 0 4px;">🎟 Bezirkslosung ${esc(LOS_EINHEIT)}</h2>
    <p style="font-size:12px;color:#6B7280;margin:0 0 18px;">Nur für den Administrator sichtbar. Namen werden nicht gespeichert.</p>
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:20px;">
      <label for="los-jahr" style="font-weight:700;font-size:20px;">Jahr</label>
      <input type="number" id="los-jahr" value="${esc(state.losJahr)}" min="2000" max="2100" style="width:150px;font-size:26px;font-weight:700;text-align:center;padding:8px;" />
    </div>
    <h3 style="font-size:14px;margin:0 0 8px;">Bild für die Anzeige beim Scannen</h3>
    <div id="los-bild-box" style="background:#fff;border-radius:12px;padding:10px;margin-bottom:20px;box-shadow:0 1px 3px rgba(0,0,0,0.05);">
      <img id="los-bild-vorschau" src="${losBildUrl("png")}?t=${state.losBildT || 0}" alt="" style="width:100%;max-height:180px;object-fit:contain;background:#1b1f27;border-radius:8px;display:block;" onerror="if(!this.dataset.jpg){this.dataset.jpg=1;this.src='${losBildUrl("jpg")}?t=${state.losBildT || 0}';}else{this.style.display='none';document.getElementById('los-bild-leer').style.display='block';}" />
      <p id="los-bild-leer" style="display:none;font-size:13px;color:#6B7280;margin:0;">Noch kein Bild hochgeladen.</p>
      <input type="file" id="los-bild-file" accept="image/*" class="hidden" />
      <div style="display:flex;gap:8px;margin-top:10px;">
        <button type="button" id="btn-los-bild" class="btn btn-outline" style="flex:1;">📷 Bild hochladen</button>
        <button type="button" id="btn-los-bild-weg" class="btn btn-ghost" style="flex:0 0 auto;">Entfernen</button>
      </div>
      <a href="/los/?b=24&j=${esc(state.losJahr)}" target="_blank" rel="noopener" style="display:inline-block;margin-top:8px;font-size:13px;">Vorschau der Anzeige öffnen</a>
    </div>
    <button type="button" id="btn-los-qr-druck" class="btn btn-primary btn-full" ${n ? "" : "disabled"}>🖨 ${n} QR-Codes drucken</button>
    <button type="button" id="btn-los-liste-druck" class="btn btn-outline btn-full" style="margin-top:8px;" ${n ? "" : "disabled"}>🖨 Leere Liste für die Namen drucken</button>
    <p style="font-size:11px;color:#9CA3AF;margin:10px 0 0;line-height:1.5;">Alle Bezirke von ${esc(LOS_EINHEIT)} werden automatisch übernommen. Auf den Karten steht kein Bezirk, erst der Scan öffnet die Anzeige mit der Zahl. Die Reihenfolge wird beim Drucken gemischt.</p>
  `;
}
function losDruck(html) {
  let el = document.getElementById("los-druck");
  if (!el) { el = document.createElement("div"); el.id = "los-druck"; document.body.appendChild(el); }
  el.innerHTML = html;
  document.body.classList.add("los-druck-aktiv");
  const aufraeumen = () => { document.body.classList.remove("los-druck-aktiv"); el.innerHTML = ""; window.removeEventListener("afterprint", aufraeumen); };
  window.addEventListener("afterprint", aufraeumen);
  window.print();
}
function losQrDrucken() {
  const jahr = state.losJahr;
  if (typeof erzeugeQrMatrix !== "function") { showToast("QR-Erzeugung nicht verfügbar"); return; }
  const liste = losBezirke();
  for (let i = liste.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [liste[i], liste[j]] = [liste[j], liste[i]]; }
  const karten = liste.map((b) => `
    <div class="los-karte">
      ${erzeugeQrMatrix(`${location.origin}/los/?b=${encodeURIComponent(b)}&j=${encodeURIComponent(jahr)}`).svg(190)}
      <div class="los-karte-einheit">Bezirkslosung ${esc(jahr)} · ${esc(LOS_EINHEIT)}</div>
    </div>`).join("");
  losDruck(`<div class="los-raster">${karten}</div>`);
}
function losListeDrucken() {
  const jahr = state.losJahr;
  const zeilen = losBezirke().map((b) => `<tr><td style="width:90px;">Bezirk ${esc(b)}</td><td style="height:30px;"></td></tr>`).join("");
  losDruck(`<h1 style="font-size:18px;margin:0 0 10px;">Bezirkslosung ${esc(jahr)} – ${esc(LOS_EINHEIT)}</h1>
    <table class="druck-tabelle"><thead><tr><th>Bezirk</th><th>Gezogen von</th></tr></thead><tbody>${zeilen}</tbody></table>`);
}
function setupLosungHandlers() {
  const $ = (id) => document.getElementById(id);
  $("btn-los-back").addEventListener("click", navZurueck);
  $("los-jahr").addEventListener("change", (e) => {
    const j = parseInt(e.target.value, 10);
    if (j >= 2000 && j <= 2100) state.losJahr = j; else e.target.value = state.losJahr;
  });
  const bildFile = $("los-bild-file");
  $("btn-los-bild").addEventListener("click", () => bildFile.click());
  bildFile.addEventListener("change", async () => {
    const f = bildFile.files[0]; bildFile.value = "";
    if (!f) return;
    try {
      const { blob, ext } = await losBildVerkleinern(f, 1600);
      const { error } = await sb.storage.from("bezirkslosung").upload("bild." + ext, blob, { upsert: true, contentType: ext === "png" ? "image/png" : "image/jpeg", cacheControl: "60" });
      if (error) throw error;
      await sb.storage.from("bezirkslosung").remove(["bild." + (ext === "png" ? "jpg" : "png")]);
      state.losBildT = Date.now(); showToast("Bild hochgeladen"); render();
    } catch (e) { showToast("Hochladen nicht möglich: " + (e.message || e)); }
  });
  $("btn-los-bild-weg").addEventListener("click", async () => {
    if (!confirm("Bild wirklich entfernen?")) return;
    const { error } = await sb.storage.from("bezirkslosung").remove(["bild.jpg", "bild.png"]);
    if (error) { showToast("Entfernen nicht möglich: " + (error.message || error)); return; }
    state.losBildT = Date.now(); showToast("Bild entfernt"); render();
  });
  $("btn-los-qr-druck").addEventListener("click", losQrDrucken);
  $("btn-los-liste-druck").addEventListener("click", losListeDrucken);
}

function renderHelferUebersicht() {
  let inhalt;
  if (state.helferFehler) {
    inhalt = `<p class="error-text">${esc(state.helferFehler)}</p><button class="btn btn-full" id="btn-helfer-neu-laden">Erneut laden</button>`;
  } else if (!state.helferDaten) {
    inhalt = `<p style="color:#6B7280;">Wird geladen …</p>`;
  } else if (state.helferDaten.length === 0) {
    inhalt = `<p style="color:#6B7280;">Noch keine Erfassungen von Helfern.</p>`;
  } else {
    const daten = state.helferDaten;
    const namen = [...new Set(daten.map((r) => r.helfer))].sort((a, b) => a.localeCompare(b, "de"));
    const proHelfer = namen.map((n) => ({ n, c: daten.filter((r) => r.helfer === n).length }));
    const liste = helferGefiltert();
    const zeigen = liste.slice(0, 300);
    const fmt = (iso) => { const d = new Date(iso); return d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" }) + " " + d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" }); };
    const farbe = { offen: "#B45309;background:#FFFBEB", uebernommen: "#166534;background:#ECFDF3", verworfen: "#6B7280;background:#F3F4F6" };
    inhalt = `
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin:8px 0 12px;">
        ${proHelfer.map((x) => `<span style="font-size:12px;background:#fff;border-radius:999px;padding:4px 10px;box-shadow:0 1px 3px rgba(0,0,0,0.06);">${esc(x.n)}: <b>${x.c}</b></span>`).join("")}
        <span style="font-size:12px;background:#fff;border-radius:999px;padding:4px 10px;box-shadow:0 1px 3px rgba(0,0,0,0.06);">Gesamt: <b>${daten.length}</b></span>
      </div>
      <div style="display:flex;gap:8px;margin-bottom:10px;">
        <select id="helfer-filter-name" style="flex:1"><option value="">Alle Helfer</option>${namen.map((n) => `<option ${state.helferFilterName === n ? "selected" : ""}>${esc(n)}</option>`).join("")}</select>
        <select id="helfer-filter-status" style="flex:1"><option value="">Alle Status</option>${Object.entries(HELFER_STATUS).map(([k, v]) => `<option value="${k}" ${state.helferFilterStatus === k ? "selected" : ""}>${v}</option>`).join("")}</select>
      </div>
      ${zeigen.map((r) => `
        <div style="background:#fff;border-radius:12px;padding:10px 12px;margin-bottom:8px;box-shadow:0 1px 3px rgba(0,0,0,0.05);">
          <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start;">
            <div style="font-weight:600;min-width:0;overflow-wrap:anywhere;">${esc(r.name)}</div>
            <span style="font-size:11px;border-radius:999px;padding:2px 8px;white-space:nowrap;color:${farbe[r.status] || farbe.offen};">${esc(HELFER_STATUS[r.status] || r.status)}</span>
          </div>
          <div style="font-size:12px;color:#6B7280;margin-top:2px;">${r.nr_neu ? "Nr. " + esc(r.nr_neu) : "keine neue Nr."}${r.nr_alt ? " (alt: " + esc(r.nr_alt) + ")" : ""}${r.einheit ? " · " + esc(r.einheit) : ""}${r.bezirk ? " · Bez. " + esc(r.bezirk) : ""}</div>
          <div style="font-size:13px;margin-top:4px;"><b>${esc(r.helfer)}</b> · ${esc(fmt(r.erfasst_am))}</div>
          <div style="font-size:12px;color:#374151;margin-top:2px;">${r.lat !== null ? `Position ${Number(r.lat).toFixed(6)}, ${Number(r.lng).toFixed(6)}${r.genauigkeit_m !== null ? ` (±${Math.round(r.genauigkeit_m)} m)` : " (per Pin)"}` : "keine Position"} · ${r.nennweite ? esc(r.nennweite) : "keine Nennweite"}</div>
        </div>`).join("")}
      ${liste.length > zeigen.length ? `<p style="font-size:12px;color:#6B7280;">${liste.length - zeigen.length} weitere nicht angezeigt. Filter eingrenzen oder als Excel exportieren.</p>` : ""}
      ${liste.length === 0 ? `<p style="color:#6B7280;">Nichts in dieser Auswahl.</p>` : ""}
      <button class="btn btn-outline btn-full" id="btn-helfer-export" style="margin-top:6px;">Auswahl als Excel exportieren (${liste.length})</button>`;
  }
  return `
    <button class="back-link" id="btn-helfer-back">‹ Zurück</button>
    <h2 style="font-weight:600;margin:0 0 4px;">📍 Erfassungen der Helfer</h2>
    <p style="font-size:12px;color:#6B7280;margin:0 0 4px;">Wer hat wann welchen Hydranten erfasst, und was ist schon in die Hauptdaten übernommen.</p>
    ${inhalt}`;
}
function setupHelferHandlers() {
  const back = document.getElementById("btn-helfer-back");
  if (back) back.addEventListener("click", navZurueck);
  if (!state.helferDaten && !state.helferFehler) { ladeHelferUebersicht(); return; }
  const neu = document.getElementById("btn-helfer-neu-laden");
  if (neu) neu.addEventListener("click", () => { state.helferDaten = null; state.helferFehler = null; render(); });
  const fn = document.getElementById("helfer-filter-name");
  if (fn) fn.addEventListener("change", (e) => { state.helferFilterName = e.target.value; render(); });
  const fs = document.getElementById("helfer-filter-status");
  if (fs) fs.addEventListener("change", (e) => { state.helferFilterStatus = e.target.value; render(); });
  const ex = document.getElementById("btn-helfer-export");
  if (ex) ex.addEventListener("click", () => {
    if (typeof XLSX === "undefined") { showToast("Excel-Bibliothek nicht verfügbar"); return; }
    const rows = helferGefiltert().map((r) => ({
      Name: r.name, HydrantennummerNeu: r.nr_neu, HydrantennummerAlt: r.nr_alt, Einheit: r.einheit, Bezirk: r.bezirk,
      Helfer: r.helfer, Erfasst_am: r.erfasst_am, Nennweite: r.nennweite, Breitengrad: r.lat, Laengengrad: r.lng,
      Genauigkeit_m: r.genauigkeit_m === null ? "" : Math.round(r.genauigkeit_m), Status: HELFER_STATUS[r.status] || r.status,
    }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), "Erfassungen");
    XLSX.writeFile(wb, `erfassungen-der-helfer-${todayStr()}.xlsx`);
  });
}

async function ladeKonten() {
  try {
    state.kontenFehler = null;
    state.konten = await kontenAufruf({ aktion: "liste" });
  } catch (e) { state.kontenFehler = e.message; }
  if (state.tab === "konten") render();
}

function setupKontenHandlers() {
  const back = document.getElementById("btn-konten-back");
  if (back) back.addEventListener("click", navZurueck);
  if (!state.konten && !state.kontenFehler) { ladeKonten(); return; }
  const neuLaden = document.getElementById("btn-konten-neu-laden");
  if (neuLaden) neuLaden.addEventListener("click", () => { state.konten = null; state.kontenFehler = null; render(); });

  const pwErzeugen = document.getElementById("btn-konto-pw-erzeugen");
  if (pwErzeugen) pwErzeugen.addEventListener("click", () => {
    const feld = document.getElementById("konto-pass");
    feld.value = erzeugePasswort();
    feld.type = "text"; // sichtbar, damit es vor dem Anlegen kopiert oder notiert werden kann
  });

  document.querySelectorAll(".konto-gen-btn").forEach((b) => b.addEventListener("click", () => {
    zeigeJaNeinDialog(`Neues Passwort für ${b.dataset.rolle} erzeugen? Das bisherige Passwort gilt dann nicht mehr.`, async () => {
      const pw = erzeugePasswort();
      try {
        await kontenAufruf({ aktion: "passwort_setzen", user_id: b.dataset.uid, passwort: pw });
        zeigeZugangsdaten(b.dataset.rolle, b.dataset.name, pw);
      } catch (e) { alert(e.message); }
    });
  }));

  const anlegen = document.getElementById("btn-konto-anlegen");
  if (anlegen) anlegen.addEventListener("click", async () => {
    const errEl = document.getElementById("konto-fehler");
    const rolle = document.getElementById("konto-rolle").value;
    const benutzername = document.getElementById("konto-name").value.trim().toLowerCase();
    const passwort = document.getElementById("konto-pass").value;
    if (passwort.length < 12) { errEl.textContent = "Passwort muss mindestens 12 Zeichen haben."; return; }
    anlegen.disabled = true;
    try {
      await kontenAufruf({ aktion: "anlegen", rolle, benutzername, passwort });
      showToast(`Konto für ${rolle} angelegt`);
      state.konten = null;
      render();
      zeigeZugangsdaten(rolle, benutzername, passwort);
    } catch (e) { errEl.textContent = e.message; anlegen.disabled = false; }
  });

  document.querySelectorAll(".konto-pw-btn").forEach((b) => b.addEventListener("click", async () => {
    const pw = prompt(`Neues Passwort für ${b.dataset.rolle} (mind. 12 Zeichen):`);
    if (pw === null) return;
    if (pw.length < 12) { alert("Passwort muss mindestens 12 Zeichen haben."); return; }
    try {
      await kontenAufruf({ aktion: "passwort_setzen", user_id: b.dataset.uid, passwort: pw });
      showToast("Passwort geändert");
    } catch (e) { alert(e.message); }
  }));
}

// Eigene, bewusst separate Unterseite für die kritische Löschfunktion - mit Texteingabe-
// Bestätigung zusätzlich zur normalen Sicherheitsabfrage, damit das nicht versehentlich passiert.
function renderDatenLoeschen() {
  return `
    <button class="back-link" id="btn-loeschen-back">‹ Zurück</button>
    <h2 style="font-weight:600;margin:0 0 4px;color:#C22E2E;">⚠️ Alle Daten löschen</h2>
    <div class="card" style="border:1px solid #FCA5A5;background:#FEF2F2;">
      <p style="font-size:13px;color:#7F1D1D;line-height:1.6;margin:0 0 14px;">
        Dadurch werden <strong>alle ${state.hydranten.length} aktuell gespeicherten Hydranten</strong>
        (inkl. Fotos und Änderungshistorie) unwiderruflich vom Server und von allen Geräten gelöscht. Das kann
        <strong>nicht rückgängig</strong> gemacht werden. Erstellt vorher unbedingt eine Sicherung
        (Excel-Export bzw. Fotoexport im Bereich "Daten"/"Funktionen"), falls ihr diese Daten noch braucht.
      </p>
      <label class="field" style="margin-bottom:12px;">
        <span class="lbl">Zur Bestätigung "LÖSCHEN" eingeben</span>
        <input type="text" id="loeschen-bestaetigung" placeholder="LÖSCHEN" autocomplete="off" autocapitalize="characters" />
      </label>
      <button type="button" id="btn-loeschen-endgueltig" class="btn btn-outline-danger btn-full" disabled>Alle Daten endgültig löschen</button>
    </div>
  `;
}

// Einsatzleitung: im Reiter "Daten" ausschließlich die Kartenkacheln fürs Offline-Arbeiten - kein
// Export/Import, keine Lage-Foto-Freigabe, kein Jahresarchiv, kein "Alle Daten löschen".
function renderDatenEinsatzleitung() {
  return `
    <h2 style="font-weight:600;margin:0 0 4px;">Daten verwalten</h2>
    <p style="font-size:13px;color:#6b7280;margin:0 0 16px;">${state.hydranten.length} Hydranten lokal gespeichert.</p>

    <div class="card">
      <div style="display:flex;gap:12px;align-items:center;margin-bottom:12px;">
        <div class="hydrant-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 6v16l7-4 8 4 7-4V2l-7 4-8-4-7 4z"/><path d="M8 2v16"/><path d="M16 6v16"/></svg></div>
        <div>
          <div style="font-weight:600;font-size:14px;">Kartenkacheln für Offline-Nutzung</div>
          <div style="font-size:12px;color:#6b7280;">Lädt Straßenkarten-Kacheln rund um eure Hydranten herunter (Zoomstufen ${OFFLINE_ZOOM_MIN}–${OFFLINE_ZOOM_MAX}), damit die Karte im Einsatz auch ohne Netz funktioniert. Einmalig mit Internetverbindung nötig, kann je nach Gebiet einige Minuten dauern.</div>
        </div>
      </div>
      <button id="btn-download-tiles" class="btn btn-primary btn-full">Kacheln jetzt herunterladen</button>
      <div id="tile-download-status" style="font-size:12px;color:#6b7280;margin-top:8px;"></div>
    </div>
  `;
}

// Eingeschränkte Daten-Ansicht, aktuell für Stadtwerke und Wehrführung: statt der flachen Liste
// drei aufklappbare Abschnitte (Daten/Archiv/Statistik). Kein Lage-Foto-Schalter, kein "Alle Daten
// löschen"-Reset, kein Excel-Import, kein eigener Hydrantenkontrolle-Zugriff auf die Statistik-
// Verwaltung (nur die reine Übersicht) - "Neuen Hydranten anlegen" erscheint nur, wenn die jeweilige
// Rolle das tatsächlich darf (siehe canEditStammdaten()).
function renderDatenEingeschraenkt() {
  const kannNeuAnlegen = canEditStammdaten(state.session);
  const datenInhalt = `
    ${kannNeuAnlegen ? `
    <button type="button" id="btn-daten-neu-hydrant" class="btn btn-primary btn-full">+ Neuen Hydranten anlegen</button>
    <p style="font-size:11px;color:#9CA3AF;margin:8px 0 0;">Neu angelegte Hydranten erscheinen automatisch beim App-Admin, der ihnen dann einen Bezirk zuordnet.</p>
    ` : ""}
  `;

  const archivInhalt = `
    <p style="font-size:12px;color:#6b7280;margin:0 0 12px;">
      Am 30.09. eines Jahres legt der Server automatisch einen Datenstand-Snapshot an (ohne Fotos). Den Download übernimmt der App-Admin.
    </p>
    ${state.archivListe.length === 0
      ? `<p style="font-size:13px;color:#9CA3AF;margin:0;">Noch kein Jahresarchiv vorhanden.</p>`
      : state.archivListe.map((a) => `
          <div class="archiv-zeile">
            <div>
              <div style="font-weight:600;font-size:14px;">Jahresarchiv ${a.jahr}</div>
              <div style="font-size:11.5px;color:#9CA3AF;">${a.hydranten.length} Hydranten · erstellt am ${esc(new Date(a.erstelltAm).toLocaleDateString("de-DE"))}</div>
            </div>
          </div>
        `).join("")
    }
  `;
  const archivKurzstatus = state.archivListe.length > 0 ? `${state.archivListe.length} Jahr${state.archivListe.length === 1 ? "" : "e"}` : "noch keins";

  return `
    <h2 style="font-weight:600;margin:0 0 4px;">Daten verwalten</h2>
    <p style="font-size:13px;color:#6b7280;margin:0 0 16px;">${state.hydranten.length} Hydranten lokal gespeichert. Abschnitt antippen zum Auf-/Zuklappen.</p>

    ${statistikAbschnittHTML("daten", "📁 Daten", null, datenInhalt)}
    ${statistikAbschnittHTML("archiv", "📦 Archiv", archivKurzstatus, archivInhalt)}
    ${statistikAbschnittHTML("statistik", "📊 Statistik", null, statistikInhaltHTML({ nurUebersicht: true }))}

    <div class="card" style="margin-top:14px;">
      <div style="display:flex;gap:12px;align-items:center;margin-bottom:12px;">
        <div class="hydrant-icon"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 6v16l7-4 8 4 7-4V2l-7 4-8-4-7 4z"/><path d="M8 2v16"/><path d="M16 6v16"/></svg></div>
        <div>
          <div style="font-weight:600;font-size:14px;">Kartenkacheln für Offline-Nutzung</div>
          <div style="font-size:12px;color:#6b7280;">Lädt Straßenkarten-Kacheln rund um eure Hydranten herunter, damit die Karte im Einsatz auch ohne Netz funktioniert.</div>
        </div>
      </div>
      <button id="btn-download-tiles" class="btn btn-primary btn-full">Kacheln jetzt herunterladen</button>
      <div id="tile-download-status" style="font-size:12px;color:#6b7280;margin-top:8px;"></div>
    </div>
  `;
}

/* ---------- Browser-/Hardware-Zurück-Taste ---------- */
// Jede "tiefere" Ansicht (Detail, Formular, Info, Statistik, ...) legt beim Öffnen einen
// Verlaufseintrag an. Sowohl die Zurück-Buttons in der App als auch die Hardware-/Gesten-
// Zurück-Taste des Handys rufen einheitlich history.back() auf; die eigentliche Navigation
// passiert zentral im popstate-Handler, damit beide Wege konsistent zum selben Ziel führen.
let unterdrueckeNaechstesPopstate = false;

function navVor() {
  history.pushState({ navTiefe: (history.state && history.state.navTiefe || 0) + 1 }, "");
}

function navZurueck() {
  history.back();
}

// Wird nach erfolgreichem Speichern (nicht Abbrechen) aufgerufen: der beim Öffnen des Formulars
// angelegte Verlaufseintrag wird "verbraucht", ohne dass das dabei ausgelöste popstate-Ereignis
// die Navigation nochmal (und ggf. falsch) selbst bestimmt - der Aufrufer hat den Zielzustand
// (state.tab etc.) bereits selbst gesetzt und gerendert.
function verbraucheVerlaufsEintragNachSpeichern() {
  unterdrueckeNaechstesPopstate = true;
  history.back();
}

function behandleZurueckNavigation() {
  if (unterdrueckeNaechstesPopstate) { unterdrueckeNaechstesPopstate = false; return; }
  const formularOffen = !!document.getElementById("hydrant-form");
  if (formularOffen) {
    if (state.formContext === "erfassen" || state.formContext === "hydrantenkontrolle" || state.formContext === "daten-neuanlage") {
      render(); // verwirft Änderungen, zeigt die vorherige Ansicht (Liste bzw. Formular für neuen Eintrag) erneut
    } else {
      state.tab = state.selectedId ? "detail" : "karte";
      render();
    }
    return;
  }
  if (state.tab === "info-doc") { state.tab = "info"; state.infoEditMode = false; render(); return; }
  if (state.tab === "info") { state.tab = "karte"; render(); return; }
  if (state.tab === "statistik-koordinaten") { state.tab = state.statistikKoordinatenHerkunft || "statistik"; render(); return; }
  if (state.tab === "statistik") { state.tab = "karte"; render(); return; }
  if (state.tab === "daten-loeschen" || state.tab === "konten" || state.tab === "helfer" || state.tab === "los") { state.tab = "daten"; render(); return; }
  if (state.tab === "kartegross") { state.tab = state.grossHerkunft || "karte"; state.grossAuswahl = null; state.grossSet = new Set(); state.grossMehrfach = false; render(); return; }
  if (state.tab === "detail" && state.grossZurueck) { state.grossZurueck = false; state.tab = "kartegross"; state.selectedId = null; render(); return; }
  if (state.tab === "detail") { state.tab = "karte"; state.selectedId = null; render(); return; }
  if (state.tab === "hinzufuegen" && state.hkAktiv) { state.hkAktiv = false; render(); return; }
  // Sonst: bereits auf einer "Wurzel"-Ansicht (Karte/Nähe/Daten/Hydrantenkontrolle-Einstieg) -
  // hier übernimmt der Browser die Zurück-Taste normal (z.B. App schließen/vorherige Seite).
}

window.addEventListener("popstate", behandleZurueckNavigation);

/* ---------- Haupt-Render ---------- */
function render() {
  const content = document.getElementById("content");
  document.querySelectorAll(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.tab === state.tab || ((state.tab === "detail" || state.tab === "kartegross") && b.dataset.tab === "karte")));

  if (state.tab === "karte") content.innerHTML = renderKarte();
  else if (state.tab === "kartegross") content.innerHTML = renderKartegross();
  else if (state.tab === "naehe") content.innerHTML = renderNaehe();
  else if (state.tab === "hinzufuegen") { content.innerHTML = renderHydrantenkontrolle(); }
  else if (state.tab === "detail") {
    const h = state.hydranten.find((x) => x.id === state.selectedId);
    content.innerHTML = h ? renderDetail(h) : `<div class="empty-state">Nicht gefunden.</div>`;
  } else if (state.tab === "daten") content.innerHTML = renderDaten();
  else if (state.tab === "daten-loeschen") content.innerHTML = renderDatenLoeschen();
  else if (state.tab === "konten") content.innerHTML = renderKonten();
  else if (state.tab === "helfer") content.innerHTML = renderHelferUebersicht();
  else if (state.tab === "los") content.innerHTML = renderLosung();
  else if (state.tab === "info") content.innerHTML = renderInfo();
  else if (state.tab === "info-doc") content.innerHTML = renderInfoDoc(state.infoDocKind);
  else if (state.tab === "statistik") content.innerHTML = renderStatistik();
  else if (state.tab === "statistik-koordinaten") content.innerHTML = renderKoordinatenUebersicht();

  attachHandlers();
}

/* ---------- Event-Delegation je Tab ---------- */
// Wird sowohl von der App-Admin-Statistikseite als auch von der in "Daten" eingebetteten
// Statistik-Ansicht der Stadtwerke aufgerufen (siehe statistikInhaltHTML()).
function setupStatistikInhaltHandlers() {
  const koordBtn = document.getElementById("btn-koordinaten-oeffnen");
  if (koordBtn) koordBtn.addEventListener("click", () => {
    navVor();
    state.statistikKoordinatenHerkunft = state.tab; // "statistik" (App-Admin) oder "daten" (Stadtwerke)
    state.tab = "statistik-koordinaten";
    render();
  });

  const speichernBtn = document.getElementById("btn-statistik-speichern");
  if (speichernBtn) speichernBtn.addEventListener("click", async () => {
    if (!hatStatistikInhaltZugriff(state.session)) return;
    const startVal = document.getElementById("statistik-startdatum").value || null;
    const end1Val = document.getElementById("statistik-enddatum1").value || null;
    const end2Val = document.getElementById("statistik-enddatum2").value || null;
    const startGeaendert = startVal !== state.kontrollStartdatum;
    state.kontrollStartdatum = startVal;
    state.kontrollEnddatum1 = end1Val;
    state.kontrollEnddatum2 = end2Val;
    await setSetting("kontrollStartdatum", startVal);
    await setSetting("kontrollEnddatum1", end1Val);
    await setSetting("kontrollEnddatum2", end2Val);
    bereitsBenachrichtigteBezirke = new Set();
    if (startGeaendert) { state.kontrollGesamtAbschlussdatum = null; await setSetting("kontrollGesamtAbschlussdatum", null); }
    showToast("Gespeichert");
    render();
  });

  const loeschenBtn = document.getElementById("btn-statistik-startdatum-loeschen");
  if (loeschenBtn) loeschenBtn.addEventListener("click", () => {
    if (!hatStatistikInhaltZugriff(state.session)) return;
    zeigeJaNeinDialog("Startdatum wirklich löschen? Damit gilt kein Hydrant mehr als \"fertig\" (Zählung springt auf 0).", async () => {
      state.kontrollStartdatum = null;
      state.kontrollGesamtAbschlussdatum = null;
      await setSetting("kontrollStartdatum", null);
      await setSetting("kontrollGesamtAbschlussdatum", null);
      bereitsBenachrichtigteBezirke = new Set();
      showToast("Startdatum gelöscht – Kontrollrunde zurückgesetzt");
      render();
    });
  });

  const heuteBtn = document.getElementById("btn-statistik-heute-starten");
  if (heuteBtn) heuteBtn.addEventListener("click", async () => {
    if (!hatStatistikInhaltZugriff(state.session)) return;
    const heute = todayStr();
    state.kontrollStartdatum = heute;
    state.kontrollGesamtAbschlussdatum = null;
    await setSetting("kontrollStartdatum", heute);
    await setSetting("kontrollGesamtAbschlussdatum", null);
    bereitsBenachrichtigteBezirke = new Set();
    showToast("Neue Kontrollrunde ab heute gestartet");
    render();
  });

  const einheitSel = document.getElementById("statistik-einheit-select");
  if (einheitSel) einheitSel.addEventListener("change", () => {
    state.statistikEinheit = einheitSel.value;
    state.statistikExpandedBezirk = null;
    render();
  });

  document.querySelectorAll(".statistik-bezirk-header").forEach((btn) => {
    btn.addEventListener("click", () => {
      const b = btn.dataset.bezirk;
      state.statistikExpandedBezirk = state.statistikExpandedBezirk === b ? null : b;
      render();
    });
  });

  document.querySelectorAll(".statistik-abschnitt-header").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.abschnitt;
      state.statistikAbschnitte[key] = !state.statistikAbschnitte[key];
      render();
    });
  });

  const druckenBtn = document.getElementById("btn-statistik-drucken");
  if (druckenBtn) druckenBtn.addEventListener("click", () => window.print());
}

function attachHandlers() {
  document.querySelectorAll("[data-open]").forEach((el) => {
    el.addEventListener("click", () => { navVor(); state.grossZurueck = false; state.selectedId = el.dataset.open; state.tab = "detail"; render(); });
  });

  document.querySelectorAll(".filter-chip").forEach((el) => {
    el.addEventListener("click", () => { state.zustandFilter = el.dataset.filter; render(); });
  });

  const btnGross = document.getElementById("btn-kartegross-oeffnen");
  if (btnGross) btnGross.addEventListener("click", () => {
    if (!istAppAdmin()) return;
    navVor();
    state.grossHerkunft = state.tab === "daten" ? "daten" : "karte";
    state.grossAuswahl = null; state.grossSet = new Set(); state.grossMehrfach = false;
    state.tab = "kartegross";
    render();
  });

  if (state.tab === "kartegross") setupKartegross();

  const bezirkSel = document.getElementById("bezirk-select");
  if (bezirkSel) bezirkSel.addEventListener("change", (e) => {
    state.bezirkFilter = e.target.value;
    render();
    fitLeafletToList(filteredListKarte());
  });

  const bezirksgrenzenBtn = document.getElementById("btn-bezirksgrenzen");
  if (bezirksgrenzenBtn) bezirksgrenzenBtn.addEventListener("click", () => {
    state.bezirksgrenzen = !bezirksgrenzenAn();
    try { localStorage.setItem(BEZIRKE_KEY, state.bezirksgrenzen ? "1" : "0"); } catch (e) {}
    render();
  });

  const karteEinheitSel = document.getElementById("karte-einheit-select");
  if (karteEinheitSel) karteEinheitSel.addEventListener("change", (e) => {
    state.karteEinheit = e.target.value;
    if (!karteZeigtBezirksfilter()) state.bezirkFilter = "alle"; // Bezirksmenü ist bei fremder Einheit ausgeblendet
    render();
    fitLeafletToList(filteredListKarte());
  });

  if (state.tab === "karte") {
    const s = document.getElementById("search-input");
    if (s) s.addEventListener("input", (e) => {
      state.search = e.target.value;
      clearTimeout(attachHandlers._searchTimer);
      attachHandlers._searchTimer = setTimeout(() => {
        render();
        s2focus();
        if (state.search.trim()) fitLeafletToList(filteredListKarte());
      }, 300);
    });
    const clearBtn = document.getElementById("search-clear");
    if (clearBtn) clearBtn.addEventListener("click", () => {
      state.search = "";
      render();
    });

    const epStart = document.getElementById("btn-einsatzplanung-start");
    if (epStart) epStart.addEventListener("click", () => { state.einsatzplanungModus = true; render(); });
    const epAbbrechen = document.getElementById("btn-einsatzplanung-abbrechen");
    if (epAbbrechen) epAbbrechen.addEventListener("click", () => { state.einsatzplanungModus = false; render(); });
    const epNeu = document.getElementById("btn-einsatzplanung-neu");
    if (epNeu) epNeu.addEventListener("click", () => { state.einsatzplanungModus = true; render(); });
    const epBeenden = document.getElementById("btn-einsatzplanung-beenden");
    if (epBeenden) epBeenden.addEventListener("click", () => {
      state.einsatzplanungPin = null;
      state.einsatzplanungRadius = null;
      state.einsatzplanungModus = false;
      render();
    });
    document.querySelectorAll(".einsatzplanung-radius-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        const r = chip.dataset.radius;
        state.einsatzplanungRadius = r === "alle" ? null : parseInt(r, 10);
        render();
      });
    });

    ensureLeafletMap(filteredListKarte());
  }

  if (state.tab === "naehe") {
    if (state.userLoc && document.getElementById("naehe-map")) {
      const nahe = filteredList(true).slice(0, 12);
      ensureLeafletMap(nahe, "naehe-map");
      if (leafletMap && typeof L !== "undefined") {
        const me = [state.userLoc.lat, state.userLoc.lng];
        L.circleMarker(me, { radius: 7, color: "#fff", weight: 2, fillColor: "#1E6FD9", fillOpacity: 1 }).addTo(leafletMap);
        const pts = nahe.filter((h) => typeof h.lat === "number").map((h) => [h.lat, h.lng]).concat([me]);
        if (pts.length) leafletMap.fitBounds(pts, { padding: [24, 24], maxZoom: 18 });
      }
    }
    const btn = document.getElementById("btn-locate");
    if (btn) btn.addEventListener("click", () => {
      btn.textContent = "Standort wird ermittelt…";
      locate((err) => {
        const errEl = document.getElementById("loc-error");
        if (err && errEl) errEl.textContent = err;
        render();
      });
    });
  }

  if (state.tab === "detail" && state.editingId !== undefined) {
    setupFormHandlers();
  }
  if (state.tab === "hinzufuegen") {
    setupHydrantenkontrolleHandlers();
  }

  if (state.tab === "detail") {
    const back = document.getElementById("btn-back");
    if (back) back.addEventListener("click", navZurueck);
    const fotoImg = document.getElementById("detail-foto-img");
    if (fotoImg) fotoImg.addEventListener("click", () => openFotoLightbox(fotoImg.src));
    const lagefotoImg = document.getElementById("detail-lagefoto-img");
    if (lagefotoImg) lagefotoImg.addEventListener("click", () => openFotoLightbox(lagefotoImg.src));
    const edit = document.getElementById("btn-edit");
    if (edit) edit.addEventListener("click", () => {
      const h = state.hydranten.find((x) => x.id === state.selectedId);
      navVor();
      state.formContext = "detail-edit";
      document.getElementById("content").innerHTML = renderForm(h);
      setupFormHandlers();
    });
    const geprueft = document.getElementById("btn-geprueft");
    if (geprueft) geprueft.addEventListener("click", () => { geprueft.disabled = true; markiereAlsGeprueft(state.selectedId).finally(() => { geprueft.disabled = false; }); });
    const del = document.getElementById("btn-delete");
    if (del) del.addEventListener("click", () => {
      if (!canDeleteHydrant(state.session)) { showToast("Löschen ist nur für App-Admin möglich"); return; }
      zeigeJaNeinDialog("Diesen Hydranten wirklich löschen?", async () => {
        await deleteHydrant(state.selectedId);
        showToast("Hydrant gelöscht");
        state.tab = "karte";
        render();
        verbraucheVerlaufsEintragNachSpeichern();
      });
    });
  }

  if (state.tab === "daten") {
    const btnExport = document.getElementById("btn-export");
    if (btnExport) btnExport.addEventListener("click", exportExcel);
    const btnExportFotos = document.getElementById("btn-export-fotos");
    if (btnExportFotos) btnExportFotos.addEventListener("click", exportFotosAlsZip);
    const btnImport = document.getElementById("btn-import");
    if (btnImport) btnImport.addEventListener("click", () => document.getElementById("import-file").click());
    const btnNachtrag = document.getElementById("btn-nachtrag");
    if (btnNachtrag) btnNachtrag.addEventListener("click", () => document.getElementById("nachtrag-file").click());
    const btnHelfer = document.getElementById("btn-helfer-nachtrag");
    if (btnHelfer) btnHelfer.addEventListener("click", holeHelferNachtrag);
    if (document.getElementById("praesenz-karte")) {
      const btnPr = document.getElementById("btn-praesenz-neu");
      if (btnPr) btnPr.addEventListener("click", async () => {
        const inh = document.getElementById("praesenz-inhalt");
        const alt = btnPr.textContent;
        btnPr.disabled = true; btnPr.textContent = "Lädt…";
        if (inh) inh.style.opacity = "0.4";
        const start = Date.now();
        await ladePraesenz();
        const rest = 600 - (Date.now() - start);
        if (rest > 0) await new Promise((r) => setTimeout(r, rest));
        if (inh) inh.style.opacity = "";
        btnPr.disabled = false; btnPr.textContent = alt;
        showToast("Aktualisiert · " + new Date().toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
      });
      ladePraesenz();
      clearInterval(praesenzAnzeigeTimer);
      praesenzAnzeigeTimer = setInterval(() => {
        if (document.getElementById("praesenz-karte")) ladePraesenz(); else clearInterval(praesenzAnzeigeTimer);
      }, 30000);
    }
    const btnLink = document.getElementById("btn-erfassung-link");
    if (btnLink) btnLink.addEventListener("click", teileErfassungsLink);
    const btnHauptLink = document.getElementById("btn-haupt-link");
    if (btnHauptLink) btnHauptLink.addEventListener("click", () => teileHauptLink(false));
    const btnInstallLink = document.getElementById("btn-install-link");
    if (btnInstallLink) btnInstallLink.addEventListener("click", () => teileHauptLink(true));
    const btnTiles = document.getElementById("btn-download-tiles");
    if (btnTiles) btnTiles.addEventListener("click", downloadTiles);
    const btnArchivJetzt = document.getElementById("btn-archiv-jetzt");
    if (btnArchivJetzt) btnArchivJetzt.addEventListener("click", () => {
      if (state.session !== "App-Admin") return;
      const jahr = new Date().getFullYear();
      if (state.archivListe.some((a) => a.jahr === jahr)) { showToast(`Archiv ${jahr} gibt es schon`); return; }
      zeigeJaNeinDialog(`Archiv ${jahr} jetzt mit dem aktuellen Datenstand erstellen?`, async () => {
        if (!navigator.onLine) { showToast("Dafür ist eine Internetverbindung nötig"); return; }
        await syncAlles();
        const daten = state.hydranten.map((h) => ({
          id: h.id, name: h.name, einheit: h.einheit || "", nrNeu: h.nrNeu, nrAlt: h.nrAlt, durchfluss: h.durchfluss, bezirk: h.bezirk,
          lat: h.lat, lng: h.lng, lage: h.lage, zustand: h.zustand, besonderheiten: h.besonderheiten, letzteKontrolle: h.letzteKontrolle, geaendertVon: h.geaendertVon,
        }));
        const { error } = await sb.from("archiv").insert({ jahr, daten });
        if (error) { showToast("Archiv konnte nicht erstellt werden"); return; }
        await syncArchiv();
        showToast(`Archiv ${jahr} erstellt`);
        render();
      });
    });
    document.querySelectorAll(".btn-archiv-download").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (state.session !== "App-Admin") return;
        const jahr = parseInt(btn.dataset.jahr, 10);
        const archiv = state.archivListe.find((a) => a.jahr === jahr);
        if (!archiv) return;
        exportHydrantenAlsExcel(archiv.hydranten, `hydranten-archiv-${jahr}.xlsx`);
        showToast(`Archiv ${jahr} wird heruntergeladen`);
      });
    });
    const chkLageFoto = document.getElementById("chk-lagefoto");
    if (chkLageFoto) chkLageFoto.addEventListener("change", async (e) => {
      state.lageFotoFreigegeben = e.target.checked;
      await setSetting("lageFotoFreigegeben", state.lageFotoFreigegeben);
      showToast(state.lageFotoFreigegeben ? "Lage-Foto-Aufnahme freigegeben" : "Lage-Foto-Aufnahme gesperrt");
    });
    const btnHelferUebersicht = document.getElementById("btn-helfer-oeffnen");
    if (btnHelferUebersicht) btnHelferUebersicht.addEventListener("click", () => {
      if (state.session !== "App-Admin") return;
      navVor();
      state.tab = "helfer";
      state.helferDaten = null; state.helferFehler = null;
      render();
    });
    const btnLos = document.getElementById("btn-los-oeffnen");
    if (btnLos) btnLos.addEventListener("click", () => {
      if (state.session !== "App-Admin") return;
      navVor();
      state.tab = "los";
      state.losBildT = Date.now();
      render();
    });
    const btnKonten = document.getElementById("btn-konten-oeffnen");
    if (btnKonten) btnKonten.addEventListener("click", () => {
      if (state.session !== "App-Admin") return;
      navVor();
      state.tab = "konten";
      state.konten = null;
      render();
    });
    const btnLoeschenOeffnen = document.getElementById("btn-daten-loeschen-oeffnen");
    if (btnLoeschenOeffnen) btnLoeschenOeffnen.addEventListener("click", () => {
      if (state.session !== "App-Admin") return;
      navVor();
      state.tab = "daten-loeschen";
      render();
    });

    // Aufklappbare Abschnitte im Reiter "Daten" (App-Admin sowie die eingeschränkte Ansicht von
    // Stadtwerke/Wehrführung teilen sich den generischen Handler mit der Statistikseite); bei
    // Stadtwerke/Wehrführung zusätzlich die Neuanlage direkt aus dem Reiter "Daten" heraus.
    if (state.session === "App-Admin" || state.session === "Stadtwerke" || state.session === "Wehrführung") {
      setupStatistikInhaltHandlers();
      const neuBtn = document.getElementById("btn-daten-neu-hydrant");
      if (neuBtn) neuBtn.addEventListener("click", () => {
        if (!canEditStammdaten(state.session)) return;
        navVor();
        state.formContext = "daten-neuanlage";
        document.getElementById("content").innerHTML = renderForm(null);
        setupFormHandlers();
      });
    }
  }

  if (state.tab === "konten") setupKontenHandlers();
  if (state.tab === "helfer") setupHelferHandlers();
  if (state.tab === "los") setupLosungHandlers();

  if (state.tab === "daten-loeschen") {
    const back = document.getElementById("btn-loeschen-back");
    if (back) back.addEventListener("click", navZurueck);

    const input = document.getElementById("loeschen-bestaetigung");
    const btn = document.getElementById("btn-loeschen-endgueltig");
    if (input && btn) {
      input.addEventListener("input", () => {
        btn.disabled = input.value.trim().toUpperCase() !== "LÖSCHEN";
      });
      btn.addEventListener("click", async () => {
        if (state.session !== "App-Admin") return;
        if (input.value.trim().toUpperCase() !== "LÖSCHEN") return; // erste Bestätigung: Text eintippen
        if (!confirm("Letzte Sicherheitsabfrage: Wirklich ALLE Hydranten unwiderruflich löschen? Das kann nicht rückgängig gemacht werden.")) return; // zweite Bestätigung
        await alleHydrantenLoeschen();
        state.zustandFilter = "alle";
        state.bezirkFilter = "alle";
        showToast("Alle Daten gelöscht");
        state.tab = "karte";
        render();
      });
    }
  }

  if (state.tab === "info") {
    const back = document.getElementById("btn-info-back");
    if (back) back.addEventListener("click", navZurueck);
    const syncBtn = document.getElementById("btn-sync-jetzt");
    if (syncBtn) syncBtn.addEventListener("click", async () => {
      syncBtn.disabled = true; syncBtn.textContent = "Gleiche ab …";
      await syncAlles();
      if (state.tab === "info") render();
    });
    const editBtn = document.getElementById("btn-info-edit");
    if (editBtn) editBtn.addEventListener("click", () => {
      if (!isSonderrolle(state.session)) return;
      state.infoEditMode = !state.infoEditMode;
      render();
    });
    const saveBtn = document.getElementById("btn-info-save");
    if (saveBtn) saveBtn.addEventListener("click", async () => {
      if (!isSonderrolle(state.session)) return;
      state.infoText = document.getElementById("info-textarea").value;
      await setSetting("infoText", state.infoText);
      state.infoEditMode = false;
      showToast("Gespeichert");
      render();
    });
    document.querySelectorAll(".info-link-row").forEach((row) => {
      row.addEventListener("click", () => {
        navVor();
        state.infoDocKind = row.dataset.doc;
        state.infoEditMode = false;
        state.tab = "info-doc";
        render();
      });
    });
  }

  if (state.tab === "info-doc") {
    const back = document.getElementById("btn-infodoc-back");
    if (back) back.addEventListener("click", navZurueck);
    const editBtn = document.getElementById("btn-infodoc-edit");
    if (editBtn) editBtn.addEventListener("click", () => {
      if (!isSonderrolle(state.session)) return;
      state.infoEditMode = !state.infoEditMode;
      render();
    });
    document.querySelectorAll(".doc-fmt").forEach((btn) => {
      btn.addEventListener("mousedown", (e) => e.preventDefault());
      btn.addEventListener("click", () => dokumentFormatAnwenden(btn.dataset.fmt));
    });
    const saveBtn = document.getElementById("btn-infodoc-save");
    if (saveBtn) saveBtn.addEventListener("click", async () => {
      if (!isSonderrolle(state.session)) return;
      const val = document.getElementById("infodoc-textarea").value;
      if (state.infoDocKind === "impressum") { state.impressumText = val; await setSetting("impressumText", val); }
      else { state.disclaimerText = val; await setSetting("disclaimerText", val); }
      state.infoEditMode = false;
      showToast("Gespeichert");
      render();
    });
  }

  if (state.tab === "statistik") {
    const back = document.getElementById("btn-statistik-back");
    if (back) back.addEventListener("click", navZurueck);
    setupStatistikInhaltHandlers();
  }

  if (state.tab === "statistik-koordinaten") {
    const back = document.getElementById("btn-koordinaten-back");
    if (back) back.addEventListener("click", navZurueck);

    document.querySelectorAll(".koordinaten-bezirk-header").forEach((btn) => {
      btn.addEventListener("click", () => {
        const b = btn.dataset.bezirk;
        if (!b) return; // vollständig erfasste Bezirke (grün) haben nichts aufzuklappen
        state.koordinatenExpandedBezirk = state.koordinatenExpandedBezirk === b ? null : b;
        render();
      });
    });

    document.querySelectorAll(".koordinaten-hydrant-zeile").forEach((btn) => {
      btn.addEventListener("click", () => {
        navVor();
        state.selectedId = btn.dataset.id;
        state.tab = "detail";
        render();
      });
    });
  }
}

function setupHydrantenkontrolleHandlers() {
  if (!state.hkAktiv) {
    // --- Einstiegsseite: Bezirkswahl + Übersichtskarte ---
    const sel = document.getElementById("hk-bezirk-select");
    if (sel) sel.addEventListener("change", (e) => {
      state.hkBezirk = e.target.value;
      render();
    });

    const startenBtn = document.getElementById("btn-hk-starten");
    if (startenBtn) startenBtn.addEventListener("click", () => {
      if (getHkBasisListe().length === 0) return;
      navVor();
      state.hkAktiv = true;
      state.hkFilter = "offen";
      render();
    });

    const neuBtn = document.getElementById("btn-hk-neu");
    if (neuBtn) neuBtn.addEventListener("click", () => {
      if (!canEditStammdaten(state.session)) return;
      navVor();
      state.formContext = "hydrantenkontrolle";
      document.getElementById("content").innerHTML = renderForm(null);
      setupFormHandlers();
    });

    ensureLeafletMap(getHkBasisListe(), "hk-uebersicht-map", true);
    return;
  }

  // --- Aktive Kontrollrunde: Offen/Kontrolliert + Liste ---
  const zurueckBtn = document.getElementById("btn-hk-zurueck");
  if (zurueckBtn) zurueckBtn.addEventListener("click", navZurueck);

  document.querySelectorAll(".hk-filter-chip").forEach((chip) => {
    chip.addEventListener("click", () => { state.hkFilter = chip.dataset.filter; render(); });
  });

  const standortBtn = document.getElementById("btn-hk-standort");
  if (standortBtn) standortBtn.addEventListener("click", () => {
    standortBtn.textContent = "Ermittle Standort…";
    locate((err) => {
      if (err) showToast(err);
      render();
    });
  });

  document.querySelectorAll("[data-hk-edit]").forEach((el) => {
    el.addEventListener("click", () => {
      const h = state.hydranten.find((x) => x.id === el.dataset.hkEdit);
      if (!h) return;
      navVor();
      state.formContext = "hydrantenkontrolle";
      document.getElementById("content").innerHTML = renderForm(h);
      setupFormHandlers();
    });
  });

  const basis = getHkBasisListe();
  // Karte folgt bewusst der gewählten Auswahl (nur Offen oder nur Kontrolliert), genau wie die
  // Liste darunter - nicht mehr dem kompletten Bezirk.
  const kartenListe = state.hkFilter === "kontrolliert" ? basis.filter(istHeuteKontrolliert) : basis.filter((h) => !istHeuteKontrolliert(h));
  ensureLeafletMap(kartenListe, "hk-aktiv-map", true);
}

function s2focus() {
  const el = document.getElementById("search-input");
  if (el) { el.focus(); el.selectionStart = el.selectionEnd = el.value.length; }
}

/* ---------- Foto: Verkleinern & Komprimieren vor dem Speichern ---------- */
const FOTO_MAX_DIM = 1280;
const FOTO_QUALITY = 0.75;
function komprimiereFoto(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      let { width, height } = img;
      if (width > FOTO_MAX_DIM || height > FOTO_MAX_DIM) {
        if (width > height) { height = Math.round((height * FOTO_MAX_DIM) / width); width = FOTO_MAX_DIM; }
        else { width = Math.round((width * FOTO_MAX_DIM) / height); height = FOTO_MAX_DIM; }
      }
      const canvas = document.createElement("canvas");
      canvas.width = width; canvas.height = height;
      canvas.getContext("2d").drawImage(img, 0, 0, width, height);
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Komprimierung fehlgeschlagen")), "image/jpeg", FOTO_QUALITY);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Bild konnte nicht gelesen werden")); };
    img.src = url;
  });
}

function setupFormHandlers() {
  const form = document.getElementById("hydrant-form");
  if (!form) return;

  const chipsBox = document.getElementById("defekt-chips-box");
  const zusammenfassungEl = document.getElementById("defekt-zusammenfassung");
  const toggleBtn = document.getElementById("btn-toggle-defekt");

  function aktualisiereDefektZusammenfassung() {
    if (!zusammenfassungEl) return;
    const ausgewaehlt = DEFEKT_OPTIONEN.filter((opt) =>
      form.querySelector(`.defekt-checkbox[value="${CSS.escape(opt)}"]`)?.checked
    );
    zusammenfassungEl.textContent = ausgewaehlt.length > 0
      ? `Ausgewählt: ${ausgewaehlt.join(", ")}`
      : "Noch keine Defekt-Art ausgewählt.";
  }

  // Bei "In Ordnung" sind nur Mängel wählbar, die den Betrieb nicht verhindern (1, 2, 3, 7, 9); die übrigen
  // Defekt-Arten werden dabei abgewählt und aus dem Text entfernt. Bei "Defekt" sind alle wählbar.
  function passeDefektBoxAn(zustand) {
    const nurMaengel = zustand !== "defekt";
    const lbl = document.getElementById("defekt-lbl");
    if (lbl) lbl.textContent = nurMaengel ? "Mängel trotz In Ordnung (Mehrfachauswahl möglich)" : "Defekt-Art (Mehrfachauswahl möglich)";
    form.querySelectorAll(".defekt-chip").forEach((chip) => {
      const cb = chip.querySelector(".defekt-checkbox");
      const erlaubt = !nurMaengel || istMangelBeiOk(cb.value);
      chip.style.display = erlaubt ? "" : "none";
      if (!erlaubt) cb.checked = false;
    });
    if (nurMaengel) {
      const ta = document.getElementById("f-bes");
      if (ta) ta.value = behalteNurMaengelBeiOk(ta.value);
    }
    aktualisiereDefektZusammenfassung();
  }

  function setDefektChipsSichtbar(sichtbar) {
    if (!chipsBox || !toggleBtn) return;
    chipsBox.style.display = sichtbar ? "flex" : "none";
    zusammenfassungEl.style.display = sichtbar ? "none" : "block";
    toggleBtn.textContent = sichtbar ? "Einklappen" : "Anzeigen";
  }

  if (toggleBtn) toggleBtn.addEventListener("click", () => {
    const istSichtbar = chipsBox.style.display !== "none";
    setDefektChipsSichtbar(!istSichtbar);
  });

  form.querySelectorAll(".zustand-opt").forEach((b) => {
    b.addEventListener("click", () => {
      form.querySelectorAll(".zustand-opt").forEach((x) => x.dataset.active = "false");
      b.dataset.active = "true";
      document.getElementById("f-zustand").value = b.dataset.val;
      applyZustandStyles(form);
      passeDefektBoxAn(b.dataset.val);
      // Beim aktiven Umschalten auf "Defekt" direkt zur Auswahl aufklappen
      if (b.dataset.val === "defekt") setDefektChipsSichtbar(true);
    });
  });
  applyZustandStyles(form);

  form.querySelectorAll(".defekt-checkbox").forEach((cb) => {
    cb.addEventListener("change", () => {
      const ta = document.getElementById("f-bes");
      let lines = ta.value.split("\n").map((s) => s.trim()).filter(Boolean);
      if (cb.checked) {
        if (!lines.includes(cb.value)) lines.unshift(cb.value);
      } else {
        lines = lines.filter((l) => l !== cb.value);
      }
      ta.value = lines.join("\n");
      // Endet der Text mit einer Defekt-Art, kommt eine leere Zeile dahinter: so beginnt weiterer Text in einer neuen Zeile.
      if (lines.length && DEFEKT_OPTIONEN.includes(lines[lines.length - 1])) ta.value += "\n";
      aktualisiereDefektZusammenfassung();
    });
  });

  const fotoInput = document.getElementById("f-foto-input");
  const fotoPreview = document.getElementById("foto-preview");
  const fotoRemoveBtn = document.getElementById("btn-foto-remove");
  document.getElementById("btn-foto-take").addEventListener("click", () => fotoInput.click());
  fotoInput.addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    fotoPreview.innerHTML = `<span class="foto-empty">Läuft…</span>`;
    try {
      const blob = await komprimiereFoto(file);
      pendingFotoBlob = blob;
      if (formFotoUrl) URL.revokeObjectURL(formFotoUrl);
      formFotoUrl = URL.createObjectURL(blob);
      fotoPreview.innerHTML = `<img src="${formFotoUrl}" alt="Foto Vorschau" />`;
      fotoRemoveBtn.style.display = "";
    } catch (err) {
      showToast("Foto konnte nicht verarbeitet werden");
      fotoPreview.innerHTML = `<span class="foto-empty">Kein Foto</span>`;
    } finally {
      e.target.value = "";
    }
  });
  fotoRemoveBtn.addEventListener("click", () => {
    zeigeJaNeinDialog("Foto wirklich entfernen?", () => {
      pendingFotoBlob = null;
      if (formFotoUrl) { URL.revokeObjectURL(formFotoUrl); formFotoUrl = null; }
      fotoPreview.innerHTML = `<span class="foto-empty">Kein Foto</span>`;
      fotoRemoveBtn.style.display = "none";
    });
  });

  const lagefotoInput = document.getElementById("f-lagefoto-input");
  const lagefotoPreview = document.getElementById("lagefoto-preview");
  const lagefotoTakeBtn = document.getElementById("btn-lagefoto-take");
  const lagefotoRemoveBtn = document.getElementById("btn-lagefoto-remove");
  if (lagefotoTakeBtn) lagefotoTakeBtn.addEventListener("click", () => lagefotoInput.click());
  if (lagefotoInput) lagefotoInput.addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    lagefotoPreview.innerHTML = `<span class="foto-empty">Läuft…</span>`;
    try {
      const blob = await komprimiereFoto(file);
      pendingLageFotoBlob = blob;
      if (formLageFotoUrl) URL.revokeObjectURL(formLageFotoUrl);
      formLageFotoUrl = URL.createObjectURL(blob);
      lagefotoPreview.innerHTML = `<img src="${formLageFotoUrl}" alt="Lage-Foto Vorschau" />`;
      if (isSonderrolle(state.session) && lagefotoRemoveBtn) lagefotoRemoveBtn.style.display = "";
      if (lagefotoTakeBtn) lagefotoTakeBtn.textContent = "📷 Foto ersetzen";
    } catch (err) {
      showToast("Foto konnte nicht verarbeitet werden");
      lagefotoPreview.innerHTML = `<span class="foto-empty">Kein Foto</span>`;
    } finally {
      e.target.value = "";
    }
  });
  if (lagefotoRemoveBtn) lagefotoRemoveBtn.addEventListener("click", () => {
    zeigeJaNeinDialog("Lage-Foto wirklich entfernen?", () => {
      pendingLageFotoBlob = null;
      if (formLageFotoUrl) { URL.revokeObjectURL(formLageFotoUrl); formLageFotoUrl = null; }
      lagefotoPreview.innerHTML = `<span class="foto-empty">Kein Foto</span>`;
      lagefotoRemoveBtn.style.display = "none";
      if (lagefotoTakeBtn) lagefotoTakeBtn.textContent = "📷 Foto aufnehmen";
    });
  });

  const startLatVal = parseFloat(document.getElementById("f-lat").value);
  const startLngVal = parseFloat(document.getElementById("f-lng").value);
  setupPositionPicker(Number.isFinite(startLatVal) ? startLatVal : null, Number.isFinite(startLngVal) ? startLngVal : null);

  const gpsBtn = document.getElementById("btn-gps-locate");
  if (gpsBtn) gpsBtn.addEventListener("click", () => {
    if (!positionPickerMap) { showToast("Karte nicht verfügbar"); return; }
    showToast("Ermittle Standort…");
    positionPickerMap.locate({ enableHighAccuracy: true, setView: false, maxZoom: 18, timeout: 10000 });
  });

  document.getElementById("btn-cancel-form").addEventListener("click", navZurueck);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const bestehendVorab = state.hydranten.find((x) => x.id === form.dataset.id);
    const errEl = document.getElementById("form-error");
    if (!bestehendVorab && !canEditStammdaten(state.session)) {
      errEl.textContent = "Neue Hydranten dürfen nur von Stadtwerke/App-Admin angelegt werden.";
      return;
    }
    const latRaw = document.getElementById("f-lat").value.trim();
    const lngRaw = document.getElementById("f-lng").value.trim();
    let name = document.getElementById("f-name").value.trim();
    if (!name) { errEl.textContent = "Bitte einen Namen/Bezeichnung angeben."; return; }
    let lat = null;
    if (latRaw !== "") {
      lat = parseFloat(latRaw);
      if (Number.isNaN(lat)) { errEl.textContent = "Breitengrad ist keine gültige Zahl."; return; }
    }
    let lng = null;
    if (lngRaw !== "") {
      lng = parseFloat(lngRaw);
      if (Number.isNaN(lng)) { errEl.textContent = "Längengrad ist keine gültige Zahl."; return; }
    }
    const durchflussRaw = document.getElementById("f-durchfluss").value.trim().replace(/^H-?/i, "");
    const einheitEl = document.getElementById("f-einheit-value") || document.getElementById("f-einheit");
    const bestehend = bestehendVorab;
    const historie = (bestehend && Array.isArray(bestehend.historie)) ? bestehend.historie.slice() : [];
    historie.push({ ts: new Date().toISOString(), von: state.session });

    // Stammdaten (Name, Hydrantennummern, Bezirk): serverseitig nochmal exakt dieselbe Regel wie
    // im UI durchsetzen, damit ein umgangenes UI keine unerlaubte Änderung durchsetzen kann.
    let nrNeu = document.getElementById("f-nrneu").value.trim();
    let nrAlt = document.getElementById("f-nralt").value.trim();
    let bezirk = document.getElementById("f-bezirk").value.trim();
    if (!canEditStammdaten(state.session) && bestehend) {
      name = bestehend.name;
      nrNeu = bestehend.nrNeu;
      nrAlt = bestehend.nrAlt;
      bezirk = bestehend.bezirk;
    }

    // Lage-Foto: serverseitig (hier im Speichervorgang) nochmal exakt dieselbe Regel prüfen wie im UI,
    // damit ein manipuliertes/übersprungenes UI keine unerlaubte Änderung durchsetzen kann.
    // Solange die Freigabe aktiv ist, darf die Einheit ihr Lage-Foto frei verwalten (aufnehmen,
    // ersetzen, löschen). Erst wenn die Freigabe zurückgenommen wird, bleibt ein vorhandenes Foto
    // eingefroren und ist nur noch für Vollzugriffs-Rollen änderbar.
    const bestehendesLageFoto = bestehend ? bestehend.lageFoto : null;
    const lageFotoDarfAendern = isSonderrolle(state.session) || state.lageFotoFreigegeben;
    let finalLageFoto = bestehendesLageFoto || null;
    if (pendingLageFotoBlob === null) {
      if (lageFotoDarfAendern) finalLageFoto = null;
    } else if (pendingLageFotoBlob instanceof Blob) {
      if (lageFotoDarfAendern) finalLageFoto = pendingLageFotoBlob;
    }

    // "In Ordnung" darf nur Mängel mitführen, die den Betrieb nicht verhindern (1, 2, 3, 7, 9).
    const zustandNeu = document.getElementById("f-zustand").value;
    const angekreuzt = Array.from(form.querySelectorAll(".defekt-checkbox")).filter((c) => c.checked).map((c) => c.value);
    const besonderheitenNeu = zustandNeu === "ok"
      ? baueBesonderheiten(angekreuzt.filter(istMangelBeiOk), behalteNurMaengelBeiOk(document.getElementById("f-bes").value))
      : baueBesonderheiten(angekreuzt, document.getElementById("f-bes").value);
    const fotoNeu = pendingFotoBlob !== undefined ? pendingFotoBlob : (bestehend ? bestehend.foto : null);
    const bleibtMangel = zustandNeu === "ok" && besonderheitenNeu.split("\n").some((l) => DEFEKT_OPTIONEN.includes(l.trim()));

    const h = {
      id: form.dataset.id,
      name, lat, lng,
      einheit: einheitEl ? einheitEl.value : state.session,
      durchfluss: durchflussRaw ? `H-${durchflussRaw}` : "",
      nrNeu, nrAlt, bezirk,
      lage: document.getElementById("f-lage").value.trim(),
      zustand: zustandNeu,
      besonderheiten: besonderheitenNeu,
      letzteKontrolle: document.getElementById("f-datum").value || todayStr(),
      geaendertVon: state.session,
      historie, // vollständige Änderungshistorie - wird nicht in der App angezeigt, nur exportiert
      // Das Foto zur Beschädigung entfällt, wenn "In Ordnung" ohne verbleibenden Mangel gespeichert wird.
      foto: zustandNeu === "ok" && !bleibtMangel ? null : fotoNeu,
      lageFoto: finalLageFoto,
    };
    const isNew = !state.hydranten.some((x) => x.id === h.id);
    await saveHydrant(h);
    pruefeBezirkAbschluss(h);
    await pruefeGesamtAbschluss();

    if (state.formContext === "hydrantenkontrolle") {
      // Nach dem Speichern automatisch zurück in die Kontrollrunden-Liste (Screen 2) bzw. in den
      // Einstieg (falls über "+ Neuen Hydranten anlegen" erfasst). Der Hydrant zählt jetzt als
      // "heute kontrolliert" und wandert dadurch von der Offen- in die Kontrolliert-Liste.
      showToast(isNew ? "Hydrant hinzugefügt" : "Gespeichert · kontrolliert");
      render();
      verbraucheVerlaufsEintragNachSpeichern();
    } else if (state.formContext === "daten-neuanlage") {
      // Neuanlage durch die Stadtwerke aus dem Reiter "Daten" - zurück dorthin, der App-Admin
      // sieht den neuen Hydranten automatisch (gleiche lokale Datenbank) und kann den Bezirk setzen.
      showToast("Hydrant hinzugefügt · Bezirk wird vom App-Admin zugeordnet");
      render();
      verbraucheVerlaufsEintragNachSpeichern();
    } else if (state.formContext === "erfassen") {
      showToast(isNew ? "Hydrant hinzugefügt" : "Hydrant aktualisiert");
      render(); // bereit für den nächsten neuen Hydranten
      verbraucheVerlaufsEintragNachSpeichern();
    } else {
      showToast(isNew ? "Hydrant hinzugefügt" : "Hydrant aktualisiert");
      state.selectedId = h.id;
      state.tab = "detail";
      render();
      verbraucheVerlaufsEintragNachSpeichern();
    }
  });
}

function applyZustandStyles(form) {
  const colors = { ok: ["#2E7D46", "#EAF6EE"], defekt: ["#C22E2E", "#FBE9E9"] };
  form.querySelectorAll(".zustand-opt").forEach((b) => {
    const active = b.dataset.active === "true";
    const [c, bg] = colors[b.dataset.val];
    b.style.color = c;
    b.style.background = active ? bg : "white";
    b.style.borderColor = active ? c : "#e5e7eb";
  });
}

/* ---------- Excel Export/Import ---------- */
function exportHydrantenAlsExcel(hydrantenListe, dateiname, historieMap) {
  if (typeof XLSX === "undefined") { showToast("Excel-Bibliothek nicht verfügbar (offline & noch nicht gecacht)"); return; }
  const rows = hydrantenListe.map((h) => ({
    Name: h.name, Einheit: h.einheit, HydrantennummerNeu: h.nrNeu, HydrantennummerAlt: h.nrAlt, Nennweite: h.durchfluss, Bezirk: h.bezirk,
    Breitengrad: h.lat, Laengengrad: h.lng,
    Lage: h.lage, Zustand: zustandLabel(h.zustand), Status: statusLabel(h), BedingtDefekt: (hatMangelBeiOk(h) || statusLabel(h) === "Bedingt defekt") ? "Ja" : "Nein", Besonderheiten: h.besonderheiten, LetzteKontrolle: h.letzteKontrolle, GeaendertVon: h.geaendertVon,
    Foto: h.foto instanceof Blob ? "Ja" : "Nein",
    LageFoto: h.lageFoto instanceof Blob ? "Ja" : "Nein",
    ...(istAppAdmin() ? { ZuPruefen: (pruefHinweis(h) || { felder: [] }).felder.join(", ") } : {}),
  }));

  const historieRows = [];
  hydrantenListe.forEach((h) => {
    ((historieMap && historieMap[h.id]) || h.historie || []).forEach((eintrag) => {
      historieRows.push({
        Hydrant: h.name,
        HydrantennummerNeu: h.nrNeu,
        Einheit: h.einheit,
        Zeitstempel: new Date(eintrag.ts).toLocaleString("de-DE"),
        GeaendertVon: eintrag.von,
      });
    });
  });
  historieRows.sort((a, b) => a.Zeitstempel.localeCompare(b.Zeitstempel));

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), "Hydranten");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(historieRows), "Aenderungshistorie");
  XLSX.writeFile(wb, dateiname);
}

async function exportExcel() {
  if (state.session !== "App-Admin") { showToast("Export ist nur für den App-Admin verfügbar"); return; }
  let historieMap = null;
  if (sb && navigator.onLine) {
    try {
      const zeilen = await holeAlleZeilen("hydranten_historie", "hydrant_id, zeitpunkt, von", "id");
      historieMap = {};
      zeilen.forEach((z) => { (historieMap[z.hydrant_id] = historieMap[z.hydrant_id] || []).push({ ts: z.zeitpunkt, von: z.von }); });
    } catch (e) { historieMap = null; }
  }
  exportHydrantenAlsExcel(state.hydranten, `hydranten-export-${todayStr()}.xlsx`, historieMap);
  showToast("Export gestartet");
}

// Entfernt Zeichen, die in Dateinamen auf den gängigen Betriebssystemen Probleme machen.
function dateinameSicher(s) {
  return String(s || "").replace(/[\\/:*?"<>|]/g, "").trim().replace(/\s+/g, "_") || "hydrant";
}

// Sammelt alle bisher aufgenommenen Fotos (Beschädigung + Lage) als ZIP-Datei, jede Datei benannt
// nach dem zugehörigen Hydranten - als manuelles Sicherungsnetz, bis ein echter Server-Upload mit
// automatischer Zuordnung existiert (siehe README). Bewusst nur für App-Admin.
async function exportFotosAlsZip() {
  if (state.session !== "App-Admin") return;
  if (typeof JSZip === "undefined") { showToast("ZIP-Bibliothek nicht verfügbar (offline & noch nicht gecacht)"); return; }

  const mitFoto = state.hydranten.filter((h) => h.foto instanceof Blob || h.lageFoto instanceof Blob);
  if (mitFoto.length === 0) { showToast("Keine Fotos vorhanden"); return; }

  showToast("Fotos werden gesammelt…");
  const zip = new JSZip();
  mitFoto.forEach((h) => {
    const basisname = `${dateinameSicher(h.name)}_${h.id.slice(0, 6)}`;
    if (h.foto instanceof Blob) zip.file(`${basisname}_beschaedigung.jpg`, h.foto);
    if (h.lageFoto instanceof Blob) zip.file(`${basisname}_lage.jpg`, h.lageFoto);
  });

  const blob = await zip.generateAsync({ type: "blob" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `hydranten-fotos-${todayStr()}.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);

  const anzahlFotos = mitFoto.reduce((n, h) => n + (h.foto instanceof Blob ? 1 : 0) + (h.lageFoto instanceof Blob ? 1 : 0), 0);
  showToast(`${anzahlFotos} Foto(s) aus ${mitFoto.length} Hydrant(en) heruntergeladen`);
}

function handleImportFile(e) {
  if (!isSonderrolle(state.session)) { showToast("Import ist nur für Vollzugriffs-Rollen verfügbar"); e.target.value = ""; return; }
  if (state.session !== "App-Admin") { showToast("Import ist nur für den App-Admin verfügbar"); e.target.value = ""; return; }
  const file = e.target.files[0];
  if (!file || typeof XLSX === "undefined") return;
  const reader = new FileReader();
  reader.onload = async (evt) => {
    try {
      const wb = XLSX.read(evt.target.result, { type: "binary" });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json(sheet);
      const zustandLookup = Object.fromEntries(ZUSTAENDE.map((z) => [z.label.toLowerCase(), z.value]));
      const importList = [];
      let ohneKoordinaten = 0;
      for (const r of rows) {
        const name = String(r.Name ?? r.name ?? "").trim();
        if (!name) continue; // Koordinaten sind jetzt optional, nur der Name ist zwingend

        const latRaw = r.Breitengrad ?? r.Latitude ?? r.lat;
        const lngRaw = r.Laengengrad ?? r.Longitude ?? r.lng;
        const latParsed = latRaw === undefined || latRaw === null || latRaw === "" ? NaN : parseFloat(latRaw);
        const lngParsed = lngRaw === undefined || lngRaw === null || lngRaw === "" ? NaN : parseFloat(lngRaw);
        const lat = Number.isFinite(latParsed) ? latParsed : null;
        const lng = Number.isFinite(lngParsed) ? lngParsed : null;
        if (lat === null || lng === null) ohneKoordinaten++;

        const zRaw = String(r.Zustand ?? "ok").toLowerCase();
        importList.push({
          id: uid(), name, lat, lng,
          einheit: String(r.Einheit ?? "").trim() || (isSonderrolle(state.session) ? "" : state.session),
          nrNeu: r.HydrantennummerNeu || r.NrNeu || "",
          nrAlt: r.HydrantennummerAlt || r.NrAlt || "",
          durchfluss: (() => { const v = String(r.Nennweite ?? r.Durchflussmenge ?? "").trim().replace(/^H-?/i, ""); return v ? `H-${v}` : ""; })(),
          bezirk: String(r.Bezirk ?? "").trim(),
          lage: r.Lage || "",
          zustand: zustandLookup[zRaw] || (ZUSTAENDE.some((z) => z.value === zRaw) ? zRaw : "ok"),
          besonderheiten: normalisiereBesonderheiten(r.Besonderheiten || ""),
          letzteKontrolle: r.LetzteKontrolle || todayStr(),
          geaendertVon: state.session,
          fotoPfad: null, lageFotoPfad: null, foto: null, lageFoto: null,
          _serverTs: null, _dirty: true, _v: 1,
        });
      }

      if (importList.length === 0) { showToast("Keine gültigen Zeilen gefunden"); return; }

      // Abgleich mit dem Bestand: Zuordnung über die neue Hydrantennummer (sonst Name + alte Nummer).
      // Gefundene Hydranten werden aktualisiert (Fotos bleiben erhalten), neue werden angelegt.
      const schluessel = (h) => {
        const n = String(h.nrNeu || "").trim().toLowerCase();
        return n ? "n:" + n : "t:" + String(h.name).trim().toLowerCase() + "|" + String(h.nrAlt || "").trim().toLowerCase();
      };
      const bestand = new Map();
      state.hydranten.forEach((h) => { const k = schluessel(h); if (!bestand.has(k)) bestand.set(k, h); });
      const treffer = new Set();
      const paare = [], neu = [];
      for (const n of importList) {
        const alt = bestand.get(schluessel(n));
        if (alt && !treffer.has(alt.id)) { treffer.add(alt.id); paare.push({ alt, n }); } else neu.push(n);
      }
      const fehlend = state.hydranten.filter((h) => !treffer.has(h.id));
      const FELDER = ["name", "einheit", "nrNeu", "nrAlt", "durchfluss", "bezirk", "lage", "zustand", "besonderheiten", "letzteKontrolle"];
      const geaendert = [];
      for (const { alt, n } of paare) {
        const u = { ...alt };
        let diff = false;
        for (const f of FELDER) { if (String(u[f] ?? "") !== String(n[f] ?? "")) { u[f] = n[f]; diff = true; } }
        // Koordinaten aus der Datei nur übernehmen, wenn sie vorhanden sind (vorhandene GPS-Position nie mit leer überschreiben)
        if (n.lat !== null && n.lng !== null && (u.lat !== n.lat || u.lng !== n.lng)) { u.lat = n.lat; u.lng = n.lng; diff = true; }
        if (diff) { u.geaendertVon = state.session; u._dirty = true; u._v = (alt._v || 0) + 1; geaendert.push(u); }
      }

      const frage = `Datei einlesen? ${neu.length} neue Hydranten, ${geaendert.length} geänderte, ${paare.length - geaendert.length} unverändert.`;
      zeigeJaNeinDialog(frage, async () => {
        const schreiben = [...geaendert, ...neu];
        await dbPutMany(schreiben);
        const ids = new Map(geaendert.map((u) => [u.id, u]));
        state.hydranten = state.hydranten.map((h) => ids.get(h.id) || h);
        state.hydranten.push(...neu);
        syncAlles();
        showToast(`Import: ${neu.length} neu, ${geaendert.length} aktualisiert${ohneKoordinaten ? ` · ${ohneKoordinaten} ohne Koordinaten` : ""}`);
        render();
        if (fehlend.length > 0) {
          zeigeJaNeinDialog(`${fehlend.length} Hydranten sind NICHT in der Datei. Diese jetzt löschen, damit der Bestand genau der Datei entspricht? (Nein = behalten)`, async () => {
            for (const h of fehlend) await deleteHydrant(h.id, true);
            syncAlles();
            showToast(`${fehlend.length} Hydranten gelöscht`);
            render();
          });
        }
      });
    } catch (err) {
      console.error(err);
      showToast("Import fehlgeschlagen – Format prüfen");
    } finally {
      e.target.value = "";
    }
  };
  reader.readAsBinaryString(file);
}

/* Nachtrag aus der Erfassungs-App (Datei oder Server): ergänzt NUR leere Position/Nennweite bestehender
   Hydranten. Legt nie etwas an, löscht nie etwas. Abweichungen von vorhandenen Werten nur nach zweiter Rückfrage. */
function nachtragSchluessel(h) {
  const n = String(h.nrNeu || "").trim().toLowerCase();
  return n ? "n:" + n : "t:" + String(h.name || "").trim().toLowerCase() + "|" + String(h.nrAlt || "").trim().toLowerCase();
}
function nachtragZahl(v) { if (v === undefined || v === null || v === "") return null; const x = parseFloat(String(v).replace(",", ".")); return Number.isFinite(x) ? x : null; }
function nachtragNennweite(v) { const z = String(v ?? "").trim().replace(/^H-?/i, "").replace(/[^0-9]/g, ""); return z ? "H-" + z : ""; }

/* items: [{name, nrNeu, nrAlt, lat, lng, nw, acc, zeit, ids:[]}] – mehrere Einträge zum selben Hydranten werden
   zusammengefasst (genaueste Position, jüngste Nennweite). opts.nachher({uebernommen:[ids], verworfen:[ids]}) */
function verarbeiteNachtrag(items, opts = {}) {
  const gruppen = new Map();
  for (const it of items) {
    const k = nachtragSchluessel(it);
    const g = gruppen.get(k) || { name: it.name, nrNeu: it.nrNeu, nrAlt: it.nrAlt, lat: null, lng: null, acc: Infinity, nw: "", nwZeit: "", ids: [], fotoPfad: null, fotoZeit: "", quPos: "", quNw: "" };
    const lateral = it.lat !== null && it.lng !== null && Math.abs(it.lat) <= 90 && Math.abs(it.lng) <= 180;
    if (lateral && (g.lat === null || (it.acc ?? 1e9) < g.acc)) { g.lat = it.lat; g.lng = it.lng; g.acc = it.acc ?? 1e9; g.quPos = it.pruefQuelle || ""; }
    if (it.nw && String(it.zeit || "") >= g.nwZeit) { g.nw = it.nw; g.nwZeit = String(it.zeit || ""); g.quNw = it.pruefQuelle || ""; }
    if (it.fotoPfad && String(it.zeit || "") >= g.fotoZeit) { g.fotoPfad = it.fotoPfad; g.fotoZeit = String(it.zeit || ""); }
    g.ids.push(...(it.ids || []));
    gruppen.set(k, g);
  }
  const bestand = new Map();
  state.hydranten.forEach((h) => { const k = nachtragSchluessel(h); if (!bestand.has(k)) bestand.set(k, h); });
  const ergaenzt = new Map(), abweich = new Map(), keinTreffer = [], ohneAenderung = [];
  const idsVon = new Map(); // hydrant.id -> ids der Nachtrag-Zeilen
  const fotoZiele = new Map(); // hydrant.id -> Pfad des neuen Lagebilds (nur wenn noch keines vorhanden ist)
  let fotoVorhanden = 0;
  // Werte aus einer Datei mit Spalte "ZuPruefenQuelle" bekommen beim Übernehmen einen Prüfhinweis für den App-Admin
  const pruefSofort = new Map(), pruefSpaeter = new Map();
  const hinweisAus = (felder, g) => {
    const namen = [], quellen = new Set();
    if (felder.lat !== undefined && g.quPos) { namen.push("Position"); quellen.add(g.quPos); }
    if (felder.durchfluss !== undefined && g.quNw) { namen.push("Nennweite"); quellen.add(g.quNw); }
    return namen.length ? { felder: namen, quelle: [...quellen].join(", ") } : null;
  };
  for (const g of gruppen.values()) {
    const ziel = bestand.get(nachtragSchluessel(g));
    if (!ziel) { keinTreffer.push(g); continue; }
    idsVon.set(ziel.id, g.ids);
    const sofort = {}, spaeter = {};
    if (g.lat !== null) {
      if (ziel.lat === null || ziel.lat === undefined || ziel.lng === null || ziel.lng === undefined) { sofort.lat = g.lat; sofort.lng = g.lng; }
      else if (Math.abs(ziel.lat - g.lat) > 0.00001 || Math.abs(ziel.lng - g.lng) > 0.00001) { spaeter.lat = g.lat; spaeter.lng = g.lng; }
    }
    if (g.nw) {
      if (!ziel.durchfluss) sofort.durchfluss = g.nw;
      else if (ziel.durchfluss !== g.nw) spaeter.durchfluss = g.nw;
    }
    if (g.fotoPfad) {
      if (ziel.lageFoto instanceof Blob || ziel.lageFotoPfad) fotoVorhanden++;
      else fotoZiele.set(ziel.id, g.fotoPfad);
    }
    const hSofort = hinweisAus(sofort, g), hSpaeter = hinweisAus(spaeter, g);
    if (hSofort) pruefSofort.set(ziel.id, hSofort);
    if (hSpaeter) pruefSpaeter.set(ziel.id, hSpaeter);
    if (Object.keys(sofort).length) ergaenzt.set(ziel.id, { ...ziel, ...sofort });
    if (Object.keys(spaeter).length) abweich.set(ziel.id, spaeter);
    if (!Object.keys(sofort).length && !Object.keys(spaeter).length && !fotoZiele.has(ziel.id)) ohneAenderung.push(ziel.id);
  }
  if (gruppen.size === 0) { showToast("Keine gültigen Einträge gefunden"); return; }
  const nameVon = (id) => (state.hydranten.find((h) => h.id === id) || {}).name || "";
  const unbekannt = keinTreffer.length ? ` Nicht gefunden (bleiben offen): ${keinTreffer.slice(0, 3).map((g) => g.name).join(", ")}${keinTreffer.length > 3 ? " …" : ""}.` : "";
  const frage = `Nachtrag einlesen? ${ergaenzt.size} Hydranten werden ergänzt (nur leere Felder), ${abweich.size} haben abweichende Werte (zweite Rückfrage), ${ohneAenderung.length} sind schon gleich, ${keinTreffer.length} nicht gefunden.${fotoZiele.size ? ` ${fotoZiele.size} Lagebilder werden übernommen${fotoVorhanden ? ` (bei ${fotoVorhanden} ist schon eines vorhanden und bleibt)` : ""}.` : (fotoVorhanden ? ` Bei ${fotoVorhanden} Hydranten ist schon ein Lagebild vorhanden, es bleibt erhalten.` : "")}${unbekannt}${pruefSofort.size ? ` ${pruefSofort.size} werden als „Zu prüfen“ markiert.` : ""}`;
  const anwenden = async (liste) => {
    const ts = liste.map((u) => ({ ...u, geaendertVon: state.session, _dirty: true, _v: (u._v || 0) + 1 }));
    if (!ts.length) return;
    await dbPutMany(ts);
    const m = new Map(ts.map((u) => [u.id, u]));
    state.hydranten = state.hydranten.map((h) => m.get(h.id) || h);
    syncAlles();
    render();
  };
  const idsFuer = (hids) => hids.flatMap((id) => idsVon.get(id) || []);
  zeigeJaNeinDialog(frage, async () => {
    if (!(await schreibePruefhinweise(pruefSofort))) return; // erst markieren, dann übernehmen: kein ergänzter Wert ohne Hinweis
    let fotoFehler = 0;
    for (const [id, pfad] of fotoZiele) {
      try {
        const { data, error } = await sb.storage.from(FOTO_BUCKET).download(pfad);
        if (error || !data) throw error || new Error("leer");
        const basis = ergaenzt.get(id) || { ...state.hydranten.find((h) => h.id === id) };
        ergaenzt.set(id, { ...basis, lageFoto: data, _lageFotoGeaendert: true });
      } catch (e) { console.error(e); fotoFehler++; }
    }
    await anwenden([...ergaenzt.values()]);
    showToast(`Nachtrag: ${ergaenzt.size} ergänzt${fotoZiele.size ? `, ${fotoZiele.size - fotoFehler} Lagebilder` : ""}${fotoFehler ? `, ${fotoFehler} Lagebilder nicht ladbar` : ""}`);
    const fertig = [...ergaenzt.keys()].filter((id) => !abweich.has(id)).concat(ohneAenderung);
    if (opts.nachher) await opts.nachher({ uebernommen: idsFuer(fertig), verworfen: [] });
    if (abweich.size > 0) {
      zeigeJaNeinDialog(`${abweich.size} Hydranten haben bereits andere Werte (z. B. ${[...abweich.keys()].slice(0, 2).map(nameVon).join(", ")}). Mit den Werten aus dem Nachtrag überschreiben? (Nein = bestehende behalten)`, async () => {
        if (!(await schreibePruefhinweise(pruefSpaeter))) return;
        const liste = [...abweich.entries()].map(([id, felder]) => ({ ...state.hydranten.find((h) => h.id === id), ...felder }));
        await anwenden(liste);
        showToast(`${liste.length} Hydranten überschrieben`);
        if (opts.nachher) await opts.nachher({ uebernommen: idsFuer([...abweich.keys()]), verworfen: [] });
      }, async () => {
        if (opts.nachher) await opts.nachher({ uebernommen: [], verworfen: idsFuer([...abweich.keys()].filter((id) => !ergaenzt.has(id))) });
      });
    }
  });
}

function handleNachtragFile(e) {
  if (state.session !== "App-Admin") { showToast("Nachtrag-Import ist nur für den App-Admin verfügbar"); e.target.value = ""; return; }
  const file = e.target.files[0];
  if (!file || typeof XLSX === "undefined") return;
  const reader = new FileReader();
  reader.onload = (evt) => {
    try {
      const wb = XLSX.read(evt.target.result, { type: "binary" });
      const sheet = wb.Sheets["Nachtrag"] || wb.Sheets[wb.SheetNames[0]];
      const items = XLSX.utils.sheet_to_json(sheet).map((r) => ({
        name: String(r.Name ?? "").trim(), nrNeu: String(r.HydrantennummerNeu ?? "").trim(), nrAlt: String(r.HydrantennummerAlt ?? "").trim(),
        lat: nachtragZahl(r.Breitengrad), lng: nachtragZahl(r.Laengengrad), nw: nachtragNennweite(r.Nennweite),
        acc: nachtragZahl(r.Genauigkeit_m), zeit: String(r.Erfasst_am ?? ""), ids: [],
        pruefQuelle: String(r.ZuPruefenQuelle ?? "").trim(),
      })).filter((it) => it.name);
      verarbeiteNachtrag(items);
    } catch (err) {
      console.error(err);
      showToast("Nachtrag konnte nicht gelesen werden");
    } finally {
      e.target.value = "";
    }
  };
  reader.readAsBinaryString(file);
}

/* Link zur Erfassungs-App (liegt im Unterordner dieser Seite) per Teilen-Menü oder Zwischenablage weitergeben */
async function teileErfassungsLink() {
  const link = location.origin + "/erfassung/";
  const text = `Hydranten Erfassung der Feuerwehr Kleve: Position und Nennweite erfassen.\n${link}\nDas Passwort bekommst du separat.`;
  if (navigator.share) {
    try { await navigator.share({ title: "Hydranten Erfassung", text }); return; } catch (e) { if (e && e.name === "AbortError") return; }
  }
  const ok = await textKopieren(text);
  showToast(ok ? "Link kopiert, jetzt in Mail oder Messenger einfügen" : "Kopieren nicht möglich: " + link);
}

/* Link zur Hydranten-App (Hauptseite) weitergeben */
async function teileHauptLink(mitInstallation) {
  const link = location.origin + "/";
  const text = mitInstallation
    ? `Hydranten-App der Feuerwehr Kleve\n${link}\n\nInstallieren:\n- Android (Chrome): Link öffnen, Menü (drei Punkte) > "App installieren" oder "Zum Startbildschirm hinzufügen".\n- iPhone (Safari): Link öffnen, Teilen-Symbol > "Zum Home-Bildschirm".\n\nDie Zugangsdaten bekommst du separat.`
    : `Hydranten-App der Feuerwehr Kleve: Hydranten ansehen, Zustand melden.\n${link}\nDie Zugangsdaten bekommst du separat.`;
  if (navigator.share) {
    try { await navigator.share({ title: "Hydranten-App Feuerwehr Kleve", text }); return; } catch (e) { if (e && e.name === "AbortError") return; }
  }
  const ok = await textKopieren(text);
  showToast(ok ? "Link kopiert, jetzt in Mail oder Messenger einfügen" : "Kopieren nicht möglich: " + link);
}

/* ---------- Präsenz: wer ist gerade online (nur Zählung je Einheit, keine Namen) ---------- */
let praesenzTimer = null;
let praesenzAnzeigeTimer = null;
let praesenzIdFallback = null;
function praesenzClientId() {
  try {
    let id = localStorage.getItem("praesenzClientId");
    if (!id) { id = crypto.randomUUID(); localStorage.setItem("praesenzClientId", id); }
    return id;
  } catch (e) {
    if (!praesenzIdFallback) praesenzIdFallback = crypto.randomUUID();
    return praesenzIdFallback;
  }
}
async function praesenzMelden() {
  if (!sb || !state.session || !navigator.onLine || document.hidden) return;
  try { await sb.rpc("praesenz_melden", { p_client: praesenzClientId() }); } catch (e) {}
}
function starteHerzschlag() {
  clearInterval(praesenzTimer);
  praesenzMelden();
  praesenzTimer = setInterval(praesenzMelden, 60000);
}
async function stoppeHerzschlag() {
  clearInterval(praesenzTimer);
  praesenzTimer = null;
  if (sb && navigator.onLine) { try { await sb.rpc("praesenz_abmelden", { p_client: praesenzClientId() }); } catch (e) {} }
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && praesenzTimer) praesenzMelden(); });

async function ladePraesenz() {
  const el = document.getElementById("praesenz-inhalt");
  if (!el) return;
  if (state.session !== "App-Admin") return;
  if (!sb || !navigator.onLine) { el.textContent = "Dafür ist eine Internetverbindung nötig."; return; }
  const seit = new Date(Date.now() - 150 * 1000).toISOString();
  const { data, error } = await sb.from("praesenz").select("einheit, client_id").gte("zuletzt", seit);
  if (!document.getElementById("praesenz-inhalt")) return;
  if (error) { console.error(error); el.textContent = "Anzeige konnte nicht geladen werden."; return; }
  const alle = (data || []).filter((r) => r.einheit !== "App-Admin");
  const hyd = alle.filter((r) => r.einheit !== "Erfassung");
  const erf = alle.filter((r) => r.einheit === "Erfassung");
  const geraete = (n) => `${n} ${n === 1 ? "Gerät" : "Geräte"}`;
  const kopf = (titel, n) => `<div style="display:flex;justify-content:space-between;font-size:14px;color:#1f2937;margin:10px 0 4px;"><b>${titel}</b><b>${geraete(n)}</b></div>`;
  const je = {};
  hyd.forEach((r) => { je[r.einheit] = (je[r.einheit] || 0) + 1; });
  const zeilen = Object.keys(je).sort((a, b) => a.localeCompare(b, "de")).map((e) => `<div style="display:flex;justify-content:space-between;padding-left:8px;"><span>${esc(e)}</span><span>${je[e]}</span></div>`).join("");
  let html = kopf("Hydranten-App", hyd.length);
  html += hyd.length ? zeilen : `<div style="padding-left:8px;">niemand angemeldet</div>`;
  html += kopf("Erfassungs-App (Helfer)", erf.length);
  if (!erf.length) html += `<div style="padding-left:8px;">niemand angemeldet</div>`;
  el.innerHTML = html;
}

/* Offene Nachträge der Helfer vom Server holen und übernehmen */
async function holeHelferNachtrag() {
  if (state.session !== "App-Admin") { showToast("Nur für den App-Admin verfügbar"); return; }
  if (!sb || !navigator.onLine) { showToast("Dafür ist eine Internetverbindung nötig"); return; }
  const { data, error } = await sb.from("nachtrag").select("*").eq("status", "offen").order("erfasst_am").limit(1000);
  if (error) { console.error(error); showToast("Nachträge konnten nicht geladen werden"); return; }
  if (!data.length) { showToast("Keine offenen Nachträge von Helfern"); return; }
  const items = data.map((r) => ({
    name: r.name, nrNeu: r.nr_neu, nrAlt: r.nr_alt, lat: r.lat, lng: r.lng, nw: r.nennweite,
    acc: r.genauigkeit_m, zeit: r.erfasst_am, ids: [r.id], fotoPfad: r.lage_foto_pfad || null,
  }));
  const markieren = async (ids, status) => {
    if (!ids.length) return;
    for (let i = 0; i < ids.length; i += 100) {
      const { error: e2 } = await sb.from("nachtrag").update({ status }).in("id", ids.slice(i, i + 100));
      if (e2) { console.error(e2); showToast("Status der Nachträge konnte nicht gesetzt werden"); return; }
    }
  };
  verarbeiteNachtrag(items, {
    nachher: async ({ uebernommen, verworfen }) => { await markieren(uebernommen, "uebernommen"); await markieren(verworfen, "verworfen"); },
  });
}

function renderInfo() {
  const vollzugriff = isSonderrolle(state.session);
  return `
    <button class="back-link" id="btn-info-back">‹ Zurück</button>
    <h2 style="font-weight:600;margin:0 0 14px;">Info</h2>

    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <div style="font-weight:600;font-size:14px;">Hinweise</div>
        ${vollzugriff ? `<button type="button" id="btn-info-edit" class="btn btn-ghost" style="padding:5px 12px;font-size:12px;">${state.infoEditMode ? "Fertig" : "Bearbeiten"}</button>` : ""}
      </div>
      ${state.infoEditMode
        ? `<textarea id="info-textarea" rows="6" class="info-textarea">${esc(state.infoText)}</textarea>
           <button type="button" id="btn-info-save" class="btn btn-primary btn-full" style="margin-top:8px;">Speichern</button>`
        : (state.infoText
            ? `<p style="font-size:14px;white-space:pre-wrap;margin:0;">${esc(state.infoText)}</p>`
            : `<p style="font-size:14px;color:#9CA3AF;margin:0;">Noch keine Hinweise hinterlegt.</p>`)
      }
    </div>

    <div class="card">
      <div style="font-weight:600;font-size:14px;margin-bottom:6px;">Abgleich mit dem Server</div>
      <p style="font-size:13px;margin:0 0 4px;color:#374151;">Angemeldet als: ${esc(state.session)}</p>
      <p style="font-size:13px;margin:0 0 4px;color:#374151;">Letzter erfolgreicher Abgleich: ${state.letzterSync ? new Date(state.letzterSync).toLocaleTimeString("de-DE") : "noch keiner"}</p>
      <p style="font-size:13px;margin:0 0 4px;color:#374151;">Noch nicht übertragen: ${state.hydranten.filter((x) => x._dirty).length} Hydrant(en)</p>
      ${state.syncFehler ? `<p style="font-size:13px;margin:0 0 6px;color:#C22E2E;">Letzter Fehler: ${esc(state.syncFehler)}</p>` : ""}
      <button type="button" id="btn-sync-jetzt" class="btn btn-outline" style="margin-top:6px;">Jetzt abgleichen</button>
    </div>

    <div class="card" style="padding:0;overflow:hidden;">
      <button type="button" class="info-link-row" data-doc="impressum">
        <span>Impressum</span><span class="info-link-chevron">›</span>
      </button>
      <button type="button" class="info-link-row" data-doc="disclaimer" style="border-top:1px solid #e5e7eb;">
        <span>Disclaimer</span><span class="info-link-chevron">›</span>
      </button>
    </div>
  `;
}

function renderInfoDoc(kind) {
  const vollzugriff = isSonderrolle(state.session);
  const title = kind === "impressum" ? "Impressum" : "Disclaimer";
  const text = kind === "impressum" ? state.impressumText : state.disclaimerText;
  return `
    <button class="back-link" id="btn-infodoc-back">‹ Zurück</button>
    <h2 style="font-weight:600;margin:0 0 14px;">${title}</h2>
    <div class="card">
      ${vollzugriff ? `<div style="text-align:right;margin-bottom:8px;"><button type="button" id="btn-infodoc-edit" class="btn btn-ghost" style="padding:5px 12px;font-size:12px;">${state.infoEditMode ? "Fertig" : "Bearbeiten"}</button></div>` : ""}
      ${state.infoEditMode
        ? `<div class="doc-toolbar">
             <button type="button" class="btn btn-ghost doc-fmt" data-fmt="h1" title="Große Überschrift">Überschrift</button>
             <button type="button" class="btn btn-ghost doc-fmt" data-fmt="h2" title="Zwischenüberschrift">Zwischentitel</button>
             <button type="button" class="btn btn-ghost doc-fmt" data-fmt="b" title="Fett"><b>F</b></button>
             <button type="button" class="btn btn-ghost doc-fmt" data-fmt="i" title="Kursiv"><i>K</i></button>
             <button type="button" class="btn btn-ghost doc-fmt" data-fmt="li" title="Aufzählung">• Liste</button>
           </div>
           <textarea id="infodoc-textarea" rows="14" class="info-textarea">${esc(text)}</textarea>
           <p class="doc-hinweis">Text markieren und oben auf Fett, Kursiv oder Überschrift tippen. E-Mail-Adressen werden automatisch zu Links.</p>
           <button type="button" id="btn-infodoc-save" class="btn btn-primary btn-full" style="margin-top:8px;">Speichern</button>`
        : (text
            ? `<div class="doc-text">${formatiereDokument(text)}</div>`
            : `<p style="font-size:14px;color:#9CA3AF;margin:0;">Noch kein ${title} hinterlegt.</p>`)
      }
    </div>
  `;
}

/* Einfache, sichere Formatierung für Impressum/Disclaimer: "# " Überschrift, "## " Zwischentitel,
   "- " Aufzählung, **fett**, *kursiv*, Leerzeile = neuer Absatz. Alles andere bleibt Text (wird escaped). */
function formatiereDokument(text) {
  const inline = (s) => esc(s)
    .replace(/([\w.+-]+@[\w-]+(?:\.[\w-]+)+)/g, '<a href="mailto:$1">$1</a>')
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(\S(?:.*?\S)?)\*/g, "<em>$1</em>");
  const out = [];
  let absatz = [];
  let liste = [];
  const flush = () => {
    if (absatz.length) { out.push(`<p>${absatz.join("<br>")}</p>`); absatz = []; }
    if (liste.length) { out.push(`<ul>${liste.map((x) => `<li>${x}</li>`).join("")}</ul>`); liste = []; }
  };
  String(text).replace(/\r/g, "").split("\n").forEach((zeile) => {
    let m;
    if (!zeile.trim()) { flush(); }
    else if ((m = zeile.match(/^##\s+(.*)$/))) { flush(); out.push(`<h4 class="doc-h2">${inline(m[1])}</h4>`); }
    else if ((m = zeile.match(/^#\s+(.*)$/))) { flush(); out.push(`<h3 class="doc-h1">${inline(m[1])}</h3>`); }
    else if ((m = zeile.match(/^[-•]\s+(.*)$/))) { if (absatz.length) flush(); liste.push(inline(m[1])); }
    else { if (liste.length) flush(); absatz.push(inline(zeile)); }
  });
  flush();
  return out.join("");
}

/* Knöpfe über dem Textfeld: setzen die Markierung um die markierte Stelle bzw. vor die aktuelle Zeile */
function dokumentFormatAnwenden(art) {
  const ta = document.getElementById("infodoc-textarea");
  if (!ta) return;
  let { selectionStart: a, selectionEnd: b, value: v } = ta;
  if (art === "b" || art === "i") {
    const mk = art === "b" ? "**" : "*";
    const sel = v.slice(a, b) || "Text";
    ta.value = v.slice(0, a) + mk + sel + mk + v.slice(b);
    ta.setSelectionRange(a + mk.length, a + mk.length + sel.length);
  } else {
    const pre = art === "h1" ? "# " : art === "h2" ? "## " : "- ";
    const start = v.lastIndexOf("\n", a - 1) + 1;
    let end = v.indexOf("\n", b); if (end < 0) end = v.length;
    const block = v.slice(start, end).split("\n").map((l) => {
      const clean = l.replace(/^(#{1,2}\s+|[-•]\s+)/, "");
      return l.startsWith(pre) ? clean : pre + clean;
    }).join("\n");
    ta.value = v.slice(0, start) + block + v.slice(end);
    ta.setSelectionRange(start, start + block.length);
  }
  ta.focus();
}

// Einheitlicher aufklappbarer Abschnitt für die Statistik-Seite - erweiterbar: für jede neue
// Statistik einfach einen weiteren Aufruf mit eigenem Schlüssel/Titel/Kurzstatus/Inhalt ergänzen.
function statistikAbschnittHTML(key, titel, kurzstatus, inhaltHTML) {
  const aufgeklappt = !!state.statistikAbschnitte[key];
  return `
    <div class="card statistik-bezirk-card">
      <button type="button" class="statistik-abschnitt-header" data-abschnitt="${key}">
        <span style="font-weight:600;font-size:14px;">${titel}</span>
        <span style="font-size:12.5px;color:#6b7280;display:flex;align-items:center;gap:6px;">${kurzstatus ? `<span>${kurzstatus}</span>` : ""}<span>${aufgeklappt ? "▴" : "▾"}</span></span>
      </button>
      ${aufgeklappt ? `<div class="statistik-abschnitt-inhalt">${inhaltHTML}</div>` : ""}
    </div>
  `;
}

// Auswahl der Einheit oben auf der Statistik (für App-Admin und die Stadtwerke-Ansicht gleich).
function statistikEinheitAuswahlHTML() {
  const { liste, anzahl } = statistikEinheiten();
  if (liste.length === 0) return "";
  const aktuell = statistikEinheit();
  return `
    <div class="field" style="margin-bottom:12px;">
      <span class="lbl">Einheit</span>
      <select id="statistik-einheit-select" class="bezirk-select" style="font-weight:600;">
        ${liste.map((e) => `<option value="${esc(e)}" ${e === aktuell ? "selected" : ""}>${esc(e)} (${anzahl[e]} Hydranten)</option>`).join("")}
      </select>
    </div>`;
}

// Gemeinsamer Inhalt der Statistik (Kontrollrunde + Gesamtübersicht + Koordinaten-Lücken-Link),
// wiederverwendet von der App-Admin-eigenen Statistikseite UND der in "Daten" eingebetteten
// Statistik-Ansicht von Stadtwerke/Wehrführung (siehe renderDatenEingeschraenkt()).
function statistikInhaltHTML(opts) {
  opts = opts || {};
  const nurUebersicht = !!opts.nurUebersicht;
  const stat = berechneStatistik(statistikEinheit());
  const quote = stat.gesamt > 0 ? Math.round((stat.gesamtFertig / stat.gesamt) * 100) : 0;

  const gesamtKurzstatus = `${stat.gesamtFertig} fertig, ${stat.gesamtOffen} offen`;
  const gesamtInhalt = `
    <div class="hero-box" style="margin-top:0;">
      <div class="hero-eyebrow">Gesamt ${esc(stat.einheit)}</div>
      <div class="hero-big">${stat.gesamtFertig} <span style="font-size:20px;opacity:0.7;">/ ${stat.gesamt}</span></div>
      <div class="hero-sub">${stat.gesamtFertig} fertig, ${stat.gesamtOffen} offen (${quote}\u00A0%)</div>
    </div>

    <button type="button" id="btn-statistik-drucken" class="btn btn-outline btn-full" style="margin-bottom:14px;">🖨 Bezirks-Übersicht ausdrucken</button>

    ${stat.bezirkNamen.length === 0 ? `<div class="empty-state">Noch keine Hydranten für ${esc(stat.einheit)} vorhanden.</div>` : stat.bezirkNamen.map((b) => {
      const d = stat.bezirke[b];
      const komplett = d.offen === 0;
      const aufgeklappt = state.statistikExpandedBezirk === b;
      return `
        <div class="card statistik-bezirk-card statistik-unter-card">
          <button type="button" class="statistik-bezirk-header" data-bezirk="${esc(b)}">
            <div style="display:flex;align-items:center;gap:8px;">
              <span class="statistik-status-dot ${komplett ? "statistik-status-fertig" : d.fertig > 0 ? "statistik-status-teilweise" : "statistik-status-offen"}"></span>
              <span style="font-weight:600;font-size:14px;">Bezirk ${esc(b)}</span>
              ${komplett ? `<span class="pill ok">Fertig</span>` : ""}
            </div>
            <span style="font-size:12.5px;color:#6b7280;">${d.fertig} fertig, ${d.offen} offen ${aufgeklappt ? "▴" : "▾"}</span>
          </button>
          ${aufgeklappt ? `
            <div class="statistik-hydrant-liste">
              ${d.hydranten.map((h) => `
                <div class="statistik-hydrant-zeile">
                  <span>${h.istFertig ? "✅" : "⭕"}</span>
                  <span class="statistik-hydrant-name">${esc(h.name)}</span>
                  <span class="statistik-hydrant-datum">${esc(h.letzteKontrolle || "–")}</span>
                </div>`).join("")}
            </div>
          ` : ""}
        </div>
      `;
    }).join("")}

    ${renderStatistikDruckansicht(stat, quote)}
  `;

  // "Nur Übersicht" (z.B. Stadtwerke): ausschließlich die Gesamtübersicht direkt anzeigen, ohne
  // eigene Kontrollrunde starten/verwalten zu können und ohne den Koordinaten-Lücken-Link.
  if (nurUebersicht) return statistikEinheitAuswahlHTML() + gesamtInhalt;

  const kontrollrundeKurzstatus = state.kontrollStartdatum ? `seit ${esc(state.kontrollStartdatum)}` : "nicht gestartet";
  const kontrollrundeInhalt = `
    ${state.kontrollStartdatum ? `
      <p style="font-size:13px;color:#374151;margin:0 0 10px;">Läuft seit <strong>${esc(state.kontrollStartdatum)}</strong> (Hydranten mit Kontrolldatum ab diesem Tag gelten als "fertig").${state.kontrollEnddatum1 ? ` Ziel 1: <strong>${esc(state.kontrollEnddatum1)}</strong>.` : ""}${state.kontrollEnddatum2 ? ` Ziel 2: <strong>${esc(state.kontrollEnddatum2)}</strong>.` : ""}</p>
    ` : `
      <p style="font-size:13px;color:#9CA3AF;margin:0 0 10px;">Noch keine Kontrollrunde gestartet – solange kein Startdatum gesetzt ist, gilt kein Hydrant als "fertig".</p>
    `}
    <p style="font-size:11.5px;color:#6b7280;margin:0 0 10px;">Die Kontrollrunde gilt für alle Einheiten gemeinsam.</p>
    ${fieldHTML("statistik-startdatum", "Startdatum", `<input type="date" id="statistik-startdatum" value="${esc(state.kontrollStartdatum || "")}" />`)}
    <div class="row-2">
      ${fieldHTML("statistik-enddatum1", "Erstes Enddatum (nur zur Übersicht)", `<input type="date" id="statistik-enddatum1" value="${esc(state.kontrollEnddatum1 || "")}" />`)}
      ${fieldHTML("statistik-enddatum2", "Zweites Enddatum (nur zur Übersicht)", `<input type="date" id="statistik-enddatum2" value="${esc(state.kontrollEnddatum2 || "")}" />`)}
    </div>
    <p style="font-size:11px;color:#9CA3AF;margin:-8px 0 12px;">Die beiden Enddaten dienen nur eurer eigenen Übersicht/Planung und beenden die Kontrollrunde nicht automatisch.</p>
    <button type="button" id="btn-statistik-speichern" class="btn btn-primary btn-full">Speichern</button>
    <div class="btn-row" style="margin-top:8px;">
      <button type="button" id="btn-statistik-heute-starten" class="btn btn-ghost">Neue Runde ab heute starten</button>
      <button type="button" id="btn-statistik-startdatum-loeschen" class="btn btn-outline-danger" style="${state.kontrollStartdatum ? "" : "display:none;"}">Startdatum löschen</button>
    </div>
  `;

  return `
    ${statistikEinheitAuswahlHTML()}

    <button type="button" id="btn-koordinaten-oeffnen" class="info-link-row" style="border-radius:12px;box-shadow:0 1px 3px rgba(0,0,0,0.05);margin-bottom:14px;">
      <span>📍 Hydranten ohne Koordinaten (alle Einheiten)</span><span class="info-link-chevron">›</span>
    </button>

    ${stat.einheit === ABSCHLUSS_EINHEIT
      ? (state.kontrollGesamtAbschlussdatum ? `
      <div class="card statistik-abschluss-karte">
        🏆 Alle Bezirke komplett abgeschlossen am <strong>${esc(state.kontrollGesamtAbschlussdatum)}</strong>
      </div>
    ` : "")
      : (state.kontrollStartdatum && stat.gesamt > 0 && stat.gesamtOffen === 0 ? `
      <div class="card statistik-abschluss-karte">
        🏆 Alle Bezirke von ${esc(stat.einheit)} sind in dieser Kontrollrunde komplett abgeschlossen.
      </div>
    ` : "")}

    ${statistikAbschnittHTML("kontrollrunde", "🚦 Kontrollrunde", kontrollrundeKurzstatus, kontrollrundeInhalt)}
    ${statistikAbschnittHTML("gesamt", "📊 Gesamtübersicht", gesamtKurzstatus, gesamtInhalt)}
  `;
}

function renderStatistik() {
  return `
    <button class="back-link" id="btn-statistik-back">‹ Zurück</button>
    <h2 style="font-weight:600;margin:0 0 4px;">Statistik – ${esc(statistikEinheit())}</h2>
    <p style="font-size:12px;color:#9CA3AF;margin:0 0 14px;">Einheit oben wählen. Abschnitte antippen zum Auf-/Zuklappen.</p>
    ${statistikInhaltHTML()}
  `;
}

// Rein für den Ausdruck gedacht: nur eine Bezirks-Übersicht (Zahlen), keine Einzelhydranten.
// Auf dem Bildschirm unsichtbar, erscheint ausschließlich über die Drucken-Funktion (siehe CSS
// @media print). So bleibt der Ausdruck kompakt und übersichtlich, statt lange Hydranten-Listen
// mit auszudrucken.
function renderKoordinatenUebersicht() {
  const daten = berechneKoordinatenLuecken();
  return `
    <button class="back-link" id="btn-koordinaten-back">‹ Zurück</button>
    <h2 style="font-weight:600;margin:0 0 4px;">Hydranten ohne Koordinaten</h2>
    <p style="font-size:12px;color:#9CA3AF;margin:0 0 14px;">Einheitenübergreifend – nicht auf eine Einheit beschränkt.</p>

    <div class="hero-box">
      <div class="hero-eyebrow">Fehlende Koordinaten</div>
      <div class="hero-big">${daten.anzahlFehlend} <span style="font-size:20px;opacity:0.7;">/ ${daten.gesamt}</span></div>
      <div class="hero-sub">${daten.anzahlFehlend === 0 ? "Alle Hydranten haben Koordinaten 🎉" : `${daten.bezirkNamen.length} Bezirk(e) betroffen`}</div>
    </div>

    ${daten.alleBezirkNamen.map((b) => {
          const liste = daten.bezirke[b] || [];
          const gesamtB = daten.gesamtJeBezirk[b];
          if (liste.length === 0) {
            return `
            <div class="card statistik-bezirk-card">
              <div class="koordinaten-bezirk-header" style="cursor:default;">
                <div style="display:flex;align-items:center;gap:8px;">
                  <span class="statistik-status-dot statistik-status-fertig"></span>
                  <span style="font-weight:600;font-size:14px;">Bezirk ${esc(b)}</span>
                </div>
                <span style="font-size:12.5px;color:#2E7D46;font-weight:600;">✓ vollständig · ${gesamtB} von ${gesamtB}</span>
              </div>
            </div>`;
          }
          const aufgeklappt = state.koordinatenExpandedBezirk === b;
          return `
            <div class="card statistik-bezirk-card">
              <button type="button" class="koordinaten-bezirk-header" data-bezirk="${esc(b)}">
                <div style="display:flex;align-items:center;gap:8px;">
                  <span class="statistik-status-dot statistik-status-offen"></span>
                  <span style="font-weight:600;font-size:14px;">Bezirk ${esc(b)}</span>
                </div>
                <span style="font-size:12.5px;color:#6b7280;">${liste.length} von ${gesamtB} ohne Koordinaten ${aufgeklappt ? "▴" : "▾"}</span>
              </button>
              ${aufgeklappt ? `
                <div class="statistik-hydrant-liste">
                  ${liste.map((h) => `
                    <button type="button" class="koordinaten-hydrant-zeile" data-id="${h.id}">
                      <span>📍</span>
                      <span class="statistik-hydrant-name">${esc(h.name)}</span>
                      <span class="statistik-hydrant-datum">${esc(h.einheit || "–")}</span>
                    </button>`).join("")}
                </div>
              ` : ""}
            </div>
          `;
        }).join("")}
  `;
}

function renderStatistikDruckansicht(stat, quote) {
  return `
    <div id="statistik-druckansicht">
      <h1>Hydranten-Kontrollstatistik – ${esc(stat.einheit)}</h1>
      <p>Ausgedruckt am ${esc(todayStr())}</p>
      ${state.kontrollStartdatum ? `<p>Kontrollrunde seit: ${esc(state.kontrollStartdatum)}</p>` : `<p>Keine Kontrollrunde gestartet.</p>`}
      ${state.kontrollEnddatum1 ? `<p>Ziel 1: ${esc(state.kontrollEnddatum1)}</p>` : ""}
      ${state.kontrollEnddatum2 ? `<p>Ziel 2: ${esc(state.kontrollEnddatum2)}</p>` : ""}
      ${state.kontrollGesamtAbschlussdatum ? `<p><strong>Komplett abgeschlossen am: ${esc(state.kontrollGesamtAbschlussdatum)}</strong></p>` : ""}
      <table class="druck-tabelle">
        <thead>
          <tr><th>Bezirk</th><th>Fertig</th><th>Offen</th><th>Gesamt</th><th>Status</th></tr>
        </thead>
        <tbody>
          ${stat.bezirkNamen.map((b) => {
            const d = stat.bezirke[b];
            const komplett = d.offen === 0;
            return `<tr><td>Bezirk ${esc(b)}</td><td>${d.fertig}</td><td>${d.offen}</td><td>${d.fertig + d.offen}</td><td>${komplett ? "Fertig" : "Offen"}</td></tr>`;
          }).join("")}
        </tbody>
        <tfoot>
          <tr><td>Gesamt</td><td>${stat.gesamtFertig}</td><td>${stat.gesamtOffen}</td><td>${stat.gesamt}</td><td>${quote}\u00A0% fertig</td></tr>
        </tfoot>
      </table>
    </div>
  `;
}

/* ---------- Offline-Kachel-Download ---------- */
async function downloadTiles() {
  const statusEl = document.getElementById("tile-download-status");
  const btn = document.getElementById("btn-download-tiles");

  const bounds = computeBounds(state.hydranten);
  if (!bounds) { showToast("Keine Hydranten mit Position vorhanden"); return; }
  if (!("caches" in window)) { showToast("Offline-Speicher wird von diesem Browser nicht unterstützt"); return; }

  const pad = 0.01; // ca. 1 km Puffer rund um die äußersten Hydranten
  const b = { minLat: bounds.minLat - pad, maxLat: bounds.maxLat + pad, minLng: bounds.minLng - pad, maxLng: bounds.maxLng + pad };

  let tiles = [];
  for (let z = OFFLINE_ZOOM_MIN; z <= OFFLINE_ZOOM_MAX; z++) {
    const nw = tileXY(b.maxLat, b.minLng, z);
    const se = tileXY(b.minLat, b.maxLng, z);
    for (let x = nw.x; x <= se.x; x++) {
      for (let y = nw.y; y <= se.y; y++) tiles.push({ x, y, z });
    }
  }

  if (tiles.length === 0) { showToast("Keine Kacheln zu laden"); return; }
  if (tiles.length > MAX_OFFLINE_TILES) {
    if (!confirm(`Das wären ${tiles.length} Kacheln – das kann lange dauern und viel Datenvolumen benötigen. Trotzdem fortfahren?`)) return;
  }

  btn.disabled = true;
  btn.textContent = "Lädt…";
  const cache = await caches.open(TILES_CACHE_NAME);
  let done = 0, failed = 0;

  for (const t of tiles) {
    const url = tileUrl(t.z, t.x, t.y);
    try {
      // no-cors: OSM-Tile-Server senden i. d. R. keine CORS-Header. Die dadurch
      // "opaque" Antwort lässt sich trotzdem in der Cache API speichern (Standard-
      // Muster für Drittanbieter-Ressourcen ohne CORS) und später offline ausliefern.
      const res = await fetch(url, { mode: "no-cors" });
      await cache.put(url, res);
      done++;
    } catch (e) {
      failed++;
    }
    if ((done + failed) % 15 === 0 || done + failed === tiles.length) {
      statusEl.textContent = `${done + failed} / ${tiles.length} Kacheln verarbeitet${failed ? ` (${failed} fehlgeschlagen)` : ""}…`;
    }
    await new Promise((r) => setTimeout(r, 30)); // Server nicht überlasten
  }

  statusEl.textContent = `Fertig: ${done} Kacheln gespeichert (Zoomstufen ${OFFLINE_ZOOM_MIN}–${OFFLINE_ZOOM_MAX})${failed ? `, ${failed} fehlgeschlagen` : ""}.`;
  btn.disabled = false;
  btn.textContent = "Kacheln jetzt herunterladen";
  showToast("Kartenkacheln heruntergeladen");
}

/* ---------- Login (Supabase) ---------- */
const SUPABASE_URL = "https://icepfjtifsdbefrgilan.supabase.co";
const SUPABASE_KEY = "sb_publishable_oFDN741MtN1_XwVBj4ku8g_j7gqs29P"; // öffentlicher Schlüssel, darf in der App stehen
const LOGIN_DOMAIN = "lz-kleve.de";
const ROLLE_CACHE_KEY = "hydranten-rolle";
let sb = null;
try { sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true } }); } catch (e) { console.error("Supabase nicht geladen", e); }

function benutzernameZuEmail(eingabe) {
  const n = (eingabe || "").trim().toLowerCase();
  return n.includes("@") ? n : `${n}@${LOGIN_DOMAIN}`;
}

async function ladeRolleVonServer(userId) {
  const { data, error } = await sb.from("profile").select("rolle").eq("user_id", userId).maybeSingle();
  if (error) throw error;
  return data ? data.rolle : null;
}

function renderLoginScreen() {
  const el = document.getElementById("login-screen");
  el.innerHTML = `
    <div class="login-card">
      <img class="login-logo" src="data:image/png;base64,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" alt="Logo" />
      <div class="login-title">Hydranten Feuerwehr Kleve</div>
      <div class="login-sub">Bitte anmelden</div>

      <div class="field" style="margin-top:12px;">
        <span class="lbl">Benutzername</span>
        <input type="text" id="login-user" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="z.B. lz-kleve" />
      </div>
      <div class="field" style="margin-top:8px;">
        <span class="lbl">Passwort</span>
        <input type="password" id="login-pass" autocomplete="current-password" placeholder="Passwort" />
      </div>
      <p id="login-error" class="error-text"></p>
      <button id="btn-login" class="btn btn-primary btn-full" style="margin-top:6px;">Anmelden</button>
      <div class="login-hint">Zugangsdaten bekommst du vom App-Admin. Pro Einheit gibt es einen gemeinsamen Zugang.</div>
      <div class="copyright-line">© 2026 Simone Loosen · Konzeption, Softwareentwicklung &amp; Gestaltung</div>
    </div>
  `;
  document.getElementById("btn-login").addEventListener("click", handleLogin);
  document.getElementById("login-pass").addEventListener("keydown", (e) => { if (e.key === "Enter") handleLogin(); });
  document.getElementById("login-user").addEventListener("keydown", (e) => { if (e.key === "Enter") document.getElementById("login-pass").focus(); });
}

/* ---------- Zwei-Faktor-Anmeldung (nur App-Admin, nur in der App; Code aus Authenticator-App) ---------- */
function mfaKarte(html) {
  const card = document.querySelector("#login-screen .login-card");
  if (card) card.innerHTML = html;
  return card;
}
function mfaCodeAbfragen(factorId, einrichtung) {
  return new Promise((resolve) => {
    const kopf = einrichtung
      ? `<div class="login-title">Zwei-Faktor einrichten</div>
         <div class="login-sub">1. Authenticator-App öffnen (z. B. Google oder Microsoft Authenticator)<br>2. QR-Code scannen<br>3. Den angezeigten 6-stelligen Code unten eingeben</div>
         <div style="text-align:center;margin:10px 0;"><img src="${einrichtung.qr}" alt="QR-Code" style="width:180px;height:180px;background:#fff;" /></div>
         <div style="font-size:11px;color:#6b7280;text-align:center;word-break:break-all;">Falls das Scannen nicht klappt, diesen Schlüssel eintippen:<br><b>${einrichtung.secret}</b></div>`
      : `<div class="login-title">Zwei-Faktor-Anmeldung</div>
         <div class="login-sub">Code aus der Authenticator-App eingeben</div>`;
    mfaKarte(`${kopf}
      <div class="field" style="margin-top:12px;"><span class="lbl">6-stelliger Code</span>
        <input type="text" id="mfa-code" inputmode="numeric" autocomplete="one-time-code" maxlength="8" placeholder="123456" /></div>
      <p id="mfa-error" class="error-text"></p>
      <button id="mfa-ok" class="btn btn-primary btn-full" style="margin-top:6px;">Bestätigen</button>
      <button id="mfa-abbruch" class="btn btn-outline btn-full" style="margin-top:8px;">Abbrechen</button>`);
    const codeEl = document.getElementById("mfa-code");
    const errEl = document.getElementById("mfa-error");
    const okBtn = document.getElementById("mfa-ok");
    const pruefen = async () => {
      const code = (codeEl.value || "").replace(/\s/g, "");
      if (!/^\d{6}$/.test(code)) { errEl.textContent = "Bitte den 6-stelligen Code eingeben."; return; }
      okBtn.disabled = true; errEl.textContent = "";
      const { error } = await sb.auth.mfa.challengeAndVerify({ factorId, code });
      if (error) { errEl.textContent = "Code falsch oder abgelaufen. Bitte den aktuellen Code eingeben."; okBtn.disabled = false; codeEl.value = ""; codeEl.focus(); return; }
      resolve(true);
    };
    okBtn.addEventListener("click", pruefen);
    codeEl.addEventListener("keydown", (e) => { if (e.key === "Enter") pruefen(); });
    document.getElementById("mfa-abbruch").addEventListener("click", async () => {
      if (einrichtung) { try { await sb.auth.mfa.unenroll({ factorId }); } catch (e) {} }
      resolve(false);
    });
    codeEl.focus();
  });
}
async function mfaEinrichtenAnbieten() {
  const wahl = await new Promise((resolve) => {
    mfaKarte(`<div class="login-title">Zwei-Faktor-Anmeldung</div>
      <div class="login-sub">Für den App-Admin empfohlen: zusätzlich zum Passwort ein Code aus einer Authenticator-App.</div>
      <button id="mfa-jetzt" class="btn btn-primary btn-full" style="margin-top:12px;">Jetzt einrichten</button>
      <button id="mfa-spaeter" class="btn btn-outline btn-full" style="margin-top:8px;">Später</button>`);
    document.getElementById("mfa-jetzt").addEventListener("click", () => resolve(true));
    document.getElementById("mfa-spaeter").addEventListener("click", () => resolve(false));
  });
  if (!wahl) return true; // ohne Zwei-Faktor weiter
  const { data, error } = await sb.auth.mfa.enroll({ factorType: "totp", friendlyName: "Hydranten-App " + Date.now() });
  if (error || !data || !data.totp) {
    await new Promise((resolve) => {
      mfaKarte(`<div class="login-title">Einrichtung nicht möglich</div>
        <div class="login-sub">${esc(error ? error.message : "Unbekannter Fehler")}</div>
        <button id="mfa-weiter" class="btn btn-primary btn-full" style="margin-top:12px;">Ohne Zwei-Faktor weiter</button>`);
      document.getElementById("mfa-weiter").addEventListener("click", resolve);
    });
    return true;
  }
  return mfaCodeAbfragen(data.id, { qr: data.totp.qr_code, secret: data.totp.secret });
}
// true = Anmeldung darf weitergehen
async function mfaDurchlaufen() {
  const { data: aal, error } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
  if (error) throw error;
  if (aal.currentLevel === "aal2") return true;
  const { data: fl, error: e2 } = await sb.auth.mfa.listFactors();
  if (e2) throw e2;
  const faktor = (fl.totp || []).find((f) => f.status === "verified");
  if (faktor) return mfaCodeAbfragen(faktor.id, null);
  return mfaEinrichtenAnbieten();
}

async function handleLogin() {
  const user = document.getElementById("login-user").value;
  const pass = document.getElementById("login-pass").value;
  const errEl = document.getElementById("login-error");
  const btn = document.getElementById("btn-login");
  if (!user.trim() || !pass) { errEl.textContent = "Bitte Benutzername und Passwort eingeben."; return; }
  if (!sb) { errEl.textContent = "Anmeldung nicht verfügbar (Verbindung prüfen)."; return; }
  errEl.textContent = "";
  btn.disabled = true; btn.textContent = "Anmelden …";
  try {
    const { data, error } = await sb.auth.signInWithPassword({ email: benutzernameZuEmail(user), password: pass });
    if (error) {
      errEl.textContent = /invalid|credentials/i.test(error.message) ? "Benutzername oder Passwort falsch." : "Anmeldung fehlgeschlagen. Bitte Verbindung prüfen.";
      return;
    }
    const rolle = await ladeRolleVonServer(data.user.id);
    if (!rolle) { await sb.auth.signOut(); errEl.textContent = "Diesem Konto ist keine Rolle zugewiesen."; return; }
    if (rolle === "App-Admin") {
      let ok = false;
      try { ok = await mfaDurchlaufen(); } catch (e) { ok = false; }
      if (!ok) {
        await sb.auth.signOut().catch(() => {});
        renderLoginScreen();
        document.getElementById("login-error").textContent = "Zwei-Faktor-Anmeldung nicht abgeschlossen.";
        return;
      }
    }
    try { localStorage.setItem(ROLLE_CACHE_KEY, rolle); } catch (e) {}
    state.session = rolle;
    if (istAppAdmin()) state.pruefhinweise = await getSetting(PRUEF_CACHE_KEY, {});
    showApp();
    syncAlles();
  } catch (e) {
    errEl.textContent = "Anmeldung fehlgeschlagen. Bitte Verbindung prüfen.";
  } finally {
    btn.disabled = false; btn.textContent = "Anmelden";
  }
}

async function stelleSitzungWiederHer() {
  if (!sb) return;
  try {
    const { data } = await sb.auth.getSession();
    if (!data || !data.session) return;
    let rolle = null;
    try { rolle = await ladeRolleVonServer(data.session.user.id); } catch (e) {
      try { rolle = localStorage.getItem(ROLLE_CACHE_KEY); } catch (e2) {}  // offline: zuletzt bekannte Rolle
    }
    if (rolle === "App-Admin") {
      // Ist Zwei-Faktor eingerichtet, aber in dieser Sitzung nicht bestätigt: neu anmelden.
      try {
        const { data: aal } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
        if (aal && aal.nextLevel === "aal2" && aal.currentLevel !== "aal2") return;
      } catch (e) { return; }
    }
    if (rolle) state.session = rolle;
    if (istAppAdmin()) state.pruefhinweise = await getSetting(PRUEF_CACHE_KEY, {});
  } catch (e) {}
}

/* ---------- Automatische Abmeldung nach längerer Inaktivität ---------- */
const INAKTIV_LIMIT_MS = 60 * 60 * 1000; // 60 Minuten ohne Bedienung
let letzteAktivitaet = Date.now();
["pointerdown", "keydown", "touchstart", "wheel"].forEach((ev) =>
  document.addEventListener(ev, () => { letzteAktivitaet = Date.now(); }, { passive: true, capture: true }));
function pruefeInaktivitaet() {
  if (!state.session) { letzteAktivitaet = Date.now(); return; }
  if (Date.now() - letzteAktivitaet > INAKTIV_LIMIT_MS) {
    handleLogout().then(() => showToast("Aus Sicherheitsgründen abgemeldet (lange nicht bedient)"));
  }
}
setInterval(pruefeInaktivitaet, 60000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) pruefeInaktivitaet(); });

async function handleLogout() {
  try { await Promise.race([syncAlles(), new Promise((r) => setTimeout(r, 3000))]); } catch (e) {}
  try { await Promise.race([stoppeHerzschlag(), new Promise((r) => setTimeout(r, 1500))]); } catch (e) {}
  if (sb) sb.auth.signOut().catch(() => {});
  try { localStorage.removeItem(ROLLE_CACHE_KEY); } catch (e) {}
  state.session = null;
  state.pruefhinweise = {};
  setSettingLokal(PRUEF_CACHE_KEY, {}).catch(() => {});
  state.tab = "karte";
  state.selectedId = null;
  // Einsatzleitungs-Pin (automatischer Standort) sowie die Einsatzplanung (manueller Pin +
  // Umkreis-Filter) sind an die aktuelle Einsatzleitungs-Sitzung gebunden und werden beim
  // Ausloggen zurückgesetzt, statt veraltet stehen zu bleiben.
  // Suche, Filter und Kartenausschnitt gehören zur Sitzung: der nächste Nutzer am selben Gerät startet sauber.
  state.search = "";
  state.zustandFilter = "alle";
  state.bezirkFilter = "alle";
  state.mapView = null;
  state.userLoc = null;
  state.einsatzleitungLivePin = null;
  state.einsatzplanungPin = null;
  state.einsatzplanungRadius = null;
  state.einsatzplanungModus = false;
  // Hydrantenkontrolle: nächste Anmeldung startet wieder sauber bei der Bezirksauswahl.
  state.hkAktiv = false;
  state.hkBezirk = "alle";
  state.hkFilter = "offen";
  showLogin();
}

function showApp() {
  document.getElementById("login-screen").classList.add("hidden");
  document.getElementById("app").classList.remove("hidden");
  const badge = document.getElementById("role-badge");
  badge.textContent = isSonderrolle(state.session) ? `🛡 ${state.session} · Vollzugriff` : `${state.session} · eigene Hydranten bearbeitbar`;
  state.karteEinheit = isSonderrolle(state.session) ? "alle" : state.session;
  starteHerzschlag();

  const erfassenNavBtn = document.querySelector('.nav-item[data-tab="hinzufuegen"]');
  if (erfassenNavBtn) erfassenNavBtn.classList.toggle("hidden", !hatErfassenZugriff(state.session));
  if (!hatErfassenZugriff(state.session) && state.tab === "hinzufuegen") state.tab = "karte";

  // Reiter "Daten" nur für Vollzugriffs-Rollen; Einheiten haben dort nichts zu tun.
  const datenNavBtn = document.querySelector('.nav-item[data-tab="daten"]');
  if (datenNavBtn) datenNavBtn.classList.toggle("hidden", !isSonderrolle(state.session));
  if (!isSonderrolle(state.session) && state.tab === "daten") state.tab = "karte";

  const statistikBtn = document.getElementById("btn-statistik");
  if (statistikBtn) statistikBtn.classList.toggle("hidden", !hatStatistikZugriff(state.session));
  if (!hatStatistikZugriff(state.session) && state.tab === "statistik") state.tab = "karte";
  if (!hatStatistikInhaltZugriff(state.session) && state.tab === "statistik-koordinaten") state.tab = "karte";
  if (state.session !== "App-Admin" && (state.tab === "daten-loeschen" || state.tab === "konten" || state.tab === "helfer" || state.tab === "los")) state.tab = "karte";

  if (state.session === "Einsatzleitung" && !state.einsatzleitungLivePin && navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        state.einsatzleitungLivePin = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        if (state.tab === "karte") render();
      },
      () => showToast("Standort für Einsatzleitungs-Pin nicht verfügbar"),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  if (state.neuesArchivJahr && isSonderrolle(state.session)) {
    showToast(`📦 Jahresarchiv ${state.neuesArchivJahr} wurde automatisch erstellt – im Reiter "Daten" herunterladen`);
    state.neuesArchivJahr = null;
  }

  // Info-Hinweis für den App-Admin: neu angelegte Hydranten (z.B. von den Stadtwerken) ohne
  // zugeordneten Bezirk warten auf Zuordnung.
  if (state.session === "App-Admin") {
    const ohneBezirk = state.hydranten.filter((h) => !((h.bezirk || "").trim()));
    if (ohneBezirk.length > 0) zeigeHydrantenOhneBezirkBenachrichtigung(ohneBezirk.length);
  }

  render();
}

function showLogin() {
  document.getElementById("app").classList.add("hidden");
  document.getElementById("login-screen").classList.remove("hidden");
  renderLoginScreen();
}

/* ---------- Init ---------- */
async function init() {
  await loadData();
  await ladeEinstellungenInState();

  await pruefeUndErstelleJahresarchiv();
  state.archivListe = await getAlleArchive();

  document.getElementById("btn-logout").addEventListener("click", () => {
    if (confirm("Wirklich abmelden?")) handleLogout();
  });

  document.getElementById("btn-info").addEventListener("click", () => {
    navVor();
    state.tab = "info";
    state.infoEditMode = false;
    render();
  });

  document.getElementById("btn-statistik").addEventListener("click", () => {
    navVor();
    state.tab = "statistik";
    render();
  });

  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.dataset.tab === "daten" && !isSonderrolle(state.session)) return;
      if (btn.dataset.tab === "hinzufuegen" && !hatErfassenZugriff(state.session)) return; // Sicherheitsnetz, Button ist ohnehin ausgeblendet
      // Direkter Wechsel über die untere Navigation gilt als neuer "Wurzel"-Punkt - die
      // Verlaufstiefe wird zurückgesetzt, damit sich beim erneuten Öffnen tieferer Ansichten
      // keine unpassenden Zurück-Sprünge zu vorher verlassenen Zwischenständen ansammeln.
      history.replaceState({ navTiefe: 0 }, "");
      state.grossZurueck = false;
      state.tab = btn.dataset.tab;
      state.selectedId = null;
      render();
    });
  });

  document.getElementById("import-file").addEventListener("change", handleImportFile);
  document.getElementById("nachtrag-file").addEventListener("change", handleNachtragFile);

  if (!navigator.onLine) {
    document.getElementById("sync-indicator").classList.remove("hidden");
  }
  window.addEventListener("offline", () => document.getElementById("sync-indicator").classList.remove("hidden"));
  window.addEventListener("online", () => { syncAlles(); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") syncAlles(); });
  setInterval(() => { if (document.visibilityState === "visible") syncAlles(); }, 90000);

  await stelleSitzungWiederHer();
  if (state.session) { showApp(); syncAlles(); } else showLogin();
  versteckeSplash();
}

// Start-Bild mindestens kurz zeigen (damit es nicht aufblitzt), dann ausblenden
function versteckeSplash() {
  const el = document.getElementById("splash");
  if (!el) return;
  const rest = Math.max(0, 900 - (performance.now ? performance.now() : 0));
  setTimeout(() => { el.classList.add("weg"); setTimeout(() => el.remove(), 450); }, rest);
}

init();
