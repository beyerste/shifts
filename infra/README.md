# Shifts installieren (ohne Docker)

Shifts läuft direkt auf Ubuntu (getestet für 26.04 LTS). Ein Skript richtet alles ein und kann
beliebig oft laufen, z. B. nach einer Änderung an den Einstellungen.

| Teil | Was | Wo |
|---|---|---|
| Webseite | statische Dateien, ausgeliefert von Caddy | `/var/www/shifts` |
| API | Node.js 26, Dienst `shifts-api` auf 127.0.0.1:8080, Caddy leitet `/v1/*` weiter | `/opt/shifts` |
| Datenbank | PostgreSQL aus Ubuntu, tägliche Sicherung um 03:30 (14 Tage) | `/var/backups/shifts` |
| Einstellungen | eine gemeinsame Datei für alle Server | `/etc/shifts/shifts.env` |

HTTPS macht der Proxy davor (z. B. ein vorhandener Reverse Proxy). Caddy spricht nur HTTP auf Port 80.

## Variante A: alles auf einem Server

Empfehlung für den Anfang: 4 vCPU, 8 GB RAM, 50 GB SSD.

```bash
sudo apt-get update && sudo apt-get -y install git
git clone https://github.com/beyerste/shifts.git ~/shifts
sudo mkdir -p /etc/shifts
sudo cp ~/shifts/infra/shifts.env.example /etc/shifts/shifts.env
sudo nano /etc/shifts/shifts.env
```

In `shifts.env` anpassen:

- `SHIFTS_ROLES="web db"`
- `SHIFTS_WEB_IP` und `SHIFTS_DB_IP`: beide die IP dieses Servers
- `SHIFTS_ADMIN_NET`: das Netz, aus dem du per SSH arbeitest (nur dort ist Port 22 offen)
- `SHIFTS_DOMAIN`: die öffentliche Domain, sobald es eine gibt (sonst leer lassen)
- `SHIFTS_DB_PASSWORD` bleibt leer: Die API meldet sich über den lokalen Socket an.

Dann:

```bash
sudo ~/shifts/infra/install.sh
```

Am Ende zeigt das Skript drei Schritte:

1. **Deploy-Schlüssel** bei GitHub eintragen (Repo → Settings → Deploy keys, nur Lesen).
2. **Ausrollen:** `sudo shifts-deploy` holt `main`, prüft die Planregeln, baut die Webseite und
   startet die API neu. Das ist auch später der Befehl für jedes Update.
3. **Ersten System-Admin anlegen:** `sudo shifts-admin systemadmin du@example.de "Dein Name"`.
   Der Befehl zeigt einen Link, über den du dein Passwort festlegst. Danach legst du auf der
   Webseite unter „System“ die erste Firma an und lädst ihren Firmen-Admin ein.

## Variante B: Datenbank auf einem eigenen Server

Beide Server bekommen **dieselbe** `shifts.env`, nur `SHIFTS_ROLES` unterscheidet sich.

1. Gemeinsame Einstellungen: `SHIFTS_WEB_IP` und `SHIFTS_DB_IP` mit den beiden IPs,
   `SHIFTS_DB_PASSWORD` setzen (`openssl rand -hex 24`).
2. Datenbank-Server: `SHIFTS_ROLES="db"`, `sudo ./infra/install.sh`. PostgreSQL nimmt dann nur
   vom Web-Server Verbindungen an, nur verschlüsselt und mit Passwort. Das Skript zeigt am Ende
   den Fingerabdruck des TLS-Zertifikats.
3. Web-Server: `SHIFTS_ROLES="web"`, `sudo ./infra/install.sh`. Das Skript holt das Zertifikat
   des Datenbank-Servers einmal ab und prüft es ab dann bei jeder Verbindung. Vergleiche den
   angezeigten Fingerabdruck mit dem aus Schritt 2.

Ein späterer Umzug der Datenbank: Sicherung mit `pg_restore` auf dem neuen Server einspielen,
`SHIFTS_DB_IP` und `SHIFTS_ROLES` ändern und `install.sh` auf beiden Servern erneut laufen lassen.

## E-Mail

Ohne `SHIFTS_SMTP_URL` verschickt Shifts keine E-Mails, sondern schreibt sie ins Protokoll:

```bash
journalctl -u shifts-api -n 100 | grep -A12 "E-Mail"
```

So lassen sich Einladungslinks auch ohne Mailserver weitergeben. Mit Mailserver z. B.
`SHIFTS_SMTP_URL=smtps://benutzer%40example.de:passwort@smtp.example.de:465`.

## Anmeldung mit Microsoft (optional)

1. Im [Microsoft Entra Admin Center](https://entra.microsoft.com) unter
   *Anwendungen → App-Registrierungen → Neue Registrierung*:
   - Name: Shifts
   - Kontotypen: *Konten in einem beliebigen Organisationsverzeichnis und persönliche Microsoft-Konten*
     (Shifts ist für mehrere Firmen gedacht und meldet über den gemeinsamen Microsoft-Endpunkt an)
   - Umleitungs-URI, Plattform *Web*: `https://<SHIFTS_DOMAIN>/v1/auth/microsoft/callback`
2. Unter *Zertifikate & Geheimnisse* einen geheimen Clientschlüssel anlegen.
3. In `shifts.env` eintragen: `SHIFTS_MICROSOFT_CLIENT_ID` (Anwendungs-ID) und
   `SHIFTS_MICROSOFT_CLIENT_SECRET` (Wert des Schlüssels), dann `sudo ./infra/install.sh`
   und `sudo systemctl restart shifts-api`.

Ein Microsoft-Konto wird nie anhand der E-Mail-Adresse mit einem Shifts-Konto verbunden, sondern
nur, wenn jemand eine Einladung mit Microsoft annimmt oder es angemeldet unter „Mein Konto“ verbindet.

## Nützliche Befehle

| Befehl | Wozu |
|---|---|
| `sudo shifts-deploy` | neuesten Stand von `main` ausrollen |
| `sudo shifts-admin` | Hilfe: System-Admins, Passwort-Links, Firmen |
| `journalctl -u shifts-api -f` | Protokoll der API (wird nach 14 Tagen gelöscht) |
| `sudo systemctl start shifts-db-backup` | Sicherung sofort anlegen |
| `curl -s localhost/v1/health` | läuft die API? |
