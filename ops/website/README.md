# Cinder website deployment

GitHub Actions uses its job token to update site-dist. This orphan branch holds
only generated public files. The server fetches that branch with a dedicated
read-only repository deploy key. The key can read the entire private repository.
Keep it outside the web root and never give it write access. No runner needs
SSH access to the server. No source from the repository runs on the server.

## Installing on the origin

Use the existing Cinder HTTPS virtual host. Preserve its TLS policy, security
headers, read-only methods and separate /maps/ handler. Install Git, curl,
OpenSSH client and Python 3.10 or later. Run as root from this directory on
Ubuntu. Install verified GitHub host keys in /etc/cinder-web-known-hosts first.

```sh
useradd --system --home-dir /var/lib/cinder-web --create-home --shell /usr/sbin/nologin cinder-web
chmod 700 /var/lib/cinder-web
install -d -o cinder-web -g cinder-web -m 755 /srv/cinder/website /srv/cinder/website/releases
sudo -u cinder-web git init --bare /var/lib/cinder-web/repo.git
sudo -u cinder-web ssh-keygen -q -t ed25519 -N '' -C cinder-site-read -f /var/lib/cinder-web/github
cat /var/lib/cinder-web/github.pub
```

Register only the public key in the Cinder repository under Settings → Deploy
keys. Leave write access unchecked. For rotation generate a second key pair
under a fresh name, register the new public key, stop the timer, wait for the
service to finish and swap the pair. Start the service and check its result
before removing the old deploy key and restarting the timer.

```sh
install -D -m 644 deploy.py /usr/local/libexec/cinder-web.py
install -m 644 cinder-web.service cinder-web.timer /etc/systemd/system/
install -m 644 location.conf /etc/nginx/snippets/cinder-website.conf
systemctl daemon-reload
```

Replace only the fallback location in the Cinder server block with
`include snippets/cinder-website.conf;`. Check `nginx -t`, reload nginx, then run
`systemctl start cinder-web.service` and `systemctl enable --now cinder-web.timer`.
Changes to these privileged host files require a separate installation.

## Changing the website check interval

The website timer waits ten minutes after each run finishes. This limits
idle SSH fetches to about six per hour. The Discord feed timer is separate.
The Website workflow allows 15 minutes for the public digest to change.
That covers the timer interval and a service run on either side of it.

Merge the workflow change before updating an existing host. On the origin,
run these commands as root from this directory after the current website
deployment finishes. The timer file is installed separately from site-dist.

```sh
install -m 644 cinder-web.timer /etc/systemd/system/cinder-web.timer
systemctl daemon-reload
systemctl restart cinder-web.timer
systemctl list-timers cinder-web.timer
```

Check the next run time after the service finishes. To revert the interval,
install the previous timer file and repeat the reload and restart.

## Troubleshooting and rollback

1. Check the Website run, `systemctl list-timers cinder-web.timer` and
   `journalctl -u cinder-web.service -n 40`. A fetch or validation failure leaves
   the existing release in place. A failed origin check restores the old link.
2. For a bad release that passed checks, stop the timer and wait until the
   service is inactive. Inspect `readlink /srv/cinder/website/current` and
   `ls /srv/cinder/website/releases`. The previous release is retained.
3. In /srv/cinder/website run `ln -s releases/PREVIOUS_SHA rollback` with the
   previous directory name and `mv -Tf rollback current`. Verify / and
   /maps/index.json over HTTPS.
4. Revert or fix the source on main. Once the workflow updates site-dist,
   start the service and restart the timer. Verify the public build digest.

## Runtime services for Next.js

Run these host services separately from the static release. No CI checkout or
web request executes repository code on the origin. Install the reviewed files
explicitly. Node 24 runs the admin API and Python 3.10+ polls version metadata.

1. Create a system user and group named cinder-feeds with no shell, and create
   /srv/cinder/feeds owned by that account with mode 0755. Install feeds.py as
   /usr/local/libexec/cinder-feeds.py. Install cinder-feeds.service and
   cinder-feeds.timer under /etc/systemd/system.
2. Install website/admin/server.mjs and settings.mjs in the root-owned directory
   /usr/local/libexec/cinder-admin. Install cinder-admin.service. Set
   CINDER_OWNER_ID to the numeric Discord owner ID in /etc/cinder-admin.conf
   (root, 0600). In Discord, register the exact redirect
   https://cinder.inimi.dev/api/auth/callback. Only the identify scope is used.
   The server uses S256 PKCE. No Discord client secret is needed.
3. Run systemctl daemon-reload, then systemctl enable --now cinder-admin.service
   cinder-feeds.timer. Start cinder-feeds.service once. Check /api/site and
   /builds.json on the origin. A logged-out GET to /api/admin should return 401.
4. Keep the existing map and TLS configuration. Replace the server-level
   GET/HEAD guard with the following equivalent that accepts settings writes
   and sign-out only on the indicated endpoints. Include location.conf as
   described above, check nginx -t and reload.

```nginx
set $cinder_request "$request_method:$uri";
if ($cinder_request !~ "^(GET:|HEAD:|POST:/api/(admin|auth/logout)$)") { return 405; }
```

The owner edits presentation at /admin. Settings are public, so do not enter
secrets. The API retains 20 prior revisions in /var/lib/cinder-admin/history.json
across site deployments. Back up this directory. Restarts clear in-memory
sessions. Check journalctl -u cinder-admin -u cinder-feeds.service for errors.
