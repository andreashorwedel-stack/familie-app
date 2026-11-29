// Familien-Einstellungen für die Handy-App.
// Die echten Kalender-IDs stehen NICHT hier (das Repo ist öffentlich),
// sondern nur ihre SHA-256-Prüfsummen (die ersten 24 Zeichen).

export const CLIENT_ID = "994875802256-cl9069khr86pes28knm0fr4tfv6aa8k3.apps.googleusercontent.com"; // Google OAuth Client-ID (…apps.googleusercontent.com) – leer = Demo-Modus

// Firebase-Web-Konfiguration (aus der Firebase-Konsole, ist nicht geheim) – null = Demo-Speicher auf dem Gerät
export const FIREBASE = {
  apiKey: "AIzaSyAYAtsGyEv87etplRJ0TX_G2u_y8DF2-DI",
  authDomain: "familienkalender-516211.firebaseapp.com",
  projectId: "familienkalender-516211",
  storageBucket: "familienkalender-516211.firebasestorage.app",
  messagingSenderId: "1038534610562",
  appId: "1:1038534610562:web:e22b4aeeb684120c752e9b",
};

// Namen stehen nicht im Code: Sie kommen nach der Anmeldung aus den Namen der Google-Kalender.
export const PERSONS = [
  { name: "Familie", color: "#64748B" },
  { name: "Person 1", color: "#2563EB" },
  { name: "Person 2", color: "#DB2777" },
  { name: "Person 3", color: "#8B5CF6" },
  { name: "Person 4", color: "#16A34A" },
  { name: "Person 5", color: "#0891B2" },
  { name: "Person 6", color: "#CA8A04" },
  { name: "Person 7", color: "#DC2626" },
];

/** Spalten der Eltern (dürfen Fahrdienst übernehmen). */
export const PARENTS = [1, 2];

// Öffentlicher Web-Push-Schlüssel aus Firebase (Projekteinstellungen → Cloud Messaging → Web-Push-Zertifikate)
export const VAPID_KEY = "BJmSFz198515duhNyKQS_R_yf-PioH8pUOA63CaxCOjyomBPdmUBbEYLgnTqVCJKxCJqrYqiL3L1CndTgxPHT7w";

// Prüfsumme der Kalender-ID -> Spalten
export const CALENDARS = {
  "3cc22d02c226a441e4e5443a": [0],
  "83ced4b29069364b5f5ca79f": [1],
  "3d8de03de764353e0679380d": [2],
  "49c8d104724d75711f7a766c": [3],
  "0205de54bec3945211550a0f": [4],
  "b00fdee60895309a5188dd39": [5],
  "2b28231276f85fbad2cff9c5": [6],
  "7eaf39d75a34ae7b86b8ced7": [7],
  "5fb734c8ab51330e0603e59a": [5, 6], // gemeinsamer Kalender zweier Kinder
};

export const EXTRA_DRIVERS = ["Oma", "Opa"];

export const EXTRA_CALENDARS = {
  meal: ["essen", "essensplan"],
  trash: ["müll", "muell", "abfall"],
  birthday: ["geburtstage", "geburtstag", "birthdays"],
};

export const SCOPES = [
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/calendar.events",
  "openid", "email",
].join(" ");
