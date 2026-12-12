# Gemeinsame Dateien für Webseite und Apps

- `localization/de.json`, `localization/en.json`: alle Texte der Oberfläche. Die Webseite liest sie
  direkt; die Apps übernehmen sie beim Bauen. Neue Texte immer in beiden Dateien anlegen
  (ein Test in `web/tests` prüft, dass beide dieselben Schlüssel und Platzhalter haben).
  Fehlermeldungen der API stehen unter `error.<code>`.
- `api/openapi.yaml`: Beschreibung der API (Pfade, Felder, Fehlercodes) als Grundlage für die Apps.
