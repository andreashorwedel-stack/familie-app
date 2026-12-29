// Gemeinsamer Speicher für Pinnwand, Essenswünsche und Schuldaten (WebUntis).
// Mit FIREBASE-Konfiguration: Firestore (alle Geräte gleich, offline-fähig, Rechte über Firebase-Regeln).
// Ohne: Demo-Speicher nur auf diesem Gerät.
import { FIREBASE, VAPID_KEY } from "./config.js";

const SDK = "https://www.gstatic.com/firebasejs/10.12.2/";
const listeners = new Map(); // Sammlung -> Set(callback)
let backend = null;

export const isShared = () => !!FIREBASE;

// ---------- Demo-Speicher ----------

const demoKey = c => "familie.demo." + c;
function demoRead(c) {
  try { return JSON.parse(localStorage.getItem(demoKey(c))) || null; } catch { return null; }
}
function demoWrite(c, list) {
  try { localStorage.setItem(demoKey(c), JSON.stringify(list)); } catch { /* egal */ }
  (listeners.get(c) || []).forEach(cb => cb(list));
}
function demoSeed() {
  const now = Date.now(), day = 864e5;
  if (!demoRead("notes")) demoWrite("notes", [
    { id: "n1", kind: "note", text: "Elternbrief Klassenfahrt unterschreiben – bis Freitag", by: 3, done: false, createdAt: now - day },
    { id: "n2", kind: "note", text: "Zimmer aufräumen", by: 1, forPersons: [5, 6], each: true, doneFor: [5], done: false, createdAt: now - 2 * day },
    { id: "n3", kind: "driver", text: "Training Donnerstag 17:00 – wer kann fahren?", by: 4, done: false, driver: null, createdAt: now - 3600e3 },
    { id: "n4", kind: "note", text: "Geschenk für den Kindergeburtstag besorgen", by: 1, done: true, createdAt: now - 3 * day },
  ]);
  if (!demoRead("wishes")) demoWrite("wishes", [
    { id: "w1", text: "Lasagne", by: 5, createdAt: now - day },
    { id: "w2", text: "Pfannkuchen mit Apfelmus", by: 7, createdAt: now - 2 * day },
  ]);
  if (!demoRead("school")) demoWrite("school", demoSchool());
}

/** Beispiel-Schuldaten im selben Format, das der WebUntis-Abgleich schreibt. */
function demoSchool() {
  const d = n => { const x = new Date(); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`; };
  const t = new Date(); const w = (t.getDay() + 6) % 7; const mon = d(w >= 5 ? 7 - w : -w);
  const lessons = ["07:50", "08:40", "09:40", "10:30", "11:30", "12:20"];
  const plan = rows => rows.flatMap((row, r) => row.map((s, c) => s ? { r, c, s } : null)).filter(Boolean);
  const tt3 = plan([["Mathe", "Deutsch", "Englisch", "Sport", "Bio"], ["Deutsch", "Mathe", "Musik", "Englisch", "Mathe"],
    ["Englisch", "Erdkunde", "Deutsch", "Mathe", "Kunst"], ["Sport", "Bio", "Mathe", "Deutsch", "Englisch"], ["Religion", "Physik", "Erdkunde", "Geschichte", ""], ["", "AG", "", "", ""]]);
  tt3.find(x => x.r === 3 && x.c === 4).x = true;
  Object.assign(tt3.find(x => x.r === 1 && x.c === 2), { ch: true, n: "Vertretung" });
  return [
    { id: "exam-3-1", type: "exam", person: 3, date: d(3), subject: "Biologie", text: "Klassenarbeit" },
    { id: "exam-4-1", type: "exam", person: 4, date: d(5), subject: "Mathematik", text: "KA 2" },
    { id: "hue-5", type: "homework", person: 5, date: d(2), subject: "Englisch", text: "Lernen für die HÜ – irregular verbs" },
    { id: "hue-6", type: "homework", person: 6, date: d(2), subject: "Englisch", text: "Lernen für die HÜ – irregular verbs" },
    { id: "hw-5-1", type: "hw", person: 5, date: d(1), given: d(0), subject: "Deutsch", text: "Buch S. 24 Nr. 2", done: false },
    { id: "hw-5-2", type: "hw", person: 5, date: d(3), given: d(-2), subject: "Englisch", text: "Vokabeln S. 220 lernen", done: false },
    { id: "hw-4-1", type: "hw", person: 4, date: d(2), subject: "Mathematik", text: "AB fertig machen", done: false },
    { id: "tt-3", type: "timetable", person: 3, week: mon, lessons, cells: tt3,
      more: [{ week: d(w >= 5 ? 14 - w : 7 - w), cells: tt3.map(x => ({ r: x.r, c: x.c, s: x.s })) }, { week: d(w >= 5 ? 21 - w : 14 - w), cells: [] }] },
    { id: "ferien", type: "ferien", list: [{ name: "Weihnachtsferien", start: d(8), end: d(25) }] },
    { id: "sync", type: "status", demo: true, at: Date.now() },
  ];
}

// ---------- Firebase ----------

async function firebase(accessToken) {
  const [{ initializeApp }, auth, fs] = await Promise.all([
    import(SDK + "firebase-app.js"), import(SDK + "firebase-auth.js"), import(SDK + "firebase-firestore.js"),
  ]);
  const app = initializeApp(FIREBASE);
  const a = auth.getAuth(app);
  // Mit demselben Google-Login wie für den Kalender anmelden – kein zweites Anmelden nötig
  if (!a.currentUser || a.currentUser.email !== localStorage.getItem("familie.fbEmail")) {
    const cred = await auth.signInWithCredential(a, auth.GoogleAuthProvider.credential(null, accessToken));
    localStorage.setItem("familie.fbEmail", cred.user.email);
  }
  const db = fs.initializeFirestore(app, { localCache: fs.persistentLocalCache() }); // funktioniert auch offline
  return { app, a, db, fs };
}

/** Startet den Speicher. accessToken nur für Firebase nötig. */
export async function init(accessToken, demo) {
  if (backend && backend !== "demo") return; // schon verbunden
  if (!FIREBASE) {
    // Ohne Firebase: im Demo-Modus Beispieldaten, sonst leerer Speicher nur auf diesem Gerät
    if (demo) demoSeed();
    else if (!localStorage.getItem("familie.localStore")) {
      ["notes", "wishes", "school"].forEach(c => localStorage.removeItem(demoKey(c)));
      localStorage.setItem("familie.localStore", "1");
    }
    backend = "demo"; return;
  }
  backend = await firebase(accessToken);
}

/** Meldet sich für Änderungen an einer Sammlung an (notes, wishes, school). */
const toItem = d => { const x = d.data(); return { id: d.id, ...x, createdAt: x.createdAt?.toMillis ? x.createdAt.toMillis() : x.createdAt }; };

/** Sichtbar für Person p? visibleTo [0] = alle; ältere Zettel ohne Feld gelten als „alle“. */
export const visibleFor = (x, p) => !x.visibleTo || x.visibleTo.includes(0) || x.visibleTo.includes(p);

/**
 * Meldet sich für Änderungen an einer Sammlung an (notes, wishes, school).
 * onlyFor = Person: nur Einträge, die für alle oder für diese Person sichtbar sind (Kinder).
 * Gibt eine Abmelde-Funktion zurück.
 */
export function watch(collection, cb, onlyFor = null) {
  if (!listeners.has(collection)) listeners.set(collection, new Set());
  const wrapped = onlyFor == null ? cb : list => cb(list.filter(x => visibleFor(x, onlyFor)));
  listeners.get(collection).add(wrapped);
  const off = () => listeners.get(collection).delete(wrapped);
  if (backend === "demo" || !backend) { wrapped(demoRead(collection) || []); return off; }
  const { db, fs } = backend;
  const fail = err => { console.warn("Firestore", collection, err.message); cb([], err); };
  if (onlyFor == null) {
    const u = fs.onSnapshot(fs.collection(db, collection), snap => cb(snap.docs.map(toItem)), fail);
    return () => { off(); u(); };
  }
  // Kinder: zwei Abfragen (für alle + für mich). Wird eine davon abgelehnt (z.B. weil es „für alle“
  // in dieser Sammlung nicht gibt), zählt nur die andere – die Liste wird dadurch nicht geleert.
  const parts = [[], []], failed = [false, false];
  const merge = () => { const m = new Map(); parts.flat().forEach(x => m.set(x.id, x)); cb([...m.values()]); };
  const us = [0, onlyFor].map((v, i) => fs.onSnapshot(
    fs.query(fs.collection(db, collection), fs.where("visibleTo", "array-contains", v)),
    snap => { parts[i] = snap.docs.map(toItem); failed[i] = false; merge(); },
    err => { failed[i] = true; parts[i] = []; if (failed.every(Boolean)) fail(err); else merge(); }));
  return () => { off(); us.forEach(u => u()); };
}

export const myEmail = () => backend && backend !== "demo" ? backend.a.currentUser?.email : "demo";

export async function add(collection, data) {
  if (backend === "demo") {
    const list = demoRead(collection) || [];
    list.push({ id: "x" + Date.now(), ...data, byEmail: "demo", createdAt: Date.now() });
    demoWrite(collection, list); return;
  }
  const { db, fs } = backend;
  await fs.addDoc(fs.collection(db, collection), { ...data, byEmail: myEmail(), createdAt: fs.serverTimestamp() });
}

/** Demo-Speicher: „feld.schlüssel“ wie bei Firestore nur diesen einen Schlüssel ändern */
function mitPfaden(x, data) {
  const neu = { ...x };
  for (const [k, v] of Object.entries(data)) {
    const [f, sub] = k.split(".");
    neu[f] = sub == null ? v : { ...(neu[f] || {}), [sub]: v };
  }
  return neu;
}

export async function update(collection, id, data) {
  if (backend === "demo") {
    demoWrite(collection, (demoRead(collection) || []).map(x => x.id === id ? mitPfaden(x, data) : x)); return;
  }
  const { db, fs } = backend;
  await fs.updateDoc(fs.doc(db, collection, id), data);
}

export async function remove(collection, id) {
  if (backend === "demo") {
    demoWrite(collection, (demoRead(collection) || []).filter(x => x.id !== id)); return;
  }
  const { db, fs } = backend;
  await fs.deleteDoc(fs.doc(db, collection, id));
}

// ---------- Push-Nachrichten ----------

/** Meldet dieses Handy für Push-Nachrichten an. Gibt eine Fehlermeldung oder null zurück. */
export async function enablePush(person) {
  if (!("Notification" in window) || !("serviceWorker" in navigator)) return "Dieses Handy/dieser Browser kann keine Benachrichtigungen. Auf dem iPhone: App zuerst zum Home-Bildschirm hinzufügen.";
  if (!backend || backend === "demo") return "Benachrichtigungen gehen erst, wenn der gemeinsame Speicher verbunden ist.";
  if (!VAPID_KEY) return "Benachrichtigungen sind noch nicht eingerichtet (Schlüssel fehlt).";
  const perm = await Notification.requestPermission();
  if (perm !== "granted") return "Benachrichtigungen wurden nicht erlaubt. Das lässt sich in den Handy-Einstellungen für die App ändern.";
  const reg = await navigator.serviceWorker.ready;
  const msg = await import(SDK + "firebase-messaging.js");
  const token = await msg.getToken(msg.getMessaging(backend.app), { vapidKey: VAPID_KEY, serviceWorkerRegistration: reg });
  if (!token) return "Kein Push-Schlüssel erhalten.";
  const { db, fs } = backend;
  await fs.setDoc(fs.doc(db, "devices", token), { person, email: myEmail(), ua: navigator.userAgent.slice(0, 120), prefs: pushPrefs(), updatedAt: fs.serverTimestamp() });
  localStorage.setItem("familie.pushToken", token);
  return null;
}
export const pushEnabled = () => !!localStorage.getItem("familie.pushToken") && typeof Notification !== "undefined" && Notification.permission === "granted";

/** Einstellungen dieses Handys für Benachrichtigungen speichern (welche Arten, welche Kinder). */
export async function savePushPrefs(prefs) {
  localStorage.setItem("familie.pushPrefs", JSON.stringify(prefs));
  const token = localStorage.getItem("familie.pushToken");
  if (!token || !backend || backend === "demo") return;
  const { db, fs } = backend;
  await fs.setDoc(fs.doc(db, "devices", token), { prefs, email: myEmail(), updatedAt: fs.serverTimestamp() }, { merge: true });
}
export function pushPrefs() {
  try { return JSON.parse(localStorage.getItem("familie.pushPrefs")) || {}; } catch { return {}; }
}

/** Ein einzelnes Dokument lesen (oder null). */
export async function get(collection, id) {
  if (backend === "demo" || !backend) return (demoRead(collection) || []).find(x => x.id === id) || null;
  const { db, fs } = backend;
  const d = await fs.getDoc(fs.doc(db, collection, id));
  return d.exists() ? { id: d.id, ...d.data() } : null;
}

/** Dokument mit fester ID anlegen oder ersetzen (z.B. Haken für eine Hausaufgabe). */
export async function set(collection, id, data) {
  if (backend === "demo") {
    const list = (demoRead(collection) || []).filter(x => x.id !== id);
    list.push({ id, ...data, byEmail: "demo" });
    demoWrite(collection, list); return;
  }
  const { db, fs } = backend;
  await fs.setDoc(fs.doc(db, collection, id), { ...data, byEmail: myEmail(), at: fs.serverTimestamp() });
}
