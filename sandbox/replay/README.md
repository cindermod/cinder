# Replay runs: live checks against a pretend Discord

The real Windows client with Cinder starts in Windows Sandbox, signs in to a made-up account and is checked by a
script. "Discord" is a small server on the sandbox's own loopback address. **Not run with a real client yet.**

| File | What it does |
|---|---|
| `seal.mjs` | The lock: only in Windows Sandbox, only without any network. Looks again twice a second during a run |
| `discord.mjs`, `ws.mjs`, `cert.mjs` | The pretend Discord: a proxy on 127.0.0.1, TLS, REST, gateway, QR login |
| `world.mjs` | The made-up account, servers, channels and messages |
| `check.mjs` | Steps and verdicts, the log, questions to Cinder |
| `probe.js` | A user plugin that answers those questions in Cinder's log |
| `build5.mjs` | The steps of build 5's checklist that a script can decide |
| `guest/` | What runs inside the sandbox: the run, the keyboard, the pictures |
| `make_kit.mjs`, `replay.wsb` | Puts the folder for the sandbox together, on the PC |

## Why nothing can reach Discord

1. The sandbox has no network adapter (`<Networking>Disable</Networking>`).
2. `seal.mjs` refuses to start, and ends a running client, if there is any address but loopback, or if the machine is
   no Windows Sandbox.
3. Windows' proxy setting in the sandbox names the pretend Discord, so the client looks up no names. The server only
   listens. It has no code that opens a connection, and `runtime/test/replay_test.mjs` checks that.
4. The login is made up for each run. If another one shows up, the run ends, and that login is neither kept nor printed.

The sandbox trusts a CA that is made in memory for the run and is worth nothing after a day. Its key is never written.
None of this is part of Cinder: no build, installer or release takes files from `sandbox/`.

## A run

On the PC, with a build that is already patched (`Discord.exe`, `vpcore.dll`, `vp-symbols.json` in one folder):

```
node sandbox/replay/make_kit.mjs --app <that folder> --out <a new folder> --plugins docs/build5
```

`docs/build5` with the two test plugins is on the test branch. Open the new `replay.wsb`. The result is in `out/`:

- `run.txt`: PASS, FAIL or LOOK for each step. LOOK means that somebody has to look at the picture or line it names.
- `result.json`: the same, with the requests the pretend Discord has no answer for (`unknown`) and the hosts it refused.
- `requests.json`: everything the client sent. `vpcore.log`, `libdiscord.log`, and the pictures.

## What it can't say

How Discord's own servers answer, whether a real login works, voice, and how something looks. Its data has the shape we
believe Discord sends, so a pass here doesn't replace a short round with a real account before a release.

## A new step

Add it to `build5.mjs`, or to a file like it. Invent all data. A step that decides nothing fails by itself.
