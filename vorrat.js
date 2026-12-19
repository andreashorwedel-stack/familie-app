// Vorrat: was im Kühlschrank im Keller und in den Kisten liegt (Foto, Menge, MHD).
// Der Bestand kommt per Workflow aus tools/rewe/vorrat.json nach shop/vorrat (Hinzufügen läuft über Claude).
// Hier wird nur abgehakt, was verbraucht ist: shop/vorratstand = { rest: { <id>: übrige Menge } }.
// Steht eine id nicht in rest, ist noch alles da.
import * as D from "./data.js";

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let orte = [], rest = {}, ort = "", status = "", saveT = null, root = null, stand = "";
let nachMhd = localStorage.getItem("familie.vorratSort") === "mhd", reihe = []; // reihe: Artikel nach MHD (beim Umschalten berechnet)

/** Menge als Zahl („3“, „6 Stück“), sonst null („1 Bund“, „2–3“) */
function zahl(menge) {
  const m = String(menge).trim().match(/^(\d+)(\s*Stück)?$/);
  return m ? +m[1] : null;
}
const voll = it => zahl(it.menge) ?? 1;
const uebrig = it => it.id in rest ? rest[it.id] : voll(it);
const find = id => orte.flatMap(o => o.items).find(x => x.id === id);

/** MHD „19.12.2026“, „05/2028“ (Monatsende) oder „15.06.“ (nächster 15.06.) → Datum; „–“ → null */
function mhdDatum(s) {
  let m = String(s).match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (m) return new Date(+m[3], +m[2] - 1, +m[1]);
  m = String(s).match(/^(\d{1,2})\/(\d{4})$/);
  if (m) return new Date(+m[2], +m[1], 0);
  m = String(s).match(/^(\d{1,2})\.(\d{1,2})\.$/);
  if (m) {
    const heute = new Date(); heute.setHours(0, 0, 0, 0);
    const d = new Date(heute.getFullYear(), +m[2] - 1, +m[1]);
    if (d < heute) d.setFullYear(d.getFullYear() + 1);
    return d;
  }
  return null;
}
/** Sortierwert: „bald aufbrauchen“ ganz vorn, ohne MHD ganz hinten */
const mhdWert = it => /bald/i.test(it.mhd) ? -Infinity : mhdDatum(it.mhd)?.getTime() ?? Infinity;
function sortieren() {
  reihe = orte.flatMap(o => o.items.map(it => ({ ...it, ortName: o.name, ortId: o.id })))
    .sort((a, b) => (uebrig(a) <= 0) - (uebrig(b) <= 0) || mhdWert(a) - mhdWert(b));
}
function mhdKlasse(it) {
  const d = mhdDatum(it.mhd); if (!d) return /bald/i.test(it.mhd) ? "bald" : "";
  const heute = new Date(); heute.setHours(0, 0, 0, 0);
  const tage = Math.round((d - heute) / 864e5);
  return tage < 0 ? "ab" : tage <= 3 ? "bald" : "";
}

function tile(it, mitOrt) {
  const n = uebrig(it), z = zahl(it.menge), weg = n <= 0, id = esc(it.id);
  const menge = z == null
    ? `<div class="vr-menge"><span>${esc(it.menge)}</span><button data-weg="${id}">${weg ? "wieder da" : "weg"}</button></div>`
    : `<div class="sh-qty"><button data-minus="${id}" aria-label="eins weniger" ${weg ? "disabled" : ""}>−</button><b>${n}<small> / ${z}</small></b><button data-plus="${id}" aria-label="eins mehr" ${n >= z ? "disabled" : ""}>+</button></div>`;
  return `<div class="sh-tile vr-tile${weg ? " weg" : ""}">
    <div class="sh-img" data-weg="${id}">${it.bild ? `<img loading="lazy" src="${esc(it.bild)}" alt="">` : `<span>📦</span>`}${weg ? `<i class="vr-x">weg</i>` : ""}</div>
    <p>${esc(it.name)}</p><small class="vr-mhd ${mhdKlasse(it)}">MHD ${esc(it.mhd)}</small>${mitOrt ? `<small class="vr-ort">${esc(it.ortName)}</small>` : ""}${menge}</div>`;
}

function drawHead() {
  const da = o => o.items.filter(it => uebrig(it) > 0).length;
  root.querySelector(".sh-cats").innerHTML = [["", "Alle"], ...orte.map(o => [o.id, `${o.name} (${da(o)})`])]
    .map(([k, l]) => `<button data-ort="${esc(k)}" aria-pressed="${ort === k}">${esc(l)}</button>`).join("");
}

function drawGrid() {
  let html = "";
  if (nachMhd) {
    // Alle Orte (oder der gewählte) in einer Reihe nach MHD; was weg ist, steht hinten
    const liste = reihe.filter(it => !ort || it.ortId === ort);
    html = liste.length ? `<h3 class="sh-cat-h">Nach MHD sortiert</h3>` + liste.map(it => tile(it, !ort)).join("") : "";
  } else for (const o of orte) {
    if (ort && o.id !== ort) continue;
    html += `<h3 class="sh-cat-h">${esc(o.name)}</h3>` + o.items.map(tile).join("");
  }
  root.querySelector(".sh-grid").innerHTML = html || `<p class="muted center">Noch kein Vorrat eingetragen.</p>`;
}

function drawBar() {
  const alle = orte.flatMap(o => o.items), da = alle.filter(it => uebrig(it) > 0).length;
  root.querySelector(".sh-bar").innerHTML = `<div><b>${da} von ${alle.length} Artikeln da</b><small>${esc([status, stand].filter(Boolean).join(" · "))}</small></div>
    <button id="vr-sort" class="${nachMhd ? "primary" : ""}">${nachMhd ? "Nach MHD ✓" : "Nach MHD"}</button>`;
}

function draw() { drawHead(); drawGrid(); drawBar(); }

function setRest(it, n) {
  n = Math.max(0, Math.min(voll(it), n));
  if (n === voll(it)) delete rest[it.id]; else rest[it.id] = n;
  draw(); save();
}

function save() {
  status = "wird gespeichert …"; drawBar();
  clearTimeout(saveT);
  saveT = setTimeout(async () => {
    try { await D.set("shop", "vorratstand", { rest }); status = "gespeichert ✓"; }
    catch (e) { status = "nicht gespeichert: " + e.message; }
    drawBar();
  }, 700);
}

function onClick(e) {
  const t = e.target;
  if (t.closest("#vr-close")) { close(); return; }
  if (t.closest("#vr-sort")) {
    nachMhd = !nachMhd; localStorage.setItem("familie.vorratSort", nachMhd ? "mhd" : "ort");
    if (nachMhd) sortieren(); // nur beim Umschalten, damit beim Abhaken nichts unter dem Finger wegrutscht
    drawGrid(); drawBar(); root.querySelector(".sh-scroll").scrollTop = 0; return;
  }
  const o = t.closest("[data-ort]"); if (o) { ort = o.dataset.ort; drawHead(); drawGrid(); return; }
  const b = t.closest("[data-plus],[data-minus],[data-weg]"); if (!b) return;
  const it = find(b.dataset.plus ?? b.dataset.minus ?? b.dataset.weg); if (!it) return;
  if (b.dataset.plus != null) setRest(it, uebrig(it) + 1);
  else if (b.dataset.minus != null) setRest(it, uebrig(it) - 1);
  else setRest(it, uebrig(it) > 0 ? 0 : voll(it)); // Foto bzw. „weg“: alles weg ↔ wieder alles da
}

function close() {
  root?.remove(); root = null;
  document.body.classList.remove("sh-open");
  history.state?.vorrat && history.back();
}

export async function openVorrat() {
  if (root) return;
  root = document.createElement("div");
  root.className = "shop vorrat";
  root.innerHTML = `<div class="sh-scroll">
      <div class="sh-head"><h2>🧊 Vorrat</h2><span class="sh-stand">Foto antippen = weg<br>− / + = einzeln</span><button class="hbtn" id="vr-close" aria-label="Schließen">✕</button></div>
      <div class="sh-cats"></div>
      <div class="sh-grid"><p class="muted center">Lade Vorrat …</p></div>
    </div><div class="sh-bar"></div>`;
  document.body.appendChild(root);
  document.body.classList.add("sh-open");
  history.pushState({ vorrat: 1 }, "");
  addEventListener("popstate", function pop() { removeEventListener("popstate", pop); if (root) { root.remove(); root = null; document.body.classList.remove("sh-open"); } });
  root.addEventListener("click", onClick);
  try {
    const [v, st] = await Promise.all([D.get("shop", "vorrat"), D.get("shop", "vorratstand").catch(() => null)]);
    orte = v?.orte || [];
    rest = st?.rest || {};
    // Was schon weg ist, steht am Ende des Orts (sonst nach MHD wie geliefert). Nur beim Öffnen sortieren,
    // damit beim Antippen nichts unter dem Finger wegrutscht.
    for (const o of orte) o.items.sort((a, b) => (uebrig(a) <= 0) - (uebrig(b) <= 0));
    sortieren();
    stand = v?.stand ? "Bestand vom " + new Date(v.stand).toLocaleDateString("de-DE") : "";
    draw();
  } catch (e) {
    root.querySelector(".sh-grid").innerHTML = `<p class="muted center">Vorrat konnte nicht geladen werden: ${esc(e.message)}</p>`;
  }
}
