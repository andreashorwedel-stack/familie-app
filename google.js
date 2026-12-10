// Google-Anmeldung (Weiterleitung, funktioniert auch in der Home-Bildschirm-App) und Kalender-Zugriff.
import { CLIENT_ID, SCOPES, CALENDARS, EXTRA_CALENDARS } from "./config.js";

const KEY = "familie.auth";
const API = "https://www.googleapis.com/calendar/v3";
const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, "");

function load() {
  try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; }
}
function save(a) {
  try { a ? localStorage.setItem(KEY, JSON.stringify(a)) : localStorage.removeItem(KEY); } catch { /* egal */ }
}

/** Nach der Rückkehr von Google: Token aus der Adresse lesen. Gibt einen Fehlertext oder null zurück. */
export function handleRedirect() {
  if (!location.hash.includes("access_token") && !location.hash.includes("error=")) return null;
  const p = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, "", redirectUri());
  if (p.get("error")) return p.get("error");
  const prev = load() || {};
  save({ token: p.get("access_token"), exp: Date.now() + (Number(p.get("expires_in")) - 60) * 1000, email: prev.email || null });
  return null;
}

export const configured = () => !!CLIENT_ID;
export const auth = () => load();
export const isValid = () => { const a = load(); return !!(a && a.token && a.exp > Date.now()); };
export const wasSignedIn = () => !!load();
/** Läuft die Anmeldung in den nächsten ms Millisekunden ab? (Google-Zugang gilt nur 1 Stunde) */
export const expiresSoon = (ms) => { const a = load(); return !a || !a.token || a.exp - Date.now() < ms; };

function authUrl(silent) {
  const a = load();
  const p = new URLSearchParams({
    client_id: CLIENT_ID, redirect_uri: redirectUri(), response_type: "token", scope: SCOPES,
    include_granted_scopes: "true", prompt: silent ? "none" : "select_account",
  });
  if (a && a.email) p.set("login_hint", a.email);
  return "https://accounts.google.com/o/oauth2/v2/auth?" + p;
}

/** Wird aufgerufen, wenn die Anmeldung im Hintergrund erneuert wurde (dann Daten neu laden). */
export let onRenewed = () => {};
export function setOnRenewed(fn) { onRenewed = fn; }

let renewing = null;
/** Anmeldung unsichtbar in einem versteckten Rahmen erneuern – ohne die Seite zu verlassen. true = geklappt. */
export function renewInBackground(timeout = 6000) {
  if (renewing) return renewing;
  renewing = new Promise(res => {
    const f = document.createElement("iframe");
    f.style.cssText = "position:absolute;width:0;height:0;border:0;visibility:hidden";
    f.setAttribute("aria-hidden", "true");
    const done = ok => { clearTimeout(t); removeEventListener("message", on); f.remove(); renewing = null; res(ok); };
    const on = e => {
      if (e.origin !== location.origin || !e.data || typeof e.data.oauthHash !== "string") return;
      const p = new URLSearchParams(e.data.oauthHash.slice(1));
      if (!p.get("access_token")) return done(false);
      const prev = load() || {};
      save({ token: p.get("access_token"), exp: Date.now() + (Number(p.get("expires_in")) - 60) * 1000, email: prev.email || null });
      done(true);
    };
    addEventListener("message", on);
    const t = setTimeout(() => done(false), timeout);
    f.src = authUrl(true);
    document.body.appendChild(f);
  });
  return renewing;
}

/**
 * Zur Google-Anmeldung. silent=true versucht es ohne Rückfrage: erst unsichtbar im Hintergrund,
 * und nur wenn das nicht klappt per Weiterleitung (die Seite verlässt dann kurz die App).
 */
export function signIn(silent = false) {
  if (!silent) { location.assign(authUrl(false)); return; }
  renewInBackground().then(ok => ok ? onRenewed() : location.assign(authUrl(true)));
}

export function signOut() { save(null); }

async function api(path, opts = {}) {
  const a = load();
  const r = await fetch(API + path, {
    ...opts,
    headers: { Authorization: "Bearer " + a.token, "Content-Type": "application/json", ...(opts.headers || {}) },
  });
  if (r.status === 401) { const x = load(); if (x) { x.exp = 0; save(x); } throw new Error("auth"); }
  if (!r.ok) throw new Error(`Google meldet Fehler ${r.status}`);
  return r.status === 204 ? null : r.json();
}

async function hash(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("").slice(0, 24);
}

/** Welche Familienkalender sieht dieses Konto, und wo darf es schreiben? */
export async function resolveCalendars() {
  const me = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: "Bearer " + load().token } })
    .then(r => r.ok ? r.json() : {}).catch(() => ({}));
  if (me.email) { const a = load(); a.email = me.email; save(a); }
  const list = await api("/users/me/calendarList?maxResults=250");
  const family = [];
  const extra = {};
  const names = {};
  for (const c of list.items || []) {
    const persons = CALENDARS[await hash(c.id)];
    const canWrite = c.accessRole === "owner" || c.accessRole === "writer";
    if (persons) {
      family.push({ id: c.id, persons, canWrite });
      if (persons.length === 1) names[persons[0]] = (c.summary || "").trim();
    }
    const name = (c.summaryOverride || c.summary || "").trim().toLowerCase();
    for (const [k, names] of Object.entries(EXTRA_CALENDARS)) if (names.includes(name)) { extra[k] = c.id; extra[k + "Write"] = canWrite; }
  }
  return { family, extra, names, email: me.email || null };
}

const toRaw = (ev, calId, persons) => {
  const allDay = !!ev.start.date;
  const start = allDay ? new Date(ev.start.date + "T00:00:00") : new Date(ev.start.dateTime);
  const end = allDay ? new Date(ev.end.date + "T00:00:00") : new Date(ev.end.dateTime);
  return { id: ev.id, calId, title: ev.summary || "", start, end, allDay, persons, location: ev.location, description: ev.description, recurring: !!ev.recurringEventId };
};

export async function listEvents(calId, from, to, persons) {
  const out = [];
  let pageToken = "";
  do {
    const q = new URLSearchParams({ timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: "true", orderBy: "startTime", maxResults: "2500" });
    if (pageToken) q.set("pageToken", pageToken);
    const r = await api(`/calendars/${encodeURIComponent(calId)}/events?` + q);
    for (const ev of r.items || []) if (ev.status !== "cancelled" && ev.start) out.push(toRaw(ev, calId, persons));
    pageToken = r.nextPageToken || "";
  } while (pageToken);
  return out;
}

/** Freigegebenen Kalender in die eigene Kalenderliste aufnehmen. Gibt true/false zurück. */
export async function addToList(calId) {
  try { await api("/users/me/calendarList", { method: "POST", body: JSON.stringify({ id: calId }) }); return true; }
  catch (e) { if (e.message === "auth") throw e; return false; }
}

export async function insertEvent(calId, body) {
  return api(`/calendars/${encodeURIComponent(calId)}/events`, { method: "POST", body: JSON.stringify(body) });
}

export async function deleteEvent(calId, id) {
  return api(`/calendars/${encodeURIComponent(calId)}/events/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function patchEvent(calId, id, body) {
  return api(`/calendars/${encodeURIComponent(calId)}/events/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) });
}
