// Erfundene Beispieltermine, solange keine Google-Anmeldung eingerichtet ist.
import { addDays, startOfDay } from "./rules.js";

// Erfundene, neutrale Beispiele – keine echten Termine.
const ROWS = [
  [0, 2, 2, "Joggen", "19:00"], [0, 4, 6, "Schwimmkurs 🚗 Oma", "15:30"], [0, 4, 4, "Training", "17:00"],
  [1, 3, 3, "Musikschule", "16:30"], [1, 5, 6, "Nachhilfe", "15:00"], [1, 1, 1, "Elternabend", "19:30"],
  [2, 3, 3, "Mathe HÜ", null], [2, 3, 3, "Training", "17:30"], [2, 5, 6, "Chorprobe", "18:00"], [2, 7, 7, "Turnen", "16:00"],
  [3, 4, 4, "Training", "17:00"], [3, 5, 6, "Jugendgruppe", "17:00"],
  [4, 2, 2, "Einkaufen", "09:00"], [4, 0, 0, "Ausflug", null],
  [6, 5, 5, "Klassenarbeit Englisch", null], [7, 4, 4, "Training", "17:00"], [7, 5, 6, "Bio HÜ", null],
  [9, 4, 4, "Klassenarbeit Mathe", null], [9, 0, 0, "Grillabend", "18:00"],
  [12, 2, 3, "Wochenendfahrt (Beispiel)", "multi"],
];

export function demoEvents() {
  const today = startOfDay(new Date());
  // Das Muster wiederholt sich alle 2 Wochen, von 3 Wochen zurück bis 5 Wochen voraus
  const rows = [-21, -7, 7, 21].flatMap(off => ROWS.map(([d, ...r]) => [d + off, ...r]));
  rows.push(...ROWS.map(([d, ...r]) => [d, ...r]));
  return rows.map(([d, a, b, title, t], i) => {
    const day = addDays(today, d);
    const persons = [];
    for (let p = a; p <= b; p++) persons.push(p);
    if (t === "multi") return { id: "d" + i, calId: "demo", title, start: day, end: addDays(day, 3), allDay: true, persons };
    if (!t) return { id: "d" + i, calId: "demo", title, start: day, end: addDays(day, 1), allDay: true, persons };
    const [h, m] = t.split(":").map(Number);
    const s = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
    return { id: "d" + i, calId: "demo", title, start: s, end: new Date(+s + 3600e3), allDay: false, persons };
  });
}

export function demoMeals() {
  const m = ["Nudeln mit Tomatensoße", "Gemüsesuppe", "Pfannkuchen", "Ofengemüse", "Fischstäbchen", "Pizza", "Braten"];
  const today = startOfDay(new Date());
  return Array.from({ length: 14 }, (_, i) => { const d = addDays(today, i); return { date: d, title: m[(d.getDay() + 6) % 7] }; });
}
