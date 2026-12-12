# Shifts

Schichtplanung für Teams: Webseite sowie Apps für iOS und Android mit gemeinsamem Backend. Mehrere Firmen können die Software nutzen, jede mit eigenem Logo und eigenen Farben.

- Konzept mit Rollen, Funktionen, Datenmodell und Betrieb: [`docs/konzept.md`](docs/konzept.md)
- Regeln der Planberechnung mit Prüfwerten: [`docs/planregeln.md`](docs/planregeln.md)
- Installation auf eigenen Servern (ohne Docker): [`infra/README.md`](infra/README.md)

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
cd server && npm run typecheck && node --test test/plan.test.ts      # Planregeln, ohne Datenbank
SHIFTS_TEST_DATABASE_URL=postgres://user:pass@localhost/shifts_test node --test test/api.test.ts
cd web && npx tsc && npx vitest run
```

Ohne Mailserver landen E-Mails (Einladungen, Passwort-Links) im Protokoll der API.
