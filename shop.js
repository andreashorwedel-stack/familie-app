// REWE-Einkaufsliste: Produkte antippen, gemeinsame Auswahl, Liste als Text kopieren.
// Produkte liegen im gemeinsamen Speicher (shop/products), die Auswahl in shop/list.
// „Ab in den Warenkorb“ setzt shop/list.warenkorb = {status: "angefordert", am}; Claude legt die Artikel
// dann am Laptop in den REWE-Warenkorb (bestellt wird nie automatisch) und meldet den Stand zurück:
// status "laeuft" | "fertig" (ok, gesamt, fehlt[]) | "fehler" (meldung). Jede Änderung der Liste zieht die Anforderung zurück.
import * as D from "./data.js";

const CATS = ["Obst", "Gemüse & Salat", "Milch, Käse & Eier", "Fleisch, Wurst & Fisch", "Brot & Backwaren", "Süßes & Snacks",
  "Vorrat & Kochen", "Getränke", "Tiefkühl & Eis", "Haushalt & Drogerie", "Tier"];
const FILTERS = [["oft", "Oft gekauft"], ["ab", "Ab und zu"], ["einmal", "Einmal"], ["alle", "Alle"], ["angebot", "Angebote"]];

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const eur = n => n == null ? "" : n.toFixed(2).replace(".", ",") + " €";
const norm = s => s.toLowerCase().replace(/[^a-z0-9äöüß ]/g, " ");

let products = [], meta = {}, sel = {}, filter = "oft", cat = "", q = "", saveT = null, status = "", root = null, confirmClear = false;
let wk = null; // Stand des REWE-Warenkorbs (shop/list.warenkorb)

function wkText() {
  if (!wk) return "";
  if (wk.status === "angefordert") return "🛒 Warenkorb angefordert – Claude Bescheid sagen";
  if (wk.status === "laeuft") return "🛒 Warenkorb wird befüllt …";
  if (wk.status === "fertig") return `🛒 Im REWE-Warenkorb: ${wk.ok ?? "?"} von ${wk.gesamt ?? "?"}${wk.fehlt?.length ? ` · ${wk.fehlt.length} fehlen` : ""}`;
  if (wk.status === "fehler") return "🛒 Warenkorb: " + (wk.meldung || "Fehler");
  return "";
}

/** Gilt das Angebot noch? („07.12.–13.12.2026“ → bis einschließlich 13.12.2026) */
function offer(p) {
  const a = p.angebot; if (!a) return null;
  const m = String(a.gueltig || "").match(/(\d{1,2})\.(\d{1,2})\.(\d{4})\s*$/);
  if (m && new Date(+m[3], +m[2] - 1, +m[1], 23, 59) < new Date()) return null;
  return a;
}
const freq = p => p.bestellt >= 5 ? "oft" : p.bestellt >= 2 ? "ab" : "einmal";

function visible() {
  let list = products;
  if (q) { const w = norm(q).split(/\s+/).filter(Boolean); return list.filter(p => w.every(x => norm(p.name).includes(x))); }
  if (filter === "angebot") list = list.filter(offer);
  else if (filter !== "alle") list = list.filter(p => freq(p) === filter);
  if (cat === "*") list = list.filter(p => sel[p.name]);
  else if (cat) list = list.filter(p => p.kategorie === cat);
  return list;
}

function tile(p, i) {
  const n = sel[p.name] || 0, o = offer(p);
  const price = o ? `${o.preis < p.preis_zuletzt ? `<s>${eur(p.preis_zuletzt)}</s> ` : ""}${eur(o.preis)}` : eur(p.preis_zuletzt);
  const sub = n
    ? `<div class="sh-qty"><button data-minus="${i}" aria-label="weniger">−</button><b>${n}</b><button data-plus="${i}" aria-label="mehr">+</button></div>`
    : `<small>${p.bestellt}× · ${p.bestellt > 1 ? "meist " + p.menge_ueblich : p.zuletzt.slice(0, 6)}</small>`;
  return `<div class="sh-tile${o ? " offer" : ""}${n ? " on" : ""}" data-i="${i}">
    <div class="sh-img" data-tap="${i}">${p.bild ? `<img loading="lazy" src="${esc(p.bild)}" alt="">` : `<span>🛒</span>`}
      ${o ? `<em class="sh-off">Angebot</em>` : ""}${n ? `<i class="sh-n">${n}</i>` : ""}<span class="sh-pr">${price}</span></div>
    <p data-tap="${i}">${esc(p.name)}</p>${sub}</div>`;
}

function totals() {
  const names = Object.keys(sel);
  return { arts: names.length, stk: names.reduce((s, k) => s + sel[k], 0) };
}

function drawBar() {
  const { arts, stk } = totals();
  const info = [status, wkText()].filter(Boolean).join(" · ");
  root.querySelector(".sh-bar").innerHTML = `<div><b>${arts} Artikel · ${stk} Stück</b><small>${esc(info)}</small></div>
    <button class="mini" id="sh-clear" ${arts ? "" : "disabled"}>${confirmClear ? "Wirklich?" : "Leeren"}</button>
    <button class="primary" id="sh-show" ${arts ? "" : "disabled"}>Liste ansehen</button>`;
  const c = root.querySelector('[data-cat="*"]'); if (c) c.textContent = `Ausgewählt (${arts})`;
}

function drawGrid() {
  const list = visible();
  // Nach Kategorien gruppiert (Reihenfolge wie CATS, Unbekanntes am Ende); innerhalb bleibt die Reihenfolge
  // (Häufigkeit). Ist nur eine Kategorie gewählt, entfällt die Überschrift.
  const rang = p => { const r = CATS.indexOf(p.kategorie); return r < 0 ? CATS.length : r; };
  const sortiert = [...list].sort((a, b) => rang(a) - rang(b));
  const mitKopf = cat === "" || cat === "*";
  let letzte = null, html = "";
  for (const p of sortiert) {
    const k = p.kategorie || "Sonstiges";
    if (mitKopf && k !== letzte) { html += `<h3 class="sh-cat-h">${esc(k)}</h3>`; letzte = k; }
    html += tile(p, products.indexOf(p));
  }
  root.querySelector(".sh-grid").innerHTML = list.length ? html : `<p class="muted center">Nichts gefunden.</p>`;
}

function drawHead() {
  const count = k => k === "alle" ? products.length : k === "angebot" ? products.filter(offer).length : products.filter(p => freq(p) === k).length;
  const cats = CATS.filter(c => products.some(p => p.kategorie === c));
  root.querySelector(".sh-filters").innerHTML = FILTERS.map(([k, l]) =>
    `<button data-f="${k}" aria-pressed="${filter === k && !q}">${l} <small>${count(k)}</small></button>`).join("");
  root.querySelector(".sh-cats").innerHTML = [["", "Alle"], ["*", `Ausgewählt (${totals().arts})`], ...cats.map(c => [c, c])]
    .map(([k, l]) => `<button data-cat="${esc(k)}" aria-pressed="${cat === k}">${esc(l)}</button>`).join("");
}

/** Oben rechts klein: wann die Angebote zuletzt abgeglichen wurden und bis wann sie gelten */
function drawStand() {
  const el = root.querySelector(".sh-stand"); if (!el) return;
  const wd = d => d.toLocaleDateString("de-DE", { weekday: "short", day: "numeric", month: "numeric" });
  const st = meta.angeboteStand ? new Date(meta.angeboteStand) : null;
  const m = String(meta.angeboteGueltig || "").match(/(\d{1,2})\.(\d{1,2})\.(\d{4})\s*$/);
  const bis = m ? new Date(+m[3], +m[2] - 1, +m[1], 23, 59) : null;
  const old = bis && bis < new Date();
  el.classList.toggle("old", !!old);
  el.innerHTML = st
    ? `Angebote aktualisiert ${wd(st)} ${st.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })}<br>`
      + (old ? "⚠️ abgelaufen – noch nicht neu abgeglichen" : bis ? `gültig bis ${wd(bis)}` : "")
    : "Angebote: noch kein Stand";
  if (meta.produkteStand) el.title = "Bestellungen bis " + new Date(meta.produkteStand).toLocaleDateString("de-DE");
}

function redrawTile(i) {
  const el = root.querySelector(`.sh-tile[data-i="${i}"]`);
  if (!el) return;
  if (cat === "*" && !sel[products[i].name]) { drawGrid(); return; } // neu zeichnen, damit keine leere Überschrift bleibt
  el.outerHTML = tile(products[i], i);
}

function setQty(i, n) {
  const name = products[i].name;
  if (n > 0) sel[name] = n; else delete sel[name];
  confirmClear = false;
  redrawTile(i); drawBar(); save();
}

function save() {
  wk = null; // Liste geändert → eine Warenkorb-Anforderung gilt nicht mehr (set() überschreibt sie)
  status = "wird gespeichert …"; drawBar();
  clearTimeout(saveT);
  saveT = setTimeout(async () => {
    try { await D.set("shop", "list", { items: sel }); status = "gespeichert ✓"; }
    catch (e) { status = "nicht gespeichert: " + e.message; }
    drawBar();
  }, 700);
}

function showList() {
  const names = Object.keys(sel).sort((a, b) => {
    const pa = products.find(p => p.name === a), pb = products.find(p => p.name === b);
    return CATS.indexOf(pa?.kategorie) - CATS.indexOf(pb?.kategorie) || a.localeCompare(b, "de");
  });
  const text = names.map(n => `${sel[n]}x ${n}`).join("\n");
  const sum = names.reduce((s, n) => { const p = products.find(x => x.name === n); const o = p && offer(p); return s + (p ? (o ? o.preis : p.preis_zuletzt || 0) * sel[n] : 0); }, 0);
  const box = document.createElement("div");
  box.className = "sh-modal";
  box.innerHTML = `<div class="sh-modal-in"><h2>Einkaufsliste</h2>
    <ul>${names.map(n => `<li><b>${sel[n]}×</b> ${esc(n)}</li>`).join("")}</ul>
    <p class="muted small">ca. ${eur(sum)} (nach zuletzt bezahlten Preisen bzw. Angeboten)</p>
    <div class="sh-wk"></div>
    <div class="actions"><button id="sh-copy">Als Text kopieren</button><button class="primary" id="sh-cart">Ab in den Warenkorb</button><button data-x>Schließen</button></div></div>`;
  const drawWk = () => {
    const el = box.querySelector(".sh-wk"); if (!el) return;
    const fehlt = wk?.status === "fertig" && wk.fehlt?.length
      ? `<p class="small">Nicht in den Warenkorb gelegt:</p><ul>${wk.fehlt.map(f => `<li>${esc(f)}</li>`).join("")}</ul>` : "";
    const hinweis = wk?.status === "angefordert"
      ? `<p class="muted small">Jetzt Claude Bescheid sagen: „Warenkorb befüllen“ (Laptop an, Claude-App offen). Bestellen tust du danach selbst in der REWE-App.</p>` : "";
    el.innerHTML = wk ? `<p><b>${esc(wkText())}</b></p>${hinweis}${fehlt}` : "";
  };
  drawWk();
  // Stand frisch laden (Claude meldet den Fortschritt in shop/list.warenkorb), Auswahl bleibt unberührt
  // (nicht, solange eine eigene Änderung noch gespeichert wird – dann wäre der geladene Stand veraltet)
  D.get("shop", "list").then(li => { if (status !== "wird gespeichert …") { wk = li?.warenkorb || null; drawWk(); drawBar(); } }).catch(() => {});
  box.onclick = async e => {
    if (e.target === box || e.target.closest("[data-x]")) return box.remove();
    const cartBtn = e.target.closest("#sh-cart");
    if (cartBtn) {
      cartBtn.disabled = true; cartBtn.textContent = "wird angefordert …";
      clearTimeout(saveT); // ausstehendes Speichern nicht nachträglich die Anforderung überschreiben lassen
      const req = { status: "angefordert", am: Date.now() };
      try {
        await D.set("shop", "list", { items: sel, warenkorb: req });
        wk = req; status = "gespeichert ✓"; cartBtn.textContent = "Angefordert ✓";
      } catch (err) { cartBtn.disabled = false; cartBtn.textContent = "Ging nicht: " + err.message; }
      drawWk(); drawBar(); return;
    }
    if (e.target.closest("#sh-copy")) {
      try { await navigator.clipboard.writeText(text); e.target.textContent = "Kopiert ✓"; }
      catch { e.target.textContent = "Ging nicht"; }
    }
  };
  root.appendChild(box);
}

function onClick(e) {
  const t = e.target;
  if (t.closest("#sh-close")) { close(); return; }
  const f = t.closest("[data-f]"); if (f) { filter = f.dataset.f; q = ""; root.querySelector("#sh-q").value = ""; cat = ""; drawHead(); drawGrid(); return; }
  const c = t.closest("[data-cat]"); if (c) { cat = c.dataset.cat; drawHead(); drawGrid(); return; }
  const pl = t.closest("[data-plus]"); if (pl) { const i = +pl.dataset.plus; setQty(i, (sel[products[i].name] || 0) + 1); return; }
  const mi = t.closest("[data-minus]"); if (mi) { const i = +mi.dataset.minus; setQty(i, (sel[products[i].name] || 0) - 1); return; }
  const tp = t.closest("[data-tap]");
  if (tp) { const i = +tp.dataset.tap, p = products[i]; setQty(i, sel[p.name] ? sel[p.name] + 1 : Math.max(1, p.menge_ueblich || 1)); return; }
  if (t.closest("#sh-clear")) {
    if (!confirmClear) { confirmClear = true; drawBar(); setTimeout(() => { if (confirmClear) { confirmClear = false; drawBar(); } }, 4000); return; }
    sel = {}; confirmClear = false; drawHead(); drawGrid(); drawBar(); save(); return;
  }
  if (t.closest("#sh-show")) showList();
}

function close() {
  root?.remove(); root = null;
  document.body.classList.remove("sh-open");
  history.state?.shop && history.back();
}

export async function openShop() {
  if (root) return;
  root = document.createElement("div");
  root.className = "shop";
  root.innerHTML = `<div class="sh-scroll">
      <div class="sh-head"><h2>🛒 Einkauf</h2><span class="sh-stand"></span><button class="hbtn" id="sh-close" aria-label="Schließen">✕</button></div>
      <input id="sh-q" type="search" placeholder="Suchen (alle Artikel) …" autocomplete="off" enterkeyhint="search">
      <div class="sh-filters"></div><div class="sh-cats"></div>
      <div class="sh-grid"><p class="muted center">Lade Produkte …</p></div>
    </div><div class="sh-bar"></div>`;
  document.body.appendChild(root);
  document.body.classList.add("sh-open");
  history.pushState({ shop: 1 }, "");
  addEventListener("popstate", function pop() { removeEventListener("popstate", pop); if (root) { root.remove(); root = null; document.body.classList.remove("sh-open"); } });
  root.addEventListener("click", onClick);
  root.querySelector("#sh-q").addEventListener("input", e => { q = e.target.value.trim(); drawHead(); drawGrid(); });
  drawBar();
  try {
    const [pr, li] = await Promise.all([D.get("shop", "products"), D.get("shop", "list").catch(() => null)]);
    products = pr?.list || [];
    meta = pr || {};
    drawStand();
    sel = li?.items || {};
    wk = li?.warenkorb || null;
    // Auswahl ohne passendes Produkt (z. B. umbenannt) verwerfen
    for (const k of Object.keys(sel)) if (!products.some(p => p.name === k) || !(sel[k] > 0)) delete sel[k];
    if (!products.length) throw new Error("Keine Produkte im gemeinsamen Speicher.");
    status = li?.items ? "gemeinsame Liste geladen" : "";
    drawHead(); drawGrid(); drawBar();
  } catch (e) {
    root.querySelector(".sh-grid").innerHTML = `<p class="muted center">Produkte konnten nicht geladen werden: ${esc(e.message)}</p>`;
  }
}
