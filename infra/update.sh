#!/usr/bin/env bash
# Startet shifts-deploy für den Button „Jetzt aktualisieren“ und schreibt das Protokoll für die Seite „Update“.
# Installiert von infra/install.sh als /usr/local/sbin/shifts-update, läuft als root über shifts-update.service.
# Nichts hier hängt vom Inhalt der Anforderungsdatei ab, und alles, was root ausführt, gehört root.
set -euo pipefail

REQUEST_FILE=${REQUEST_FILE:-/var/lib/shifts-api/update-anfordern}
# Nicht im Datenverzeichnis: Dort könnte die API einen Link unterschieben, dem root beim Schreiben folgt
LOG_FILE=${LOG_FILE:-/var/log/shifts-update.log}
DEPLOY=${DEPLOY:-/usr/local/sbin/shifts-deploy}

umask 022
exec >"$LOG_FILE" 2>&1
trap 'echo "== Beendet: $?"' EXIT
trap 'exit 143' TERM
# Erst nach dem Leeren des Protokolls, sonst zeigt die Seite kurz das Ergebnis des letzten Laufs
rm -rf -- "$REQUEST_FILE"
echo "Update gestartet"
"$DEPLOY"
