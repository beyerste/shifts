#!/usr/bin/env bash
# Rollt Shifts aus: holt den neuen Stand von GitHub, testet und baut API und Webseite und startet die API neu.
# Installiert von infra/install.sh als /usr/local/sbin/shifts-deploy. Aufruf: sudo shifts-deploy
# Welchen Stand es holt, steht auf der Seite „Update“: Zweig (Standard) oder letzte Version (GitHub-Release).
set -euo pipefail

APP_DIR=/opt/shifts
WEB_DIR=/var/www/shifts
# Auswahl der Seite „Update“ (server/src/updates/updates.ts)
SOURCE_FILE=/var/lib/shifts-api/update-quelle

fail() { echo "Fehler: $*" >&2; exit 1; }

# ---- als root: nur Einstellungen lesen und den Dienst neu starten ------------------------------------

deploy_as_root() {
  # Nie zwei gleichzeitig, auch nicht von Hand neben dem Button der Seite
  exec 9>/run/shifts-deploy.lock
  flock -n 9 || fail "Es läuft schon ein Update."
  # shellcheck disable=SC1091
  source /etc/shifts/shifts.env
  local base_url
  if [[ -n ${SHIFTS_DOMAIN:-} ]]; then base_url=https://$SHIFTS_DOMAIN; else base_url=http://$SHIFTS_WEB_IP; fi
  # Git, npm und die Tests laufen als Benutzer "shifts", nicht als root
  runuser -u shifts -- env HOME=/var/lib/shifts \
    SHIFTS_REPO="${SHIFTS_REPO:-git@github.com:beyerste/shifts.git}" SHIFTS_BRANCH="${SHIFTS_BRANCH:-main}" "$0"
  echo "Webseite veröffentlicht: $base_url"
  systemctl restart shifts-api
  for _ in $(seq 1 30); do
    if curl -fsS -m 2 -o /dev/null http://127.0.0.1:8080/v1/health 2>/dev/null; then
      echo "API läuft: $base_url/v1/health"
      return
    fi
    sleep 1
  done
  fail "Die API antwortet nicht. Protokoll: journalctl -u shifts-api -n 50"
}

# ---- als shifts: holen, testen, bauen ----------------------------------------------------------------

read_source() {
  SOURCE=main
  if [[ -f $SOURCE_FILE && $(head -c 16 "$SOURCE_FILE") == version ]]; then SOURCE=version; fi
}

# Setzt RELEASE auf den Tag des letzten GitHub-Releases (ohne Entwürfe und Vorabversionen), leer = noch keins.
# Dieselbe Abfrage wie auf der Seite „Update“, damit Hinweis und Update zusammenpassen.
latest_release() {
  local slug=${SHIFTS_REPO%/} answer status
  slug=${slug%.git}
  [[ $slug =~ github\.com[:/]([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)$ ]] || fail "SHIFTS_REPO ist kein GitHub-Repo, die Quelle Letzte Version geht damit nicht."
  answer=$(curl -sS -m 20 -w '\n%{http_code}' -H 'Accept: application/vnd.github+json' -A shifts \
    "https://api.github.com/repos/${BASH_REMATCH[1]}/releases/latest") || fail "GitHub ist nicht erreichbar."
  status=${answer##*$'\n'}
  RELEASE=
  case $status in
    200) RELEASE=$(node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).tag_name' <<<"${answer%$'\n'*}") ;;
    404) return 0 ;;
    *) fail "GitHub antwortet auf die Frage nach der letzten Version mit Fehler $status." ;;
  esac
  [[ $RELEASE =~ ^[A-Za-z0-9][A-Za-z0-9._/-]*$ ]] || fail "Unerwarteter Name der letzten Version."
}

# Setzt TARGET auf den Commit, der installiert werden soll, oder auf HEAD, wenn alles bleibt, wie es ist.
# Nie auf einen älteren Stand zurück: Die Datenbank ist schon weiter. FRESH=true: gerade erst geklont.
choose_target() {
  local name
  if [[ $SOURCE == version ]]; then
    latest_release
    if [[ -z $RELEASE ]]; then
      echo "Auf GitHub ist noch keine Version veröffentlicht, der Code bleibt unverändert."
      TARGET=HEAD
      return
    fi
    name="Version $RELEASE"
    git fetch --quiet origin "refs/tags/$RELEASE"
  else
    name="Zweig $SHIFTS_BRANCH"
    git fetch --quiet --prune origin "$SHIFTS_BRANCH"
  fi
  TARGET=$(git rev-parse --verify --quiet 'FETCH_HEAD^{commit}')
  echo "Quelle: $name"
  if [[ $FRESH == true || $TARGET == "$(git rev-parse HEAD)" ]]; then
    return
  elif git merge-base --is-ancestor "$TARGET" HEAD; then
    echo "Der installierte Stand ist schon neuer, der Code bleibt unverändert."
    TARGET=HEAD
  elif ! git merge-base --is-ancestor HEAD "$TARGET"; then
    fail "Der installierte Stand enthält Änderungen, die es in der Quelle ($name) nicht gibt. Verwerfen und dann erneut ausrollen: sudo -u shifts git -C $APP_DIR reset --hard $TARGET"
  fi
}

# Scheitern Tests oder Bau, läuft die API mit dem alten Stand weiter. Den Code deshalb auch zurücksetzen, sonst
# startete sie beim nächsten Neustart des Servers mit dem ungeprüften. Die Datenbank ändert erst die neue API.
restore_old() {
  local code=$?
  trap - EXIT
  if [[ $code -ne 0 && $(git -C "$APP_DIR" rev-parse HEAD) != "$OLD" ]]; then
    echo "Nicht veröffentlicht, zurück auf den bisherigen Stand ${OLD:0:7}." >&2
    git -C "$APP_DIR" reset --quiet --hard "$OLD"
    (cd "$APP_DIR/server" && npm ci --omit=dev --no-audit --no-fund) || true
  fi
  exit "$code"
}

build_as_shifts() {
  cd "$APP_DIR"
  FRESH=false
  if [[ ! -d .git ]]; then
    git clone --quiet --branch "$SHIFTS_BRANCH" "$SHIFTS_REPO" .
    FRESH=true
  fi
  read_source
  OLD=$(git rev-parse HEAD)
  choose_target
  trap restore_old EXIT
  git reset --quiet --hard "$TARGET"
  echo "Stand: $(git log -1 --format='%h %s (%cd)' --date=format:'%d.%m.%Y %H:%M')"
  if ! git diff --quiet "$OLD" HEAD -- infra; then
    echo "Hinweis: Unter infra/ hat sich etwas geändert. Bitte im eigenen Checkout (z. B. ~/shifts) einmal ausführen: git pull && sudo ./infra/install.sh"
  fi

  # API: Abhängigkeiten und Tests ohne Datenbank (Planregeln)
  (cd server && npm ci --omit=dev --no-audit --no-fund && node --test test/plan.test.ts)

  cd web
  npm ci --no-audit --no-fund
  npx vitest run
  npm run build
  rsync -a --delete dist/ "$WEB_DIR/"
}

main() {
  case $(id -un) in
    root) deploy_as_root ;;
    shifts)
      [[ -n ${SHIFTS_REPO:-} && -n ${SHIFTS_BRANCH:-} ]] || fail "Bitte mit sudo aufrufen: sudo shifts-deploy"
      build_as_shifts
      ;;
    *) fail "Bitte mit sudo aufrufen: sudo shifts-deploy" ;;
  esac
}

# Beim Einbinden per "source" (Tests) nur die Funktionen laden
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  main
  exit
fi
