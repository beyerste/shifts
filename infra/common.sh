#!/usr/bin/env bash
# Gemeinsame Funktionen für infra/install.sh. Wird per "source" eingebunden.
set -euo pipefail

SHIFTS_ENV_FILE=${SHIFTS_ENV_FILE:-/etc/shifts/shifts.env}
INFRA_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

log() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m!!  %s\033[0m\n' "$*" >&2; }
die() { printf '\033[1;31mFehler: %s\033[0m\n' "$*" >&2; exit 1; }

require_root() {
  [[ $EUID -eq 0 ]] || die "Bitte mit sudo ausführen: sudo $0"
}

load_env() {
  if [[ ! -f $SHIFTS_ENV_FILE ]]; then
    install -d -m 0750 "$(dirname "$SHIFTS_ENV_FILE")"
    install -m 0640 "$INFRA_DIR/shifts.env.example" "$SHIFTS_ENV_FILE"
    die "$SHIFTS_ENV_FILE wurde aus der Vorlage angelegt. Bitte ausfüllen und das Skript erneut starten."
  fi
  set -a
  # shellcheck disable=SC1090
  source "$SHIFTS_ENV_FILE"
  set +a
  local v
  for v in SHIFTS_ROLES SHIFTS_ADMIN_NET SHIFTS_WEB_IP SHIFTS_DB_IP; do
    [[ -n ${!v:-} ]] || die "$v ist in $SHIFTS_ENV_FILE nicht gesetzt."
  done
  SHIFTS_DB_NAME=${SHIFTS_DB_NAME:-shifts}
  SHIFTS_DB_USER=${SHIFTS_DB_USER:-shifts}
  ROLE_WEB=false
  ROLE_DB=false
  for r in $SHIFTS_ROLES; do
    case $r in
      web) ROLE_WEB=true ;;
      db) ROLE_DB=true ;;
      *) die "Unbekannte Rolle in SHIFTS_ROLES: $r (erlaubt: web, db)" ;;
    esac
  done
  # Datenbank auf demselben Rechner wie die API?
  if [[ $ROLE_WEB == true && $ROLE_DB == true ]]; then
    DB_LOCAL=true
  else
    DB_LOCAL=false
    [[ -n ${SHIFTS_DB_PASSWORD:-} ]] || die "Getrennte Server: SHIFTS_DB_PASSWORD ist in $SHIFTS_ENV_FILE leer."
  fi
}

# Bricht ab, wenn eine bestehende SSH-Verbindung nicht aus SHIFTS_ADMIN_NET kommt.
# Sonst würde die Firewall die eigene Sitzung aussperren.
check_admin_net() {
  ss -Htn state established '( sport = :22 )' | python3 -c '
import ipaddress, sys
net = ipaddress.ip_network(sys.argv[1], strict=False)
bad = set()
for line in sys.stdin:
    peer = line.split()[3].rsplit(":", 1)[0].strip("[]")
    ip = ipaddress.ip_address(peer)
    if getattr(ip, "ipv4_mapped", None):
        ip = ip.ipv4_mapped
    if ip.version != net.version or ip not in net:
        bad.add(str(ip))
if bad:
    sys.exit("SSH-Verbindung von " + ", ".join(sorted(bad)) + " liegt nicht in SHIFTS_ADMIN_NET=" + sys.argv[1]
             + ". Bitte anpassen, sonst sperrt die Firewall dich aus.")
' "$SHIFTS_ADMIN_NET" || die "Abbruch vor dem Einschalten der Firewall."
}

base_setup() {
  local hostname=$1
  log "Grundeinrichtung ($hostname)"
  # shellcheck disable=SC1091
  . /etc/os-release
  if [[ ${ID:-} != ubuntu || ! ${VERSION_ID:-} =~ ^(24|26)\.04$ ]]; then
    warn "Gedacht für Ubuntu 24.04 oder 26.04, hier läuft ${PRETTY_NAME:-unbekannt}. Ich versuche es trotzdem."
  fi
  hostnamectl set-hostname "$hostname"
  timedatectl set-timezone Europe/Berlin
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get -y upgrade
  apt-get -y install ca-certificates curl iproute2 ufw unattended-upgrades qemu-guest-agent python3 rsync openssl
  systemctl enable --now qemu-guest-agent || warn "QEMU Guest Agent läuft nicht (in Proxmox unter Optionen aktivieren)."
  dpkg-reconfigure -f noninteractive unattended-upgrades

  log "Firewall: SSH nur aus $SHIFTS_ADMIN_NET"
  check_admin_net
  ufw default deny incoming
  ufw default allow outgoing
  ufw allow from "$SHIFTS_ADMIN_NET" to any port 22 proto tcp comment 'SSH Admin'
}

firewall_enable() {
  ufw --force enable
  ufw status verbose
}
