import { PERSONS, PARENTS, EXTRA_DRIVERS } from "./config.js";
import * as G from "./google.js";
import { processEvents, occursOn, lastDay, dayKey, startOfDay, addDays, holidays } from "./rules.js";
import { demoEvents, demoMeals } from "./demo.js";
import * as D from "./data.js";
import { openShop } from "./shop.js";
import { openVorrat } from "./vorrat.js";
import { openBildWoche } from "./bildwoche.js";

// Im versteckten Anmelde-Rahmen nichts starten (siehe index.html)
if (window.__authFrame) throw new Error("Anmelde-Rahmen");

const VERSION = "7.7";
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const WD = ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"];
const fmtDay = d => `${WD[d.getDay()]}, ${d.getDate()}. ${d.toLocaleDateString("de-DE", { month: "long" })}`;
const fmtTime = d => d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
const store = {
  get(k, def) { try { const v = localStorage.getItem("familie." + k); return v == null ? def : JSON.parse(v); } catch { return def; } },
  set(k, v) { try { localStorage.setItem("familie." + k, JSON.stringify(v)); } catch { /* egal */ } },
};

// Namen aus den Google-Kalendern (auf dem Gerät gemerkt, nicht im öffentlichen Code)
const names = store.get("names", {});
const nameOf = p => names[p] || PERSONS[p].name;
const drivers = () => [...PARENTS.map(nameOf), ...EXTRA_DRIVERS];

const state = {
  mode: "loading",      // loading | demo | signin | live | error
  offline: false,       // zeigt gespeicherte Termine, weil kein Netz
  error: null,
  cals: { family: [], extra: {} },
  events: [], meals: [],
  days: 28,
  filter: (f => Array.isArray(f) && f.length ? f : null)(store.get("filter2", null)), // null = alle, sonst Liste von Personen
  wrap: store.get("wrap", { hoch: false, quer: false }),  // Termine im Raster mehrzeilig?
  compact: store.get("compact", { hoch: false, quer: false }), // Woche: Namen über jedem Tag, leere Spalten schmal
  // Uhrzeiten je Lage und Ansicht: none | start | startend
  times: (t => ({
    hoch: { liste: "startend", woche: "none", monat: "none", ...(t.hoch || {}) },
    quer: { liste: "startend", woche: "start", monat: "start", ...(t.quer || {}) },
  }))(store.get("times2", {})),
  // Startansicht aus den Einstellungen: "zuletzt" = wie beim letzten Mal, sonst immer Kalender mit Liste/Woche/Monat
  tab: store.get("startView", "zuletzt") === "zuletzt" ? store.get("tab", "kalender") : "kalender",
  loadedAt: 0,
  calView: (v => v === "zuletzt" ? store.get("calView", "liste") : v)(store.get("startView", "zuletzt")), // liste | woche | monat
  schoolKid: store.get("schoolKid", null),  // Schule: null = alle, sonst Kind
  open: store.get("open", { hw: false, tt: true }), // auf-/zugeklappte Bereiche in „Schule“
  showHol: store.get("showHol", true),      // Feiertage RLP anzeigen
  showFerien: store.get("showFerien", true), // Schulferien (aus WebUntis) anzeigen
  anchor: null,                            // angezeigte Woche/Monat (siehe heuteAnker)
  selDay: startOfDay(new Date()),          // ausgewählter Tag in der Monatsansicht
  range: null,                             // geladener Zeitraum {from, to}
};

const mondayOf = d => addDays(startOfDay(d), -((d.getDay() + 6) % 7));
/** Wochenansicht beginnt je nach Einstellung mit heute oder mit dem Montag dieser Woche */
const heuteAnker = () => state.calView === "woche" && store.get("wocheAb", "heute") === "montag" ? mondayOf(new Date()) : startOfDay(new Date());
state.anchor = heuteAnker();
const monthStart = d => new Date(d.getFullYear(), d.getMonth(), 1);
const kw = d => { const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); const n = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - n); const y = new Date(Date.UTC(t.getUTCFullYear(), 0, 1)); return Math.ceil(((t - y) / 864e5 + 1) / 7); };

/** Welcher Zeitraum wird für die aktuelle Ansicht gebraucht? Immer mindestens heute bis +62 Tage. */
function neededRange() {
  const today = startOfDay(new Date());
  let from = today, to = addDays(today, Math.max(state.days, 62));
  if (state.calView === "woche") { const m = state.anchor; from = m < from ? m : from; const e = addDays(m, 7); to = e > to ? e : to; }
  if (state.calView === "monat") { const m = mondayOf(monthStart(state.anchor)); from = m < from ? m : from; const e = addDays(m, 42); to = e > to ? e : to; }
  return { from, to };
}
const covered = () => { const n = neededRange(); return state.range && state.range.from <= n.from && state.range.to >= n.to; };

// ---------- Gemeinsame Daten (Pinnwand, Wünsche, Schule) ----------

const shared = { notes: [], wishes: [], school: [], hwDone: [], family: [], dishes: [], anfragen: [], ready: false };
let me = store.get("me", null);          // Personen-Spalte des Nutzers
const isParent = () => PARENTS.includes(me);
const mine = x => state.mode === "demo" ? x.by === me : x.byEmail === D.myEmail();
const canEditItem = x => isParent() || mine(x);
/** Abhaken: Eltern, Ersteller und – bei Zetteln „für“ jemanden – diese Personen */
const canTick = n => isParent() || mine(n) || (n.forPersons || []).includes(me);
/** Zettel „jeder einzeln“: einen Haken pro Person; erledigt, wenn alle abgehakt haben */
const perPerson = n => (n.forPersons || []).length > 1 && n.each !== false;
const canTickFor = (n, p) => isParent() || mine(n) || p === me;
/** Frage-Zettel: Antwort einer Person ({text, at}) oder undefined */
const antwortVon = (n, p) => (n.antworten || {})[p];
/** Wer bei einem Zettel noch nicht abgehakt hat (ohne mich) – an die kann erinnert werden. */
const openFor = n => {
  if (!n || n.kind === "driver" || n.done) return [];
  const fp = n.forPersons || [];
  if (n.kind === "frage") return fp.filter(p => !antwortVon(n, p) && p !== me);
  return (perPerson(n) ? fp.filter(p => !(n.doneFor || []).includes(p)) : fp).filter(p => p !== me);
};
/** „heute 17:40“, „gestern 8:05“, „Mo 3.12. 17:40“ */
const whenText = ms => {
  const d = new Date(ms), t = `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
  const days = Math.round((startOfDay(new Date()) - startOfDay(d)) / 864e5);
  return days === 0 ? `heute ${t}` : days === 1 ? `gestern ${t}` : `${WD[d.getDay()].slice(0, 2)} ${d.getDate()}.${d.getMonth() + 1}. ${t}`;
};

let unwatch = [];
async function startShared() {
  if (shared.ready) return;
  shared.ready = true;
  try {
    await D.init(G.auth()?.token, state.mode === "demo");
    watchShared();
  } catch (e) { shared.ready = false; shared.error = e.message; console.warn("Gemeinsamer Speicher:", e.message); render(); }
}

/** Kinder bekommen nur Zettel für alle oder für sich; Eltern alles. Neu starten, wenn sich „Wer bin ich“ ändert. */
function watchShared() {
  unwatch.forEach(u => u()); unwatch = [];
  for (const c of ["notes", "wishes", "school", "hwDone", "family", "dishes", "anfragen"]) {
    unwatch.push(D.watch(c, (list, err) => {
      shared[c] = list;
      if (c === "school") { const fe = list.find(x => x.type === "ferien"); if (fe?.list) store.set("ferienCache", fe.list); }
      if (c === "family" || c === "dishes") {
        if (!err) shared[c + "Loaded"] = true;
        if (c === "family") applySharedNames();
        syncDishes(); render(); return;
      } shared.error = err ? err.message : (c === "notes" ? null : shared.error);
      if (c === "notes" && isParent()) { backfillVisibility(list); publishNames(); publishCals(); }
      if (state.tab !== "kalender" || c === "school" || c === "anfragen") render();
    }, (c === "notes" || c === "school" || c === "hwDone" || c === "anfragen") && !isParent() ? me : null));
  }
}

/** Namen aus dem gemeinsamen Speicher (von den Eltern abgelegt) – damit Kinder alle Namen kennen. */
function applySharedNames() {
  const doc = shared.family.find(x => x.id === "names");
  if (!doc || !doc.names) return;
  let changed = false;
  for (const [k, v] of Object.entries(doc.names)) if (v && !names[k]) { names[k] = v; changed = true; }
  if (changed) store.set("names", names);
}
/** Eltern legen die Namen aus ihren Kalendern im gemeinsamen Speicher ab. */
function publishNames() {
  if (!isParent() || !shared.ready) return;
  const doc = shared.family.find(x => x.id === "names");
  const all = { ...(doc?.names || {}), ...names };
  if (doc && JSON.stringify(doc.names) === JSON.stringify(all)) return;
  D.set("family", "names", { names: all }).catch(() => {});
}

/** Eltern legen die IDs der Zusatzkalender (Essen, Müll, Geburtstage) ab – der Monitor holt darüber die Einträge. */
function publishCals() {
  if (!isParent() || !shared.ready || !state.cals?.extra) return;
  // Familienkalender-IDs ablegen: neue Handys der Familie können sie damit selbst in ihre Kalenderliste aufnehmen
  const ids = state.cals.family.map(c => ({ id: c.id, persons: c.persons })).sort((a, b) => a.id.localeCompare(b.id));
  const old = shared.family.find(d => d.id === "calIds");
  if (ids.length && JSON.stringify(old?.list || []) !== JSON.stringify(ids)) D.set("family", "calIds", { list: ids }).catch(() => {});
  const x = state.cals.extra, want = { meal: x.meal || null, trash: x.trash || null, birthday: x.birthday || null };
  const doc = shared.family.find(d => d.id === "calendars");
  if (doc && ["meal", "trash", "birthday"].every(k => (doc[k] || null) === want[k])) return;
  D.set("family", "calendars", want).catch(() => {});
}

/** Ältere Zettel bekommen das Sichtbarkeits-Feld (macht ein Eltern-Handy einmalig). */
function backfillVisibility(list) {
  list.filter(n => !n.visibleTo).forEach(n =>
    D.update("notes", n.id, { visibleTo: n.forPersons?.length ? [...new Set([...n.forPersons, n.by])] : [0] }).catch(() => {}));
}

/** Wer bin ich? Aus der Anmelde-Adresse (im gemeinsamen Speicher nur als Prüfsumme hinterlegt). */
let myPerson = null;
async function detectMe() {
  try {
    const email = (G.auth()?.email || "").trim().toLowerCase();
    if (!email) return false;
    await D.init(G.auth()?.token, false);
    const doc = await D.get("family", "people");
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email));
    const h = [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("").slice(0, 24);
    myPerson = doc?.map?.[h] ?? null;
    if (myPerson == null || me != null) return false;
    me = myPerson; store.set("me", me);
    if (shared.ready) watchShared();
    render(); toast(`Hallo ${nameOf(me)} 👋`);
    return true;
  } catch (e) { console.warn("Wer bin ich:", e.message); return false; }
}

/** Beim ersten Start fragen, wer das Handy benutzt (für „von wem“ und die Eltern-Knöpfe). */
function askWho(force = false) {
  if (me != null && !force) return;
  const options = PERSONS.map((p, i) => i).filter(i => i > 0 && (state.mode === "demo" || canWriteFor(i) || i === myPerson || isParentEmail()));
  openSheet(`<h2>Wer bist du?</h2><p class="muted">Damit die App weiß, von wem Zettel und Wünsche kommen.</p>
    <div class="chips">${options.map(i => `<button class="chip" data-me="${i}"><i style="background:${PERSONS[i].color}"></i>${esc(nameOf(i))}</button>`).join("")}</div>`);
}

// ---------- Offline: letzter Stand und Warteschlange ----------

const toJSON = e => ({ ...e, start: +e.start, end: +e.end });
const fromJSON = e => ({ ...e, start: new Date(e.start), end: new Date(e.end) });
let serverEvents = [];                    // was zuletzt von Google kam (ohne Warteschlange)
let outbox = store.get("outbox", []);     // offline angelegte Termine: {pid, targets, body, preview}

function saveCache() {
  store.set("cache", {
    events: serverEvents.map(toJSON), meals: state.meals.map(m => ({ ...m, date: +m.date })),
    cals: state.cals, savedAt: Date.now(),
  });
}

function applyEvents() {
  const pending = outbox.map(o => ({ ...fromJSON(o.preview), pending: true }));
  state.events = processEvents([...serverEvents, ...pending]);
}

/** Zeigt den zuletzt gespeicherten Stand. Gibt false zurück, wenn es keinen gibt. */
function useCache(offline = true) {
  const c = store.get("cache", null);
  if (!c) return false;
  serverEvents = c.events.map(fromJSON);
  state.meals = c.meals.map(m => ({ ...m, date: new Date(m.date) }));
  state.cals = c.cals;
  state.savedAt = c.savedAt;
  applyEvents();
  state.mode = "live";
  state.offline = offline;
  render();
  return true;
}

const isNetworkError = e => e instanceof TypeError || /fetch|network|load failed/i.test(e.message);

/** Lädt offline angelegte Termine hoch. Bricht beim ersten Netzfehler ab (später neuer Versuch). */
async function flushOutbox() {
  while (outbox.length) {
    const o = outbox[0];
    while (o.targets.length) {
      await G.insertEvent(o.targets[0], o.body);
      o.targets.shift();
      store.set("outbox", outbox);
    }
    outbox.shift();
    store.set("outbox", outbox);
  }
}

// ---------- Laden ----------

// Nie zweimal gleichzeitig laden/hochladen (sonst doppelte Termine)
let loading = null;
function loadData() {
  if (!loading) loading = loadDataNow().finally(() => { loading = null; });
  return loading;
}

async function loadDataNow() {
  const today = startOfDay(new Date());
  const { from, to } = neededRange();
  if (state.mode === "demo") {
    state.events = processEvents(demoEvents());
    if (!state.meals.length) state.meals = demoMeals().map((m, i) => ({ ...m, id: "m" + i, calId: "demo" }));
    if (me == null) { me = 1; store.set("me", me); }
    startShared();
    render();
    return;
  }
  if (!navigator.onLine) { if (!useCache()) showOfflineError(); return; }
  try {
    // Kalenderliste bei jedem Start einmal frisch holen (neue Kalender wie „Essen“ werden so erkannt)
    if (!state.calsFresh || !state.cals.family.length || state.offline) {
      state.calsFresh = true;
      state.cals = await G.resolveCalendars();
      Object.assign(names, state.cals.names);
      store.set("names", names);
      publishCals();
    }
    if (!state.cals.family.length) {
      // Neues Handy: freigegebene Familienkalender stehen oft noch nicht in der Kalenderliste – selbst aufnehmen
      const added = await subscribeFamilyCalendars();
      if (added) state.cals = await G.resolveCalendars();
    }
    if (!state.cals.family.length) {
      const who = G.auth()?.email || "dieses Konto";
      state.mode = "error";
      state.error = `Mit ${who} sind keine Familienkalender sichtbar. Die Familienkalender müssen in Google Kalender für genau diese Adresse freigegeben sein (Kalender → Einstellungen → „Für bestimmte Personen freigeben“).`;
      render(); return;
    }
    const hadOutbox = outbox.length > 0;
    await flushOutbox();
    await flushPendingMeal();
    if (hadOutbox) toast("Offline eingetragene Termine hochgeladen ✓");
    serverEvents = (await Promise.all(state.cals.family.map(c => G.listEvents(c.id, from, to, c.persons)))).flat();
    state.meals = state.cals.extra.meal
      ? (await G.listEvents(state.cals.extra.meal, today, addDays(today, 21), [])).map(e => ({ date: startOfDay(e.start), title: e.title, id: e.id, calId: e.calId }))
      : [];
    loadMealHistory(today);
    applyEvents();
    state.range = { from, to };
    saveCache();
    state.mode = "live";
    state.offline = false;
    state.loadedAt = Date.now();
    startShared();
    if (me == null) detectMe().then(ok => { if (!ok) setTimeout(askWho, 300); });
  } catch (e) {
    if (e.message === "auth") { G.signIn(true); return; }
    if (isNetworkError(e)) { if (!useCache()) showOfflineError(); return; }
    state.mode = "error"; state.error = e.message;
  }
  render();
}

/** Kalender-IDs aus dem gemeinsamen Speicher holen und in die eigene Google-Kalenderliste aufnehmen. */
async function subscribeFamilyCalendars() {
  try {
    await D.init(G.auth()?.token, false);
    const doc = await D.get("family", "calIds");
    if (!doc?.list?.length) return false;
    let ok = 0;
    for (const c of doc.list) if (await G.addToList(c.id)) ok++;
    console.log(`Familienkalender aufgenommen: ${ok} von ${doc.list.length}`);
    return ok > 0;
  } catch (e) { if (e.message === "auth") throw e; console.warn("Kalender aufnehmen:", e.message); return false; }
}

/** Essen, das wegen abgelaufener Anmeldung nicht gespeichert wurde, nach der Neuanmeldung nachtragen. */
async function flushPendingMeal() {
  const p = store.get("pendingMeal", null);
  if (!p || !state.cals.extra.meal) return;
  store.set("pendingMeal", null);
  const d = new Date(p.key + "T00:00:00");
  const existing = (await G.listEvents(state.cals.extra.meal, d, addDays(d, 1), [])).filter(e => +startOfDay(e.start) === +d);
  if (existing.length) {
    await G.patchEvent(existing[0].calId, existing[0].id, { summary: p.title });
    for (const x of existing.slice(1)) await G.deleteEvent(x.calId, x.id);
  } else await G.insertEvent(state.cals.extra.meal, { summary: p.title, start: { date: p.key }, end: { date: dayKey(addDays(d, 1)) } });
  if (p.wishId) D.remove("wishes", p.wishId).catch(() => {});
  setTimeout(() => toast(`Essen am ${d.getDate()}.${d.getMonth() + 1}. gespeichert ✓`), 500);
}

function showOfflineError() {
  state.mode = "error";
  state.error = "Keine Internetverbindung, und auf diesem Handy sind noch keine Termine gespeichert. Bitte einmal mit Internet öffnen.";
  render();
}

// ---------- Rechte ----------

/** Kalender, in den ein Termin für diese Personen geschrieben wird – oder null, wenn nicht erlaubt. */
function targetsFor(persons) {
  if (state.mode === "demo") return persons.length ? ["demo"] : null;
  const sorted = [...persons].sort((a, b) => a - b);
  if (sorted.length > 1) {
    const combo = state.cals.family.find(c => c.canWrite && c.persons.length === sorted.length && c.persons.every((p, i) => p === sorted[i]));
    if (combo) return [combo.id];
  }
  const ids = sorted.map(p => state.cals.family.find(c => c.canWrite && c.persons.length === 1 && c.persons[0] === p)?.id);
  return ids.length && ids.every(Boolean) ? ids : null;
}
const canWriteFor = p => !!targetsFor([p]);
/** Eltern-Konto (laut gemeinsamem Speicher)? Dann alle Personen zur Auswahl. */
const isParentEmail = () => myPerson != null && PARENTS.includes(myPerson);

// ---------- Darstellung ----------

function dots() { return ""; } // Farbpunkte entfernt – die Namen stehen überall dabei

function eventRow(e, day, now = null) {
  const multi = +startOfDay(e.start) !== +lastDay(e);
  const mode = timesFor("liste");
  const time = e.allDay || (multi && +startOfDay(e.start) !== +day) ? "ganzt."
    : mode === "startend" ? `${fmtTime(e.start)}<small>${fmtTime(e.end)}</small>` : fmtTime(e.start);
  const who = e.persons.map(p => nameOf(p)).join(", ");
  const until = multi ? ` <small>bis ${lastDay(e).toLocaleDateString("de-DE", { weekday: "short", day: "numeric", month: "numeric" })}</small>` : "";
  const state2 = now && !e.allDay ? (e.end <= now ? "past" : e.start <= now ? "running" : "") : "";
  return `<button class="ev ${e.kind} ${state2}" data-ev="${esc(e.refs[0].calId + "|" + e.refs[0].id)}">
    ${mode === "none" && !e.allDay ? "" : `<span class="t">${time}</span>`}${dots(e.persons)}
    <span class="w"><b>${esc(e.title)}${e.location ? ` <small>(${esc(e.location)})</small>` : ""}</b>${until}<small>${esc(who)}</small></span>
    ${state2 === "running" ? `<span class="live">läuft</span>` : ""}
    ${e.pending ? `<span class="car">⏳ wartet</span>` : e.driver ? `<span class="car">🚗 ${esc(e.driver)}</span>` : ""}
  </button>`;
}

/** Kalender ohne HÜs und Klassenarbeiten – die stehen nur unter „Schule“. */
const calEvents = () => state.events.filter(e => e.kind === "normal");
function filtered() {
  return state.filter == null ? calEvents() : calEvents().filter(e => e.persons.some(p => p === 0 || state.filter.includes(p)));
}

// Bilder-Woche (Bildkärtchen-Plan am Tablet): erst einmal nur Andreas zum Testen (später auch Person 2)
const canBildWoche = () => myPerson === 1 || me === 1 || state.mode === "demo";

function viewCalendar() {
  return anfragenCard() + (state.calView === "woche" ? viewWeek() : state.calView === "monat" ? viewMonth() : viewList());
}

// ---------- Terminanfragen ----------
// Wer bei jemandem nicht selbst eintragen darf, schickt eine Anfrage. Wer sie bekommt, sagt zu
// (dann wird der Termin in den eigenen Kalender eingetragen) oder ab. Der Absender sieht die Antworten.
/** Darf ich dieser Person eine Anfrage schicken? (jemand mit eigenem Konto, nicht ich selbst) */
const canAsk = p => me != null && p !== me && p >= 1 && p <= 6;
const anfrageStart = a => new Date(a.body.start.date ? a.body.start.date + "T00:00:00" : a.body.start.dateTime);
function anfrageWann(a) {
  const d = anfrageStart(a);
  return fmtDay(d) + (a.body.start.date ? " · ganztägig" : ` · ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")} Uhr`);
}
function anfragenCard() {
  if (me == null) return "";
  const today = startOfDay(new Date());
  const offen = shared.anfragen.filter(a => a.body?.start && anfrageStart(a) >= today);
  const anMich = offen.filter(a => (a.an || []).includes(me) && !(a.antworten || {})[me]);
  const vonMir = offen.filter(a => a.by === me);
  if (!anMich.length && !vonMir.length) return "";
  const zeile = a => `<b>${esc(a.body.summary)}</b><small>${esc(anfrageWann(a))}${a.body.location ? " · " + esc(a.body.location) : ""}</small>`;
  const status = a => (a.an || []).map(p => { const r = (a.antworten || {})[p]; return `${esc(nameOf(p))} ${r === "ja" ? "✅" : r === "nein" ? "❌" : "⏳"}`; }).join(" · ");
  return `<div class="card anfragen"><h3 class="ch">📅 Terminanfragen</h3>
    ${anMich.map(a => `<div class="anf"><div class="w"><span class="von">${esc(nameOf(a.by))} fragt:</span>${zeile(a)}</div>
      <div class="anfb"><button class="mini ja" data-anf-ja="${a.id}">Zusagen</button><button class="mini nein" data-anf-nein="${a.id}">Absagen</button></div></div>`).join("")}
    ${vonMir.map(a => `<div class="anf mine"><div class="w"><span class="von">Deine Anfrage:</span>${zeile(a)}<small>${status(a)}</small></div>
      <div class="anfb"><button class="mini x" data-anf-del="${a.id}" aria-label="Anfrage zurückziehen">✕</button></div></div>`).join("")}
  </div>`;
}
async function anfrageAntworten(id, ja) {
  const a = shared.anfragen.find(x => x.id === id);
  if (!a) return;
  try {
    if (ja) {
      if (state.mode === "demo") {
        const s = anfrageStart(a), allDay = !!a.body.start.date;
        const en = allDay ? addDays(s, 1) : new Date(a.body.end.dateTime);
        state.events = processEvents([...state.events.map(e => ({ ...e })), { id: "a" + Date.now(), calId: "demo", title: a.body.summary,
          description: a.body.description, location: a.body.location, start: s, end: en, allDay, persons: [me] }]);
      } else {
        const t = targetsFor([me]);
        if (!t) { toast("In deinen Kalender darfst du nicht eintragen – bitte Mama oder Papa fragen"); return; }
        for (const c of t) await G.insertEvent(c, a.body);
      }
    }
    await D.update("anfragen", id, { antworten: { ...(a.antworten || {}), [me]: ja ? "ja" : "nein" } });
    toast(ja ? "Zugesagt – steht jetzt in deinem Kalender ✓" : "Abgesagt");
    if (ja && state.mode !== "demo") await loadData(); else render();
  } catch (e) { toast("Ging nicht: " + e.message); }
}

function holidaysAround(d) {
  if (!state.showHol) return {};
  return { ...holidays(d.getFullYear() - 1), ...holidays(d.getFullYear()), ...holidays(d.getFullYear() + 1) };
}
/** Schulferien am Tag d (Name) – aus WebUntis, abschaltbar */
function ferienAt(d) {
  if (!state.showFerien) return null;
  const k = dayKey(d);
  // Bis die Schuldaten geladen sind, die zuletzt bekannten Ferien nehmen (sonst kommt das Grün erst verzögert)
  const list = shared.school.find(x => x.type === "ferien")?.list || store.get("ferienCache", []);
  const f = list.find(x => x.start <= k && k <= x.end);
  return f ? f.name : null;
}

function viewList() {
  const today = startOfDay(new Date());
  const hol = holidaysAround(today);
  const evs = filtered();
  let html = "";
  for (let i = 0; i < state.days; i++) {
    const d = addDays(today, i);
    let list = evs.filter(e => occursOn(e, d));
    // Heute: vorbei = Termin mit Uhrzeit, der schon zu Ende ist
    const now = new Date();
    const past = i === 0 ? list.filter(e => !e.allDay && e.end <= now) : [];
    if (past.length && !state.showPast) list = list.filter(e => !past.includes(e));
    const h = hol[dayKey(d)];
    const fe = ferienAt(d);
    if (!list.length && !past.length && !h && i > 1) continue;
    const label = i === 0 ? "Heute" : i === 1 ? "Morgen" : WD[d.getDay()];
    const we = d.getDay() === 0 || d.getDay() === 6;
    const pastBtn = past.length ? `<button class="pastbtn" id="togglepast">${state.showPast ? "Vergangene ausblenden" : `${past.length} vorbei – anzeigen`}</button>` : "";
    html += `<section class="day ${i === 0 ? "today" : ""}">
      <h3 class="${we || h ? "red" : ""}">${label}<span>${d.getDate()}. ${d.toLocaleDateString("de-DE", { month: "long" })}${h ? " · 🎉 " + esc(h) : ""}</span>${fe ? `<span class="fer">${esc(fe)}</span>` : ""}${pastBtn}</h3>
      ${list.length ? list.map(e => eventRow(e, d, now)).join("") : `<p class="empty">${past.length ? "Für heute ist alles vorbei" : "Nichts geplant"}</p>`}
    </section>`;
  }
  html += `<button class="more" id="more">Weitere 4 Wochen anzeigen</button>`;
  return html;
}

/** Eine Zeile für alles: Ansicht, Blättern, Person. */
function toolbar() {
  const showNav = state.tab === "kalender" && state.calView !== "liste";
  let title = "";
  if (state.calView === "woche") {
    const a = state.anchor, e = addDays(a, 6);
    // kurz halten, damit die Zeile auch auf schmalen Handys (iPhone) passt
    title = +a === +startOfDay(new Date()) ? "ab heute" : +a === +heuteAnker() ? "diese Woche"
      : a.getMonth() === e.getMonth() ? `${a.getDate()}.–${e.getDate()}.${e.getMonth() + 1}.` : `${a.getDate()}.${a.getMonth() + 1}.–${e.getDate()}.${e.getMonth() + 1}.`;
  }
  if (state.calView === "monat") title = state.anchor.toLocaleDateString("de-DE", { month: "short" }).replace(".", "") + " " + String(state.anchor.getFullYear()).slice(2);
  const f = state.filter;
  const label = f == null ? "Alle"
    : f.length === 1 ? `<i style="background:${PERSONS[f[0]].color}"></i>${esc(nameOf(f[0]))}`
    : `${f.length} Personen`;
  const who = `<button class="who" id="who" aria-label="Personen wählen">${label} ▾</button>`;
  const seg = state.tab === "kalender" ? `<div class="seg">${[["liste", "Liste"], ["woche", "Woche"], ["monat", "Monat"]]
    .map(([k, l]) => `<button data-cv="${k}" aria-pressed="${state.calView === k}">${l}</button>`).join("")}</div>` : "";
  const nav = showNav ? `<div class="nav"><button data-nav="-1" aria-label="Zurück">‹</button><button data-nav="0" class="ttl" title="Zu heute">${title}</button><button data-nav="1" aria-label="Weiter">›</button></div>` : "";
  if (state.tab === "schule") {
    if (!isParent()) return `<p class="kidonly"><i style="background:${PERSONS[me]?.color || "#888"}"></i>${esc(nameOf(me))} – deine Schulsachen</p>`;
    const kids = [3, 4, 5, 6];
    return `<div class="seg kidseg">${[[null, "Alle"], ...kids.map(k => [k, nameOf(k)])].map(([k, l]) =>
      `<button data-kid="${k ?? ""}" aria-pressed="${state.schoolKid === k}" ${k ? `style="--p:${PERSONS[k].color}"` : ""}>${k ? "<i></i>" : ""}${esc(l)}</button>`).join("")}</div>`;
  }
  return seg + nav + who;
}

function chooseWho() {
  let sel = new Set(state.filter || []);
  const draw = () => {
    document.querySelectorAll("#whochips [data-pick]").forEach(b => b.setAttribute("aria-pressed", sel.has(+b.dataset.pick)));
    $("#whoall").setAttribute("aria-pressed", sel.size === 0);
    $("#whook").textContent = sel.size ? `${sel.size} anzeigen` : "Alle anzeigen";
  };
  openSheet(`<h2>Wen anzeigen?</h2><p class="muted small">Beliebig viele antippen. Familie ist immer dabei.</p>
    <div class="chips" id="whochips">
      <button class="chip" id="whoall">Alle</button>
      ${PERSONS.map((p, i) => i === 0 ? "" : `<button class="chip" data-pick="${i}"><i style="background:${p.color}"></i>${esc(nameOf(i))}</button>`).join("")}
    </div>
    <div class="actions"><button data-close>Abbrechen</button><button class="primary" id="whook">Anzeigen</button></div>`);
  $("#whochips").onclick = e => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.id === "whoall") sel = new Set(); else { const i = +b.dataset.pick; sel.has(i) ? sel.delete(i) : sel.add(i); }
    if (sel.size === PERSONS.length - 1) sel = new Set(); // alle gewählt = Alle
    draw();
  };
  $("#whook").onclick = () => {
    state.filter = sel.size ? [...sel].sort((a, b) => a - b) : null;
    store.set("filter2", state.filter);
    closeSheet(); render();
  };
  draw();
}

/** Designs wie am Monitor; [pv] = Vorschaufarben (Hintergrund, Kopf, Termine) */
const DESIGNS = [
  { id: "aktuell", name: "Aktuell", pv: ["#FCFBF9", "#E98A2E", "#1D222B"] },
  { id: "glas", name: "Glas & Nacht", pv: ["#0C0B1A", "#8B6CFF", "#EEEDFB"] },
  { id: "papier", name: "Papier", pv: ["#F5EFE3", "#B5552B", "#2B2620"] },
  { id: "bento", name: "Bento bunt", pv: ["#EFEDFB", "#FF6B6B", "#1B1535"] },
  { id: "tafel", name: "Abflugtafel", pv: ["#0A0A0A", "#F6D046", "#F6D046"] },
];
/** Grundfarben zum Auswählen (null = Farbe des Designs) */
const ACCENTS = [
  ["#E98A2E", "Orange"], ["#E5383B", "Rot"], ["#E84A8A", "Pink"], ["#F2B705", "Gelb"], ["#2E9E4F", "Grün"],
  ["#0E9AA7", "Türkis"], ["#2F6FE0", "Blau"], ["#7B5CE6", "Lila"], ["#8A5A3B", "Braun"], ["#5B6573", "Grau"],
];
const LIGHT_ACCENTS = ["#F2B705"];
/** Hell/Dunkel je Design (auto | light | dark). Ohne Wahl bleiben die Designs, wie sie gedacht sind. */
const DESIGN_MODE = { aktuell: "auto", glas: "dark", papier: "light", bento: "light", tafel: "dark" };
function themeFor(design) {
  if (design === "aktuell") return store.get("theme", "auto");
  return store.get("themes", {})[design] || DESIGN_MODE[design] || "auto";
}
/** Farbschema (auto | light | dark), Design und Grundfarbe anwenden */
function applyTheme() {
  const root = document.documentElement;
  const design = store.get("design", "aktuell");
  if (design === "aktuell") delete root.dataset.design; else root.dataset.design = design;
  // Hell/Dunkel: „Aktuell“ über data-theme, die anderen Designs über data-mode (eigene Farbvarianten)
  const t = themeFor(design);
  const dark = t === "dark" || (t === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
  root.dataset.mode = dark ? "dark" : "light";
  const tt = design === "aktuell" ? t : "light";
  if (tt === "auto") delete root.dataset.theme; else root.dataset.theme = tt;
  const acc = store.get("accents", {})[design] || null;
  for (const k of ["--band", "--band-ink", "--soft", "--today-line", "--seg-on"]) root.style.removeProperty(k);
  if (acc) {
    root.style.setProperty("--band", acc);
    if (design !== "tafel") root.style.setProperty("--band-ink", LIGHT_ACCENTS.includes(acc) ? "#1D222B" : "#FFFFFF");
    if (design === "aktuell" || design === "bento") root.style.setProperty("--soft", `color-mix(in srgb, ${acc} 14%, var(--panel))`);
    if (design === "aktuell") root.style.setProperty("--today-line", acc);
  }
  if (acc && dark && design === "aktuell") root.style.setProperty("--seg-on", `color-mix(in srgb, ${acc} 30%, var(--panel))`);
  const head = (dark ? { glas: "#1A1440", papier: "#1E1A15", tafel: "#0A0A0A" } : { glas: acc || "#8B6CFF", papier: "#F5EFE3", tafel: "#0A0A0A" })[design]
    || acc || (design === "bento" ? "#FF6B6B" : dark ? "#C9721F" : "#E98A2E");
  document.querySelector('meta[name="theme-color"]').setAttribute("content", head);
}
applyTheme();
matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", applyTheme);

/** Einstellungen: Farbschema für alles, dazu getrennt für hochkant und quer: Darstellung und Uhrzeiten. */
function showSettings(which = lage()) {
  const t = state.times[which];
  const opt = (v, l, d) => `<button class="opt" data-wrap="${v}" aria-pressed="${!!state.wrap[which] === v}"><b>${l}</b><small>${d}</small></button>`;
  const theme = themeFor(store.get("design", "aktuell"));
  const pushOn = D.pushEnabled();
  openSheet(`<h2>Einstellungen</h2>
    <label>Benachrichtigungen</label>
    <div class="pushrow"><span>${pushOn ? "✅ Auf diesem Handy an" : "Auf diesem Handy aus"}</span>
      <button class="mini" id="pushon">${pushOn ? "Neu anmelden" : "Einschalten"}</button></div>
    <p class="err small" id="pusherr"></p>
    ${(() => {
      const pr = { vertretung: false, arbeit: false, hue: false, hausaufgabe: false, zettel: true, fahrer: true, anfrage: true, ...D.pushPrefs() };
      const row = (k, l, locked) => `<label class="tog"><input type="checkbox" ${locked ? "checked disabled" : `data-pref="${k}" ${pr[k] ? "checked" : ""}`}><span>${l}</span></label>`;
      return `<div class="toglist">
        ${row("ausfall", "❌ Stunde fällt aus <small>(immer)</small>", true)}
        ${row("vertretung", "🔄 Vertretung / Änderung im Stundenplan")}
        ${row("arbeit", "📝 Neue Klassenarbeit")}
        ${row("hue", "📚 Neue HÜ")}
        ${row("hausaufgabe", "✏️ Neue Hausaufgabe")}
        ${row("zettel", "📌 Zettel und Fragen: neu für mich / abgehakt / beantwortet")}
        ${row("anfrage", "📅 Terminanfragen und Antworten")}
        ${isParent() ? row("fahrer", "🚗 Fahrer gesucht") : ""}
      </div>
      ${isParent() ? `<p class="muted small">Schul-Nachrichten für:</p><div class="chips" id="prefkids">${[3, 4, 5, 6].map(k =>
        `<button class="chip" data-prefkid="${k}" aria-pressed="${!pr.kids || pr.kids.includes(k)}"><i style="background:${PERSONS[k].color}"></i>${esc(nameOf(k))}</button>`).join("")}</div>` : ""}`;
    })()}
    ${isParent() ? (() => { const m = shared.family.find(x => x.id === "monitor"); return m?.installUrl ? `<label>Monitor</label>
      <p class="small">📺 Monitor-App ${esc(m.versionName || "")}: Diesen Link <b>am Monitor</b> im Browser öffnen, herunterladen und installieren. Danach kommen Updates von selbst.</p>
      <div class="pushrow"><input type="text" id="monlink" readonly value="${esc(m.installUrl)}" style="flex:1;min-width:0;font-size:12px;padding:8px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--ink);-webkit-user-select:text;user-select:text">
      <button class="mini" id="moncopy">Kopieren</button></div>` : `<label>Monitor</label>
      <p class="small muted">📺 Installations-Link noch nicht geladen (gemeinsamer Speicher: ${shared.error ? "Fehler – " + esc(shared.error) : shared.ready ? "verbunden, aber kein Link gefunden" : "verbindet …"}). Einstellungen gleich nochmal öffnen.</p>`; })() : ""}
    <label>Beim Öffnen der App zeigen</label>
    <div class="seg startwahl">${[["zuletzt", "Zuletzt"], ["liste", "Liste"], ["woche", "Woche"], ["monat", "Monat"]].map(([k, l]) =>
      `<button data-start-pick="${k}" aria-pressed="${store.get("startView", "zuletzt") === k}">${l}</button>`).join("")}</div>
    <p class="small muted">„Zuletzt“ öffnet so, wie die App zuletzt war. Sonst startet sie immer im Kalender mit dieser Ansicht.</p>
    <label>Wochenansicht beginnt mit</label>
    <div class="seg themewahl wochewahl">${[["heute", "Heute"], ["montag", "Montag"]].map(([k, l]) =>
      `<button data-woche-pick="${k}" aria-pressed="${store.get("wocheAb", "heute") === k}">${l}</button>`).join("")}</div>
    <p class="small muted">„Montag“ zeigt immer die ganze Woche von Montag bis Sonntag.</p>
    <label>Im Kalender anzeigen</label>
    <div class="toglist">
      <label class="tog"><input type="checkbox" id="opt-hol" ${state.showHol ? "checked" : ""}><span>🎉 Feiertage (Rheinland-Pfalz)</span></label>
      <label class="tog"><input type="checkbox" id="opt-fer" ${state.showFerien ? "checked" : ""}><span>🌴 Schulferien</span></label>
    </div>
    <label>Design</label>
    <div class="designs">${DESIGNS.map(d => `<button data-design-pick="${d.id}" aria-pressed="${store.get("design", "aktuell") === d.id}">
      <span class="pv" style="background:${d.pv[0]}"><i style="top:8px;background:${d.pv[1]}"></i><i style="top:22px;right:40%;background:${d.pv[2]};opacity:.5"></i></span><b>${d.name}</b></button>`).join("")}</div>
    <label>Grundfarbe</label>
    <div class="colors">${(() => { const cur = store.get("accents", {})[store.get("design", "aktuell")] || null; return `<button class="std" data-accent="" aria-pressed="${!cur}" title="Wie im Design" aria-label="Farbe des Designs"></button>` +
      ACCENTS.map(([c, n]) => `<button data-accent="${c}" style="background:${c}" aria-pressed="${cur === c}" title="${n}" aria-label="${n}">${cur === c ? "✓" : ""}</button>`).join(""); })()}</div>
    <p class="small muted">Die Farbe gilt für das gewählte Design. Der bunte Kreis nimmt wieder die Farbe des Designs.</p>
    <label>Farbschema</label>
    <div class="seg themewahl">${[["auto", "Automatisch"], ["light", "☀ Hell"], ["dark", "☾ Dunkel"]].map(([k, l]) =>
      `<button data-theme-pick="${k}" aria-pressed="${theme === k}">${l}</button>`).join("")}</div>
    <label>Darstellung für</label>
    <div class="seg lagewahl">${[["hoch", "📱 Hochkant"], ["quer", "📱 Quer"]].map(([k, l]) =>
      `<button data-lage="${k}" aria-pressed="${k === which}">${l}${k === lage() ? " · jetzt" : ""}</button>`).join("")}</div>
    <label>Termine in Woche und Monat</label>
    <div class="opts">${opt(false, "Einzeilig", "kompakt, lange Titel werden gekürzt")}${opt(true, "Mehrzeilig", "ganzer Text, Zeilen werden höher")}</div>
    <label>Woche: Spalten ohne Termin</label>
    <div class="opts">${[[false, "Alle gleich breit", "jede Person immer gleich viel Platz"], [true, "Schmal machen", "Namen über jedem Tag, wer nichts hat, nur mit Anfangsbuchstabe"]].map(([v, l, d]) =>
      `<button class="opt" data-compact="${v}" aria-pressed="${!!state.compact[which] === v}"><b>${l}</b><small>${d}</small></button>`).join("")}</div>
    <label>Uhrzeiten anzeigen</label>
    ${[["liste", "Liste"], ["woche", "Woche"], ["monat", "Monat"]].map(([k, l]) => `<div class="trow"><span>${l}</span><div class="seg">${
      [["none", "keine"], ["start", "Beginn"], ["startend", "Beginn–Ende"]].map(([v, x]) => `<button data-times="${k}:${v}" aria-pressed="${t[k] === v}">${x}</button>`).join("")}</div></div>`).join("")}
    <label>App-Version</label>
    <div class="pushrow"><span>Familienkalender · Handy-App ${VERSION}</span><button class="mini" id="appupd">Nach Update suchen</button></div>
    <p class="small" id="appupdmsg"></p>
    <div class="actions"><button class="primary" data-close>Fertig</button></div>`);
  $("#appupd").onclick = checkAppUpdate;
  document.querySelectorAll("[data-lage]").forEach(b => b.onclick = () => showSettings(b.dataset.lage));
  const mc = $("#moncopy");
  if (mc) mc.onclick = () => { const i = $("#monlink"); navigator.clipboard?.writeText(i.value).then(() => toast("Link kopiert ✓"), () => { i.select(); }); };
  document.querySelectorAll("[data-start-pick]").forEach(b => b.onclick = () => {
    store.set("startView", b.dataset.startPick);
    document.querySelectorAll("[data-start-pick]").forEach(x => x.setAttribute("aria-pressed", x === b));
  });
  document.querySelectorAll("[data-woche-pick]").forEach(b => b.onclick = () => {
    store.set("wocheAb", b.dataset.wochePick);
    document.querySelectorAll("[data-woche-pick]").forEach(x => x.setAttribute("aria-pressed", x === b));
    if (state.calView === "woche") { state.anchor = heuteAnker(); covered() || state.mode !== "live" || state.offline ? render() : loadData(); }
  });
  $("#opt-hol").onchange = e => { state.showHol = e.target.checked; store.set("showHol", state.showHol); render(); };
  $("#opt-fer").onchange = e => { state.showFerien = e.target.checked; store.set("showFerien", state.showFerien); render(); };
  const savePrefs = upd => {
    const pr = { ...D.pushPrefs(), ...upd };
    D.savePushPrefs(pr).catch(e => { $("#pusherr").textContent = "Speichern ging nicht: " + e.message; });
  };
  document.querySelectorAll("[data-pref]").forEach(c => c.onchange = () => savePrefs({ [c.dataset.pref]: c.checked }));
  document.querySelectorAll("[data-prefkid]").forEach(b => b.onclick = () => {
    b.setAttribute("aria-pressed", b.getAttribute("aria-pressed") !== "true");
    const kids = [...document.querySelectorAll("[data-prefkid]")].filter(x => x.getAttribute("aria-pressed") === "true").map(x => +x.dataset.prefkid);
    savePrefs({ kids: kids.length === 4 ? null : kids });
  });
  $("#pushon").onclick = async () => {
    const b = $("#pushon"); b.disabled = true; b.textContent = "…";
    if (me == null) { $("#pusherr").textContent = "Bitte zuerst unter „?“ auswählen, wer du bist."; b.disabled = false; b.textContent = "Einschalten"; return; }
    try {
      const err = await D.enablePush(me);
      if (err) { $("#pusherr").textContent = err; b.disabled = false; b.textContent = "Einschalten"; }
      else { toast("Benachrichtigungen an ✓"); showSettings(which); }
    } catch (e) { $("#pusherr").textContent = "Ging nicht: " + e.message; b.disabled = false; b.textContent = "Einschalten"; }
  };
  document.querySelectorAll("[data-design-pick]").forEach(b => b.onclick = () => {
    store.set("design", b.dataset.designPick); applyTheme(); render(); showSettings(which);
  });
  document.querySelectorAll("[data-accent]").forEach(b => b.onclick = () => {
    const acc = { ...store.get("accents", {}) }, d = store.get("design", "aktuell");
    if (b.dataset.accent) acc[d] = b.dataset.accent; else delete acc[d];
    store.set("accents", acc); applyTheme(); render(); showSettings(which);
  });
  document.querySelectorAll("[data-theme-pick]").forEach(b => b.onclick = () => {
    const d = store.get("design", "aktuell");
    if (d === "aktuell") store.set("theme", b.dataset.themePick);
    else store.set("themes", { ...store.get("themes", {}), [d]: b.dataset.themePick });
    applyTheme(); render();
    document.querySelectorAll("[data-theme-pick]").forEach(x => x.setAttribute("aria-pressed", x === b));
  });
  document.querySelectorAll("[data-wrap]").forEach(b => b.onclick = () => {
    state.wrap = { ...state.wrap, [which]: b.dataset.wrap === "true" };
    store.set("wrap", state.wrap);
    document.querySelectorAll("[data-wrap]").forEach(x => x.setAttribute("aria-pressed", x === b));
    render();
  });
  document.querySelectorAll("[data-compact]").forEach(b => b.onclick = () => {
    state.compact = { ...state.compact, [which]: b.dataset.compact === "true" };
    store.set("compact", state.compact);
    document.querySelectorAll("[data-compact]").forEach(x => x.setAttribute("aria-pressed", x === b));
    render();
  });
  document.querySelectorAll("[data-times]").forEach(b => b.onclick = () => {
    const [k, v] = b.dataset.times.split(":");
    state.times = { ...state.times, [which]: { ...state.times[which], [k]: v } };
    store.set("times2", state.times);
    document.querySelectorAll(`[data-times^="${k}:"]`).forEach(x => x.setAttribute("aria-pressed", x === b));
    render();
  });
}

function navBar(title) {
  return `<div class="navbar"><button data-nav="-1" aria-label="Zurück">‹</button><b>${title}</b><button data-nav="1" aria-label="Weiter">›</button><button data-nav="0" class="todaybtn">Heute</button></div>`;
}

// ---------- Raster wie am Monitor: Zeilen = Tage, Spalten = Personen ----------

const MULTI_COLORS = ["#ED7D31", "#2E7D32", "#7030A0", "#00838F"];

/** Sichtbare Spalten: alle, oder bei Filter nur Familie + gewählte Person. */
const visibleCols = () => state.filter == null ? PERSONS.map((_, i) => i) : [0, ...[...state.filter].sort((a, b) => a - b)];
const isLandscape = () => innerWidth > innerHeight;
const lage = () => isLandscape() ? "quer" : "hoch";
const wrapOn = () => !!state.wrap[lage()];
const compactOn = () => !!state.compact[lage()];
const timesFor = view => state.times[lage()][view];

function runs(cols) {
  const out = []; let start = null, prev = null;
  for (const c of [...cols].sort((a, b) => a - b)) {
    if (start === null) start = c; else if (c !== prev + 1) { out.push([start, prev]); start = c; }
    prev = c;
  }
  if (start !== null) out.push([start, prev]);
  return out;
}

/** Wie DayLayout.kt: Termine auf Bahnen verteilen, Überlauf als „+n“. */
function layoutDay(spans, cols, maxLanes) {
  const occ = [], placed = [], over = new Array(cols).fill(0);
  spans.sort((x, y) => (y.to - y.from) - (x.to - x.from) || (y.multi ? 1 : 0) - (x.multi ? 1 : 0) || (x.e.allDay ? 0 : 1) - (y.e.allDay ? 0 : 1) || x.e.start - y.e.start);
  for (const s of spans) {
    let lane = 0;
    for (;; lane++) { occ[lane] = occ[lane] || []; let free = true; for (let c = s.from; c <= s.to; c++) if (occ[lane][c]) free = false; if (free) break; }
    if (lane >= maxLanes) { for (let c = s.from; c <= s.to; c++) over[c]++; continue; }
    for (let c = s.from; c <= s.to; c++) occ[lane][c] = true;
    placed.push({ ...s, lane });
  }
  for (let c = 0; c < cols; c++) {
    if (!over[c]) continue;
    const i = placed.findIndex(p => p.lane === maxLanes - 1 && p.from === c && p.to === c);
    if (i >= 0) { placed.splice(i, 1); over[c]++; }
  }
  return { placed, over };
}

function grid(days, lanes, week) {
  const today = startOfDay(new Date());
  const cols = visibleCols();
  // Schmale Spalten: nur Woche, und nur wenn eingestellt. Namen stehen dann über jedem Tag (Zeile 1).
  const compact = week && compactOn();
  const top = compact ? 1 : 0;
  // Anfangsbuchstaben; wenn zwei gleich sind (Andreas/Anton), zwei Buchstaben
  const ini = cols.map(p => nameOf(p)[0] || "?");
  const colOf = p => cols.indexOf(p);
  const hol = holidaysAround(days[0]);
  const evs = calEvents();
  // Farben für mehrtägige Termine (Slots pro Person, wie im Sheet-Skript)
  const slotOf = new Map();
  for (const p of cols) {
    const ends = [];
    for (const e of evs.filter(x => x.persons.includes(p) && +startOfDay(x.start) !== +lastDay(x)).sort((a, b) => a.start - b.start)) {
      let s = ends.findIndex(d => d < startOfDay(e.start));
      if (s === -1) { s = ends.length; ends.push(lastDay(e)); } else ends[s] = lastDay(e);
      slotOf.set(e.refs[0].id + "|" + p, s);
    }
  }
  const colorOf = (e, p) => MULTI_COLORS[(slotOf.get(e.refs[0].id + "|" + p) || 0) % MULTI_COLORS.length];

  let html = `<div class="pgrid ${week ? "pweek" : "pmonth"} ${cols.length > 4 ? "many" : ""} ${wrapOn() || compact ? "wrap" : ""} ${compact ? "compact" : ""} ${compact && !wrapOn() ? "clamp" + (week ? " clamp3" : "") : ""}" style="--cols:${cols.length}">
    ${compact ? "" : `<div class="prow phead"><div class="pdate"></div>${cols.map(p => `<div class="pname"><i style="background:${PERSONS[p].color}"></i>${esc(nameOf(p))}</div>`).join("")}</div>`}`;
  for (const d of days) {
    const todays = evs.filter(e => occursOn(e, d));
    const spans = [], bars = [];
    for (const e of todays) {
      const vis = e.persons.map(colOf).filter(c => c >= 0);
      if (!vis.length) continue;
      const multi = +startOfDay(e.start) !== +lastDay(e);
      if (multi) {
        e.persons.forEach(p => { const c = colOf(p); if (c >= 0) bars.push({ c, color: colorOf(e, p), slot: slotOf.get(e.refs[0].id + "|" + p) || 0 }); });
        if (+d === +startOfDay(e.start) || +d === +days[0]) runs(vis).forEach(([f, t]) => spans.push({ e, from: f, to: t, multi: true, color: colorOf(e, e.persons[0]) }));
      } else runs(vis).forEach(([f, t]) => spans.push({ e, from: f, to: t }));
    }
    const hName = hol[dayKey(d)];
    if (hName && colOf(0) >= 0) spans.unshift({ e: { title: "🎉 " + hName, allDay: true, kind: "holiday", persons: [0], refs: [{ calId: "hol", id: dayKey(d) }], start: d }, from: colOf(0), to: colOf(0) });
    const { placed, over } = layoutDay(spans, cols.length, lanes);
    const hidden = new Set(spans.map(x => x.e)).size - new Set(placed.map(x => x.e)).size;
    const h = hol[dayKey(d)];
    const red = d.getDay() === 0 || d.getDay() === 6 || h;
    const fe = ferienAt(d);
    // Welche Spalten haben heute etwas? Die anderen werden schmal.
    const used = cols.map((_, c) => spans.some(x => c >= x.from && c <= x.to) || bars.some(b => b.c === c));
    const tpl = compact ? `grid-template-columns:36px ${used.map(u => u ? "minmax(0,1fr)" : "11px").join(" ")};` : "";
    const cls = [+d === +today && "today", (d.getDay() === 0 || d.getDay() === 6 || h) && "we", fe && "ferien"].filter(Boolean).join(" ");
    html += `<div class="prow ${cls}" style="--lanes:${lanes};${tpl}">
      <button class="pdate ${red ? "red" : ""}" data-day="${dayKey(d)}"><b>${d.getDate()}</b><span>${WD[d.getDay()].slice(0, 2)}</span>${fe ? `<em class="ferl" title="${esc(fe)}">Ferien</em>` : ""}${lanes === 1 && hidden ? `<em class="pmore1">+${hidden}</em>` : ""}</button>
      ${cols.map((_, c) => `<div class="pcell" style="grid-column:${c + 2};grid-row:1/-1"></div>`).join("")}
      ${compact ? cols.map((p, c) => `<span class="pnm ${used[c] ? "" : "e"}" style="grid-column:${c + 2};--c:${PERSONS[p].color}">${esc(used[c] ? nameOf(p) : ini[c])}</span>`).join("") : ""}
      ${placed.map(pl => {
        const e = pl.e, many = pl.to > pl.from;
        const k = pl.multi ? "multi" : e.kind;
        // Mehrtages-Balken in der ersten Spalte: Termin etwas einrücken, damit der Balken den Text nicht verdeckt
        const barSlots = bars.filter(b => b.c === pl.from).map(b => b.slot);
        const indent = barSlots.length ? `margin-left:${7 + Math.max(...barSlots) * 5}px;` : "";
        const style = pl.multi ? `--c:${pl.color}` : `--c:${PERSONS[e.persons.find(p => colOf(p) === pl.from) ?? e.persons[0]].color}`;
        const dt = many && !pl.multi && e.kind === "normal" ? dots(e.persons.filter(p => colOf(p) >= pl.from && colOf(p) <= pl.to)) : "";
        const tm = timesFor(week ? "woche" : "monat");
        const time = tm !== "none" && !e.allDay && !pl.multi ? `<span class="ti"><span>${fmtTime(e.start)}</span>${tm === "startend" ? `<span>–${fmtTime(e.end)}</span>` : ""}</span>` : "";
        return `<button class="pev ${k}${many ? " span" : ""}${e.pending ? " pending" : ""}" style="grid-column:${pl.from + 2}/${pl.to + 3};grid-row:${pl.lane + 1 + top};${indent}${style}" data-ev="${esc(e.refs[0].calId + "|" + e.refs[0].id)}">${dt}${time}<span class="tt">${esc(e.title)}</span></button>`;
      }).join("")}
      ${lanes === 1 ? "" : over.map((n, c) => n ? `<button class="pmore" data-day="${dayKey(d)}" style="grid-column:${c + 2};grid-row:${lanes + top}">+${n}</button>` : "").join("")}
      ${bars.map(b => `<i class="pbar" style="grid-column:${b.c + 2};grid-row:1/-1;--c:${b.color};margin-left:${2 + b.slot * 5}px"></i>`).join("")}
    </div>`;
  }
  return html + `</div>`;
}

/** Woche = 7 Tage ab dem gewählten Tag – zu Beginn heute (oder der Montag, je nach Einstellung). */
function viewWeek() {
  const m = state.anchor;
  const end = addDays(m, 6);
  const title = `KW ${kw(m)} · ${m.getDate()}.${m.getMonth() + 1}. – ${end.getDate()}.${end.getMonth() + 1}.`;
  // So viele Zeilen pro Tag, wie in die Höhe passen (quer weniger als hochkant)
  const landscape = innerWidth > innerHeight && innerHeight < 520;
  const avail = innerHeight - (landscape ? 95 : 250);
  // Bahnhöhe = 2 × Schriftgröße (wächst mit, wenn am Handy größere Schrift eingestellt ist)
  const laneH = 2 * (innerWidth > 600 ? 11 : 10) * (parseFloat(getComputedStyle(document.documentElement).fontSize) / 16);
  const lanes = Math.max(1, Math.min(4, Math.floor(((avail - 32) / 7 - 4) / laneH)));
  return grid(Array.from({ length: 7 }, (_, i) => addDays(m, i)), wrapOn() || compactOn() ? 8 : lanes, true);
}

function viewMonth() {
  const ms = monthStart(state.anchor);
  const n = new Date(ms.getFullYear(), ms.getMonth() + 1, 0).getDate();
  return grid(Array.from({ length: n }, (_, i) => addDays(ms, i)), wrapOn() ? 8 : 2, false);
}

function showDay(key) {
  const d = new Date(key + "T00:00:00");
  const list = filtered().filter(e => occursOn(e, d));
  const h = holidaysAround(d)[key];
  openSheet(`<h2>${fmtDay(d)}</h2>${h ? `<p class="muted">${esc(h)}</p>` : ""}
    <div class="day">${list.length ? list.map(e => eventRow(e, d)).join("") : `<p class="empty">Nichts geplant</p>`}</div>
    <div class="actions"><button data-close>Schließen</button><button class="primary" id="addday">+ Termin an diesem Tag</button></div>`);
  $("#addday").onclick = () => { closeSheet(); setTimeout(() => showAdd(d), 220); };
}

// ---------- Schule ----------

/** „heute“, „gestern“, „morgen“ oder „Fr 4.12.“ */
function relDay(key, today) {
  if (!key) return "";
  const d = new Date(key + "T00:00:00"), n = Math.round((d - today) / 864e5);
  return n === 0 ? "heute" : n === 1 ? "morgen" : n === -1 ? "gestern" : `${WD[d.getDay()].slice(0, 2)} ${d.getDate()}.${d.getMonth() + 1}.`;
}

/** Eine Hausaufgabe: Fach, wer, aufgegeben am, bis wann, Text. */
function hwRow(h, today) {
  const can = isParent() || h.person === me;
  return `<div class="hw ${h.done ? "done" : ""} ${h.isNew ? "new" : ""}"><button class="hwtick ${h.done ? "on" : ""}" ${can ? `data-hwtick="${esc(h.id)}"` : "disabled"} aria-label="${h.done ? "Als offen markieren" : "Als erledigt abhaken"}">${h.done ? "✓" : ""}</button><span class="w"><b>${esc(h.subject || "Hausaufgabe")}${h.isNew ? ` <span class="newbadge">NEU heute</span>` : ""}</b><small>${esc(nameOf(h.person))}${h.given ? ` · aufgegeben ${relDay(h.given, today)}` : ""} · <b class="due">bis ${relDay(h.date, today)}</b>${h.done ? " · erledigt" : ""}</small><span class="hwt">${esc(h.text)}</span></span></div>`;
}

function viewSchool() {
  const today = startOfDay(new Date());
  // Ab 14 Uhr ist der Schultag vorbei: Heutiges fällt aus den Listen
  const cutoff = new Date().getHours() >= 14 ? addDays(today, 1) : today;
  const kid = isParent() ? state.schoolKid : me;
  const f = kid == null ? null : [kid];
  const forMe = p => kid == null || p === kid;
  // Aus dem Kalender …
  const cal = state.events.filter(e => e.kind !== "normal" && startOfDay(e.start) >= cutoff && (kid == null || e.persons.includes(kid)))
    .map(e => ({ date: startOfDay(e.start), persons: e.persons, title: e.title, kind: e.kind, src: "selbst eingetragen", ref: e.refs[0] }));
  // … und aus WebUntis (doppelte weglassen)
  const wu = shared.school.filter(x => (x.type === "exam" || x.type === "homework") && forMe(x.person))
    .map(x => x.src === "Nachricht"
      // von einer Lehrkraft per WebUntis-Nachricht angekündigt
      ? ({ date: new Date(x.date + "T00:00:00"), persons: [x.person], title: x.type === "exam" ? x.subject : `${x.subject} HÜ`,
        note: x.msg ? `„${x.msg}“` : "", kind: x.type === "exam" ? "exam" : "homework", src: `✉️ aus einer WebUntis-Nachricht${x.from ? " von " + x.from : ""}` })
      : ({ date: new Date(x.date + "T00:00:00"), persons: [x.person],
      title: x.type === "exam" ? x.subject + (x.text && x.text !== "Klassenarbeit" ? " – " + x.text : "") : `${x.subject} HÜ`,
      note: x.type === "homework" ? x.text : "", kind: x.type === "exam" ? "exam" : "homework", src: "WebUntis" }))
    .filter(x => x.date >= cutoff)
    .filter(x => !cal.some(c => +c.date === +x.date && c.persons.includes(x.persons[0]) && c.title.toLowerCase().startsWith(x.title.split(" ")[0].toLowerCase().slice(0, 4))));
  const until = addDays(today, 21);
  const merged = [];
  for (const x of wu) {
    const same = merged.find(m => +m.date === +x.date && m.title === x.title && m.src === x.src);
    if (same) same.persons = [...new Set([...same.persons, ...x.persons])].sort((a, b) => a - b); else merged.push({ ...x });
  }
  // Eigene Einträge immer zeigen (sie stehen nirgends sonst), WebUntis nur die nächsten 3 Wochen
  const list = [...cal, ...merged.filter(x => x.date < until)].sort((x, y) => x.date - y.date);
  const status = shared.school.find(x => x.type === "status");
  const wuInfo = status ? (status.demo ? "WebUntis: Beispieldaten" : `WebUntis · Stand ${new Date(status.at).toLocaleString("de-DE", { weekday: "short", hour: "2-digit", minute: "2-digit" })}`) : "WebUntis noch nicht verbunden";

  let html = `<div class="card"><h3 class="ch">Arbeiten & HÜ <small>antippen zum Ändern oder Löschen · ${esc(wuInfo)}</small></h3>`;
  html += list.length ? list.map(e => {
    const n = Math.round((e.date - today) / 864e5);
    const when = n === 0 ? "heute" : n === 1 ? "morgen" : `in ${n} T.`;
    const attr = e.ref ? ` data-ev="${esc(e.ref.calId + "|" + e.ref.id)}"` : "";
    return `<button class="school ${e.kind}"${attr}>${dots(e.persons)}<span class="w"><b>${esc(e.title)}</b><small>${e.kind === "exam" ? "Klassenarbeit" : "HÜ"} · ${e.persons.map(nameOf).join(", ")} · ${fmtDay(e.date)} · ${e.src}</small>${e.note ? `<small class="snote">${esc(e.note.slice(0, 140))}</small>` : ""}</span><span class="n">${when}</span></button>`;
  }).join("") : `<p class="muted">Nichts in Sicht 🎉</p>`;
  html += `</div>`;

  // Hausaufgaben (aus WebUntis), fällig ab heute (ab 14 Uhr ab morgen)
  // Erledigt = in WebUntis erledigt oder in der App abgehakt; erledigte ans Ende
  const ticked = new Map(shared.hwDone.map(x => [x.id, x]));
  const allHw = shared.school.filter(x => x.type === "hw" && forMe(x.person))
    .map(x => ({ ...x, done: ticked.has(x.id) ? !!ticked.get(x.id).done : !!x.done }));
  // Vergangene der letzten 2 Wochen (eigener, aufklappbarer Bereich)
  const oldHws = allHw.filter(x => x.date < dayKey(cutoff) && x.date >= dayKey(addDays(today, -14)))
    .sort((x, y) => y.date.localeCompare(x.date));
  const hws = allHw.filter(x => x.date >= dayKey(cutoff))
    .map(x => ({ ...x, isNew: !x.done && x.given === dayKey(today) }))
    .sort((x, y) => (x.done - y.done) || (y.isNew - x.isNew) || x.date.localeCompare(y.date));
  if (hws.length) {
    const openHw = state.open.hw;
    const offen = hws.filter(h => !h.done).length;
    html += `<div class="card"><button class="fold" data-fold="hw" aria-expanded="${openHw}"><h3 class="ch">Hausaufgaben ${hws.some(h => h.isNew) ? `<span class="newbadge">${hws.filter(h => h.isNew).length} neu heute</span>` : ""}<small>${offen} offen${hws.length > offen ? ` · ${hws.length - offen} erledigt` : ""}</small></h3><span>${openHw ? "▾" : "▸"}</span></button>${!openHw ? "</div>" : ""}`;
    if (openHw) html += `${hws.map(h => {
      return hwRow(h, today);
    }).join("")}</div>`;
  }
  if (oldHws.length) {
    const openHw = state.open.hwOld;
    html += `<div class="card"><button class="fold" data-fold="hwOld" aria-expanded="${openHw}"><h3 class="ch">Vergangene Hausaufgaben <small>letzte 2 Wochen · ${oldHws.filter(h => h.done).length} von ${oldHws.length} erledigt</small></h3><span>${openHw ? "▾" : "▸"}</span></button>${!openHw ? "</div>" : ""}`;
    if (openHw) html += `${oldHws.map(h => {
      return hwRow(h, today);
    }).join("")}</div>`;
  }

  // Stundenplan der aktuellen bzw. (am Wochenende) kommenden Woche
  const plans = shared.school.filter(x => x.type === "timetable");
  if (plans.length) {
    const kids = plans.map(x => x.person).sort((a, b) => a - b);
    if (kid != null && !kids.includes(kid)) { html += `<div class="card"><h3 class="ch">Stundenplan</h3><p class="muted">Für ${esc(nameOf(kid))} liegt noch kein Stundenplan aus WebUntis vor.</p></div>`; return html; }
    // Kinder mit genau gleichem Stundenplan (z.B. Zwillinge in einer Klasse) nur einmal zeigen
    // Vergleich unabhängig von der Reihenfolge der Felder (WebUntis liefert sie je Kind anders sortiert)
    // Wochen eines Plans: angezeigte Woche + die folgenden (zum Blättern)
    const weeksOf = pl => [{ week: pl.week, cells: pl.cells }, ...(pl.more || [])];
    const sig = k => weeksOf(plans.find(x => x.person === k)).map((w, i) => (w.cells || []).map(x => [i, x.r, x.c, x.s, !!x.x, !!x.ch, !!x.ex, x.n || ""].join("|")).sort().join("\n")).join("\n#\n");
    const groups = [];
    for (const k of kids) { const g = groups.find(g => sig(g[0]) === sig(k)); g ? g.push(k) : groups.push([k]); }
    const sel0 = kid != null ? kid : kids.includes(state.ttKid) ? state.ttKid : kids[0];
    const sel = kid != null ? kid : groups.find(g => g.includes(sel0))[0];
    const tt = plans.find(x => x.person === sel);
    // Blättern: 0 = aktuelle Woche, 1 = nächste …
    const weeks = tt.cells ? weeksOf(tt) : [{ week: tt.week }];
    const wi = Math.max(0, Math.min(state.ttWeek || 0, weeks.length - 1));
    state.ttWeek = wi; state.ttWeeks = weeks.length;
    // neues Format: cells [{r,c,s,x,ch,ex,n}]; altes Format: days + cancelled
    const cells = tt.cells ? weeks[wi].cells || [] : (tt.days || []).flatMap((row, r) => row.map((s, c) => ({ r, c, s, x: (tt.cancelled || []).some(([a, b]) => a === r && b === c) })));
    const at = new Map(cells.map(x => [x.r + "-" + x.c, x]));
    const wk = weeks[wi].week ? new Date(weeks[wi].week + "T00:00:00") : mondayOf(today);
    const todayCol = +mondayOf(today) === +wk ? (today.getDay() + 6) % 7 : -1;
    const rows = tt.lessons.map((_, r) => r).filter(r => cells.some(x => x.r === r) || r < 6);
    const openTt = state.open.tt;
    html += `<div class="card"><button class="fold" data-fold="tt" aria-expanded="${openTt}"><h3 class="ch">Stundenplan <small>${kid == null ? "" : esc(nameOf(sel))}</small></h3><span>${openTt ? "▾" : "▸"}</span></button>`;
    if (!openTt) { html += `</div>`; return html; }
    html += `${kid == null ? `<div class="chips">${groups.map(g => `<button class="chip" data-tt="${g[0]}" aria-pressed="${g.includes(sel)}">${g.map(k => `<i style="background:${PERSONS[k].color}"></i>`).join("")}${g.map(k => esc(nameOf(k))).join(" & ")}</button>`).join("")}</div>` : ""}
      <div class="ttwrap"><div class="ttnav"><button data-ttw="-1" aria-label="Vorige Woche" ${wi === 0 ? "disabled" : ""}>‹</button>
        <span><b>${(n => n <= 0 ? "Diese Woche" : n === 1 ? "Nächste Woche" : `in ${n} Wochen`)(Math.round((wk - mondayOf(today)) / 6048e5))}</b>
        <small>${wk.getDate()}.${wk.getMonth() + 1}. – ${addDays(wk, 4).getDate()}.${addDays(wk, 4).getMonth() + 1}.${weeks.length > 1 ? " · wischen zum Blättern" : ""}</small></span>
        <button data-ttw="1" aria-label="Nächste Woche" ${wi >= weeks.length - 1 ? "disabled" : ""}>›</button></div>
      ${cells.length ? "" : `<p class="muted">Keine Stunden in dieser Woche (Ferien?)</p>`}
      <table class="tt" style="--c:${PERSONS[sel].color}"><tr><th></th>${["Mo", "Di", "Mi", "Do", "Fr"].map((d, i) => `<th class="${i === todayCol ? "now" : ""}">${d} ${addDays(wk, i).getDate()}.</th>`).join("")}</tr>
      ${rows.map(r => `<tr><td class="time">${esc(tt.lessons[r] || "")}</td>${[0, 1, 2, 3, 4].map(c => {
        const x = at.get(r + "-" + c);
        if (!x) return `<td class="${c === todayCol ? "now" : ""}"></td>`;
        const cls = ["f", x.x && "x", x.ch && !x.x && "chg", x.ex && "ex", c === todayCol && "now"].filter(Boolean).join(" ");
        return `<td class="${cls}" ${x.n ? `title="${esc(x.n)}"` : ""}>${x.x ? `<s>${esc(x.s)}</s><em>entfällt</em>` : esc(x.s)}${!x.x && x.n ? `<em>${esc(x.n)}</em>` : ""}</td>`;
      }).join("")}</tr>`).join("")}</table></div>
      <p class="muted small ttkey"><span class="k x"></span> entfällt <span class="k chg"></span> geändert/Vertretung <span class="k ex"></span> Arbeit</p></div>`;
  }
  return html;
}

// ---------- Essen ----------

const canEditMeals = () => state.mode === "demo" ? isParent() : !!(state.cals.extra.meal && state.cals.extra.mealWrite);

function viewMeals() {
  const today = startOfDay(new Date());
  const nextMonday = addDays(mondayOf(today), 7);
  const live = state.mode !== "demo";
  let html = "";
  // REWE-Einkaufsliste: erst einmal nur zum Testen für Andreas (und im Demo-Modus)
  if (myPerson === 1 || me === 1 || state.mode === "demo")
    html += `<button class="card shopcard" id="openshop"><span style="font-size:28px">🛒</span><span><b>Einkaufsliste REWE</b><br><small class="muted">Test · Produkte antippen, Liste teilen</small></span></button>`;
  if (myPerson === 1 || me === 1 || state.mode === "demo")
    html += `<button class="card shopcard" id="openvorrat"><span style="font-size:28px">🧊</span><span><b>Vorrat</b><br><small class="muted">Kühlschrank Keller & Kisten · abhaken, was weg ist</small></span></button>`;
  if (live && !state.cals.extra.meal) {
    html += `<div class="card"><p class="big">Noch kein Essensplan</p><p class="muted">Lege in Google Kalender einen Kalender „Essen“ an und gib ihn der Familie frei (Eltern: Änderungen vornehmen, Kinder: ansehen). Dann erscheint der Plan hier und auf dem Monitor.</p></div>`;
  } else {
    html += `<div class="card"><h3 class="ch">Essensplan${canEditMeals() ? " <small>Tag antippen zum Eintragen</small>" : ""}</h3>`;
    // In Wochen unterteilt: Abstand nach jedem Sonntag, Wochenende farbig
    const weekLabel = d => { const n = Math.round((mondayOf(d) - mondayOf(today)) / (7 * 864e5)); return n === 0 ? "Diese Woche" : n === 1 ? "Nächste Woche" : `In ${n} Wochen`; };
    for (let i = 0; i < 14; i++) {
      const d = addDays(today, i);
      if (i === 0 || d.getDay() === 1) html += `<p class="sep ${i ? "gap" : ""}">${weekLabel(d)} <small>KW ${kw(d)}</small></p>`;
      const m = state.meals.filter(x => +x.date === +d);
      const label = +d === +today ? "Heute" : WD[d.getDay()].slice(0, 2) + " " + d.getDate() + ".";
      const we = d.getDay() === 0 || d.getDay() === 6;
      html += `<button class="meal ${+d === +today ? "now" : ""} ${we ? "we" : ""}" ${canEditMeals() ? `data-meal="${dayKey(d)}"` : "disabled"}>
        <b>${label}</b><span>${m.length ? esc(m.map(x => x.title).join(" · ")) : `<i class="muted">–</i>`}</span>${canEditMeals() ? "<em>✎</em>" : ""}</button>`;
    }
    html += `</div>`;
  }
  // Wünsche
  html += `<div class="card"><h3 class="ch">Essenswünsche</h3>
    ${shared.wishes.length ? shared.wishes.sort((a, b) => b.createdAt - a.createdAt).map(w => `
      <div class="wish"><span class="w"><b>${esc(w.text)}</b><small>${esc(nameOf(w.by))}</small></span>
        ${isParent() && canEditMeals() ? `<button class="mini" data-plan="${w.id}">Einplanen</button>` : ""}
        ${canEditItem(w) ? `<button class="mini x" data-delwish="${w.id}" aria-label="Wunsch löschen">✕</button>` : ""}
      </div>`).join("") : `<p class="muted">Noch keine Wünsche.</p>`}
    <button class="primary wide" id="addwish">+ Wunsch abgeben</button></div>`;
  html += ideasCard();
  return html;
}

// ---------- Ideensammlung (alle Gerichte, die es schon gab, plus eigene Ideen) ----------

/** Startliste (Essensvorschläge-Tabelle): woche = Montag bis Freitag, we = Wochenende */
const DISH_SEED = {
  woche: ["Chilli con Carne", "Lachs-Spinat-Nudeln", "Reispfanne", "Pfannkuchen", "Nudeln mit Tomatensoße", "Kartoffeln Möhren untereinander mit Salat und Ei",
    "Flammkuchen und Salat", "Wraps", "Knutschis mit Sauce", "Schmorkohl", "Nudelauflauf", "Geschnetzeltes mit Reis", "Kartoffelpüree, Fisch, Spinat",
    "Käse-Lauchsuppe", "Pommes, Spinat, Fischstäbchen", "Lasagne", "Kartoffeln, Gemüse, Sauce, Rührei", "Ofenkartoffeln, Salat", "Wikingereintopf, Nudeln",
    "Brokkoli Nudelauflauf", "Hamburger Salat", "Mac & Cheese", "Hühnersuppe"],
  we: ["Gemüsesuppe mit Würstchen", "Spießbraten, Pommes, Salat", "Pizza", "Knödel, Gulasch, Rotkohl"],
};
/** Feste ID je Gericht – so entstehen keine doppelten Einträge, egal wer es zuerst speichert. */
const dishId = t => t.toLowerCase().replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "x";
let mealHist = store.get("mealHist", null); // { id: { text, last } } – vergangene Essen aus dem Kalender
let histLoading = false;

/** Vergangene Essen (bis 2 Jahre zurück) einmal am Tag aus dem Essen-Kalender holen. */
async function loadMealHistory(today) {
  if (!isParent() || histLoading || !state.cals.extra.meal) return;
  if (mealHist && store.get("mealHistDay", "") === dayKey(today)) { syncDishes(); return; }
  histLoading = true;
  try {
    const list = await G.listEvents(state.cals.extra.meal, addDays(today, -730), addDays(today, 1), []);
    const h = {};
    for (const e of list) {
      const text = (e.title || "").trim(); if (!text) continue;
      const id = dishId(text), d = +startOfDay(e.start);
      if (!h[id] || h[id].last < d) h[id] = { text, last: d };
    }
    mealHist = h; store.set("mealHist", h); store.set("mealHistDay", dayKey(today));
    syncDishes(); if (state.tab === "essen") render();
  } catch (e) { console.warn("Essens-Verlauf:", e.message); }
  histLoading = false;
}

/** Eltern: Startliste einmal anlegen und alle gegessenen Gerichte in die Sammlung übernehmen. */
let dishSyncing = false;
async function syncDishes() {
  if (!isParent() || !shared.ready || dishSyncing || state.mode === "loading") return;
  dishSyncing = true;
  try {
    const have = new Map(shared.dishes.map(x => [x.id, x]));
    const seeded = shared.family.some(x => x.id === "dishSeed");
    if (!seeded && shared.familyLoaded && shared.dishesLoaded) {
      for (const [cat, list] of Object.entries(DISH_SEED)) for (const text of list) {
        const id = dishId(text);
        if (!have.has(id)) { const doc = { text, cat, last: mealHist?.[id]?.last || null }; await D.set("dishes", id, doc); have.set(id, { id, ...doc }); }
      }
      await D.set("family", "dishSeed", { done: true });
    }
    if (!shared.dishesLoaded) return;
    for (const [id, h] of Object.entries(mealHist || {})) {
      const x = have.get(id);
      if (!x) await D.set("dishes", id, { text: h.text, cat: "", last: h.last });
      else if (!x.hidden && (x.last || 0) < h.last) await D.set("dishes", id, { ...stripDish(x), last: h.last });
    }
  } catch (e) { console.warn("Ideensammlung:", e.message); }
  finally { dishSyncing = false; }
}
const stripDish = x => ({ text: x.text, cat: x.cat || "", last: x.last || null, ...(x.hidden ? { hidden: true } : {}) });

/** „vor 3 Wochen“ */
function agoText(ms, today) {
  if (!ms) return "";
  const n = Math.round((today - ms) / 864e5);
  return n <= 0 ? "heute" : n === 1 ? "gestern" : n < 14 ? `vor ${n} Tagen` : n < 70 ? `vor ${Math.round(n / 7)} Wo.` : n < 730 ? `vor ${Math.round(n / 30)} Mon.` : "vor über 2 J.";
}

/** Sammlung, sortiert: am längsten nicht gegessen zuerst. Gelöschte (hidden) bleiben weg. */
function dishList(sort = "alt") {
  const az = (a, b) => a.text.localeCompare(b.text, "de");
  const by = sort === "az" ? az : sort === "neu" ? (a, b) => (b.last || 0) - (a.last || 0) || az(a, b) : (a, b) => (a.last || 0) - (b.last || 0) || az(a, b);
  return shared.dishes.filter(x => !x.hidden && x.text).sort(by);
}

function ideasCard() {
  const today = startOfDay(new Date());
  const cat = state.dishCat || "alle";
  if (!state.dishSort) state.dishSort = store.get("dishSort", "alt");
  const sort = state.dishSort || "alt";
  const all = dishList(sort).filter(x => cat === "alle" || x.cat === cat || (cat === "woche" && !x.cat));
  const can = isParent() && canEditMeals();
  const planned = new Map(state.meals.filter(m => m.date >= today).map(m => [dishId(m.title), m.date]));
  const LIMIT = 10;
  const rows = all.map((x, i) => {
    const pl = planned.get(x.id);
    const info = pl ? `📅 ${WD[pl.getDay()].slice(0, 2)} ${pl.getDate()}.` : x.last ? agoText(x.last, today) : "noch nie";
    const rest = i >= LIMIT && !state.dishAll;
    return `<button class="dish ${rest ? "rest" : ""} ${pl ? "pl" : ""}" data-name="${esc(x.text.toLowerCase())}"${rest ? " hidden" : ""} ${can ? `data-dish="${esc(x.id)}"` : "disabled"}>
      <b>${esc(x.text)}</b><small>${info}</small></button>`;
  }).join("");
  return `<div class="card" id="ideas"><h3 class="ch">Ideensammlung <small>${all.length} Gerichte${can ? " · antippen zum Einplanen" : ""}</small></h3>
    <div class="seg dishcat">${[["alle", "Alle"], ["woche", "Unter der Woche"], ["we", "Wochenende"]].map(([k, l]) => `<button data-dishcat="${k}" aria-pressed="${cat === k}">${l}</button>`).join("")}</div>
    <div class="dishsort"><span>Sortieren:</span>${[["alt", "ewig nicht"], ["neu", "zuletzt gegessen"], ["az", "A–Z"]].map(([k, l]) => `<button data-dishsort="${k}" aria-pressed="${sort === k}">${l}</button>`).join("")}</div>
    <input type="search" id="dishq" placeholder="🔍 Gericht suchen …" enterkeyhint="search" autocomplete="off">
    <div class="dishes">${rows || `<p class="muted">Noch keine Gerichte in der Sammlung.</p>`}</div>
    ${all.length > LIMIT && !state.dishAll ? `<button class="more" id="dishall">Alle ${all.length} zeigen</button>` : ""}
    ${isParent() ? `<button class="primary wide" id="adddish">+ Gericht zur Sammlung</button>` : ""}</div>`;
}

/** Suche in der Sammlung, ohne neu zu zeichnen (Tastatur bleibt offen). */
document.addEventListener("input", e => {
  if (e.target.id !== "dishq") return;
  const q = e.target.value.trim().toLowerCase();
  document.querySelectorAll("#ideas .dish").forEach(r => { r.hidden = q ? !r.dataset.name.includes(q) : r.classList.contains("rest"); });
  const more = $("#dishall"); if (more) more.hidden = !!q;
});

/** Gericht angetippt: einplanen oder aus der Sammlung nehmen */
function dishSheet(id) {
  const x = shared.dishes.find(d => d.id === id); if (!x) return;
  const today = startOfDay(new Date());
  openSheet(`<h2>${esc(x.text)}</h2><p class="muted">${x.last ? `Zuletzt gegessen ${agoText(x.last, today)} (${new Date(x.last).toLocaleDateString("de-DE", { weekday: "short", day: "numeric", month: "numeric", year: "2-digit" })})` : "Noch nicht gegessen"}${x.cat === "we" ? " · Wochenende" : ""}</p>
    <div class="actions"><button class="danger" id="ds-del">✕ Aus der Sammlung</button><button data-close>Abbrechen</button><button class="primary" id="ds-plan">Einplanen</button></div>`);
  $("#ds-plan").onclick = () => { closeSheet(); setTimeout(() => planText(x.text), 220); };
  $("#ds-del").onclick = () => { closeSheet(); setTimeout(() => delDish(id), 220); };
}

function addDishSheet() {
  let cat = "woche";
  openSheet(`<h2>Gericht zur Sammlung</h2><label for="d-text">Gericht</label>
    <input id="d-text" type="text" placeholder="z.B. Gemüsecurry" enterkeyhint="done">
    <label>Passt eher</label>
    <div class="seg" id="d-cat"><button data-c="woche" aria-pressed="true">Unter der Woche</button><button data-c="we" aria-pressed="false">Am Wochenende</button></div>
    <p class="err" id="d-err"></p>
    <div class="actions"><button data-close>Abbrechen</button><button class="primary" id="d-save">Speichern</button></div>`);
  $("#d-cat").onclick = e => { const b = e.target.closest("[data-c]"); if (!b) return; cat = b.dataset.c; $("#d-cat").querySelectorAll("button").forEach(x => x.setAttribute("aria-pressed", x === b)); };
  $("#d-save").onclick = async () => {
    const text = $("#d-text").value.trim();
    if (!text) { $("#d-err").textContent = "Bitte ein Gericht eingeben."; return; }
    const id = dishId(text), old = shared.dishes.find(x => x.id === id);
    try { await D.set("dishes", id, { text, cat, last: old?.last || mealHist?.[id]?.last || null }); closeSheet(); toast("In der Sammlung ✓"); if (state.mode === "demo") render(); }
    catch (e) { $("#d-err").textContent = "Ging nicht: " + e.message; }
  };
}

/** Gericht aus der Sammlung nehmen: bleibt als „ausgeblendet“ gespeichert, damit es nicht über den Verlauf zurückkommt. */
async function delDish(id) {
  const x = shared.dishes.find(d => d.id === id); if (!x) return;
  if (!confirm(`„${x.text}“ aus der Sammlung nehmen?`)) return;
  try { await D.set("dishes", id, { ...stripDish(x), hidden: true }); if (state.mode === "demo") render(); } catch (e) { toast("Ging nicht: " + e.message); }
}

function editMeal(key, preset = "", wishId = null) {
  const d = new Date(key + "T00:00:00");
  const existing = state.meals.filter(x => +x.date === +d);
  openSheet(`<h2>Essen am ${fmtDay(d)}</h2>
    <label for="m-title">Gericht</label><input id="m-title" type="text" value="${esc(preset || existing.map(x => x.title).join(" · "))}" placeholder="z.B. Spaghetti" enterkeyhint="done" autocomplete="off">
    ${shared.dishes.length ? `<p class="small muted" style="margin:8px 0 4px">Aus der Ideensammlung <small>(lange nicht gegessen zuerst)</small>:</p><div class="chips dishchips" id="m-sugg"></div>` : ""}
    <p class="err" id="m-err"></p>
    <div class="actions">${existing.length ? `<button class="danger" id="m-del">Entfernen</button>` : ""}<button data-close>Abbrechen</button><button class="primary" id="m-save">Speichern</button></div>`);
  const err = $("#m-err");
  // Vorschläge aus der Sammlung, passend zum Tag (Wochenende/unter der Woche) und zum Getippten
  const we = d.getDay() === 0 || d.getDay() === 6;
  const sugg = () => {
    const box = $("#m-sugg"); if (!box) return;
    const q = $("#m-title").value.trim().toLowerCase();
    const typed = q && q !== (preset || "").toLowerCase() && !existing.some(x => x.title.toLowerCase() === q);
    const list = dishList().filter(x => typed ? x.text.toLowerCase().includes(q) : true)
      .sort((a, b) => typed ? 0 : ((a.cat === "we") !== we) - ((b.cat === "we") !== we)).slice(0, 12);
    box.innerHTML = list.map(x => `<button class="chip" data-sugg="${esc(x.text)}">${esc(x.text)}</button>`).join("") || `<span class="muted small">Nichts Passendes – einfach eintippen.</span>`;
  };
  sugg();
  $("#m-title").addEventListener("input", sugg);
  const sb = $("#m-sugg");
  if (sb) sb.onclick = e => { const b = e.target.closest("[data-sugg]"); if (b) { $("#m-title").value = b.dataset.sugg; sugg(); } };
  const done = async () => { if (wishId) await D.remove("wishes", wishId); closeSheet(); if (state.mode === "demo") render(); else await loadData(); toast("Gespeichert ✓"); };
  $("#m-save").onclick = async () => {
    const title = $("#m-title").value.trim();
    if (!title) { err.textContent = "Bitte ein Gericht eingeben."; return; }
    try {
      if (state.mode === "demo") {
        state.meals = state.meals.filter(x => +x.date !== +d).concat({ date: d, title, id: "m" + Date.now(), calId: "demo" });
      } else if (existing.length) {
        await G.patchEvent(existing[0].calId, existing[0].id, { summary: title });
        for (const x of existing.slice(1)) await G.deleteEvent(x.calId, x.id);
      } else {
        await G.insertEvent(state.cals.extra.meal, { summary: title, start: { date: key }, end: { date: dayKey(addDays(d, 1)) } });
      }
      // Neues Gericht gleich in die Sammlung (bzw. „zuletzt“ aktualisieren, wenn der Tag schon vorbei ist)
      const id = dishId(title), old = shared.dishes.find(x => x.id === id);
      if (!old) D.set("dishes", id, { text: title, cat: we ? "we" : "woche", last: d <= startOfDay(new Date()) ? +d : null }).catch(() => {});
      else if (old.hidden) D.set("dishes", id, { ...stripDish(old), hidden: false }).catch(() => {});
      await done();
    } catch (e) {
      if (e.message === "auth") {
        // Google-Anmeldung abgelaufen: merken, neu anmelden, danach automatisch speichern
        store.set("pendingMeal", { key, title, wishId });
        err.textContent = "Anmeldung wird erneuert – wird gleich gespeichert …";
        setTimeout(() => G.signIn(true), 300); return;
      }
      err.textContent = "Ging nicht: " + e.message;
    }
  };
  const del = $("#m-del");
  if (del) del.onclick = async () => {
    try {
      if (state.mode === "demo") state.meals = state.meals.filter(x => +x.date !== +d);
      else for (const x of existing) await G.deleteEvent(x.calId, x.id);
      closeSheet(); state.mode === "demo" ? render() : await loadData();
    } catch (e) { err.textContent = "Ging nicht: " + e.message; }
  };
}

function planWish(id) {
  const w = shared.wishes.find(x => x.id === id);
  if (w) planText(w.text, w.id);
}

/** Tag wählen und Gericht eintragen (für Wünsche und die Ideensammlung). */
function planText(text, wishId = null) {
  const today = startOfDay(new Date());
  openSheet(`<h2>„${esc(text)}“ einplanen</h2><p class="muted">An welchem Tag?</p>
    <div class="chips">${Array.from({ length: 14 }, (_, i) => addDays(today, i)).map(d => {
      const m = state.meals.find(x => +x.date === +d);
      return `<button class="chip" data-planday="${dayKey(d)}" title="${m ? esc(m.title) : ""}">${WD[d.getDay()].slice(0, 2)} ${d.getDate()}.${m ? " •" : ""}</button>`;
    }).join("")}</div><p class="muted small">• = da steht schon etwas (wird ersetzt)</p>
    <div class="actions"><button data-close>Abbrechen</button></div>`);
  document.querySelectorAll("[data-planday]").forEach(b => b.onclick = () => { closeSheet(); setTimeout(() => editMeal(b.dataset.planday, text, wishId), 220); });
}

// ---------- Pinnwand ----------

/** Frage-Zettel: alle Gefragten mit ihrer Antwort; wer gefragt ist, kann antworten und die Antwort ändern */
function frageZettel(n, i) {
  const fp = n.forPersons || [], gefragt = fp.includes(me), schon = gefragt && antwortVon(n, me);
  return `<div class="note frage ${gefragt && !schon ? "forme" : ""}" style="--c:${PERSONS[n.by]?.color || "#888"};--r:0deg">
      <span class="nfor">❓ ${esc(nameOf(n.by))} fragt</span>
      <span class="nt">${esc(n.text)}</span>
      <span class="antw">${fp.map(p => { const a = antwortVon(n, p);
        return `<span class="${a ? "" : "offen"}" style="--p:${PERSONS[p].color}"><b>${esc(nameOf(p))}</b> ${a ? esc(a.text) : "⏳ noch keine Antwort"}</span>`; }).join("")}</span>
      ${gefragt ? `<button class="${schon ? "bell" : "primary"}" data-antworten="${n.id}">${schon ? "Antwort ändern" : "Antworten"}</button>` : ""}
      ${n.remindAt && openFor(n).length ? `<span class="nremind">🔔 ${esc(nameOf(n.remindBy))} hat erinnert · ${whenText(n.remindAt)}</span>` : ""}
      ${isParent() && openFor(n).length ? `<button class="bell" data-remind="${n.id}">🔔 Erinnern</button>` : ""}
      <span class="nby"><i style="background:${PERSONS[n.by]?.color || "#888"}"></i>von ${esc(nameOf(n.by))}${canEditItem(n) ? `<button class="mini x" data-delnote="${n.id}" aria-label="Frage abnehmen">✕</button>` : ""}</span>
    </div>`;
}

function addFrageSheet() {
  // Nur Personen mit eigenem Konto können antworten; bei den Eltern sind alle Kinder vorausgewählt
  const wer = [1, 2, 3, 4, 5, 6].filter(p => p !== me);
  const sel = new Set(isParent() ? wer.filter(p => !PARENTS.includes(p)) : []);
  openSheet(`<h2>❓ Frage stellen</h2>
    <label for="q-text">Was möchtest du fragen?</label>
    <textarea id="q-text" rows="3" maxlength="500" placeholder="z.B. Was wollt ihr am Samstag machen?"></textarea>
    <label>Wer soll antworten? <small>(alle Gefragten sehen auch die Antworten der anderen; am Tablet kann jeder mitlesen)</small></label>
    <div class="chips" id="q-for">${wer.map(p => `<button class="chip" data-for="${p}" aria-pressed="${sel.has(p)}"><i style="background:${PERSONS[p].color}"></i>${esc(nameOf(p))}</button>`).join("")}</div>
    <p class="err" id="q-err"></p>
    <div class="actions"><button data-close>Abbrechen</button><button class="primary" id="q-save">Fragen</button></div>`);
  $("#q-for").onclick = e => { const b = e.target.closest("[data-for]"); if (!b) return; const p = +b.dataset.for; sel.has(p) ? sel.delete(p) : sel.add(p); b.setAttribute("aria-pressed", sel.has(p)); };
  $("#q-save").onclick = async () => {
    const text = $("#q-text").value.trim();
    if (!text) { $("#q-err").textContent = "Bitte eine Frage eingeben."; return; }
    if (!sel.size) { $("#q-err").textContent = "Bitte antippen, wer antworten soll."; return; }
    const fp = [...sel].sort((a, b) => a - b);
    $("#q-save").disabled = true;
    try { await D.add("notes", { kind: "frage", text, by: me, done: false, forPersons: fp, visibleTo: [...new Set([...fp, me])], antworten: {} }); closeSheet(); toast("Frage angeheftet ✓"); }
    catch (e) { $("#q-err").textContent = "Ging nicht: " + e.message; $("#q-save").disabled = false; }
  };
}

function antwortSheet(id) {
  const n = shared.notes.find(x => x.id === id);
  if (!n) return;
  openSheet(`<h2>Antworten</h2><label for="a-text">${esc(nameOf(n.by))} fragt</label><p class="fragetext">${esc(n.text)}</p>
    <textarea id="a-text" rows="3" maxlength="500" placeholder="Deine Antwort" aria-label="Deine Antwort">${esc(antwortVon(n, me)?.text || "")}</textarea>
    <p class="err" id="a-err"></p>
    <div class="actions"><button data-close>Abbrechen</button><button class="primary" id="a-save">Antworten</button></div>`);
  $("#a-save").onclick = async () => {
    const text = $("#a-text").value.trim();
    if (!text) { $("#a-err").textContent = "Bitte eine Antwort eingeben."; return; }
    $("#a-save").disabled = true;
    // Nur das eigene Feld schreiben – gleichzeitige Antworten überschreiben sich so nicht
    try { await D.update("notes", id, { ["antworten." + me]: { text, at: Date.now() } }); closeSheet(); toast("Antwort gespeichert ✓"); }
    catch (e) { $("#a-err").textContent = "Ging nicht: " + e.message; $("#a-save").disabled = false; }
  };
}

function viewNotes() {
  const driverReq = shared.notes.filter(n => n.kind === "driver" && !n.done).sort((a, b) => a.createdAt - b.createdAt);
  const notes = shared.notes.filter(n => n.kind !== "driver").sort((a, b) => (a.done - b.done) || (b.createdAt - a.createdAt));
  let html = `<div class="pinbar"><button class="primary" id="addnote">+ Zettel</button><button class="primary alt" id="addfrage">❓ Frage stellen</button><button class="primary alt" id="adddriver">🚗 Fahrer gesucht</button></div>`;
  const openNotes = isParent() ? notes.filter(n => openFor(n).length) : [];
  if (openNotes.length) {
    const kids = [...new Set(openNotes.flatMap(openFor))];
    html += `<button class="remindall" id="remindall">🔔 Offene Zettel erinnern <small>${openNotes.length} Zettel · ${kids.map(p => esc(nameOf(p))).join(", ")}</small></button>`;
  }
  if (driverReq.length) {
    html += `<div class="card"><h3 class="ch">Fahrer gesucht</h3>${driverReq.map(n => `
      <div class="drv ${n.driver ? "ok" : ""}"><span class="w"><b>${esc(n.text)}</b><small>${esc(nameOf(n.by))} fragt${n.driver ? ` · 🚗 <strong>${esc(n.driver)}</strong> fährt` : ""}</small></span>
        ${isParent() && !n.driver ? `<button class="mini" data-drive="${n.id}">Ich fahre</button>` : ""}
        ${canEditItem(n) ? `<button class="mini x" data-delnote="${n.id}" aria-label="Erledigt">${n.driver ? "✓" : "✕"}</button>` : ""}
      </div>`).join("")}</div>`;
  }
  html += notes.length ? `<div class="notes">${notes.map((n, i) => n.kind === "frage" ? frageZettel(n, i) : `
    <div class="note ${n.done ? "done" : ""} ${(n.forPersons || []).includes(me) && !n.done && !(perPerson(n) && (n.doneFor || []).includes(me)) ? "forme" : ""}" style="--c:${PERSONS[(n.forPersons || [])[0] ?? n.by]?.color || "#888"};--r:${[-1.2, .8, -.4, 1][i % 4]}deg">
      ${(n.forPersons || []).length ? `<span class="nfor">für ${n.forPersons.map(p => `<b style="color:${PERSONS[p].color}">${esc(nameOf(p))}</b>`).join(", ")}</span>` : ""}
      ${perPerson(n) ? `<span class="nt">${esc(n.text)}</span>
      <span class="nticks">${n.forPersons.map(p => {
        const ok = (n.doneFor || []).includes(p);
        return `<button class="ntick ${ok ? "on" : ""}" ${canTickFor(n, p) ? `data-tickfor="${n.id}:${p}"` : "disabled"} style="--p:${PERSONS[p].color}">${ok ? "☑" : "☐"} ${esc(nameOf(p))}</button>`;
      }).join("")}</span>` : `
      <button class="nt" ${canTick(n) ? `data-togglenote="${n.id}"` : "disabled"}>${esc(n.text)}</button>
      ${n.done && n.doneBy != null ? `<span class="ndone">✓ erledigt von ${esc(nameOf(n.doneBy))}</span>` : ""}`}
      ${n.remindAt && !n.done ? `<span class="nremind">🔔 ${esc(nameOf(n.remindBy))} hat erinnert · ${whenText(n.remindAt)}${(n.remindTo || []).length ? ` · an ${n.remindTo.map(p => esc(nameOf(p))).join(", ")}` : ""}</span>` : ""}
      ${isParent() && openFor(n).length ? `<button class="bell" data-remind="${n.id}">🔔 Erinnern</button>` : ""}
      <span class="nby"><i style="background:${PERSONS[n.by]?.color || "#888"}"></i>von ${esc(nameOf(n.by))}${canEditItem(n) ? `<button class="mini x" data-delnote="${n.id}" aria-label="Zettel abnehmen">✕</button>` : ""}</span>
    </div>`).join("")}</div>` : `<div class="card"><p class="muted">Die Pinnwand ist leer.</p></div>`;
  if (isParent() && notes.some(n => n.done)) html += `<button class="more" id="cleardone">Erledigte abnehmen</button>`;
  if (shared.error) html += `<p class="err center">Pinnwand nicht erreichbar: ${esc(shared.error)}</p>`;
  return html;
}

/** Sammel-Erinnerung: jedes Kind bekommt eine Nachricht mit seinen offenen Zetteln. */
function remindAllSheet() {
  const per = {};
  shared.notes.filter(n => n.kind !== "driver").forEach(n => openFor(n).forEach(p => (per[p] = per[p] || []).push(n.text)));
  const ps = Object.keys(per).map(Number).sort((a, b) => a - b);
  openSheet(`<h2>🔔 Offene Zettel erinnern</h2>
    <p class="muted">Jeder bekommt <b>eine</b> Nachricht mit seinen offenen Zetteln:</p>
    ${ps.map(p => `<div class="remindwho"><b style="color:${PERSONS[p].color}">${esc(nameOf(p))}</b><small>${per[p].map(esc).join(" · ")}</small></div>`).join("")}
    <p class="err" id="r-err"></p>
    <div class="actions"><button data-close>Abbrechen</button><button class="primary" id="r-send">Erinnern</button></div>`);
  $("#r-send").onclick = async () => {
    $("#r-send").disabled = true;
    try { await D.add("reminders", { by: me }); closeSheet(); toast("🔔 Erinnerung verschickt"); }
    catch (e) { $("#r-err").textContent = "Ging nicht: " + e.message; $("#r-send").disabled = false; }
  };
}

function addNoteSheet(kind) {
  const driver = kind === "driver";
  openSheet(`<h2>${driver ? "🚗 Fahrer gesucht" : "Neuer Zettel"}</h2>
    <label for="n-text">${driver ? "Wohin und wann?" : "Was soll auf den Zettel?"}</label>
    <textarea id="n-text" rows="3" placeholder="${driver ? "z.B. Training Donnerstag 17:00, zurück 18:30" : "z.B. Zimmer aufräumen"}"></textarea>
    ${driver ? "" : `<label>Für wen? <small>(optional – dann bekommen nur diese Personen den Zettel aufs Handy, mit Nachricht. Am Tablet können ihn alle lesen)</small></label>
    <div class="chips" id="n-for">${PERSONS.map((p, i) => i === 0 ? "" : `<button class="chip" data-for="${i}" aria-pressed="false"><i style="background:${p.color}"></i>${esc(nameOf(i))}</button>`).join("")}</div>
    <div class="seg eachwahl" id="n-each" hidden><button data-each="1" aria-pressed="true">☑☑ Jeder einzeln</button><button data-each="0" aria-pressed="false">☑ Einer reicht</button></div>`}
    <p class="err" id="n-err"></p>
    <div class="actions"><button data-close>Abbrechen</button><button class="primary" id="n-save">${driver ? "Anfragen" : "Anheften"}</button></div>`);
  const forSel = new Set();
  const fc = $("#n-for");
  let each = true;
  if (fc) fc.onclick = e => { const b = e.target.closest("[data-for]"); if (!b) return; const i = +b.dataset.for; forSel.has(i) ? forSel.delete(i) : forSel.add(i); b.setAttribute("aria-pressed", forSel.has(i)); $("#n-each").hidden = forSel.size < 2; };
  const ec = $("#n-each");
  if (ec) ec.onclick = e => { const b = e.target.closest("[data-each]"); if (!b) return; each = b.dataset.each === "1"; ec.querySelectorAll("button").forEach(x => x.setAttribute("aria-pressed", x === b)); };
  $("#n-save").onclick = async () => {
    const text = $("#n-text").value.trim();
    if (!text) { $("#n-err").textContent = "Bitte etwas eingeben."; return; }
    const fp = [...forSel].sort((a, b) => a - b);
    const extra = driver ? { driver: null, visibleTo: [0] }
      : fp.length ? { forPersons: fp, visibleTo: [...new Set([...fp, me])], ...(fp.length > 1 ? { each, doneFor: [] } : {}) }
      : { visibleTo: [0] };
    try { await D.add("notes", { kind, text, by: me, done: false, ...extra }); closeSheet(); toast(driver ? "Anfrage angeheftet ✓" : "Angeheftet ✓"); }
    catch (e) { $("#n-err").textContent = "Ging nicht: " + e.message; }
  };
}

function addWishSheet() {
  openSheet(`<h2>Essenswunsch</h2><label for="w-text">Was möchtest du gerne essen?</label>
    <input id="w-text" type="text" placeholder="z.B. Lasagne" enterkeyhint="done"><p class="err" id="w-err"></p>
    <div class="actions"><button data-close>Abbrechen</button><button class="primary" id="w-save">Wünschen</button></div>`);
  $("#w-save").onclick = async () => {
    const text = $("#w-text").value.trim();
    if (!text) { $("#w-err").textContent = "Bitte etwas eingeben."; return; }
    try { await D.add("wishes", { text, by: me }); closeSheet(); toast("Wunsch abgegeben ✓"); }
    catch (e) { $("#w-err").textContent = "Ging nicht: " + e.message; }
  };
}

function render() {
  const today = new Date();
  $("#date").textContent = today.toLocaleDateString("de-DE", { weekday: "short", day: "numeric", month: "short" });
  $("#ver").textContent = "v" + VERSION;
  $("#openbildwoche").hidden = !canBildWoche(); // kleiner Knopf neben den Einstellungen
  const a = G.auth();
  $("#account").textContent = state.mode === "live" && a?.email ? a.email[0].toUpperCase() : "?";
  const badge = $("#badge");
  const stand = state.savedAt ? new Date(state.savedAt).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" }) : "";
  badge.textContent = state.mode === "demo" ? "Demo" : state.offline ? `Offline · ${stand}` + (outbox.length ? ` · ⏳${outbox.length}` : "") : outbox.length ? `⏳${outbox.length}` : "";
  badge.hidden = !badge.textContent;

  $("#filters").innerHTML = toolbar();

  document.querySelectorAll(".tabs [data-tab]").forEach(b => b.setAttribute("aria-current", b.dataset.tab === state.tab));
  $("#fab").disabled = !(state.mode === "live" || state.mode === "demo");
  $("#filters").hidden = !(state.mode === "live" || state.mode === "demo") || state.tab === "essen" || state.tab === "pinnwand";

  const v = $("#view");
  if (state.mode === "loading") { v.innerHTML = `<p class="muted center">Lade Kalender …</p>`; return; }
  if (state.mode === "signin") {
    v.innerHTML = `<div class="card center"><p class="big">Willkommen!</p><p class="muted">Melde dich mit deinem Google-Konto an. Du siehst dann den Familienkalender und kannst Termine eintragen – dort, wo du es auch in Google Kalender darfst.</p><button class="primary" id="signin">Mit Google anmelden</button></div>`;
    return;
  }
  if (state.mode === "error") {
    v.innerHTML = `<div class="card center"><p class="big">Das hat nicht geklappt</p><p class="muted">${esc(state.error)}</p><button class="primary" id="signin">Erneut anmelden</button></div>`;
    return;
  }
  v.innerHTML = { kalender: viewCalendar, schule: viewSchool, essen: viewMeals, pinnwand: viewNotes }[state.tab]();
  // Monatsansicht: zur heutigen Zeile scrollen
  const g = v.querySelector(".pgrid"), t = g && g.querySelector(".prow.today");
  fitGrid(); requestAnimationFrame(fitGrid);
  if (t && !g.classList.contains("pweek")) {
    // Nur Monat: heute ganz oben (in der Woche würde der Abstandhalter die Streckung der Tage verhindern)
    // Heute ganz oben – notfalls unten Platz anfügen, damit auch Ende des Monats heute oben stehen kann
    const headH = g.querySelector(".phead")?.offsetHeight || 0;
    g.scrollTop = 0;
    const target = Math.max(0, Math.round(t.getBoundingClientRect().top - g.getBoundingClientRect().top - headH));
    const missing = target + g.clientHeight - g.scrollHeight;
    if (missing > 0) { const sp = document.createElement("div"); sp.className = "gridspacer"; sp.style.height = missing + "px"; g.appendChild(sp); }
    g.scrollTop = target;
  }
}

/** Die Tabelle bekommt genau den Platz zwischen Werkzeugzeile und unterer Leiste. */
function fitGrid() {
  const g = document.querySelector(".pgrid");
  if (!g) return;
  const top = g.getBoundingClientRect().top + window.scrollY;
  const bottom = $(".tabs").offsetHeight;
  const h = Math.max(200, window.innerHeight - top - bottom - 8) + "px";
  // Woche: genau so hoch wie der Platz (7 Tage ohne Scrollen), Monat: höchstens so hoch
  if (g.classList.contains("pweek")) { g.style.height = h; g.style.maxHeight = ""; } else { g.style.maxHeight = h; g.style.height = ""; }
  // Woche: Termine dürfen 3 Zeilen haben – passt das nicht ohne Scrollen, wieder auf 2 Zeilen
  if (g.classList.contains("clamp3") && g.scrollHeight > g.clientHeight + 1) g.classList.remove("clamp3");
}
/** Messwerte zur Breite (für die Fehlersuche, angezeigt unter „?“) */
function viewportInfo() {
  const vv = window.visualViewport;
  return { inner: innerWidth + "×" + innerHeight, client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth,
    screen: screen.width + "×" + screen.height, dpr: devicePixelRatio, scale: vv ? vv.scale.toFixed(2) : "–", vvw: vv ? Math.round(vv.width) : "–",
    orient: (screen.orientation && screen.orientation.type) || (innerWidth > innerHeight ? "quer" : "hoch") };
}

/**
 * Chrome legt die Seite hochkant manchmal breiter an als das Handy ist (alles wirkt verkleinert),
 * vor allem beim Zurückholen aus dem Hintergrund.
 * 1. Richtige Hochkant-Breite merken  2. Abweichung erkennen  3. Layout neu erzwingen  4. notfalls neu laden
 */
const IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isPortrait = () => (screen.orientation ? screen.orientation.type.startsWith("portrait") : innerHeight > innerWidth);
function goodWidth() {
  let g = 0; try { g = +localStorage.getItem("familie.goodW") || 0; } catch {}
  const short = Math.min(screen.width, screen.height);
  return g && short ? Math.min(g, short) : (g || short);
}
function looksWrong() {
  if (!isPortrait()) return false;
  const w = document.documentElement.clientWidth, vv = window.visualViewport;
  return w > goodWidth() * 1.2 || (vv && vv.scale < 0.9);
}
function rememberGood() {
  if (!isPortrait() || looksWrong()) return;
  const w = document.documentElement.clientWidth;
  if (w > 200 && w < 700) try { localStorage.setItem("familie.goodW", w); } catch {}
}
/** Viewport: hochkant mit der gemerkten Breite, quer wie vom Gerät vorgegeben */
function setViewport(w) {
  const m = document.querySelector('meta[name="viewport"]');
  const c = m.content.replace(/width=(device-width|\d+)/, "width=" + (w || "device-width"));
  if (c !== m.content) m.content = c;
}
function syncViewport() {
  if (IOS) { setViewport(0); return; }
  let g = 0; try { g = +localStorage.getItem("familie.goodW") || 0; } catch {}
  const short = Math.min(screen.width, screen.height);
  // Anzeigegröße am Handy geändert? Dann wieder dem Gerät folgen und neu merken
  if (g && short && Math.abs(short - g) > g * 0.05 && !looksWrong()) { try { localStorage.removeItem("familie.goodW"); } catch {} g = 0; }
  setViewport(isPortrait() && g > 200 && g < 700 ? g : 0);
}
function relayout() {
  // Viewport-Angabe neu einsetzen zwingt Chrome, die Breite neu zu berechnen
  const old = document.querySelector('meta[name="viewport"]');
  const m = document.createElement("meta"); m.name = "viewport"; m.content = old.content;
  old.remove(); document.head.appendChild(m);
  document.body.style.display = "none"; void document.body.offsetHeight; document.body.style.display = "";
}
function checkWidth() {
  if (IOS) return;   // iPhone: Safari legt die Breite selbst richtig an
  if (!looksWrong()) { rememberGood(); return; }
  const info = JSON.stringify({ t: new Date().toLocaleTimeString("de-DE"), ...viewportInfo(), good: goodWidth() });
  try { localStorage.setItem("familie.lastWide", info); } catch {}
  relayout(); render();
  setTimeout(() => {
    if (!looksWrong()) return;
    let st = { n: 0, at: 0 }; try { st = JSON.parse(sessionStorage.getItem("familie.widthReloads")) || st; } catch {}
    if (Date.now() - st.at > 60e3) st = { n: 0, at: Date.now() };   // Zähler nach einer Minute zurücksetzen
    if (st.n >= 2) return;                                          // keine Endlosschleife
    st.n++; try { sessionStorage.setItem("familie.widthReloads", JSON.stringify(st)); } catch {}
    location.reload();
  }, 700);
}
for (const ev of ["pageshow", "orientationchange", "resize", "focus"]) window.addEventListener(ev, () => setTimeout(checkWidth, 300));
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    // Beim Zurückholen springt Chrome manchmal in der Breite: Seite erst zeigen, wenn sie passt
    document.documentElement.classList.add("wwait");
    return;
  }
  window.vlog?.("Zurück");
  if (window.wguard) window.wguard(); else document.documentElement.classList.remove("wwait");
  setTimeout(checkWidth, 150); setTimeout(checkWidth, 1200);
});
window.visualViewport?.addEventListener("resize", () => setTimeout(checkWidth, 300));
setTimeout(checkWidth, 600);
setTimeout(syncViewport, 1500);
window.addEventListener("orientationchange", () => setTimeout(syncViewport, 200));
setInterval(() => { if (document.visibilityState === "visible") checkWidth(); }, 5000);

let lastLandscape = innerWidth > innerHeight;
window.addEventListener("resize", () => {
  const l = innerWidth > innerHeight;
  if (l !== lastLandscape) { lastLandscape = l; render(); } else fitGrid();
});

// ---------- Blätter (Details / Neuer Termin) ----------

// ---------- Zurück-Taste (Android) ----------
// Offene Fenster (Einstellungen, Termin, Uhr …) bekommen einen Eintrag im Verlauf.
// „Zurück“ schließt dann das oberste Fenster, statt die App zu verlassen.
const layers = [];
let skipPop = 0, pendingPush = 0;
function pushLayer(name, close) {
  layers.push({ name, close });
  if (skipPop) pendingPush++; else history.pushState({ layer: name }, "");
}
/** Fenster wurde in der App geschlossen (✕, Speichern …): den Verlaufseintrag wieder entfernen */
function dropLayer(name) {
  const i = layers.map(l => l.name).lastIndexOf(name);
  if (i < 0) return;
  layers.splice(i, 1);
  if (pendingPush) { pendingPush--; return; }
  skipPop++; history.back();
}
addEventListener("popstate", () => {
  if (skipPop) { skipPop--; for (; pendingPush > 0; pendingPush--) history.pushState({ layer: "x" }, ""); return; }
  const l = layers.pop();
  if (l) l.close();
});

// ---------- Tastatur ----------
/** Tastatur offen: Fenster nur über den sichtbaren Bereich darüber legen, damit „Speichern“ erreichbar bleibt */
function fitSheet() {
  const s = $("#sheet"), vv = window.visualViewport;
  if (!s || !vv) return;
  const f = document.activeElement;
  // Einmal offen, zählt nur noch die Höhe: sonst springt das Fenster beim Antippen eines Knopfs unter dem Finger weg
  const tippt = s.classList.contains("kb") || !!f && s.contains(f) && f.matches("textarea, select, input:not([type=checkbox])");
  // Je nach Browser schrumpft nur der sichtbare Bereich oder die ganze Seite
  const kb = !s.hidden && tippt && vv.scale < 1.05 && screen.height - vv.height > screen.height * 0.3 && innerWidth <= innerHeight * 1.6;
  const neu = kb && !s.classList.contains("kb");
  s.classList.toggle("kb", kb);
  s.style.top = kb ? vv.offsetTop + "px" : "";
  s.style.height = kb ? vv.height + "px" : "";
  if (neu) f.scrollIntoView({ block: "nearest" });
}
window.visualViewport?.addEventListener("resize", fitSheet);
window.visualViewport?.addEventListener("scroll", fitSheet);
document.addEventListener("focusin", fitSheet);

function openSheet(html) {
  const s = $("#sheet");
  if (!layers.some(l => l.name === "sheet")) pushLayer("sheet", () => closeSheet(true));
  s.innerHTML = `<div class="sheet-body">${html}</div>`;
  // „OK“/Enter auf der Tastatur = Speichern (Hauptknopf unten), nicht nur Tastatur zu
  s.querySelectorAll("input[type=text], input:not([type])").forEach(i => i.addEventListener("keydown", e => {
    if (e.key !== "Enter") return;
    const b = s.querySelector(".actions .primary");
    if (b && !b.disabled) { e.preventDefault(); i.blur(); b.click(); }
  }));
  s.hidden = false;
  requestAnimationFrame(() => s.classList.add("open"));
}
function closeSheet(fromBack = false) {
  const s = $("#sheet");
  if (!fromBack) dropLayer("sheet");
  s.classList.remove("open");
  setTimeout(() => { s.hidden = true; s.innerHTML = ""; fitSheet(); }, 200);
}

function showEvent(key) {
  const [calId, id] = key.split("|");
  const e = state.events.find(x => x.refs.some(r => r.calId === calId && r.id === id));
  if (!e) return;
  const multi = +startOfDay(e.start) !== +lastDay(e);
  const when = e.allDay
    ? (multi ? `${fmtDay(e.start)} bis ${fmtDay(lastDay(e))}` : `${fmtDay(e.start)}, ganztägig`)
    : `${fmtDay(e.start)}, ${fmtTime(e.start)}–${fmtTime(e.end)}`;
  state.editing = e;
  const canDelete = state.mode === "demo" || e.pending || e.refs.every(r => state.cals.family.find(c => c.id === r.calId)?.canWrite);
  const desc = (e.description || "").replace(/<[^>]+>/g, " ").trim();
  openSheet(`
    <h2 class="${e.kind}">${esc(e.title)}</h2>
    <p class="muted">${when}</p>
    <p>${dots(e.persons)} ${e.persons.map(p => nameOf(p)).join(", ")}</p>
    ${e.kind !== "normal" ? `<p class="tag ${e.kind}">${e.kind === "exam" ? "Klassenarbeit" : "HÜ"}</p>` : ""}
    ${e.driver ? `<p><span class="car">🚗 ${esc(e.driver)}</span></p>` : ""}
    ${e.pending ? `<p class="muted">⏳ Noch nicht hochgeladen – passiert automatisch, sobald Internet da ist.</p>` : ""}
    ${e.location ? `<p>📍 <a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(e.location)}" target="_blank" rel="noopener">${esc(e.location)}</a></p>` : ""}
    ${desc ? `<p class="muted pre">${esc(desc.slice(0, 400))}</p>` : ""}
    <div class="actions">
      ${canDelete ? `<button class="danger" id="del">Löschen</button>` : ""}
      ${canDelete && !e.pending ? `<button id="edit">Bearbeiten</button>` : ""}
      <button class="primary" data-close>Schließen</button>
    </div>
    <p class="muted small" id="delmsg"></p>`);
  const del = $("#del");
  if (del) del.onclick = async () => {
    if (del.dataset.confirm !== "1") { del.dataset.confirm = "1"; del.textContent = "Wirklich löschen?"; return; }
    if (state.mode === "demo") { state.events = state.events.filter(x => x !== e); closeSheet(); render(); return; }
    if (e.pending) {
      const ids = e.refs.map(r => r.id);
      outbox = outbox.filter(o => !ids.includes(o.pid)); store.set("outbox", outbox);
      applyEvents(); closeSheet(); render(); return;
    }
    if (!navigator.onLine) { $("#delmsg").textContent = "Löschen geht nur mit Internet."; return; }
    del.disabled = true;
    try {
      for (const r of e.refs) await G.deleteEvent(r.calId, r.id);
      closeSheet(); await loadData();
    } catch (err) { $("#delmsg").textContent = "Löschen ging nicht: " + err.message; del.disabled = false; }
  };
}

/** Zeitauswahl: Knopf mit der Uhrzeit, öffnet ein Ziffernblatt im Android-Stil (passt immer aufs Display) */
function timePicker(value, disabled) {
  const [h, m] = value.split(":");
  return `<button type="button" class="timebtn" id="f-timebtn" ${disabled ? "disabled" : ""}>🕒 <span id="f-timetxt">${h}:${m}</span></button>
    <input type="hidden" id="f-hh" value="${h}"><input type="hidden" id="f-mm" value="${m}">`;
}

function openClock() {
  const p2 = n => String(n).padStart(2, "0");
  let h = +$("#f-hh").value, m = +$("#f-mm").value, mode = "h";
  const el = document.createElement("div");
  el.className = "clock";
  document.body.appendChild(el);
  const pos = (i, ring) => { // Position auf dem Ziffernblatt in Prozent
    const a = (i / 12) * 2 * Math.PI, r = ring === "inner" ? 0.27 : 0.40;
    return `left:${50 + Math.sin(a) * r * 100}%;top:${50 - Math.cos(a) * r * 100}%`;
  };
  const draw = () => {
    let btns = "", angle, len;
    if (mode === "h") {
      for (let i = 0; i < 12; i++) {
        const outer = i === 0 ? 12 : i, inner = i === 0 ? 0 : i + 12;
        btns += `<button data-v="${outer}" class="${h === outer ? "on" : ""}" style="${pos(i)}">${outer}</button>`;
        btns += `<button data-v="${inner}" class="inner ${h === inner ? "on" : ""}" style="${pos(i, "inner")}">${p2(inner)}</button>`;
      }
      const isInner = h === 0 || h > 12;
      angle = (h % 12) * 30; len = isInner ? 27 : 40;
    } else {
      for (let i = 0; i < 12; i++) btns += `<button data-v="${i * 5}" class="${m === i * 5 ? "on" : ""}" style="${pos(i)}">${p2(i * 5)}</button>`;
      angle = m * 6; len = 40;
    }
    el.innerHTML = `<div class="clock-box" role="dialog" aria-label="Uhrzeit wählen">
      <div class="clock-head"><button data-mode="h" class="${mode === "h" ? "on" : ""}">${p2(h)}</button><span>:</span><button data-mode="m" class="${mode === "m" ? "on" : ""}">${p2(m)}</button></div>
      <div class="dial"><div class="hand" style="height:${len}%;transform:rotate(${angle + 180}deg)"></div><div class="dot"></div>${btns}</div>
      <div class="clock-acts"><button data-act="cancel">Abbrechen</button><button data-act="ok">Festlegen</button></div></div>`;
  };
  const close = (fromBack = false) => { el.remove(); if (!fromBack) dropLayer("clock"); };
  pushLayer("clock", () => close(true));
  el.onclick = e => {
    if (e.target === el) return close();
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.mode) { mode = b.dataset.mode; draw(); return; }
    if (b.dataset.act === "cancel") return close();
    if (b.dataset.act === "ok") {
      $("#f-hh").value = p2(h); $("#f-mm").value = p2(m); $("#f-timetxt").textContent = `${p2(h)}:${p2(m)}`;
      return close();
    }
    if (b.dataset.v != null) {
      if (mode === "h") { h = +b.dataset.v; mode = "m"; } else m = +b.dataset.v;
      draw();
    }
  };
  draw();
}

function showAdd(date = new Date(), edit = null) {
  const sel = new Set(edit ? edit.persons : []);
  let driver = edit?.driver || null, school = edit ? edit.kind : "normal";
  const d = dayKey(date);
  const hhmm = x => `${String(x.getHours()).padStart(2, "0")}:${String(x.getMinutes()).padStart(2, "0")}`;
  const durMin = edit && !edit.allDay ? Math.round((edit.end - edit.start) / 60e3) : 60;
  const durOpts = [[30, "30 Minuten"], [60, "1 Stunde"], [90, "1½ Stunden"], [120, "2 Stunden"], [180, "3 Stunden"]];
  if (!durOpts.some(([m]) => m === durMin)) durOpts.push([durMin, `${Math.floor(durMin / 60)} Std ${durMin % 60 ? (durMin % 60) + " Min" : ""}`.trim()]);
  const editTitle = edit ? (edit.kind === "homework" ? edit.title.replace(/\s*\bH[ÜU]\b/, "").trim() : edit.title) : "";
  openSheet(`
    <h2>${edit ? "Termin bearbeiten" : "Neuer Termin"}</h2>
    ${edit?.recurring ? `<p class="muted small">Wiederkehrender Termin: Die Änderung gilt nur für diesen einen Termin.</p>` : ""}
    <label for="f-title">Was?</label>
    <input id="f-title" type="text" placeholder="z.B. Zahnarzt" autocomplete="off" enterkeyhint="done" value="${esc(editTitle)}">
    <label for="f-loc">Wo? <span class="muted small">(freiwillig)</span></label>
    <input id="f-loc" type="text" placeholder="z.B. Praxis Dr. Müller, Hauptstraße 5" autocomplete="off" enterkeyhint="done" value="${esc(edit?.location || "")}">
    <label>Für wen?</label>
    <div class="chips" id="f-persons">${PERSONS.map((p, i) => {
      const ok = canWriteFor(i) || (i >= 5 && i <= 6 && targetsFor([5, 6]));
      const ask = !ok && !edit && canAsk(i);
      return `<button class="chip" data-p="${i}" aria-pressed="${sel.has(i)}" ${ok || ask ? "" : "disabled"}><i style="background:${p.color}"></i>${nameOf(i)}${ok ? "" : ask ? " ✉️" : " 🔒"}</button>`;
    }).join("")}</div>
    <p class="muted small">${!edit && PERSONS.some((_, i) => !canWriteFor(i) && canAsk(i)) ? "✉️ = bekommt eine Anfrage und kann zu- oder absagen · " : ""}🔒 = dort darfst du nicht eintragen</p>
    <div class="row">
      <div><label for="f-date">Tag</label><input id="f-date" type="date" value="${d}"></div>
      <div><label for="f-hh">Uhrzeit</label>${timePicker(edit && !edit.allDay ? hhmm(edit.start) : "16:00", !!edit?.allDay)}</div>
    </div>
    <label class="check"><input type="checkbox" id="f-allday" ${edit?.allDay ? "checked" : ""}> ganztägig</label>
    <label for="f-dur">Dauer</label>
    <select id="f-dur" ${edit?.allDay ? "disabled" : ""}>${durOpts.map(([m, l]) => `<option value="${m}" ${m === durMin ? "selected" : ""}>${l}</option>`).join("")}</select>
    <label>Fahrdienst</label>
    <div class="chips" id="f-driver"><button class="chip" data-d="" aria-pressed="${!driver}">niemand</button>${[...new Set([...drivers(), ...(driver ? [driver] : [])])].map(x => `<button class="chip" data-d="${x}" aria-pressed="${driver === x}">🚗 ${x}</button>`).join("")}</div>
    ${edit ? "" : `<label for="f-rep">Wiederholen</label>
    <select id="f-rep"><option value="">nie</option><option value="RRULE:FREQ=WEEKLY">jede Woche</option><option value="RRULE:FREQ=WEEKLY;INTERVAL=2">alle 2 Wochen</option><option value="RRULE:FREQ=YEARLY">jedes Jahr</option></select>`}
    <label>Schule</label>
    <div class="chips" id="f-school">${[["normal", "normal", ""], ["homework", "HÜ", "hw"], ["exam", "Klassenarbeit", "ex"]].map(([k, l, c]) =>
      `<button class="chip ${c}" data-s="${k}" aria-pressed="${school === k}">${l}</button>`).join("")}</div>
    <p class="err" id="f-err"></p>
    <div class="actions"><button data-close>Abbrechen</button><button class="primary" id="f-save">Speichern</button></div>`);

  $("#f-persons").onclick = e => { const b = e.target.closest("[data-p]"); if (!b || b.disabled) return; const i = +b.dataset.p; sel.has(i) ? sel.delete(i) : sel.add(i); b.setAttribute("aria-pressed", sel.has(i)); };
  $("#f-driver").onclick = e => { const b = e.target.closest("[data-d]"); if (!b) return; driver = b.dataset.d || null; document.querySelectorAll("#f-driver .chip").forEach(c => c.setAttribute("aria-pressed", c === b)); };
  $("#f-school").onclick = e => { const b = e.target.closest("[data-s]"); if (!b) return; school = b.dataset.s; document.querySelectorAll("#f-school .chip").forEach(c => c.setAttribute("aria-pressed", c === b)); };
  $("#f-allday").onchange = e => { $("#f-timebtn").disabled = $("#f-dur").disabled = e.target.checked; };
  $("#f-timebtn").onclick = openClock;

  $("#f-save").onclick = async () => {
    const err = $("#f-err");
    let title = $("#f-title").value.trim();
    if (!title) { err.textContent = "Bitte einen Titel eingeben."; return; }
    if (!sel.size) { err.textContent = "Bitte mindestens eine Person antippen."; return; }
    // Personen, bei denen ich nicht eintragen darf, bekommen eine Anfrage
    const fragen = edit ? [] : [...sel].filter(i => !(canWriteFor(i) || (i >= 5 && i <= 6 && targetsFor([5, 6]))) && canAsk(i));
    fragen.forEach(i => sel.delete(i));
    const targets = sel.size ? targetsFor([...sel]) : [];
    if (!targets) { err.textContent = "Für diese Auswahl darfst du keinen Termin eintragen."; return; }
    if (school === "exam") title = "Klassenarbeit " + title;
    if (school === "homework" && !/\bHÜ\b/.test(title)) title += " HÜ";
    const date = $("#f-date").value, allDay = $("#f-allday").checked, time = `${$("#f-hh").value}:${$("#f-mm").value}`, dur = +$("#f-dur").value, rep = edit ? "" : $("#f-rep").value;
    const body = { summary: title };
    const place = $("#f-loc").value.trim();
    if (place || edit) body.location = place;
    // Beschreibung: bisherigen Text behalten, nur die Fahrdienst-Zeile ersetzen
    const baseDesc = (edit?.description || "").replace(/(?:🚗|Fahrdienst\s*:)\s*[\p{L}]+/u, "").trim();
    const desc = [baseDesc, driver ? "🚗 " + driver : ""].filter(Boolean).join("\n");
    if (desc || edit) body.description = desc;
    if (allDay) {
      const next = dayKey(addDays(new Date(date + "T00:00:00"), 1));
      body.start = { date }; body.end = { date: next };
    } else {
      const s = new Date(`${date}T${time}:00`), en = new Date(+s + dur * 60e3);
      const local = x => `${dayKey(x)}T${String(x.getHours()).padStart(2, "0")}:${String(x.getMinutes()).padStart(2, "0")}:00`;
      body.start = { dateTime: local(s), timeZone: "Europe/Berlin" }; body.end = { dateTime: local(en), timeZone: "Europe/Berlin" };
    }
    if (rep) body.recurrence = [rep];
    const btn = $("#f-save"); btn.disabled = true; btn.textContent = "Speichert …";
    if (fragen.length) {
      try {
        const mit = [me, ...sel].filter((x, i, l) => l.indexOf(x) === i && x !== 0);
        const aBody = { ...body, description: [body.description, `👥 Anfrage von ${nameOf(me)}${mit.length > 1 ? ` (mit ${mit.filter(x => x !== me).map(nameOf).join(", ")})` : ""}`].filter(Boolean).join("\n") };
        delete aBody.recurrence;
        await D.add("anfragen", { by: me, an: fragen, visibleTo: [me, ...fragen], body: aBody, antworten: {} });
      } catch (e) { err.textContent = "Anfrage ging nicht: " + e.message; btn.disabled = false; btn.textContent = "Speichern"; fragen.forEach(i => sel.add(i)); return; }
      if (!sel.size) { closeSheet(); render(); toast(`Anfrage an ${fragen.map(nameOf).join(", ")} geschickt ✉️`); return; }
      setTimeout(() => toast(`Gespeichert ✓ – Anfrage an ${fragen.map(nameOf).join(", ")} geschickt ✉️`), 2400);
    }
    if (edit) {
      try {
        if (state.mode === "demo") {
          const s = allDay ? new Date(date + "T00:00:00") : new Date(`${date}T${time}:00`);
          state.events = processEvents(state.events.filter(x => x !== edit).map(x => ({ ...x })).concat([...sel].map(p => ({
            id: "n" + Date.now() + p, calId: "demo", title: body.summary, description: body.description, location: body.location, start: s,
            end: allDay ? addDays(s, 1) : new Date(+s + dur * 60e3), allDay, persons: [p] }))));
        } else {
          if (!navigator.onLine) throw new Error("Ändern geht nur mit Internet");
          const oldCals = [...new Set(edit.refs.map(r => r.calId))].sort().join("|");
          if ([...targets].sort().join("|") === oldCals) {
            for (const r of edit.refs) await G.patchEvent(r.calId, r.id, body);        // gleiche Kalender: ändern
          } else {
            for (const t of targets) await G.insertEvent(t, body);                     // andere Personen: verschieben
            for (const r of edit.refs) await G.deleteEvent(r.calId, r.id);
          }
          await loadData();
        }
        closeSheet(); render(); toast("Geändert ✓");
      } catch (e) { err.textContent = "Ändern ging nicht: " + e.message; btn.disabled = false; btn.textContent = "Speichern"; }
      return;
    }
    try {
      if (state.mode === "demo") {
        const s = allDay ? new Date(date + "T00:00:00") : new Date(`${date}T${time}:00`);
        const raw = [...sel].map(p => ({ id: "n" + Date.now() + p, calId: "demo", title: body.summary, description: body.description, location: body.location, start: s, end: allDay ? addDays(s, 1) : new Date(+s + dur * 60e3), allDay, persons: [p] }));
        state.events = processEvents([...state.events.map(e => ({ ...e })), ...raw]);
      } else {
        const s0 = allDay ? new Date(date + "T00:00:00") : new Date(`${date}T${time}:00`);
        const queue = () => {
          const pid = "p" + Date.now();
          const preview = { id: pid, calId: "pending", title: body.summary, description: body.description, location: body.location, start: +s0,
            end: allDay ? +addDays(s0, 1) : +s0 + dur * 60e3, allDay, persons: [...sel] };
          outbox.push({ pid, targets: [...targets], body, preview });
          store.set("outbox", outbox);
          applyEvents();
        };
        if (!navigator.onLine) { queue(); closeSheet(); render(); toast("Offline gespeichert – wird hochgeladen, sobald Internet da ist"); return; }
        try {
          for (const t of targets) await G.insertEvent(t, body);
        } catch (e) {
          if (e.message === "auth") { queue(); closeSheet(); render(); toast("Anmeldung wird erneuert – Termin wird gleich gespeichert"); setTimeout(() => G.signIn(true), 600); return; }
          if (!isNetworkError(e)) throw e;
          queue(); closeSheet(); render(); toast("Kein Netz – wird später hochgeladen"); return;
        }
        await loadData();
      }
      closeSheet(); render(); toast(school !== "normal" ? "Unter „Schule“ eingetragen ✓" : "Gespeichert ✓");
    } catch (e) {
      err.textContent = "Speichern ging nicht: " + e.message; btn.disabled = false; btn.textContent = "Speichern";
    }
  };
}

function toast(t) {
  const el = $("#toast"); el.textContent = t; el.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => el.hidden = true, 2200);
}

function showAccount() {
  const a = G.auth();
  openSheet(`<h2>Konto</h2>
    ${state.mode === "live" ? `<p>Angemeldet als <b>${esc(a?.email || "?")}</b></p>
      <p class="muted">Du darfst eintragen bei: ${PERSONS.map((_, i) => i).filter(canWriteFor).map(nameOf).join(", ") || "niemandem"}</p>` :
      `<p class="muted">${state.mode === "demo" ? "Demo-Modus: Die Google-Anmeldung ist noch nicht eingerichtet. Du siehst Beispieltermine." : "Nicht angemeldet."}</p>`}
    ${state.offline ? `<p class="muted">Offline: Du siehst den Stand von ${new Date(state.savedAt).toLocaleString("de-DE")}.</p>` : ""}
    ${outbox.length ? `<p class="muted">⏳ ${outbox.length} Termin(e) warten aufs Hochladen.</p>` : ""}
    <p>Ich bin: <b>${me != null ? esc(nameOf(me)) : "?"}</b> ${me != null ? (isParent() ? "(Eltern)" : "(Kind)") : ""} <button class="mini" id="whoami">ändern</button></p>
    <p class="muted small">Gemeinsamer Speicher (Pinnwand, Wünsche, WebUntis): ${shared.error ? "Fehler – " + esc(shared.error) : D.isShared() ? (shared.ready ? "verbunden" : "verbindet …") : "Demo auf diesem Gerät"}</p>
    <div class="actions">
      ${state.mode === "live" ? `<button id="signout">Abmelden</button>` : ""}
      <button class="primary" data-close>Schließen</button>
    </div>
    <p class="muted small">Familienkalender · Handy-App ${VERSION}</p>
    <p class="muted small diag">Anzeige: ${Object.entries(viewportInfo()).map(([k, v]) => `${k} ${v}`).join(" · ")} · gut ${goodWidth()}</p>
    ${(() => { try { return ["familie.vlogReload", "familie.vlog", "familie.vlog2"].map(k => localStorage.getItem(k)).filter(Boolean).map(x => `<p class="muted small diag">Breite beim Öffnen: ${esc(x)}</p>`).join(""); } catch { return ""; } })()}
    ${(() => { try { const x = localStorage.getItem("familie.lastWide"); return x ? `<p class="muted small diag">Zuletzt korrigiert: ${esc(x)}</p>` : ""; } catch { return ""; } })()}`);
  const so = $("#signout");
  if (so) so.onclick = () => { G.signOut(); for (const k in names) delete names[k]; store.set("names", {}); state.mode = "signin"; state.cals = { family: [], extra: {} }; closeSheet(); render(); };
}

/** Neueste Version vom Server holen; wenn neuer: Zwischenspeicher leeren und neu laden. */
async function checkAppUpdate() {
  const msg = $("#appupdmsg");
  msg.textContent = "Suche …";
  try {
    const src = await fetch("app.js?t=" + Date.now(), { cache: "no-store" }).then(r => r.ok ? r.text() : Promise.reject());
    const v = (src.match(/const VERSION = "([^"]+)"/) || [])[1];
    if (!v) throw new Error();
    if (v === VERSION) { msg.textContent = "✅ Alles aktuell – das ist die neueste Version."; return; }
    msg.textContent = `Neue Version ${v} wird geladen …`;
    const reg = await navigator.serviceWorker?.getRegistration();
    await reg?.update().catch(() => {});
    if (self.caches) for (const k of await caches.keys()) await caches.delete(k);
    location.reload();
  } catch {
    msg.textContent = "Keine Verbindung – später nochmal versuchen.";
  }
}

// ---------- Ereignisse ----------

document.addEventListener("click", e => {
  const t = e.target;
  if (t.closest("[data-close]") || t.id === "sheet") { closeSheet(); return; }

  if (t.closest("#settings")) { showSettings(); return; }
  const aj = t.closest("[data-anf-ja],[data-anf-nein]");
  if (aj) { aj.disabled = true; anfrageAntworten(aj.dataset.anfJa || aj.dataset.anfNein, !!aj.dataset.anfJa); return; }
  const ad = t.closest("[data-anf-del]");
  if (ad) { if (confirm("Anfrage zurückziehen?")) D.remove("anfragen", ad.dataset.anfDel).then(() => toast("Zurückgezogen")).catch(er => toast("Ging nicht: " + er.message)); return; }
  if (t.closest("#edit")) { const ev = state.editing; closeSheet(); setTimeout(() => showAdd(ev.start, ev), 220); return; }
  const hk = t.closest("[data-hwtick]");
  if (hk) {
    const id = hk.dataset.hwtick;
    const h = shared.school.find(x => x.id === id);
    const cur = shared.hwDone.find(x => x.id === id);
    const now = cur ? !!cur.done : !!h?.done;
    D.set("hwDone", id, { done: !now, person: h.person, visibleTo: [h.person], by: me }).catch(e => toast("Ging nicht: " + e.message));
    return;
  }
  const kb = t.closest("[data-kid]");
  if (kb) { state.schoolKid = kb.dataset.kid === "" ? null : +kb.dataset.kid; store.set("schoolKid", state.schoolKid); render(); return; }
  const fold = t.closest("[data-fold]");
  if (fold) { const k = fold.dataset.fold; state.open = { ...state.open, [k]: !state.open[k] }; store.set("open", state.open); render(); return; }
  if (t.closest("#togglepast")) { state.showPast = !state.showPast; render(); return; }
  if (t.closest("#who")) { chooseWho(); return; }
  const tab = t.closest(".tabs [data-tab]");
  if (tab) { state.tab = tab.dataset.tab; store.set("tab", state.tab); render(); window.scrollTo(0, 0); return; }
  const cv = t.closest("[data-cv]");
  if (cv) { state.calView = cv.dataset.cv; store.set("calView", state.calView); state.anchor = heuteAnker(); state.selDay = state.anchor; covered() || state.mode === "demo" ? render() : loadData(); return; }
  const nav = t.closest("[data-nav]");
  if (nav) { step(+nav.dataset.nav); return; }
  const sel = t.closest("[data-sel]");
  if (sel) { state.selDay = new Date(sel.dataset.sel + "T00:00:00"); if (state.selDay.getMonth() !== state.anchor.getMonth()) state.anchor = monthStart(state.selDay); render(); return; }
  const meBtn = t.closest("[data-me]");
  if (meBtn) { me = +meBtn.dataset.me; store.set("me", me); closeSheet(); if (shared.ready) watchShared(); render(); return; }
  const tt = t.closest("[data-tt]");
  if (tt) { state.ttKid = +tt.dataset.tt; render(); return; }
  const ttw = t.closest("[data-ttw]");
  if (ttw) { ttStep(+ttw.dataset.ttw); return; }
  const mealBtn = t.closest("[data-meal]");
  if (mealBtn) { editMeal(mealBtn.dataset.meal); return; }
  if (t.closest("#addwish")) { addWishSheet(); return; }
  if (t.closest("#adddish")) { addDishSheet(); return; }
  if (t.closest("#openshop")) { openShop(); return; }
  if (t.closest("#openvorrat")) { openVorrat(); return; }
  if (t.closest("#openbildwoche")) { openBildWoche(() => state.events); return; }
  if (t.closest("#dishall")) { state.dishAll = true; render(); return; }
  const dc = t.closest("[data-dishcat]");
  if (dc) { state.dishCat = dc.dataset.dishcat; render(); return; }
  const ds = t.closest("[data-dishsort]");
  if (ds) { state.dishSort = ds.dataset.dishsort; store.set("dishSort", state.dishSort); render(); return; }
  const di = t.closest("[data-dish]");
  if (di) { dishSheet(di.dataset.dish); return; }
  if (t.closest("#addnote")) { addNoteSheet("note"); return; }
  if (t.closest("#addfrage")) { addFrageSheet(); return; }
  const aw = t.closest("[data-antworten]");
  if (aw) { antwortSheet(aw.dataset.antworten); return; }
  if (t.closest("#adddriver")) { addNoteSheet("driver"); return; }
  const plan = t.closest("[data-plan]");
  if (plan) { planWish(plan.dataset.plan); return; }
  const dw = t.closest("[data-delwish]");
  if (dw) { D.remove("wishes", dw.dataset.delwish).catch(e => toast(e.message)); return; }
  const dn = t.closest("[data-delnote]");
  if (dn) { D.remove("notes", dn.dataset.delnote).catch(e => toast(e.message)); return; }
  const tf = t.closest("[data-tickfor]");
  if (tf) {
    const [id, ps] = tf.dataset.tickfor.split(":"); const p = +ps;
    const n = shared.notes.find(x => x.id === id);
    if (n) {
      const set = new Set(n.doneFor || []); set.has(p) ? set.delete(p) : set.add(p);
      const doneFor = [...set].sort((a, b) => a - b);
      D.update("notes", id, { doneFor, done: n.forPersons.every(x => set.has(x)) }).catch(e => toast(e.message));
    }
    return;
  }
  const tn = t.closest("[data-togglenote]");
  if (tn) { const n = shared.notes.find(x => x.id === tn.dataset.togglenote); if (n) D.update("notes", n.id, { done: !n.done, doneBy: n.done ? null : me }).catch(e => toast(e.message)); return; }
  const rm = t.closest("[data-remind]");
  if (rm) {
    const n = shared.notes.find(x => x.id === rm.dataset.remind);
    const to = openFor(n);
    if (n && to.length) D.update("notes", n.id, { remindAt: Date.now(), remindBy: me, remindTo: to, remindMode: "single" })
      .then(() => toast(`🔔 Erinnert: ${to.map(nameOf).join(", ")}`)).catch(e => toast(e.message));
    return;
  }
  if (t.closest("#remindall")) { remindAllSheet(); return; }
  const dr = t.closest("[data-drive]");
  if (dr) { D.update("notes", dr.dataset.drive, { driver: nameOf(me) }).then(() => toast("Danke – eingetragen ✓")).catch(e => toast(e.message)); return; }
  if (t.closest("#cleardone")) { shared.notes.filter(n => n.done && n.kind !== "driver").forEach(n => D.remove("notes", n.id)); return; }
  if (t.closest("#whoami")) { closeSheet(); setTimeout(() => askWho(true), 220); return; }
  const day = t.closest("[data-day]");
  if (day && !t.closest(".sheet")) { showDay(day.dataset.day); return; }
  const ev = t.closest("[data-ev]");
  if (ev && ev.dataset.ev.startsWith("hol|")) { showDay(ev.dataset.ev.slice(4)); return; }
  if (ev) { showEvent(ev.dataset.ev); return; }
  if (t.closest("#fab")) { showAdd(); return; }
  if (t.closest("#more")) { state.days += 28; if (state.days > 62) loadData(); else render(); return; }
  if (t.closest("#signin")) { G.signIn(false); return; }
  if (t.closest("#account")) { showAccount(); return; }
});

/** Woche/Monat vor- oder zurückblättern (0 = heute). */
function step(n) {
  const today = startOfDay(new Date());
  if (n === 0) state.anchor = heuteAnker();
  else if (state.calView === "woche") state.anchor = addDays(state.anchor, 7 * n);
  else state.anchor = new Date(state.anchor.getFullYear(), state.anchor.getMonth() + n, 1);
  if (state.calView === "monat") state.selDay = n === 0 ? today : monthStart(state.anchor);
  covered() || state.mode !== "live" || state.offline ? render() : loadData();
}

/** Stundenplan eine Woche vor/zurück (Position auf der Seite bleibt) */
function ttStep(d) {
  const n = Math.max(0, Math.min((state.ttWeek || 0) + d, (state.ttWeeks || 1) - 1));
  if (n === (state.ttWeek || 0)) return;
  const y = window.scrollY; state.ttWeek = n; render(); window.scrollTo(0, y);
}
// Stundenplan: wischen blättert die Wochen
let ttX = null, ttY = null;
document.addEventListener("touchstart", e => {
  if (state.tab !== "schule" || !e.target.closest(".ttwrap")) { ttX = null; return; }
  ttX = e.touches[0].clientX; ttY = e.touches[0].clientY;
}, { passive: true });
document.addEventListener("touchend", e => {
  if (ttX == null) return;
  const dx = e.changedTouches[0].clientX - ttX, dy = e.changedTouches[0].clientY - ttY;
  ttX = null;
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) ttStep(dx < 0 ? 1 : -1);
}, { passive: true });

// Wischen nach links/rechts blättert
let touchX = null, touchY = null;
document.addEventListener("touchstart", e => {
  const g = e.target.closest(".pgrid");
  const scrolls = g && g.scrollWidth > g.clientWidth + 4;
  if (!(state.tab === "kalender" && state.calView !== "liste") || scrolls) { touchX = null; return; }
  touchX = e.touches[0].clientX; touchY = e.touches[0].clientY;
}, { passive: true });
document.addEventListener("touchend", e => {
  if (touchX == null) return;
  const dx = e.changedTouches[0].clientX - touchX, dy = e.changedTouches[0].clientY - touchY;
  touchX = null;
  if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1);
}, { passive: true });

// Jede Minute neu zeichnen, damit abgelaufene Termine verschwinden (nicht während ein Fenster offen ist)
setInterval(() => {
  if (document.visibilityState === "visible" && $("#sheet").hidden && state.tab === "kalender" && (state.mode === "live" || state.mode === "demo")) render();
}, 60e3);

window.addEventListener("online", () => {
  if (state.mode === "live") G.isValid() ? loadData() : G.signIn(true);
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || state.mode !== "live") return;
  // Google-Zugang gilt nur 1 Stunde: rechtzeitig erneuern, bevor man etwas eintippt
  if (G.expiresSoon(10 * 60e3)) { G.signIn(true); return; }
  if (Date.now() - state.loadedAt > 5 * 60e3) loadData();
});
// Auch bei offener App: kurz vor Ablauf erneuern, aber nur wenn gerade nichts eingegeben wird
setInterval(() => {
  if (document.visibilityState === "visible" && state.mode === "live" && $("#sheet").hidden && G.expiresSoon(4 * 60e3)) G.signIn(true);
}, 60e3);

// ---------- Start ----------

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");

const tabParam = new URLSearchParams(location.search).get("tab");
if (tabParam && ["kalender", "schule", "essen", "pinnwand"].includes(tabParam)) { state.tab = tabParam; history.replaceState(null, "", location.pathname); }
// Anmeldung im Hintergrund erneuert: weitermachen wie nach der Rückkehr von Google
G.setOnRenewed(() => {
  if (store.get("pendingMeal", null)) closeSheet();
  if (state.mode !== "live") { state.mode = "live"; if (!useCache(false)) { state.mode = "loading"; render(); } }
  loadData();
});
const redirectError = G.handleRedirect();
if (!G.configured()) {
  state.mode = "demo"; loadData();
} else if (G.wasSignedIn() && !navigator.onLine) {
  if (!useCache()) showOfflineError();
} else if (G.isValid()) {
  if (!useCache(false)) { state.mode = "loading"; render(); }  // sofort den letzten Stand zeigen …
  loadData();                                            // … und im Hintergrund aktualisieren
} else if (G.wasSignedIn() && !redirectError) {
  useCache(false);   // gleich den letzten Stand zeigen, Anmeldung läuft im Hintergrund
  G.signIn(true);
} else {
  state.mode = "signin"; render();
}
