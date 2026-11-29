# familie-app

Handy-Web-App zum Familienkalender (Android und iPhone), läuft über GitHub Pages:
https://andreashorwedel-stack.github.io/familie-app/

Öffentlich, damit GitHub Pages sie ausliefern kann. Hier liegen **keine privaten Daten**:
die Kalender-IDs stehen nur als Prüfsumme in `config.js`, und ohne Google-Anmeldung
mit Zugriff auf die Kalender sieht man nichts.

- Rechte kommen von Google: eintragen kann man nur in Kalender, die einem freigegeben sind
- Ohne `CLIENT_ID` in `config.js` läuft die App im Demo-Modus
- `test/` – der Vollbild-/Benachrichtigungstest
