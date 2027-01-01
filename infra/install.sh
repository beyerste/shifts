#!/usr/bin/env bash
# Shifts – Einrichtung eines Servers, je nach SHIFTS_ROLES in /etc/shifts/shifts.env:
#   db   PostgreSQL (Version aus Ubuntu), tägliche Sicherung
#   web  Caddy (Webseite, /v1 → API), Node.js 26 LTS, Dienst shifts-api, shifts-deploy, shifts-admin
# Alles auf einem Server: SHIFTS_ROLES="web db". Getrennt: erst den Datenbank-Server, dann den Web-Server.
# Aufruf: sudo ./infra/install.sh   (mehrfach ausführbar, z. B. nach einer Änderung an shifts.env)
source "$(dirname "$0")/common.sh"
require_root
load_env

if [[ $ROLE_WEB == true ]]; then HOST=shifts; else HOST=shifts-db; fi
base_setup "${SHIFTS_HOSTNAME:-$HOST}"

if ! id shifts &>/dev/null; then
  useradd --system --create-home --home-dir /var/lib/shifts --shell /usr/sbin/nologin shifts
fi

# ---------------------------------------------------------------------------------------------------
if [[ $ROLE_DB == true ]]; then
  PG_VERSION=$(apt-cache depends postgresql 2>/dev/null | grep -oP 'Depends: postgresql-\K[0-9]+' | head -1)
  [[ -n $PG_VERSION ]] || die "Kein PostgreSQL in den Paketquellen gefunden (apt-get update gelaufen?)."
  log "PostgreSQL $PG_VERSION installieren"
  apt-get -y install "postgresql-$PG_VERSION"
  PG_CONF_DIR=/etc/postgresql/$PG_VERSION/main

  if [[ $DB_LOCAL == true ]]; then
    LISTEN=localhost
  else
    LISTEN="localhost,$SHIFTS_DB_IP"
  fi
  cat >"$PG_CONF_DIR/conf.d/shifts.conf" <<EOF
# Shifts – erzeugt von infra/install.sh
listen_addresses = '$LISTEN'
shared_buffers = 1GB
effective_cache_size = 3GB
maintenance_work_mem = 256MB
work_mem = 16MB
random_page_cost = 1.1
max_connections = 100
password_encryption = scram-sha-256
EOF

  # Gleicher Rechner: Die API läuft als Benutzer "shifts" und meldet sich über den Socket ohne Passwort an
  # (peer, Standard in Ubuntu). Getrennt: nur vom Web-Server, nur verschlüsselt, nur mit Passwort.
  HBA=$PG_CONF_DIR/pg_hba.conf
  sed -i '/# shifts-begin/,/# shifts-end/d' "$HBA"
  if [[ $DB_LOCAL == false ]]; then
    cat >>"$HBA" <<EOF
# shifts-begin
hostssl $SHIFTS_DB_NAME $SHIFTS_DB_USER $SHIFTS_WEB_IP/32 scram-sha-256
# shifts-end
EOF
  fi
  systemctl restart postgresql

  log "Rolle und Datenbank $SHIFTS_DB_NAME anlegen"
  if [[ -z $(runuser -u postgres -- psql -tAc "SELECT 1 FROM pg_roles WHERE rolname = '$SHIFTS_DB_USER'") ]]; then
    runuser -u postgres -- psql -v ON_ERROR_STOP=1 -c "CREATE ROLE \"$SHIFTS_DB_USER\" LOGIN"
  fi
  if [[ -n ${SHIFTS_DB_PASSWORD:-} ]]; then
    runuser -u postgres -- psql -v ON_ERROR_STOP=1 -v pw="$SHIFTS_DB_PASSWORD" <<SQL
ALTER ROLE "$SHIFTS_DB_USER" WITH LOGIN PASSWORD :'pw';
SQL
  fi
  if [[ -z $(runuser -u postgres -- psql -tAc "SELECT 1 FROM pg_database WHERE datname = '$SHIFTS_DB_NAME'") ]]; then
    runuser -u postgres -- createdb -O "$SHIFTS_DB_USER" "$SHIFTS_DB_NAME"
  fi

  log "Tägliche Sicherung (03:30 Uhr, 14 Tage aufbewahrt)"
  install -d -o postgres -g postgres -m 0750 /var/backups/shifts
  cat >/usr/local/sbin/shifts-db-backup <<EOF
#!/usr/bin/env bash
set -euo pipefail
file=/var/backups/shifts/$SHIFTS_DB_NAME-\$(date +%F).dump
pg_dump -Fc -f "\$file.tmp" "$SHIFTS_DB_NAME"
mv "\$file.tmp" "\$file"
find /var/backups/shifts -name '*.dump' -mtime +14 -delete
EOF
  chmod 0755 /usr/local/sbin/shifts-db-backup
  cat >/etc/systemd/system/shifts-db-backup.service <<'EOF'
[Unit]
Description=Shifts: Sicherung der Datenbank

[Service]
Type=oneshot
User=postgres
ExecStart=/usr/local/sbin/shifts-db-backup
EOF
  cat >/etc/systemd/system/shifts-db-backup.timer <<'EOF'
[Unit]
Description=Shifts: tägliche Sicherung der Datenbank

[Timer]
OnCalendar=*-*-* 03:30:00
Persistent=true

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable --now shifts-db-backup.timer

  if [[ $DB_LOCAL == false ]]; then
    log "Firewall: PostgreSQL nur vom Web-Server ($SHIFTS_WEB_IP)"
    ufw allow from "$SHIFTS_WEB_IP" to any port 5432 proto tcp comment 'PostgreSQL vom Shifts-Web-Server'
  fi
fi

# ---------------------------------------------------------------------------------------------------
if [[ $ROLE_WEB == true ]]; then
  log "Paketquellen für Node.js 26 (LTS) und Caddy einrichten"
  apt-get -y install git gnupg openssh-client postgresql-client
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_26.x nodistro main" >/etc/apt/sources.list.d/nodesource.list
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/caddy.gpg
  echo "deb [signed-by=/etc/apt/keyrings/caddy.gpg] https://dl.cloudsmith.io/public/caddy/stable/deb/debian any-version main" >/etc/apt/sources.list.d/caddy.list
  apt-get update
  apt-get -y install nodejs caddy

  log "Deploy-Schlüssel für GitHub (nur Lesen)"
  install -d -o shifts -g shifts -m 0700 /var/lib/shifts/.ssh
  if [[ ! -f /var/lib/shifts/.ssh/id_ed25519 ]]; then
    runuser -u shifts -- ssh-keygen -q -t ed25519 -N '' -C 'shifts deploy' -f /var/lib/shifts/.ssh/id_ed25519
  fi
  # Veröffentlichter Host-Schlüssel von GitHub (docs.github.com: "GitHub's SSH key fingerprints")
  echo 'github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl' >/var/lib/shifts/.ssh/known_hosts
  chown shifts:shifts /var/lib/shifts/.ssh/known_hosts
  install -d -o shifts -g shifts /opt/shifts /var/www/shifts

  if [[ -n ${SHIFTS_DOMAIN:-} ]]; then BASE_URL=https://$SHIFTS_DOMAIN; else BASE_URL=http://$SHIFTS_WEB_IP; fi
  TRUSTED_PROXIES=${SHIFTS_TRUSTED_PROXIES:-private_ranges}

  log "shifts-deploy und shifts-update anlegen"
  # Kopien, die root gehören: /opt/shifts gehört "shifts", von dort soll der Update-Dienst nichts als root ausführen
  install -m 0755 "$INFRA_DIR/deploy.sh" /usr/local/sbin/shifts-deploy
  install -m 0755 "$INFRA_DIR/update.sh" /usr/local/sbin/shifts-update

  log "Shifts-API einrichten (Dienst shifts-api)"
  if [[ ! -f /etc/shifts/api.env ]]; then
    (umask 077 && echo "SHIFTS_JWT_SECRET=$(openssl rand -hex 32)" >/etc/shifts/api.env)
  fi
  chmod 0600 /etc/shifts/api.env
  chmod 0640 "$SHIFTS_ENV_FILE"

  if [[ $DB_LOCAL == false ]]; then
    # Zertifikat des Datenbank-Servers hinterlegen: Die API prüft damit, dass sie wirklich mit ihm spricht.
    # Neu holen: sudo rm /etc/shifts/db-server.pem, dann dieses Skript erneut.
    DB_CA=/etc/shifts/db-server.pem
    if [[ ! -s $DB_CA ]]; then
      if cert=$(openssl s_client -starttls postgres -connect "$SHIFTS_DB_IP:5432" </dev/null 2>/dev/null | openssl x509 2>/dev/null) && [[ -n $cert ]]; then
        printf '%s\n' "$cert" >"$DB_CA.tmp" && chmod 0644 "$DB_CA.tmp" && mv "$DB_CA.tmp" "$DB_CA"
        echo "Zertifikat des Datenbank-Servers gespeichert: $DB_CA"
      else
        warn "Zertifikat des Datenbank-Servers ($SHIFTS_DB_IP:5432) nicht erreichbar – die API verbindet sich verschlüsselt, aber ohne Prüfung. Später dieses Skript erneut ausführen."
      fi
    fi
    [[ -s $DB_CA ]] && echo "Fingerabdruck Datenbank-Server: $(openssl x509 -in "$DB_CA" -noout -fingerprint -sha256 | cut -d= -f2)"
  fi

  cat >/etc/systemd/system/shifts-api.service <<'EOF'
[Unit]
Description=Shifts-API
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
User=shifts
Group=shifts
WorkingDirectory=/opt/shifts/server
EnvironmentFile=/etc/shifts/shifts.env
EnvironmentFile=/etc/shifts/api.env
Environment=NODE_ENV=production
Environment=SHIFTS_API_HOST=127.0.0.1
Environment=SHIFTS_API_PORT=8080
ExecStart=/usr/bin/node src/main.ts
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
# /var/lib/shifts-api: einziges Verzeichnis, in das die API schreiben darf (Auswahl und Anforderung für Updates)
StateDirectory=shifts-api
StateDirectoryMode=0750
# Passwortprüfungen brauchen höchstens ~256 MB; läuft die API voll, startet nur sie neu.
MemoryMax=1G

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable shifts-api
  if [[ -f /opt/shifts/server/src/main.ts && -d /opt/shifts/server/node_modules ]]; then
    systemctl restart shifts-api
  fi

  log "Update-Button der Webseite einrichten (shifts-update.path)"
  # Die API hat keine Root-Rechte. Sie legt nur eine leere Datei an; systemd startet dann das feste Skript als root.
  cat >/etc/systemd/system/shifts-update.service <<'EOF'
[Unit]
Description=Shifts: Update über die Webseite
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/shifts-update
TimeoutStartSec=30min
EOF
  cat >/etc/systemd/system/shifts-update.path <<'EOF'
[Unit]
Description=Shifts: wartet auf den Update-Button der Webseite

[Path]
PathExists=/var/lib/shifts-api/update-anfordern
Unit=shifts-update.service

[Install]
WantedBy=multi-user.target
EOF
  # Eine liegengebliebene Anforderung soll beim Einschalten kein Update auslösen
  rm -rf /var/lib/shifts-api/update-anfordern
  systemctl daemon-reload
  systemctl enable shifts-update.path
  systemctl restart shifts-update.path

  log "shifts-admin anlegen"
  cat >/usr/local/sbin/shifts-admin <<'EOF'
#!/usr/bin/env bash
# Shifts-Verwaltung, z. B. den ersten System-Admin anlegen:
#   sudo shifts-admin systemadmin anna@example.de "Anna Muster"
set -euo pipefail
[[ $EUID -eq 0 ]] || exec sudo "$0" "$@"
set -a
source /etc/shifts/shifts.env
source /etc/shifts/api.env
set +a
cd /opt/shifts/server
exec runuser -u shifts -- /usr/bin/node src/cli.ts "$@"
EOF
  chmod 0755 /usr/local/sbin/shifts-admin

  log "Caddy einrichten"
  # Microsoft-Anmeldung: Die Webseite leitet per Skript zu login.microsoftonline.com weiter (kein Formular)
  CSP="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
  cat >/etc/caddy/Caddyfile <<EOF
# Shifts – erzeugt von infra/install.sh
{
	# Kein eigenes HTTPS: Das macht der Proxy davor.
	auto_https off
	servers {
		trusted_proxies static $TRUSTED_PROXIES
	}
}

:80 {
	encode zstd gzip

	handle /v1/* {
		reverse_proxy 127.0.0.1:8080 {
			header_up X-Forwarded-For {client_ip}
		}
	}

	handle {
		root * /var/www/shifts
		@assets path /assets/*
		header @assets Cache-Control "public, max-age=31536000, immutable"
		@fresh not path /assets/*
		header @fresh Cache-Control "no-cache"
		try_files {path} /index.html
		file_server
	}

	header {
		X-Content-Type-Options nosniff
		Referrer-Policy strict-origin-when-cross-origin
		Content-Security-Policy "$CSP"
		X-Frame-Options DENY
		Permissions-Policy "geolocation=(), camera=(), microphone=(), payment=(), usb=()"
		-Server
	}
	@https header X-Forwarded-Proto https
	header @https Strict-Transport-Security "max-age=31536000"
}
EOF
  caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
  systemctl enable caddy
  systemctl reload-or-restart caddy

  log "Systemprotokoll nach 14 Tagen löschen (IP-Adressen im API-Protokoll)"
  mkdir -p /etc/systemd/journald.conf.d
  cat >/etc/systemd/journald.conf.d/shifts.conf <<'EOF'
# Shifts – erzeugt von infra/install.sh
[Journal]
MaxRetentionSec=14day
EOF
  systemctl restart systemd-journald

  log "Firewall: Webseite für alle (80)"
  ufw allow 80/tcp comment 'HTTP'
fi

firewall_enable

log "Fertig"
if [[ $ROLE_WEB == true ]]; then
  cat <<EOF

Noch drei Schritte von Hand:

1. Diesen Schlüssel auf GitHub eintragen:
   Repo beyerste/shifts -> Settings -> Deploy keys -> Add deploy key
   Titel: shifts-web, "Allow write access" NICHT anhaken.

$(cat /var/lib/shifts/.ssh/id_ed25519.pub)

2. Ersten Stand ausrollen:  sudo shifts-deploy
   Danach ist die Seite unter $BASE_URL erreichbar, die API unter $BASE_URL/v1/health.

3. Ersten System-Admin anlegen:  sudo shifts-admin systemadmin <deine E-Mail> "<Dein Name>"
   Der Befehl zeigt einen Link, mit dem du dein Passwort festlegst.
EOF
else
  cat <<EOF

Fingerabdruck des TLS-Zertifikats (muss zu dem passen, den install.sh auf dem Web-Server zeigt):
  $(openssl x509 -in "$(runuser -u postgres -- psql -tAc 'SHOW ssl_cert_file')" -noout -fingerprint -sha256 | cut -d= -f2)
EOF
fi
