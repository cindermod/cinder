# Security policy

Cinder runs inside Discord's desktop client, next to your logged-in account. On Windows and macOS it
runs a modified copy of Discord. Discord's own installation stays as it is. We take security problems in it seriously and would rather hear about
them privately first.

## Reporting a vulnerability

Please **do not open a public issue** for a security problem. Report it privately in one of
these ways:

- **Email:** `security@inimi.dev`, with a subject line starting with **`[CINDER]`**
  (for example `[CINDER] patch map signature bypass`). Mail without the prefix may be missed.
- **GitHub:** the repository's **Security** tab, then **Report a vulnerability** (private
  vulnerability reporting). If you don't see it, use email.

Please include:

- what the problem is and what an attacker could do with it;
- the Cinder version (`version.txt` in Cinder's install folder; on Linux, `cinder --version` prints it), the
  operating system and the Discord build and channel (stable, PTB or canary);
- steps to reproduce, or a proof of concept;
- whether the problem is already public anywhere.

**What to expect:** we reply within **7 days** to confirm we got the report, keep you updated
while we work on it, and credit you in the release notes when the fix ships (unless you prefer
not to be named). Please give us a reasonable time to ship a fix before you disclose the problem
publicly.

## Supported versions

Only the **latest release** of Cinder gets security fixes. Older releases and test builds are not
supported; update first and check whether the problem is still there.

## Scope

In scope, for example:

- **The installers and the launcher** (`install.ps1`, `install.sh`, `Cinder.exe`, the macOS app):
  anything that lets someone run their own code, replace files, or get more rights than the
  installer needs.
- **Patch maps and their signing:** a way to get the installer to apply a map that is not
  validly signed, or one made for another Discord build, or to patch files whose hashes do not
  match the map.
- **The patcher and the runtime** (`cindercore`, `libcinder`): memory-safety bugs reachable from data that comes
  from Discord or from other users (messages, embeds, profiles, gateway events).
- **The bundled plugins and the plugin API:** a bundled plugin, or a Cinder API, that leaks your
  token, your messages or other account data to anyone other than Discord, or that another user
  can trigger remotely.

Out of scope:

- **Bugs in Discord itself.** Report those to Discord.
- **Plugins you add yourself** (the `userplugins` folder). They run with the same power as
  Cinder: they can make requests as your account through Discord's client and fetch from the
  internet. Cinder asks before it runs a file from that folder for the first time, and again after
  the file or one it imports has changed. The question protects against a file you don't know about,
  not against a plugin you allowed. Only allow user plugins you trust. Cinder's fetch API automatically follows
  redirects only for GET and HEAD requests without custom headers, a body or an @ in the URL.
  Other requests return the redirect response to the plugin.
- **That Discord's executable is no longer signed after patching.** The patched copy has its
  certificate removed by design.
- **That using a client mod is against Discord's Terms of Service.** That is a risk every user
  takes on; it is not a security bug.
- Problems that need someone to already control your computer or your user account.

## How Cinder is meant to be secure

If anything below is not true, that is a vulnerability: please report it.

- **Windows installer** — CinderInstaller.exe restricts DLL lookup to System32 at load time and
  before using the delayed graphics, compression, network and hash imports. It exits if it cannot set that policy.
- **A newer installer:** when CinderInstaller.exe opens to install, it asks GitHub for the newest release's
  version. That answer isn't checked and only decides what a button says. After a click its own Cinder.exe checks the
  release's signature, version, size and SHA-256. The installer checks the SHA-256 again while nobody else can write to
  the file, and starts it. It takes no unsigned release, not even with a build that has no key, none that isn't newer than
  itself, and none older than the installed Cinder. It never puts its own older Cinder over a newer one either. Uninstalling asks nobody.
- **Patch maps** (prebuilt patch data the installer can download) are signed with Ed25519. Where
  the installer uses maps, it applies a map only when its signature verifies against the public key shipped in
  Cinder (`patcher/map_pubkey.py`), its Discord build, platform, architecture and channel match
  the installed Discord, and every file hashes to the map's stock hash before patching and to its
  patched hash after. Otherwise it falls back to scanning Discord locally.
- **Map acceptance:** the client accepts only verified-static, verified or supported maps that
  meet the minimum Cinder version. It rejects unsafe paths, files outside the selected folders
  and revoked payloads. Ship revocations in patcher/mapapply.py as SHA-256 hashes of the canonical
  signed payload without the signature. Clients need the updated policy to learn of a revocation.
- **Patch maps on a Mac** change no file: they only say where Discord's functions are. A map with
  edits is refused, and so is one that wasn't made by exactly the finders this Cinder has.
- **Hosted patch maps:** when no local map fits a new Discord build, the installer and the
  launcher ask `https://cinder.inimi.dev/maps` (or the base URL in `CINDER_MAP_URL`; `off` turns
  this off) for `index.json` and the build's map. They also ask when they build with a local map
  after a Cinder update, and in the background every 6 hours: on Windows always, on Linux unless
  updates are off (docs/patch-maps.md, "Stale maps"). The index is not signed and is only used to find
  the map: map names are rebuilt from plain tokens and never used as paths, and a downloaded map is
  checked exactly like a local one (signature, build, platform, architecture, channel, file hashes)
  before it is used or cached. A server that is down, slow (5 seconds in all, 20 on Windows, 60 for the look in the
  background) or has no map only means the local map stays in use, or without one that the local scan
  runs. Only maps signed with Cinder's key are published there
  (`mappipeline.py publish`). Someone who controls the server or the network can withhold maps
  (Cinder then uses the map it has, or scans locally; on Linux it also scans when the list no longer
  names the map in use), but cannot get an unsigned or altered map
  applied.
- **Old signed maps:** a signature doesn't expire, so whoever controls the server or the network can
  offer any map ever signed for the installed build. A client that has a map takes another only if
  its signed `made` time isn't earlier and its finders looked for no fewer of the symbols this Cinder
  knows, so it can't be moved back to an older map. A client that has none (a new install, a new
  Discord build, a deleted cache) can be given an old one: it still fits that exact Discord build,
  but may lack symbols, which turns those features off, and a mistake a later map fixed is back.
  Cinder's log names the symbols a map was never searched for.
- **Linux data privacy** uses an owner-only data directory. Existing custom directories must
  be owned by the current user with mode 0700. For an existing custom folder, run
  `cinder --status` for the exact command. Only change permissions on a directory dedicated
  to Cinder. A link you made yourself is followed if it leads to a folder that is private in
  the same way. If the directory is shared, set `CINDER_DATA_DIR` to a new private folder and
  reinstall. New runtime settings, runtime logs and
  `linux.json` use mode 0600.
- **On Linux** the Discord binary is never patched, so a map only supplies symbols. When Discord
  changes, `patcher/linux.py` reuses the symbols it cached for that binary (from a map or a scan)
  if there are any. Otherwise it looks for a map and takes one only if its signature verifies,
  its platform and architecture match, it has no edits, and its stock hash for the Discord binary
  equals that binary's SHA-256. A refused map is logged with the reason. Without a map, or with one
  made before Cinder looked for some functions, it runs the scanner, `cinder-scan`, a static program
  that comes in the verified release bundle (no Python packages are installed for it). The installer
  checks that the bundle's copy is an ELF file and copies it into `<data>/app`, and the launcher runs
  that copy unless `$CINDER_SCAN` names another. A scan is stopped after 120 seconds. Cinder then uses
  the signed map if it has one, else Discord starts without Cinder.
  `runtime/patch-source.txt` and `cinder --status` say whether the symbols came from a signed
  map or a scan.
- **Inline images** only load directly over HTTPS from cdn.discordapp.com or media.discordapp.net.
  The cache holds up to 240 images. Reused slots invalidate previous markers. At most 6 load at the
  same time and 240 in any minute, whatever asks for them (`runtime/core/image_policy.h`).
- **Experiment overrides:** Cinder can answer some of Phoenix's experiments (Discord's feature
  flags) differently from what Discord assigned your account, on Windows. Only the experiments in a
  fixed list compiled into Cinder (`runtime/core/experiment_override.h`), each only while the plugin
  listed with it is on; there is no plugin, JS or settings API to force another. A name about who
  may use Phoenix (access), rollouts or eligibility is refused even if it is on the list, so this
  never reaches Discord's Phoenix access gate. (The Windows launcher has a separate patch for that, see
  below.) Phoenix's own evaluation still runs first (its
  exposure logging unchanged), and nothing is saved or sent: turning the plugin off gives Discord's
  answer again. Changing the list is a change to what plugins can do (see below).
- **Access gate:** Discord opens Phoenix to some accounts only. On Windows the patcher can change that
  check in Cinder's copy of Discord. Both Windows installers turn this on unless you say no (a checkbox
  in the installer window; a question or `-Gate Leave` in `install.ps1`), and it only takes effect where the patcher finds the exact place; anything that doesn't fit is left alone.
  On Linux, Cinder changes the same answer, 3 bytes, in the memory of the Discord that it starts, and only where it finds the exact
  place. Discord's files stay as they are, and Cinder tells nobody about it. Only your choice is kept, on your computer. It is on unless you say no: `install.sh`
  doesn't ask, but says it before the download. `~/.local/bin/cinder --app-access off` keeps Discord's check from Discord's next start
  on, and `cinder --status` says whether the page is open. macOS has no such patch.
- **Krisp's signature check:** Krisp, Discord's noise suppression, only runs in a program signed by Discord, and
  Cinder's copy no longer is. On Windows the patcher makes that one check in the copy's `discord_media_core.dll`
  always pass, so noise suppression keeps working. It changes no other signature check.
- **Inline decorations:** Cinder requires per-process markers to draw inline icons and images
  or style MessageLogger history. Treat copied decorated text as local UI data. These markers
  prevent ordinary remote text from requesting styling, and are not an authentication mechanism.
- **Your token:** Cinder doesn't read your login token. The most it does is hide it from plugins and pass it on to Discord unread.
  "Unread" means that nothing is taken out of the token or worked out from it. Cinder does handle the messages that have
  it in them: IDENTIFY and RESUME, with which Discord's client signs in, and READY, which can bring a new one. On
  Windows, Linux and macOS, Cinder's JavaScript and the plugins get these messages without the token. What native code does:
  - It hides the token from plugins (`runtime/core/token_guard.h`). It finds the token's place in the message, takes the
    token out, puts a placeholder there and makes sure that the token isn't in the message a second time. Plugins that
    watch or change outgoing gateway commands (`gatewaySend`, `addGatewayInterceptor("send:...")`) get IDENTIFY and
    RESUME like that. The real token is put back as it was, only in its own place, on the connection Discord's client
    sends it on. READY is treated the same way, and the gateway's address in it stays as Discord sent it.
  - It changes other parts of IDENTIFY, so that Discord answers with everything and not only what is new. It can also
    leave your activities out of it. The token in it stays as it is.

  To tell accounts apart, Cinder uses what Discord answers to a sign-in: the account's id and the session's
  (`runtime/core/connections.h`). When it didn't see the sign-in, or isn't sure whose it was, it asks Discord for your
  account's id. These ids stay in memory and don't get into the log from there.

  No code of Cinder's writes the token to its log or to a file on purpose, or sends it to anyone but Discord. Copies
  of these messages can stay in the memory of Discord's program for a while.

  Plugins make Discord API requests through Discord's own client. Cinder never asks plugins about the routes
  that sign in, change how to sign in or close the account (they only learn that you log out), refuses those routes to
  plugins' own requests, and takes a new token out of the answer when a plugin changes your account. That is a fixed
  list of routes. A plugin's change of your account is refused when an email address or a password is
  in it, or when Cinder can't read it.

  This is about your login token. Plugins can see other tokens that Discord sends, such as one for a voice server. A
  plugin can also still act as you: it reads your messages and sends requests through Discord's client. That includes
  what you can do with a click in Discord, such as allowing another app to use your account, joining servers or changing
  your profile. Install only plugins you trust.
- **Plugin requests:** a plugin's `fetch` is refused when a header name is not a plain token or a
  header value holds CR, LF or NUL, so a plugin cannot add headers or a body that way. Discord API
  paths (`RestAPI`, rewritten request URLs) refuse `..` and, before the query, `%2e`, `%2f` and
  `%5c`.
- **Connections:** the updater and the map lookup use https only, also after a redirect, and check the
  server's certificate each time (`patcher/net.py`). On Windows the system itself does that check. It is
  never switched off or retried without it. Only this computer itself may be asked over http, for tests.
- **Downloads** are checked against the SHA-256 sums in the release manifest before they are installed.
- **Signed releases:** the launcher and both installers know Cinder's public release key. They check the
  manifest's signature before they read it, and stop without a good one. Only local folders for tests are
  exempt. Nothing installed goes to a lower version, because an old release keeps its good signature. The
  first install with the one-line command isn't protected by this: the script comes from the same server as
  the release. docs/updater.md, "What a signature proves", has the details.
- **Updates on Windows and Linux go in by themselves**, on Windows when Discord with Cinder is closed and on Linux before Discord
  starts, unless the user chose otherwise. That needs no
  question, but every check stays: the signature with the pinned key, the SHA-256 sums, a higher version and a Discord build that the
  release supports. Without a good signature nothing is downloaded. `"updates": "notify"` in launcher.json (`cinder --updates notify` on
  Linux), or the switch in the Updater plugin's settings, makes Cinder ask first. A value nobody knows and a damaged launcher.json do so too.
- **Notify mode asks first**. Even a signed release needs the user's approval through
  Update now on the Updater page, the launcher's window while Cinder is
  paused for a Discord build, or `install.sh --check-update`'s question. A yes is for the release
  and exact build it was given for: one the download server changes meanwhile (a newer release,
  the same version published again) is not installed until the user says yes to it. While Cinder is paused for a Discord build, it
  also asks first on Windows, unless the user wrote or switched on `"updates": "auto"`. The exception is running the installer's update by hand (`--update`, `-Update`, `install.sh
  --check-update --yes`, or `install.ps1 -CheckUpdate` in a terminal).

### What Cinder contacts

Cinder has no telemetry of its own. Before you turn on any plugin, it contacts:

| Address | When | What the request shows | Turn it off |
| --- | --- | --- | --- |
| `https://cinder.inimi.dev/dl` (Linux: `https://cinder.inimi.dev/dl/linux`) | Every 6 hours for new versions (Windows, only while Discord is open, and Linux). When a new Discord build appears (on macOS only if Cinder was installed with `install.sh`). To download a release | The file's name | On Linux, `cinder --updates off` turns the look every 6 hours off. On Windows, `"updates": "off"` in `%LOCALAPPDATA%\Cinder\launcher.json` stops looking for and installing new versions, but [the list is still read](#updates-off-on-windows). The Updater plugin's switch only chooses between installing by itself and asking first |
| `https://cinder.inimi.dev/maps` | A new Discord or Cinder version, and every 6 hours: on Windows while Discord is open, on Linux unless updates are off | The map's name: Discord build, platform, architecture and channel | `CINDER_MAP_URL=off`. On Linux `cinder --updates off` ends the regular look |
| `https://discord.com/api/updates`, `https://*.dl2.discordapp.net` and `https://dl.discordapp.net` | The installer looks for or downloads Phoenix. Every 6 hours while Discord is open to see which version is the newest, sooner when that failed or the version here is too old (Windows). When the Discord that the installer downloaded has 3 days or less left, has ended or doesn't work with Cinder: which version is the newest, every 6 hours, sooner when that failed or yours has ended (Linux). To download a newer one: by itself from 5 days before yours stops working, or when you select **Update now** (Windows); by itself in its last week or, with `cinder --updates notify`, after a yes (Linux) | The version's name; for the newest one the channel and architecture | Have Discord install Phoenix. On Windows the look every 6 hours can't be turned off. On Linux `cinder --updates off` turns the look and the download off |
| `https://github.com/cindermod/cinder/releases` | The Windows installer window opens and looks for a newer installer, or downloads it when you choose so | The file's name | Use `install.ps1` |
| PyPI, through pip | On Linux, the installer unpacks Phoenix, or Cinder a newer one, and finds no Brotli decoder (`brotli`, Node.js or Python's `brotli` module) | The name of the `brotli` package, and what pip says about itself: its version, your Python, system and processor type | Install `brotli` first |

As with any download, the server also sees your IP address and the name of the program that asks. No account
data, messages, ids or plugin lists are sent.

#### Updates off on Windows

`launcher.json` is in `%LOCALAPPDATA%\Cinder`, for Cinder PTB in `%LOCALAPPDATA%\Cinder\ptb` and for Cinder Canary in
`%LOCALAPPDATA%\Cinder\canary`. With `"updates": "off"` in it, Cinder doesn't look for new versions of itself any more and
installs none. It still reads the release list from `cinder.inimi.dev/dl` every 6 hours while Discord is open (15 minutes after a failure): the
list also says which versions of Discord are known not to work with Cinder. If yours is one, Cinder is paused and says so.

Discord goes on talking to its own servers. Cinder changes this:

- **Crash reports:** Cinder switches Discord's crash reports (Sentry) off in the Discord it starts, on
  Windows, macOS and Linux. They would go to Discord with every loaded library listed, Cinder's included, for
  crashes that may be Cinder's fault. There is no setting for it.
- **Analytics:** NoTrack can't be turned off. By default it removes all analytics events but the ones
  Discord's badges count, and it empties Discord's metrics. Its settings can let the analytics through.
- **Connecting:** Cinder asks Discord for the full list of servers and channels, not only for what changed
  since the last start, because plugins need it.
- **Favourite emoji:** when Discord says that your emoji settings changed, but not which emoji are your favourites,
  Cinder asks Discord for them, also with no plugin on.

A plugin you turn on can contact other services. For example, ClearURLs loads its rules from GitHub,
Translate sends the text to the translator you pick, and Dearrow sends the ids of YouTube videos in embeds.

SpotifyShareCommands and SpotifyControls contact Spotify (`api.spotify.com`). Both use the Spotify account you connected to Discord: Cinder asks
Discord for its access token and sends that to Spotify with each request.

- **SpotifyShareCommands:** when you use `/album` or `/artist` and Discord doesn't say which album or artist it is, it asks
  Spotify for the song by its id. `/track` doesn't.
- **SpotifyControls:** while it is on, it asks Spotify every few seconds what is playing, and sends what you press in the
  player (play, next, volume and so on).

### Message history

MessageLogger keeps its history in memory by default. Saving messages to `msglog.jsonl`, including
direct messages, requires enabling file logging. At 10 MB the file is renamed to `msglog.jsonl.old`,
in place of the one before it, so only the newest records are kept. Disable file logging to stop
future writes; the two files stay until you delete them.

## Where the signing key lives

Making maps and signing them are separate (docs/map-schedule.md). The program that downloads Discord's
builds and takes them apart (tools/mapjob.py) runs as a user without the signing key and without a login
to the map server, and doesn't start as a user who has the key. It leaves unsigned maps in a folder.

The maintainer signs them by hand, with a key of 32 random bytes that only the maintainer has. A signer that runs by itself exists
(tools/mapsign.py) and is switched off; only the maintainer can switch it on. It reads only the maps, as
if an attacker had written them: the build has to be the one Discord offers now, a Linux or Mac map must
change no file, and a Windows map must change exactly what Cinder's patcher does, byte for byte, with
only addresses free. Signing by hand has the same check (tools/mapshape.py). Neither can notice a wrong
address. That can make Discord crash, and somebody who chooses the addresses on purpose may do worse.

Where the key is stored for that signer, it belongs to the signer's user only: a DPAPI-protected file
(CurrentUser) on Windows, a 0600 file on Linux. Nothing prints it. **Whoever controls that user account can
sign maps**, and a signed map is applied by every Cinder install whose Discord build and file hashes it
matches. The map can still only patch the files it was made for, and the bytes it writes are visible in the
published map, but they could be any code. A compromise of that account counts as a compromise of the key.

## If the patch map signing key is compromised

We publish a release with a new public key, and that release refuses maps signed with the old
key, and the published maps are signed again with the new one (the steps are
in docs/map-schedule.md, "Rotating the key"). We also say so in the release notes and in this repository. Until you update, the installer
can still fall back to scanning Discord locally, which uses no maps at all.

## Keeping this file current

Any change to how maps are signed or checked, how the installer downloads or verifies files, or
what the plugin API lets plugins do must update this file in the same pull request.
