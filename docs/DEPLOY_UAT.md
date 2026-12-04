# UAT deployment runbook (Ubuntu 24.04 VM)

Single-server deployment: Node.js app (systemd) behind nginx with HTTPS, YAML data on the VM's disk.
Users and email links use the DNS name **`rts.greatlakes.edu.in`**. `SERVER_IP` below is only for SSH/admin
access to the VM; never put the IP in `APP_BASE_URL`.

## Layout
| What | Where |
|---|---|
| App code | `/opt/rts/app` (owned by service user `rts`) |
| Settings | `/opt/rts/app/.env.local` (mode 600, never committed) |
| Data (durable) | `/var/lib/rts/data` |
| Backups | `/var/backups/rts` (copy off the server regularly) |
| Service | `systemctl status rts`, logs `journalctl -u rts -f` |
| Web | nginx :443 → `127.0.0.1:3000`; :80 redirects to HTTPS |
| Auto-update | `rts-update.timer` runs `/usr/local/sbin/rts-update` every 5 min (§11); logs `journalctl -u rts-update` |

## 0. Connect
VPN → `ssh ubuntuadmin@SERVER_IP` (PuTTY: Host = SERVER_IP, port 22). If `sudo` is refused, use `su -`
(root password) and run the commands without `sudo`.

## 1. System packages and Node.js 22
```bash
sudo apt-get update && sudo apt-get -y upgrade
sudo apt-get install -y git nginx openssl ufw curl ca-certificates
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
node -v   # v22.x
```
If downloads time out, the server needs internet access (or the college HTTP proxy configured) — ask IT.

## 2. Service user and folders
```bash
sudo useradd --system --create-home --home-dir /opt/rts --shell /bin/bash rts
sudo mkdir -p /var/lib/rts/data /var/backups/rts
sudo chown -R rts:rts /var/lib/rts /var/backups/rts
sudo chmod 750 /var/lib/rts /var/lib/rts/data
```

## 3. Get the code
**Option A — read-only deploy key (recommended; required for automatic updates, §11):**
```bash
sudo -u rts ssh-keygen -t ed25519 -N "" -f /opt/rts/.ssh/id_ed25519 -C "rts-uat-server"
sudo -u rts cat /opt/rts/.ssh/id_ed25519.pub
```
GitHub → repository → Settings → Deploy keys → Add deploy key → paste, leave "Allow write access" **off**. Then:
```bash
sudo -u rts git clone git@github.com:vivigitty/GLfaculty.git /opt/rts/app
```
If port 22 to GitHub is blocked, use `ssh://git@ssh.github.com:443/vivigitty/GLfaculty.git`.

**Option B — no GitHub access from the server:** download the ZIP (GitHub → Code → Download ZIP) on your
laptop, upload it with WinSCP to `/tmp`, then:
```bash
sudo apt-get install -y unzip
sudo unzip /tmp/GLfaculty-main.zip -d /opt/rts && sudo mv /opt/rts/GLfaculty-main /opt/rts/app && sudo chown -R rts:rts /opt/rts/app
```

## 4. Settings (`.env.local`)
Generate the session secret and the Admin password hash:
```bash
openssl rand -hex 32
```
```bash
cd /opt/rts/app && sudo -u rts npm ci
```
```bash
cd /opt/rts/app && sudo -u rts npm run hash-password -- "a-long-admin-password"
```
```bash
cd /opt/rts/app && sudo -u rts npm run hash-password -- "a-long-research-team-password" research
```
Create the file:
```bash
sudo -u rts nano /opt/rts/app/.env.local
```
```
DATA_DIR=/var/lib/rts/data
ALLOW_EPHEMERAL_DATA_DIR=false
ADMIN_LOGIN_USERNAME=admin
ADMIN_LOGIN_PASSWORD_HASH=<paste the whole value printed by hash-password, including the \$ signs>
RESEARCH_LOGIN_USERNAME=research
RESEARCH_LOGIN_PASSWORD_HASH=<the second hash-password value>
# Optional Research "Forgot password?" — the Research team's own mail account (see §4a)
RESEARCH_SMTP_HOST=
RESEARCH_SMTP_PORT=587
RESEARCH_SMTP_USER=
RESEARCH_SMTP_PASSWORD=
RESEARCH_EMAIL_FROM=
RESEARCH_RECOVERY_EMAIL=
SESSION_SECRET=<paste the openssl output>
SESSION_TTL_MINUTES=120
APP_BASE_URL=https://rts.greatlakes.edu.in
EMAIL_PROVIDER=smtp
EMAIL_FROM="RTS Office <rts-office@your-college.edu>"
ADMIN_NOTIFY_EMAIL=rts-office@your-college.edu
RESEARCH_NOTIFY_EMAIL=<optional: Research team address>
SMTP_HOST=<college SMTP host, or smtp.gmail.com>
SMTP_PORT=587
SMTP_USER=<SMTP user>
SMTP_PASSWORD=<SMTP / app password>
EMAIL_WEBHOOK_SECRET=
```
```bash
sudo chmod 600 /opt/rts/app/.env.local
```
Email notes: access codes are **emailed** and shown to the Admin only if sending fails, so UAT needs working
SMTP. Until SMTP is ready you may set `EMAIL_PROVIDER=outbox`; messages (including codes) are then written
to `/var/lib/rts/data/outbox/*.eml` and must be read on the server — use only with test faculty records.

### 4a. Research password reset by email (optional)

The Admin verifies Teaching and Service; the Research team is accountable for Research. So the Research
login has its own **Forgot the Research password?** link, and the Admin has no way to reset it from the
portal. The link is emailed through the Research team's own mail account, not the Admin's `SMTP_*`
settings:

- `RESEARCH_SMTP_HOST`, `RESEARCH_SMTP_PORT`, `RESEARCH_SMTP_USER`, `RESEARCH_SMTP_PASSWORD`: the Research
  team's mailbox (e.g. an app password for a shared Research mailbox). Ask the Research team to type
  these in themselves if they should not be known to the Admin.
- `RESEARCH_RECOVERY_EMAIL`: where the link goes. If empty, it goes to `RESEARCH_SMTP_USER`.
- `RESEARCH_EMAIL_FROM`: optional sender; defaults to `RESEARCH_SMTP_USER`.

If `RESEARCH_SMTP_HOST` or the recovery address is missing, the link is hidden and the reset page says
reset is not set up. After a reset:

- The new password hash is stored in `/var/lib/rts/data/research-credential/research.yaml` and replaces
  `RESEARCH_LOGIN_PASSWORD_HASH`. Changing the `.env.local` value has **no effect** while that file exists.
- Everyone signed in as Research is signed out, and a "password was changed" email goes to the
  recovery address.
- Admin → Audit shows `RESEARCH_PASSWORD_RESET_REQUESTED` / `RESEARCH_PASSWORD_RESET` (never the link or
  the password).

Links expire after 30 minutes, work once, and a new request cancels the previous link. At most 5 links
are sent per hour.

**Emergency reset on the server** (e.g. the Research mailbox is lost): put a new hash in `.env.local`
as in §4, then remove the stored one so `.env.local` applies again, and restart:
```bash
sudo -u rts rm /var/lib/rts/data/research-credential/research.yaml && sudo systemctl restart rts
```
Anyone with root on the server can do this, so server access must be limited accordingly.

## 5. Build and seed
```bash
cd /opt/rts/app
sudo -u rts npm run build
sudo -u rts NODE_ENV=production npm run seed
```
The seed installs only the policy versions and the academic year; no demo faculty in production mode.

## 6. systemd service
```bash
sudo tee /etc/systemd/system/rts.service >/dev/null <<'EOF'
[Unit]
Description=RTS Faculty Portal
After=network.target

[Service]
Type=simple
User=rts
Group=rts
WorkingDirectory=/opt/rts/app
Environment=NODE_ENV=production
ExecStart=/usr/bin/npm start -- -H 127.0.0.1 -p 3000
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now rts
curl -s http://127.0.0.1:3000/api/health
```

## 7. HTTPS with nginx
Prefer a certificate from college IT for `rts.greatlakes.edu.in` (install it as `/etc/ssl/certs/rts.crt` and
`/etc/ssl/private/rts.key`). For UAT a self-signed certificate for the DNS name works; testers accept the
browser warning once.
```bash
sudo openssl req -x509 -nodes -days 365 -newkey rsa:2048 -keyout /etc/ssl/private/rts.key -out /etc/ssl/certs/rts.crt -subj "/CN=rts.greatlakes.edu.in" -addext "subjectAltName=DNS:rts.greatlakes.edu.in"
```
```bash
sudo tee /etc/nginx/sites-available/rts >/dev/null <<'EOF'
server {
    listen 80 default_server;
    return 301 https://$host$request_uri;
}
server {
    listen 443 ssl default_server;
    ssl_certificate     /etc/ssl/certs/rts.crt;
    ssl_certificate_key /etc/ssl/private/rts.key;
    ssl_protocols TLSv1.2 TLSv1.3;
    client_max_body_size 10m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto https;
        # Overwrite (not append) so clients cannot spoof their IP for login rate limiting.
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_read_timeout 120s;
    }
}
EOF
sudo ln -sf /etc/nginx/sites-available/rts /etc/nginx/sites-enabled/rts
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx
```

## 8. Firewall
Allow SSH **before** enabling the firewall so you are not locked out:
```bash
sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'
sudo ufw enable
sudo ufw status
```

## 9. Backups
```bash
sudo -u rts crontab -e
```
Add:
```
30 1 * * * cd /opt/rts/app && npm run backup -- /var/backups/rts >> /var/backups/rts/backup.log 2>&1
45 1 * * * find /var/backups/rts -maxdepth 1 -type d -name 'rts-backup-*' -mtime +30 -exec rm -rf {} +
```
Ask IT to include `/var/lib/rts` and `/var/backups/rts` in VM backups/snapshots. Test a restore once before
UAT ends (`npm run restore -- <backup folder>`, with the service stopped).

## 10. Smoke test (from a laptop on VPN)
1. `https://rts.greatlakes.edu.in` → accept the certificate warning → Admin tab → sign in.
2. Admin → Academic years: check the year, window dates and policy version.
3. Faculty master → add a tester with an address you can read → Issue code → confirm the email arrives.
4. In another browser (or private window), sign in as that faculty member, fill and submit a record → initial PDF email.
5. As Admin: Start review → Select all → Mark verified → Approve & lock → final PDF email.

## 11. Automatic updates from GitHub (one-time setup)
The server checks GitHub every 5 minutes. When `main` has new commits it:

1. takes a backup,
2. pulls the new code,
3. runs `npm ci` (only when `package-lock.json` changed),
4. builds the app,
5. runs the seed, which only installs new policy versions,
6. restarts the service,
7. checks `/api/health`.

If any step fails, it rolls back to the previous commit and keeps that commit running. It doesn't retry
the failed commit; it waits for the next push. The service is stopped during the build, so each deploy
means 1–3 minutes of downtime.

Prerequisite: the code was cloned with git (§3 Option A). If you used the ZIP (Option B), switch once:
```bash
sudo systemctl stop rts
sudo mv /opt/rts/app /opt/rts/app-zip
sudo -u rts git clone git@github.com:vivigitty/GLfaculty.git /opt/rts/app
sudo cp /opt/rts/app-zip/.env.local /opt/rts/app/.env.local && sudo chown rts:rts /opt/rts/app/.env.local && sudo chmod 600 /opt/rts/app/.env.local
cd /opt/rts/app && sudo -u rts npm ci && sudo -u rts npm run build
sudo systemctl start rts
```
Data lives in `/var/lib/rts/data`, so nothing in the old folder is needed after this. Delete
`/opt/rts/app-zip` once the app works.

Install the updater. The script is installed as a **copy** owned by root, so a push to GitHub never
changes the code that runs as root:
```bash
sudo install -m 755 -o root -g root /opt/rts/app/deploy/rts-update.sh /usr/local/sbin/rts-update
sudo install -m 644 /opt/rts/app/deploy/rts-update.service /opt/rts/app/deploy/rts-update.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now rts-update.timer
```
Check it:
```bash
systemctl list-timers rts-update.timer
```
```bash
sudo systemctl start rts-update && journalctl -u rts-update -n 50 --no-pager
```
The first run says nothing when the server is already up to date.

Repeat the two `install` lines (then `daemon-reload`) only when a release changes a file in `deploy/`.

Pause automatic deploys, for example during a UAT session:
```bash
sudo systemctl stop rts-update.timer
```
Resume with `sudo systemctl start rts-update.timer`.

## 12. Releasing a change
On the development laptop:
1. Run the checks: `npm run typecheck` and `npm test`. Both must pass.
2. Commit and push to `main` (directly, or merge a pull request on GitHub).

Within about 5 minutes the server deploys the change. Follow it with:
```bash
journalctl -u rts-update -f
```
Success ends with `OK: running <commit>`. On failure the log shows the failing step and
`rolled back; running <previous commit>`. Fix the problem, push again, and it is picked up.

To deploy right away instead of waiting for the timer:
```bash
sudo systemctl start rts-update
```
To rebuild and restart even with no new commit:
```bash
sudo /usr/local/sbin/rts-update --force
```

Then do any release-specific steps (§13) as Admin in the browser.

**Manual update** (if the timer isn't installed):
```bash
cd /opt/rts/app
sudo -u rts npm run backup -- /var/backups/rts
sudo -u rts git pull --ff-only
sudo -u rts npm ci
sudo -u rts npm run build
sudo -u rts NODE_ENV=production npm run seed
sudo systemctl restart rts
curl -s http://127.0.0.1:3000/api/health
```

## 13. Release notes and post-deploy steps
### Release 2026-11-29 — FPM paid at a rate; blank teaching rows
**Changes**
1. **FPM teaching earns no T points.** FPM points (FPM hours × the course's points per hour) are paid
   separately at ₹10,000 per FPM point. This is outside the RTS minimum and the progressive formula.
   It is new policy version `2025-26.vUAT`; the rate is editable in Admin → Policy. It is named
   `vUAT` rather than `v3` so it can't clash with a `2025-26.v3` already created in UAT through
   Admin → Policy.
2. **Admin can adjust approved FPM points** separately from R/T/S on the review page. A remark is
   required, the change is audited, and the remark is printed on the final PDF. FPM hours no longer
   count towards the teaching cap; this is an Admin → Policy toggle.
3. **Blank teaching rows** added with "Add 5 / 10 … rows" no longer block submission.

**Before pushing.** This release also contains the Research team login. If UAT's `.env.local` has no
`RESEARCH_LOGIN_PASSWORD_HASH` yet, add it first (§4), or the new version won't start and the
updater rolls back:
```bash
cd /opt/rts/app && sudo -u rts npm run hash-password -- "a-long-research-team-password" research
```
```bash
sudo -u rts nano /opt/rts/app/.env.local
```
Add `RESEARCH_LOGIN_USERNAME=research`, `RESEARCH_LOGIN_PASSWORD_HASH=<value>` and optionally
`RESEARCH_NOTIFY_EMAIL=`.

**After the deploy (Admin, in the browser)**
1. Admin → Policy: check that `2025-26.vUAT` is listed. The deploy log shows `+ policy 2025-26.vUAT installed`.
   Its seed file already excludes FPM from the teaching cap, so there's nothing to toggle.
2. Assign `2025-26.vUAT` to AY 2025-26 (Admin → Academic years / Policy).
   - Drafts move to vUAT automatically.
   - Submitted, under-review and approved records keep the scores of their current version. They are listed under
     Admin → Policy changes and move only when you recompute them. Recomputing **reopens approved
     records and emails each faculty member** their old vs new points, through the real SMTP on UAT.
     Recompute only the test records you want moved.
3. Smoke test:
   - As faculty: add 5 rows, fill one, and enter some FPM hours. Review should show no errors for the
     blank rows. T should exclude FPM, the FPM payable should show separately, and the cap total
     should leave out FPM. Then submit.
   - As Admin: adjust approved FPM (remark required), verify all lines, then Approve & lock. Check the
     final PDF and the Payments sheet / CSV for the FPM columns.

Add a new subsection here for each later release, newest first.

### Release — Research password reset by email
**Without any `.env.local` change** the app starts and works as before: the "Forgot the Research
password?" link is hidden, the reset page says reset is not set up, and the Research login keeps using
`RESEARCH_LOGIN_PASSWORD_HASH`. No data migration.

**To turn it on:**
1. Check that the reset link will point at the server, not localhost. The link is built from `APP_BASE_URL`:
   ```bash
   sudo grep '^APP_BASE_URL=' /opt/rts/app/.env.local
   ```
   It must be the `https://` address people use (`https://rts.greatlakes.edu.in`), never `localhost` or an IP address. If the
   line is missing the app falls back to `http://localhost:3000` and emailed links will not work.
2. Add the `RESEARCH_SMTP_*` and `RESEARCH_RECOVERY_EMAIL` lines (§4a) to `.env.local`.
3. `sudo systemctl restart rts`, then open `/login?role=research` and check the link appears.
4. Request a link and confirm the email arrives at the Research recovery address with an `https://`
   link to the server. Completing it changes the Research password.

### Release — email links use the DNS name
All links in outgoing emails (access codes, submission/approval PDFs, Admin/Research notices, policy
notices, Research password reset) are built from `APP_BASE_URL`. To move them from the IP to the DNS name:
1. Ask IT to point `rts.greatlakes.edu.in` at the server, and check from a laptop on VPN that
   `https://rts.greatlakes.edu.in` opens the portal (install a certificate for that name, §7).
2. Set the line in `/opt/rts/app/.env.local`:
   ```bash
   sudo sed -i 's#^APP_BASE_URL=.*#APP_BASE_URL=https://rts.greatlakes.edu.in#' /opt/rts/app/.env.local
   sudo grep '^APP_BASE_URL=' /opt/rts/app/.env.local
   ```
3. `sudo systemctl restart rts`. Emails sent from then on carry the DNS link; emails already sent keep the
   old link (use Admin resend if someone needs a fresh one).

## Troubleshooting
| Symptom | Check |
|---|---|
| Emailed links point at an IP address or `localhost` | `APP_BASE_URL` in `.env.local` (see "email links use the DNS name"); restart `rts`. |
| Login succeeds but immediately asks to sign in again | You are on `http://`; use `https://` (secure cookies). |
| 502 Bad Gateway | `sudo systemctl status rts`, `journalctl -u rts -n 100` |
| Service exits with "SESSION_SECRET must be at least 32 characters", "ADMIN_LOGIN_PASSWORD_HASH is required" or "RESEARCH_LOGIN_PASSWORD_HASH is required" | `.env.local` values missing or file not readable by `rts` |
| Admin password always rejected | The hash line must be pasted exactly as printed (with `\$`). |
| New `RESEARCH_LOGIN_PASSWORD_HASH` is ignored | A password set by email reset is in force; see §4a "Emergency reset". |
| Research reset email never arrives | Admin → Audit: `RESEARCH_RESET_EMAIL_FAILED` shows the SMTP error code; check the `RESEARCH_SMTP_*` lines. |
| Emails fail | Admin → Email issues shows the SMTP error; check port 587 outbound is allowed from the server. |
| A push was not deployed | `journalctl -u rts-update -n 100`. "local edits to tracked files": someone edited code on the server; see `sudo -u rts git -C /opt/rts/app status`. "cannot fast-forward": history was rewritten on GitHub; ask the developer. A commit that failed once isn't retried; push a fix or run `sudo /usr/local/sbin/rts-update --force`. |
| Deploy log shows `git fetch` permission denied | The deploy key isn't on GitHub, or port 22 is blocked (use the `ssh.github.com:443` URL from §3). |
| `! … already installed with different content` in the deploy log | A policy file for an installed version was edited. Versions are immutable: change values in Admin → Policy, or add a new version file. |
