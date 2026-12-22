# Changing the map signing key

This is a planned rotation with a trustworthy old key. If a key might be compromised, stop publication, alert Inimi and start incident response. Do not roll back to that key. The release manifest has a separate signing procedure in the [release checklist](release-rehearsal.md).

## What the two clients accept

Each client trusts one public key. An update delay can last indefinitely. People can be offline, defer updates or never update.

| Client | Old tree | New tree |
| --- | --- | --- |
| Old pin | Accepts a valid old signature | Refuses the new signature |
| New pin | Refuses the old signature | Accepts a valid new signature |

A matching signature is just one check. The platform, build, files and other compatibility checks still apply.

- **Existing build.** A usable prepared build may start without a fresh download. A key change alone does not remove a working installation. Check the launcher readiness result after upgrading.
- **Offline or cached.** The [lookup](../patcher/mapapply.py) can use a compatible local map signed by the client's pinned key. An old cached map fails verification under the new pin. A failed network lookup does not turn a rejected map into a valid one.
- **First start or rebuild.** With no acceptable map the desktop client can spend extra time preparing locally. If that fails, Cinder may be unavailable. On Windows accept the prompt to start ordinary Discord, or use the original shortcut. The Linux launcher can fall back to ordinary Discord. This assumes a working original installation. There is no guarantee of a successful first start off the network.
- **During a download.** A reader can finish the previous file while a second request sees the new tree. An interrupted or mismatched response must never replace a good cache entry. Retry from the index for the client's own generation. Switching an entire directory cannot make two HTTP requests atomic.

## Proposed schedule for [#223](https://github.com/cindermod/cinder/pull/223)

This is a proposal for Inimi to approve before publishing. The new route is not live.

| Client generation | Fixed base URL | New maps |
| --- | --- | --- |
| Existing pin | `https://cinder.inimi.dev/maps` | Continue through the transition |
| New pin | `https://cinder.inimi.dev/maps-v2` | Start before distributing the new client |

Keep the existing layout under each base, including `index.json`. Use a separate directory for each generation so a legacy tree swap cannot remove the new one. Each URL stays assigned to the same pin. Point new clients at the new base in their release build. Do not redirect old clients to the new base.

For a planned rotation, publish compatible updates to both trees for **at least 90 days after the first stable release on the new pin**, and longer if any supported client still needs the old tree. Record the start date in the release log. At day 60 the release lead checks the supported client list and announces the earliest retirement date with upgrade instructions. At day 90 or later, **Inimi** reviews the evidence and explicitly stops the old signing job once no supported release depends on it. If approval or evidence is missing, keep both jobs active and revisit in 30 days. Retain the last good public legacy snapshot as read-only for existing builds. Removing that URL is a separate decision. A suspected compromise cancels this grace period.

## Before the first public switch

1. **Release lead** records the approved old and new public fingerprints, supported versions and expiry criteria. Freeze scheduled publication. Save an immutable snapshot of the old signed tree and its index. Check recovery in a private staging area.
2. **Maintainers** leave the existing URL serving the old generation. Prepare a distinct immutable URL for the new generation, including its index, and a client pointed at that URL with only the new pin. Keep the two caches separate if clients share a folder. These are rollout requirements. Verify packaging, client URL selection, CDN behavior and scheduled publishing before proceeding. If the deployment has only one shared URL, stop. A single cutover creates an unbounded mismatch for one group.
3. **Signing operator** prepares the reviewed new-pin checkout under the account that will run the job, with a fresh private destination for its key. Verify the approved public fingerprint out of band. The operator runs `python tools/mappipeline.py key-setup --key-store PATH` with that destination substituted for `PATH`. Preserve the existing store. Never put a password in an argument, environment variable, log or message.
4. **Inimi** checks the item and generation, enters only its password at the local hidden prompt and presses Enter. The current [command](../tools/mappipeline.py) displays the following prompt.

   ```text
   Password of the Bitwarden item 'Cinder patch map signing key (Ed25519 seed source)':
   ```

   On a mismatch it exits with status 1 and prints the following message.

   ```text
   that password doesn't give the key in patcher/map_pubkey.py: nothing was stored
   ```

   Stop and recheck the selected item, checkout and pin. The prompt does not identify a key generation. On success the command reports the store path. Confirm the job uses the intended store under its own account.
5. **Release team** signs a fresh reviewed set in staging, verifies every referenced file with the new pin and checks that the old pin refuses it. Compare inventory and compatibility to the snapshot. Test a clean install, upgrade, both caches, offline startup, interrupted download and rollback on each supported platform. Confirm the legacy client still gets its own tree. Record the results and rollback owner.
6. **Inimi** authorizes publication only after both routes and both client generations pass. First make the new tree available and verify through the CDN. Then publish the matching client. Resume the intended jobs only after verifying their destinations.

## Rollback boundary

Before distribution, discard the candidate or restore the private pointer and recheck the old tree. **Once a new client has shipped, restoring only the old tree strands new clients.** Pause further rollout, keep both routes reachable and restore the last good snapshot signed for each affected generation. If there is no good snapshot for the new client, stop offering it and issue a corrected release. Check both pins and report the incident. Retire the old route only after an explicit support decision. Retain the approved rollback material according to the release policy.

## Offline evidence

Run `python -m pytest -q tools/test_map_rollover.py` on a POSIX host with PyNaCl and the project test dependencies. On 22 December 2026 both tests passed on macOS. Two disposable keys signed two sets of synthetic records. The test switched and restored a directory pointer, checked both pins, a cached copy, a reader already holding a file, truncated JSON and a mistyped password against a temporary store. No real key, public URL or Discord installation was involved.

This checks the signature functions and key setup error handling. It does not exercise a packaged client, validate actual map payloads, switch a server or measure real network timing. Those remain release gates.
