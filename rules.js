// Dieselben Regeln wie auf dem Monitor (EventProcessor.kt / Holidays.kt).

const EXAM_PREFIX = /^\s*klassenarbeit\s*[:\-–]?\s*/i;
const HOMEWORK = /(^|[\s(\-])(HÜ|Hü|HÜs)(?=$|[\s).,:!\-])/;
const DRIVER = /(?:🚗|Fahrdienst\s*:)\s*([\p{L}]+)/u;

export function classify(title) {
  if (EXAM_PREFIX.test(title)) {
    const rest = title.replace(EXAM_PREFIX, "").trim();
    return { title: rest || title.trim(), kind: "exam" };
  }
  if (HOMEWORK.test(title)) return { title: title.trim(), kind: "homework" };
  return { title: title.trim(), kind: "normal" };
}

export function driver(title, description) {
  const m = title.match(DRIVER);
  if (m) return { driver: m[1], title: title.replace(m[0], "").replace(/\s{2,}/g, " ").trim() };
  const d = description && description.match(DRIVER);
  return { driver: d ? d[1] : null, title };
}

/** raw: {title, start: Date, end: Date, allDay, persons:[..], location, description, id, calId} */
export function processEvents(raw) {
  const prepared = raw.map(r => {
    const dr = driver(r.title || "", r.description);
    const c = classify(dr.title);
    return { ...r, title: c.title || "(ohne Titel)", kind: c.kind, driver: dr.driver, persons: [...r.persons] };
  });
  const groups = new Map();
  for (const e of prepared) {
    const key = [e.title.toLowerCase(), +e.start, +e.end, e.allDay, e.location || ""].join("|");
    const g = groups.get(key);
    if (g) {
      g.persons = [...new Set([...g.persons, ...e.persons])].sort((a, b) => a - b);
      g.driver = g.driver || e.driver;
      g.refs.push({ calId: e.calId, id: e.id });
    } else groups.set(key, { ...e, persons: [...e.persons].sort((a, b) => a - b), refs: [{ calId: e.calId, id: e.id }] });
  }
  return [...groups.values()].sort((a, b) => a.start - b.start || a.persons[0] - b.persons[0]);
}

export const dayKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const startOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

export function lastDay(e) {
  const end = e.end;
  const endDay = startOfDay(end);
  const isMidnight = end.getHours() === 0 && end.getMinutes() === 0;
  let last = (e.allDay || isMidnight) ? addDays(endDay, -1) : endDay;
  const first = startOfDay(e.start);
  return last < first ? first : last;
}

export const occursOn = (e, day) => startOfDay(e.start) <= day && day <= lastDay(e);

function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25),
    g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4,
    l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451),
    month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(y, month - 1, day);
}

/** Feiertage Rheinland-Pfalz: dayKey -> Name */
export function holidays(y) {
  const e = easter(y);
  const list = [
    [new Date(y, 0, 1), "Neujahr"], [addDays(e, -2), "Karfreitag"], [addDays(e, 1), "Ostermontag"],
    [new Date(y, 4, 1), "Tag der Arbeit"], [addDays(e, 39), "Christi Himmelfahrt"], [addDays(e, 50), "Pfingstmontag"],
    [addDays(e, 60), "Fronleichnam"], [new Date(y, 9, 3), "Tag der Deutschen Einheit"], [new Date(y, 10, 1), "Allerheiligen"],
    [new Date(y, 11, 25), "1. Weihnachtstag"], [new Date(y, 11, 26), "2. Weihnachtstag"],
  ];
  return Object.fromEntries(list.map(([d, n]) => [dayKey(d), n]));
}
