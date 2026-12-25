# Replay runs: live checks against a pretend Discord

The real client with Cinder starts on a disposable machine, signs in to a made-up account and is checked by a
script. "Discord" is a small server on that machine's own loopback address. Linux: [in a sandbox](#linux), used with
Phoenix 2.0.101989. Windows: in a VM or Windows Sandbox, **not run with a real client yet**.

| File | What it does |
|---|---|
| `seal.mjs` | The lock: only on a disposable machine, only without any network, only where no Discord was used before |
| `discord.mjs`, `ws.mjs`, `cert.mjs` | The pretend Discord: a proxy on 127.0.0.1, TLS, REST, gateway, QR login |
| `world.mjs` | The made-up account, servers, channels and messages |
| `check.mjs` | Steps and verdicts, the log, questions to Cinder |
| `build5.mjs` | The steps of build 5's checklist that a script can decide, the ones that block a merge first |
| `probe.js` | A test plugin that answers those questions in Cinder's log |
| `slow.js` | A test plugin that protects something and runs out of time or throws, on purpose |
| `pictures.mjs`, `proto.mjs` | Pictures the CDN hands out, and the account's synced settings (server folders, theme) |
| `guest/` | What runs on the Windows test machine: the run, the keyboard, the pictures |
| `linux.mjs`, `guest/linux/` | A run on Linux: the command, and what is inside the sandbox |
| `linux_tour.mjs` | One of everything on Linux: the rig's own check, and an example of a script |
| `make_kit.mjs`, `start.cmd`, `replay.wsb` | Puts the folder for a run together, on the PC, and starts it over there |

## Why nothing can reach Discord

1. The machine has no network: Windows Sandbox with `<Networking>Disable</Networking>`, the test VM with its cable out, or
   on Linux a network namespace of its own that has nothing but loopback.
2. `seal.mjs` refuses to start, and ends a running client, if there is any address but loopback. It also refuses on a machine
   that is neither, and where a Discord has left its data, whoever's it is.
3. Windows' proxy setting there (on Linux `HTTPS_PROXY`) names the pretend Discord, so the client looks up no names. The server only listens. It
   has no code that opens a connection, and `runtime/test/replay_test.mjs` checks that.
4. The login is made up for each run. If another one shows up, the run ends, and that login is neither kept nor printed.
5. On Linux the sandbox shows the client an empty home, an empty keyring and none of your variables. Your own Discord folders, login and
   session are not in it, so nothing can read them. If the sandbox ever had a network, the run would refuse before it starts or
   changes anything, and end if one came up later. `replay_test.mjs` starts the sandbox with and without a network to check this
   (where bubblewrap can run).

The machine trusts a CA that is made in memory for the run and is worth nothing after a day. Its key is never written.
None of this is part of Cinder: no build, installer or release takes files from `sandbox/`.

## Linux

```
node sandbox/replay/linux.mjs run --phoenix <folder with bin/discord-phoenix>              # the tour, 1 to 3 minutes
node sandbox/replay/linux.mjs run my.mjs --phoenix <folder> --plugins MessageLogger,ViewRaw
node sandbox/replay/linux.mjs start --name me --phoenix <folder>                           # stays open for orders
node sandbox/replay/linux.mjs do me 'await t.open("lantern-hall"); await t.shot("hall")'
node sandbox/replay/linux.mjs stop me
```

`linux.mjs help` has the options. It needs bubblewrap, Xvfb, xdotool, xclip, ImageMagick, tesseract, dbus, gnome-keyring, at-spi2-core,
Python with dbus and gi (`Atspi`), Mesa's software Vulkan (lavapipe) and Node 22.15 or newer, and a checkout with
`runtime/out/libcinder.so` and `cinder-scan` built. The machine's own Discord, Cinder, home folder and desktop are not touched
and not visible inside: `guest/linux/enter.sh` makes a sandbox with an empty home, a user `tester`, its own processes, screen, session
bus, keyring, accessibility bus and machine name. Two runs go on at a time (`PLACES`), others wait; each has its own folder.
`linux.mjs list` says what each run is doing. `stop` ends one that waits, starts, runs its script or is held, and nothing of it stays
behind; a run also ends when its launcher is ended by a signal. It goes on when only the command that shows it is gone (`follow` it again).

In the sandbox `guest/linux/run.mjs` starts the pretend Discord, installs Cinder with `linux.py --install --dev` as a user would
(the scan is kept per scanner and Discord build), allows the user plugins of the run, starts the client and waits for the login. Then the
script runs, or orders come in over a socket. A script exports a default function, and `config` and `world` if it needs them.
What its `t` can do is in `check.mjs` (steps and verdicts), `guest/linux/tools.mjs` (channels, people, menus, code in Cinder, cost)
and `guest/linux/desk.mjs` (mouse, keyboard, pictures, elements, files, the client). Elements are found by the client's
accessibility tree, which Phoenix hands out when a screen reader is there.

Exit code: 0 nothing failed, 1 a check failed or the script can't be loaded, 2 not started, 5 the client crashed or ended by itself, 6 the
run was stopped or the sandbox is gone. A crash before the login is told with a WARNING and the client is started once more
(`--no-retry`: not). `do` has 0 when the order went well, 1 when it threw or a check in it failed, 6 when the run takes no orders.

The results are in `~/.cache/cinder-replay/runs/<name>/out` ([what they are](#a-run)), with `client.txt` (Phoenix's own output),
`install.txt` and `desktop.jsonl` (notifications, opened links, file dialogs). The newest 30 runs are kept. A folder is only
emptied or deleted if a run made it itself (it then has the file `made-by-cinder-replay`); any other, or a link, is refused by name.

What the real client needed on Linux:

- It asks for a guild first (`client_state.initial_guild_id`) and only then gets `INITIAL_GUILD`. Sent unasked, it starts the
  connection over.
- `SSL_CERT_FILE` names the run's CA; the curl program gets it by `CURL_CA_BUNDLE`. libcurl, with which Cinder loads pictures inside the client,
  reads neither: in the sandbox the system's list of CAs is a file of the run with only this CA.
- A keyring has to be there and unlocked, or the login is lost at a restart. Links, notifications, the dark setting and file dialogs go
  over the session bus (`guest/linux/helper.py` answers them).
- The window has no window manager: it is placed, sized to the screen and given the focus with xdotool.
- Software rendering: the first frames of a chat take a second or more. Wait for elements and for a still screen, never for a fixed time.
- What a script asks Cinder travels as a gateway event. An event also makes Cinder deliver what it had waiting, so take the picture first when
  that matters.

## The test VM, once

- Windows with a user who is signed in at start (the client needs a desktop) and may change the machine's certificates.
- For the steps about the launcher (13, 27): Discord and the build of Cinder to check are installed, and Cinder has patched
  Discord once (`Cinder.exe --build-only`). **Discord must never have been started there.** If it was, its data folder is
  there and the run refuses.
- The set-up, and nothing else, writes `C:\ProgramData\cinder-test\disposable-vm.json`, with the VM's own computer name:
  `{ "purpose": "cinder replay, disposable", "machine": "CINDER-TEST" }`
- Then the cable comes out, and the checkpoint is made. Every run starts from it and goes back to it.

## A run

On the PC, for Windows:

```
node sandbox/replay/make_kit.mjs --out <a new folder> --plugins docs/build5
```

`docs/build5` with the two test plugins is on the test branch. `--app <folder>` adds a patched build (`Discord.exe`,
`cindercore.dll`, `vp-symbols.json`) for a machine without Cinder; the steps about the launcher are then skipped. `--only 4,cutoff`
runs only these steps.

- **Test VM:** copy the folder `kit` in from the host, start `start.cmd` in it (from the host is fine: it hands the run to the
  signed-in user), copy `kit\results` out, set the VM back.
- **Windows Sandbox** (needs `--app`): open `replay.wsb`; the results are in `results` beside it.

The results:

- `run.txt`: PASS, FAIL, LOOK or SKIP for each step. LOOK: somebody has to look at the picture or line it names. SKIP: not checked,
  because this machine can't. `done.txt`: 0 when nothing failed.
- `request.jsonl` and `gateway.jsonl`: everything the client sent, one line each, written at once. All of it is made up, so it
  can be shown to reviewers. The login isn't in it.
- `result.json`: the verdicts, the requests the pretend Discord has no answer for (`unknown`), and the hosts it refused.
- `cindercore.log` (`vpcore.log` before Cinder 1.0.0), `launcher.log`, `libdiscord.log` and the pictures.

## What it can't say

How Discord's own servers answer, whether a real login works, voice, and how something looks. Its data has the shape we
believe Discord sends, so a pass here doesn't replace a short round with a real account before a release.

## A new step

Add it to `build5.mjs`, or to a file like it (Linux: any script for `linux.mjs run`). Invent all data. A step that decides nothing fails by itself. For something that must
not leave, use `t.kept(...)`: it looks through every request of the step, with its address and headers, and at what the gateway got.
