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
