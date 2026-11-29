// Gemeinsamer Speicher für Pinnwand, Essenswünsche und Schuldaten (WebUntis).
// Mit FIREBASE-Konfiguration: Firestore (alle Geräte gleich, offline-fähig, Rechte über Firebase-Regeln).
// Ohne: Demo-Speicher nur auf diesem Gerät.
import { FIREBASE } from "./config.js";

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
  const d = n => { const x = new Date(); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
  const plan = (subjects) => ({
    lessons: ["07:55", "08:45", "09:50", "10:40", "11:45", "12:35"],
    days: subjects,
  });
  return [
    { id: "exam-3-1", type: "exam", person: 3, date: d(3), subject: "Biologie", text: "Klassenarbeit" },
    { id: "exam-4-1", type: "exam", person: 4, date: d(5), subject: "Mathematik", text: "Klassenarbeit" },
    { id: "exam-5-1", type: "exam", person: 5, date: d(9), subject: "Englisch", text: "Vokabeltest" },
    { id: "hw-6-1", type: "homework", person: 6, date: d(1), subject: "Deutsch", text: "Gedicht auswendig lernen" },
    { id: "tt-3", type: "timetable", person: 3, ...plan([
      ["Mathe", "Deutsch", "Englisch", "Sport", "Bio"], ["Deutsch", "Mathe", "Musik", "Englisch", "Mathe"],
      ["Englisch", "Erdkunde", "Deutsch", "Mathe", "Kunst"], ["Sport", "Bio", "Mathe", "Deutsch", "Englisch"],
      ["Religion", "Physik", "Erdkunde", "Geschichte", ""], ["", "AG", "", "", ""]]), cancelled: [[3, 4]] },
    { id: "tt-4", type: "timetable", person: 4, ...plan([
      ["Deutsch", "Mathe", "Bio", "Englisch", "Sport"], ["Mathe", "Englisch", "Deutsch", "Kunst", "Musik"],
      ["Englisch", "Deutsch", "Mathe", "Physik", "Religion"], ["Geschichte", "Sport", "Englisch", "Mathe", "Deutsch"],
      ["Erdkunde", "", "Informatik", "", ""], ["", "", "", "", ""]]), cancelled: [] },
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
  return { a, db, fs };
}

/** Startet den Speicher. accessToken nur für Firebase nötig. */
export async function init(accessToken, demo) {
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
export function watch(collection, cb) {
  if (!listeners.has(collection)) listeners.set(collection, new Set());
  listeners.get(collection).add(cb);
  if (backend === "demo" || !backend) { cb(demoRead(collection) || []); return; }
  const { db, fs } = backend;
  fs.onSnapshot(fs.collection(db, collection), snap => {
    const list = snap.docs.map(d => {
      const x = d.data();
      return { id: d.id, ...x, createdAt: x.createdAt?.toMillis ? x.createdAt.toMillis() : x.createdAt };
    });
    listeners.get(collection).forEach(f => f(list));
  }, err => { console.warn("Firestore", collection, err.message); listeners.get(collection).forEach(f => f([], err)); });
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

export async function update(collection, id, data) {
  if (backend === "demo") {
    demoWrite(collection, (demoRead(collection) || []).map(x => x.id === id ? { ...x, ...data } : x)); return;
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
