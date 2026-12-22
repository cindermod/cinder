# Replay runs: live checks against a pretend Discord

The real Windows client with Cinder starts on a disposable machine, signs in to a made-up account and is checked by a
script. "Discord" is a small server on that machine's own loopback address. **Not run with a real client yet.**

| File | What it does |
|---|---|
| `seal.mjs` | The lock: only on a disposable machine, only without any network, only where no Discord was used before |
| `discord.mjs`, `ws.mjs`, `cert.mjs` | The pretend Discord: a proxy on 127.0.0.1, TLS, REST, gateway, QR login |
| `world.mjs` | The made-up account, servers, channels and messages |
| `check.mjs` | Steps and verdicts, the log, questions to Cinder |
| `build5.mjs` | The steps of build 5's checklist that a script can decide, the ones that block a merge first |
| `probe.js` | A test plugin that answers those questions in Cinder's log |
| `slow.js` | A test plugin that protects something and runs out of time or throws, on purpose |
| `guest/` | What runs on the test machine: the run, the keyboard, the pictures |
| `make_kit.mjs`, `start.cmd`, `replay.wsb` | Puts the folder for a run together, on the PC, and starts it over there |

## Why nothing can reach Discord

1. The machine has no network: Windows Sandbox with `<Networking>Disable</Networking>`, or the test VM with its cable out.
2. `seal.mjs` refuses to start, and ends a running client, if there is any address but loopback. It also refuses on a machine
   that is neither, and where a Discord has left its data, whoever's it is.
3. Windows' proxy setting there names the pretend Discord, so the client looks up no names. The server only listens. It
   has no code that opens a connection, and `runtime/test/replay_test.mjs` checks that.
4. The login is made up for each run. If another one shows up, the run ends, and that login is neither kept nor printed.

The machine trusts a CA that is made in memory for the run and is worth nothing after a day. Its key is never written.
None of this is part of Cinder: no build, installer or release takes files from `sandbox/`.

## The test VM, once

- Windows with a user who is signed in at start (the client needs a desktop) and may change the machine's certificates.
- For the steps about the launcher (13, 27): Discord and the build of Cinder to check are installed, and Cinder has patched
  Discord once (`Cinder.exe --build-only`). **Discord must never have been started there.** If it was, its data folder is
  there and the run refuses.
- The set-up, and nothing else, writes `C:\ProgramData\cinder-test\disposable-vm.json`, with the VM's own computer name:
  `{ "purpose": "cinder replay, disposable", "machine": "CINDER-TEST" }`
- Then the cable comes out, and the checkpoint is made. Every run starts from it and goes back to it.

## A run

On the PC:

```
node sandbox/replay/make_kit.mjs --out <a new folder> --plugins docs/build5
```

`docs/build5` with the two test plugins is on the test branch. `--app <folder>` adds a patched build (`Discord.exe`,
`vpcore.dll`, `vp-symbols.json`) for a machine without Cinder; the steps about the launcher are then skipped. `--only 4,cutoff`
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
- `vpcore.log`, `launcher.log`, `libdiscord.log` and the pictures.

## What it can't say

How Discord's own servers answer, whether a real login works, voice, and how something looks. Its data has the shape we
believe Discord sends, so a pass here doesn't replace a short round with a real account before a release.

## A new step

Add it to `build5.mjs`, or to a file like it. Invent all data. A step that decides nothing fails by itself. For something that must
not leave, use `t.kept(...)`: it looks through every request of the step, with its address and headers, and at what the gateway got.
