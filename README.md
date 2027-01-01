# Shifts

Schichtplanung für Teams: Webseite sowie Apps für iOS und Android mit gemeinsamem Backend. Mehrere Firmen können die Software nutzen, jede mit eigenem Logo und eigenen Farben.

- Konzept mit Rollen, Funktionen, Datenmodell und Betrieb: [`docs/konzept.md`](docs/konzept.md)
- Regeln der Planberechnung mit Prüfwerten: [`docs/planregeln.md`](docs/planregeln.md)
- Installation auf eigenen Servern (ohne Docker): [`infra/README.md`](infra/README.md)

## Funktionen im Überblick

Ausführlich mit allen Regeln: [`docs/konzept.md`](docs/konzept.md) und [`docs/planregeln.md`](docs/planregeln.md).

**Rollen und Zugang**
- System-Admin legt Firmen an, Firmen-Admins legen Teams an, Team-Admins verwalten ihr Team. Eine Person gehört zu genau einer Firma, kann aber in mehreren Teams sein; Admin-Rolle und Einplanung sind unabhängig.
- Anmeldung mit E-Mail und Passwort oder Microsoft-Konto. Neue Personen kommen nur per Einladung; offene Einladungen zeigen den Link zum Kopieren.
- Platzhalter für offene Stellen, die sich später durch echte Personen ersetzen lassen.
- Deutsch und Englisch, Logo und Farben pro Firma.

**Schichten und Plan**
- Schichten mit Zeiten (auch pro Wochentag und über Mitternacht), Pausen, Wochentagen inkl. Wochenende, Gültig ab und Ablaufdatum, Markierung „wichtig“.
- Besetzung fest, per Rotation (täglich oder wöchentlich mit Wechseltag, Richtung vorwärts oder rückwärts) oder „dieselbe Person wie eine andere Schicht“.
- Reihenfolge der Schichten, Aufgaben und Rotationsmitglieder per Drag & Drop.
- Feiertage nach Bundesland, eigene freie Tage, Feiertagsschichten und Feiertagsmodus pro Team.
- Der Plan wird aus Regeln berechnet und lässt sich für jedes Datum ansehen, auch weit in der Zukunft. Änderungen ab Stichtag lassen die Vergangenheit unverändert.
- Privater iCal-Link pro Person, um die eigenen Schichten in Outlook, Google oder Apple Kalender zu abonnieren.
- Kalender pro Firma und pro Team für Informationen an einzelnen Tagen, sichtbar im Plan und unter „Mein Plan“.
- Ansichten: Meine Schichten, Team-Plan als Tag (Zeitstrahl mit Bürozeiten), Woche (Wochenbeginn einstellbar) und Monat; Farben pro Mitglied.

**Abwesenheit, Tausch und Aufgaben**
- Urlaub mit Freigabe durch Team-Admins, Krankmeldung (wer darf, ist pro Team einstellbar), Vertretungen für wichtige Schichten.
- Schichttausch und Übernahme zwischen Mitgliedern; Admins können Einsätze im Plan direkt ändern.
- Aufgaben an Schichten oder Rotationen, mit optionalen Zeiten, Bestätigung per Haken und Neuverteilung bei Krankheit. Ist eine Schicht unbesetzt, geht die Aufgabe an die nächste besetzte Schicht; Admins können sie pro Tag einer anderen Person geben.

**Auswertung**
- Auswertung pro Team nach Schichten, nach Personen und als Liste der Einsätze, für Woche, Monat, Quartal, Jahr oder einen frei gewählten Zeitraum, auf Wunsch für eine Schicht oder Person.
- Export als Excel, CSV, PDF und JSON.

**Update**
- System-Admins sehen im Menü „Update“ mit der Marke „neu“, sobald es auf GitHub etwas Neues gibt, mit allen Änderungen seit dem installierten Stand. Sie wählen, ob Updates vom Zweig `main` oder von der letzten veröffentlichten Version kommen, und starten sie per Button. Einrichtung und Ablauf: [`infra/README.md`](infra/README.md#updates).

**Benachrichtigungen und Datenschutz**
- Glocke in der Webseite, E-Mail pro Anlass wählbar, Erinnerung an kommende Schichten.
- Datenexport pro Person, Löschfristen für Abwesenheiten (Standard 24 Monate), Änderungsprotokoll.

Noch nicht umgesetzt: Apps für iOS und Android mit Push-Nachrichten (Etappe 4).

## Aufbau

| Ordner | Inhalt |
|---|---|
| `server/` | API: Node.js + Fastify + TypeScript, PostgreSQL |
| `web/` | Webseite: React 19 + Vite |
| `shared/` | Übersetzungen (de, en) und API-Beschreibung (OpenAPI) für Webseite und Apps |
| `infra/` | Installationsskript für Ubuntu, Caddy, systemd |
| `docs/` | Konzept und Planregeln |

## Entwickeln

Voraussetzungen: Node.js 26 und ein lokales PostgreSQL.

```bash
# API (Port 8080); legt die Tabellen beim Start an
cd server && npm install
SHIFTS_DB_HOST=localhost SHIFTS_DB_PASSWORD=… SHIFTS_JWT_SECRET=$(openssl rand -hex 32) npm run dev

# Ersten System-Admin anlegen (zeigt einen Link zum Passwort-Festlegen)
node src/cli.ts systemadmin du@example.de "Dein Name"

# Webseite (Port 5173, leitet /v1 an die API weiter)
cd web && npm install && npm run dev
```

Tests:

```bash
cd server && npm run typecheck && node --test test/plan.test.ts test/updates.test.ts      # Planregeln und Update, ohne Datenbank
SHIFTS_TEST_DATABASE_URL=postgres://user:pass@localhost/shifts_test node --test test/api.test.ts
cd web && npx tsc && npx vitest run
```

Ohne Mailserver landen E-Mails (Einladungen, Passwort-Links) im Protokoll der API. Einladungslinks lassen sich außerdem direkt bei den offenen Einladungen kopieren.

### Titel von Pull Requests

Der Titel wird beim Squash-Merge zum Commit. Sein Vorsatz entscheidet, wo die Änderung auf der Seite „Update“ und im Änderungsprotokoll der nächsten Version steht und welche Nummer diese bekommt:

| Titel | Erscheint als | Nächste Version |
|---|---|---|
| `feat: …` oder `feat(kalender): …` | neue Funktion | 1.0.0 → 1.1.0 |
| `fix: …` | Fehlerbehebung | 1.0.0 → 1.0.1 |
| `feat!: …` oder `fix!: …` (Bestehendes ändert sich unverträglich) | wie ohne `!` | 1.0.0 → 2.0.0 |
| `docs: …`, `test: …`, `ci: …`, `chore: …` (auch `Doku:`, `Tests:`, `CI:`, `Intern:`) | interne Änderung, kein Hinweis | keine neue Version |

Ohne einen dieser Vorsätze (z. B. `Kalender: …`) zeigt die Seite „Update“ die Änderung als neue Funktion, im Änderungsprotokoll der Version **fehlt** sie aber. Nachträglich korrigieren: in die Beschreibung des gemergten Pull Requests `BEGIN_COMMIT_OVERRIDE`, darunter den richtigen Titel und darunter `END_COMMIT_OVERRIDE` schreiben. Das wirkt beim nächsten Push auf `main`.

Hat ein Pull Request nur einen Commit, schlägt GitHub beim Squash-Merge dessen Titel vor. Der Commit braucht dann denselben Vorsatz.

### Versionen und Releases

[release-please](https://github.com/googleapis/release-please) sammelt die Änderungen auf `main` in einem Pull Request „chore(main): release x.y.z“ und hält ihn aktuell. Er setzt die Version in `server/` und `web/` und ergänzt `CHANGELOG.md`.

**Neue Version veröffentlichen:** diesen Pull Request mergen. Danach entstehen Tag und GitHub-Release automatisch, und Server mit der Quelle „Letzte Version“ zeigen das Update an. Solange er offen ist, ändert sich für sie nichts.

- Einstellungen: `release-please-config.json`; letzte Version: `.release-please-manifest.json` (nicht von Hand ändern).
- Die erste Version ist 1.0.0. Eine bestimmte spätere Nummer, z. B. 2.0.0: im Text eines Commits auf `main` die Zeile `Release-As: 2.0.0` angeben.
- Einmalig nötig: unter *Settings → Actions → General* „Allow GitHub Actions to create and approve pull requests“ einschalten.
- Den Release-PR legt GitHub Actions an; seine CI startet erst, wenn jemand mit Schreibrechten sie dort freigibt.
