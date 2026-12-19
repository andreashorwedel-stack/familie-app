// Bilder-Woche am Handy: denselben Bildkärtchen-Wochenplan wie am Tablet ansehen und ändern.
// Kärtchen (Bilder, Namen, Stichwörter) und Designs lädt das Tablet nach bildwoche/karten –
// darum stehen hier im öffentlichen Code keine Fotos und keine Namen.
// Plan: bildwoche/plan = { gelegt: { "2026-12-19|3": ["fussball"] }, designs: { "2026-12-24": "weihnachten" } }
import * as D from "./data.js";
import { PERSONS } from "./config.js";
import { startOfDay, addDays, dayKey } from "./rules.js";

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ZEILEN = [["🌅", "Morgens", "7–9", 9], ["☀️", "Vormittag", "9–12", 12], ["🍽️", "Mittag", "12–14", 14],
  ["🧸", "Nachmittag", "14–16", 16], ["⚽", "Später", "16–18", 18], ["🌙", "Abend", "18–20", 24]];
const WT = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
const MAX = 3;

let root = null, katalog = null, plan = { gelegt: {}, designs: {} }, woche = 0, status = "", getEvents = () => [];
let feld = null;   // offenes Feld (Schlüssel) im Auswahlfenster
let tagWahl = null; // Datum (yyyy-mm-dd) für die Design-Auswahl

const montag = () => { const t = startOfDay(new Date()); return addDays(t, -((t.getDay() + 6) % 7) + 7 * woche); };
const key = (d, z) => `${dayKey(d)}|${z}`;
const karte = id => katalog?.karten?.find(k => k.id === id);
const design = id => katalog?.designs?.find(d => d.id === id);

/** Zeile für eine Uhrzeit */
const zeileFuer = h => { const i = ZEILEN.findIndex(z => h < z[3]); return i < 0 ? ZEILEN.length - 1 : i; };
/** Kärtchen zum Termintitel – gleiche Regeln wie am Tablet (Stichwort am Wortanfang, erste Regel gewinnt) */
function karteFuer(titel) {
  const t = titel.toLowerCase();
  const r = (katalog?.regeln || []).find(r => new RegExp("(^|[^a-zäöüß])" + r.wort.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).test(t));
  return r?.karte || null;
}
/** Termine der Person dieser Woche: Feld -> [{karte, titel, zeit}] */
function kalender(tage) {
  const p = katalog?.person ?? 7, out = {};
  for (const e of getEvents()) {
    if (e.allDay || e.kind !== "normal" || !e.persons?.includes(p)) continue;
    const d = startOfDay(e.start);
    if (!tage.some(t => +t === +d)) continue;
    const k = key(d, zeileFuer(e.start.getHours()));
    (out[k] ||= []).push({ karte: karteFuer(e.title), titel: e.title, zeit: e.start.toTimeString().slice(0, 5) });
  }
  return out;
}

function bild(k, cls = "") {
  return k ? `<img class="bw-k ${cls}" src="${esc(k.bild)}" alt="${esc(k.name)}">` : "";
}
function kalKarte(c, klein) {
  const k = c.karte && karte(c.karte);
  return `<span class="bw-cal${klein ? " klein" : ""}">${k ? bild(k) : `<span class="bw-ohne">📅<small>${esc(c.titel)}</small></span>`}<i>${esc(c.zeit)}</i></span>`;
}

function draw() {
  if (!root) return;
  const m = montag(), tage = [...Array(7)].map((_, i) => addDays(m, i)), heute = dayKey(new Date());
  const kal = kalender(tage);
  const name = PERSONS[katalog?.person ?? 7]?.name || "";
  root.querySelector(".bw-titel").innerHTML = `🖼️ ${esc(/^Person \d/.test(name) ? "Bilder-Woche" : name + "s Woche")}`;
  const ende = tage[6];
  root.querySelector(".bw-nav span").innerHTML = `<b>${["Diese Woche", "Nächste Woche"][woche] ?? (woche === -1 ? "Letzte Woche" : woche > 0 ? `in ${woche} Wochen` : `vor ${-woche} Wochen`)}</b>
    <small>${m.getDate()}.${m.getMonth() + 1}. – ${ende.getDate()}.${ende.getMonth() + 1}.</small>`;
  if (!katalog) {
    root.querySelector(".bw-grid").innerHTML = `<p class="muted center bw-leer">Die Kärtchen kommen vom Tablet.<br>Sobald das Tablet das neue Update hat und online ist, erscheinen sie hier.</p>`;
    return;
  }
  let h = `<div class="bw-ecke"></div>`;
  tage.forEach((d, i) => {
    const ds = design(plan.designs[dayKey(d)]);
    h += `<button class="bw-tag${dayKey(d) === heute ? " heute" : ""}${i >= 5 ? " we" : ""}" data-tag="${dayKey(d)}" style="grid-column:${i + 2}">
      <b>${ds ? ds.emoji + " " : ""}${WT[i]}</b><small>${d.getDate()}.${d.getMonth() + 1}.</small></button>`;
    // Hintergrund der Spalte: Farbton + Motiv des Designs
    h += `<div class="bw-spalte${dayKey(d) === heute ? " heute" : ""}" style="grid-column:${i + 2};${ds ? `background:${esc(ds.tint)} url('${esc(ds.bild)}') center/contain no-repeat` : ""}"></div>`;
  });
  ZEILEN.forEach((z, zi) => {
    h += `<div class="bw-zeile" style="grid-row:${zi + 2}"><span>${z[0]}</span><small>${z[2]}</small></div>`;
    tage.forEach((d, i) => {
      const k = key(d, zi), c = kal[k] || [], g = (plan.gelegt[k] || []).map(karte).filter(Boolean), n = c.length + g.length;
      h += `<button class="bw-feld n${Math.min(n, 3)}" data-feld="${k}" style="grid-column:${i + 2};grid-row:${zi + 2}">
        ${c.map(x => kalKarte(x, n > 1)).join("")}${g.map(x => bild(x)).join("")}</button>`;
    });
  });
  root.querySelector(".bw-grid").innerHTML = h;
  root.querySelector(".bw-bar small").textContent = status;
}

/** Auswahlfenster: Feld (Kärtchen hinzufügen/entfernen) oder Tag (Design wählen) */
function drawSheet() {
  const s = root.querySelector(".bw-sheet");
  if (!feld && !tagWahl) { s.hidden = true; return; }
  s.hidden = false;
  if (tagWahl) {
    const d = new Date(tagWahl + "T12:00"), akt = plan.designs[tagWahl] || null;
    s.innerHTML = `<div class="bw-box"><div class="bw-bh"><b>🎨 Design für ${WT[(d.getDay() + 6) % 7]} ${d.getDate()}.${d.getMonth() + 1}.</b><button class="hbtn" data-zu>✕</button></div>
      <p class="muted small">Das Motiv liegt groß und blass hinter der ganzen Tagesspalte – auch am Tablet.</p>
      <div class="bw-designs"><button data-design="" class="${akt ? "" : "on"}"><span>–</span>Kein</button>
      ${(katalog.designs || []).map(ds => `<button data-design="${esc(ds.id)}" class="${akt === ds.id ? "on" : ""}" style="background:${esc(ds.tint)}">
        <img src="${esc(ds.bild)}" alt=""><span>${ds.emoji} ${esc(ds.name)}</span></button>`).join("")}</div></div>`;
    return;
  }
  const [tag, zi] = feld.split("|"), d = new Date(tag + "T12:00"), z = ZEILEN[+zi];
  const m = montag(), tage = [...Array(7)].map((_, i) => addDays(m, i));
  const c = kalender(tage)[feld] || [], g = plan.gelegt[feld] || [], voll = c.length + g.length >= MAX;
  s.innerHTML = `<div class="bw-box"><div class="bw-bh"><b>${WT[(d.getDay() + 6) % 7]} ${d.getDate()}.${d.getMonth() + 1}. · ${z[0]} ${z[1]}</b><button class="hbtn" data-zu>✕</button></div>
    <div class="bw-drin">${c.map(x => `<span class="bw-drin-k">${kalKarte(x)}<small>aus dem Kalender</small></span>`).join("")}
      ${g.map((id, i) => karte(id) ? `<button class="bw-drin-k" data-weg="${i}">${bild(karte(id))}<small>✕ entfernen</small></button>` : "").join("")}
      ${c.length + g.length ? "" : `<p class="muted small">Noch leer – unten ein Kärtchen antippen.</p>`}</div>
    <p class="muted small">${voll ? "Das Feld ist voll (höchstens 3 Kärtchen)." : "Antippen zum Hinlegen:"}</p>
    <div class="bw-auswahl${voll ? " voll" : ""}">${katalog.karten.map(k => `<button data-neu="${esc(k.id)}" ${voll ? "disabled" : ""}>${bild(k)}</button>`).join("")}</div></div>`;
}

/** Änderung auf den neuesten Stand aus der Datenbank anwenden und speichern (das Tablet ändert ja auch). */
async function aendern(op) {
  op(plan); draw(); drawSheet();
  status = "wird gespeichert …"; root.querySelector(".bw-bar small").textContent = status;
  try {
    const neu = await D.get("bildwoche", "plan").catch(() => null);
    const p = { gelegt: { ...(neu?.gelegt || plan.gelegt) }, designs: { ...(neu?.designs || plan.designs) } };
    op(p);
    await D.set("bildwoche", "plan", p);
    plan = p; status = "gespeichert ✓ – das Tablet zeigt es gleich";
  } catch (e) { status = "nicht gespeichert: " + e.message; }
  draw(); drawSheet();
}

function onClick(e) {
  const t = e.target;
  if (t.closest("#bw-close")) { close(); return; }
  if (t.closest("[data-zu]") || t.classList.contains("bw-sheet")) { feld = null; tagWahl = null; drawSheet(); return; }
  const w = t.closest("[data-woche]"); if (w) { woche += +w.dataset.woche; draw(); return; }
  if (t.closest("#bw-neu")) { laden(); return; }
  const f = t.closest("[data-feld]"); if (f) { feld = f.dataset.feld; drawSheet(); return; }
  const tg = t.closest("[data-tag]"); if (tg) { tagWahl = tg.dataset.tag; drawSheet(); return; }
  const n = t.closest("[data-neu]");
  if (n && feld) { const k = feld, id = n.dataset.neu; aendern(p => { const l = p.gelegt[k] || []; if (l.length < MAX) p.gelegt[k] = [...l, id]; }); return; }
  const x = t.closest("[data-weg]");
  if (x && feld) {
    const k = feld, id = (plan.gelegt[k] || [])[+x.dataset.weg];
    aendern(p => { const l = [...(p.gelegt[k] || [])], i = l.indexOf(id); if (i >= 0) l.splice(i, 1); if (l.length) p.gelegt[k] = l; else delete p.gelegt[k]; });
    return;
  }
  const ds = t.closest("[data-design]");
  if (ds && tagWahl) {
    const tag = tagWahl, id = ds.dataset.design;
    tagWahl = null;
    aendern(p => { if (id) p.designs[tag] = id; else delete p.designs[tag]; });
  }
}

let wischX = null;
function onTouchStart(e) { wischX = e.target.closest(".bw-sheet") ? null : e.touches[0].clientX; }
function onTouchEnd(e) {
  if (wischX == null) return;
  const dx = e.changedTouches[0].clientX - wischX; wischX = null;
  if (Math.abs(dx) > 60) { woche += dx < 0 ? 1 : -1; draw(); }
}

async function laden() {
  status = "lade …"; draw();
  try {
    const [k, p] = await Promise.all([D.get("bildwoche", "karten"), D.get("bildwoche", "plan")]);
    katalog = k?.karten?.length ? k : null;
    plan = { gelegt: p?.gelegt || {}, designs: p?.designs || {} };
    status = "";
  } catch (e) { status = "nicht geladen: " + e.message; }
  draw(); drawSheet();
}

function close() {
  root?.remove(); root = null; feld = null; tagWahl = null;
  document.body.classList.remove("sh-open");
  history.state?.bildwoche && history.back();
}

/** Öffnen. events: liefert die geladenen Termine (für die Kalendertermine des Kindes). */
export function openBildWoche(events) {
  if (root) return;
  getEvents = events || (() => []);
  woche = 0;
  root = document.createElement("div");
  root.className = "shop bildwoche";
  root.innerHTML = `<div class="sh-scroll">
      <div class="sh-head"><h2 class="bw-titel">🖼️ Bilder-Woche</h2><span class="sh-stand">Feld antippen = Kärtchen<br>Tag antippen = Design</span><button class="hbtn" id="bw-close" aria-label="Schließen">✕</button></div>
      <div class="bw-nav"><button data-woche="-1" aria-label="Woche zurück">‹</button><span></span><button data-woche="1" aria-label="Woche vor">›</button></div>
      <div class="bw-grid"><p class="muted center">Lade …</p></div>
    </div><div class="sh-bar bw-bar"><small></small><button id="bw-neu">↻ Neu laden</button></div>
    <div class="bw-sheet" hidden></div>`;
  document.body.appendChild(root);
  document.body.classList.add("sh-open");
  history.pushState({ bildwoche: 1 }, "");
  addEventListener("popstate", function pop() { removeEventListener("popstate", pop); if (root) { root.remove(); root = null; document.body.classList.remove("sh-open"); } });
  root.addEventListener("click", onClick);
  root.addEventListener("touchstart", onTouchStart, { passive: true });
  root.addEventListener("touchend", onTouchEnd);
  laden();
}
