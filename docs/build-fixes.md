# Finding Discord's functions, and fixing one build

After a Discord update, Cinder has to find Discord's functions again. **Every PC finds them itself.
The server only sends corrections.**

```
 USER'S PC                                        MAP MACHINE (nobody waits for it)
 Discord updated                                  new Discord build
   |                                                |
   +-- cinder-scan ---------+  at the same time     +-- cinder-scan, of every Cinder version in use
   +-- fixes for this build-+                       +-- slow checks: Windows against Linux, old against new
   |                                                |
 scan + fixes = vp-symbols.json                   all good: nothing to publish
   |                                              one wrong: a person confirms, signs <build>.json
 Discord starts                                     |
   +-- new fixes since? <---------------------------+
```

Cinder asks again in the background when Discord starts and the last answer is over 6 hours old, and right
away after a crash at start.

This is how Linux works. Windows still installs from full [patch maps](patch-maps.md) until
`cinder-scan` can do its whole scan; the last section says how it moves over.

## The rules

1. **The scan is the source.** Cinder works the moment a Discord build is out, without a server.
2. **A fix says which wrong answer it replaces.** It applies only while the scan gives exactly that
   answer. When a new Cinder finds the function itself, the old fix does nothing. Nobody has to withdraw it.
3. **The server never holds a start up for long.** It is asked while the scan runs, and a start waits
   one second more at most. An answer that comes later is used from the next start on.
4. **A fix is as small as the mistake.** One wrong function is one line, and the rest isn't touched.
5. **The cache holds what the scan said,** never a fixed answer. So a fix can come and go without a new scan.

## The file

`https://cinder.inimi.dev/fixes/<platform>-<arch>-<build id>.json`. The build id is the one Discord's
linker writes into the binary (`readelf -n`), which takes no time to read. No file (404) means no fixes.

```json
{
  "format": 1, "kind": "cinder-fixes", "serial": 1,
  "build": {"platform": "linux", "arch": "x64", "id": "6e89a61a5f468f4ee2fe1b671a3777af4edac429", "discord": "2.0.101989"},
  "fixes": [
    {"symbol": "click_hitbox_is_hovered", "scan": "0x166b33b0",
     "use": {"rva": "0x166b3230", "head": "..."}, "why": "it took should_handle_scroll"}
  ],
  "signature": "ed25519:..."
}
```

| `scan` | `use` | What it does |
|---|---|---|
| an address | an address | corrects a wrong function |
| `null` | an address | adds one the scan didn't find |
| an address | `null` | turns the feature off on this build |

- `field` instead of `symbol` does the same for a struct offset, with plain numbers.
- `why` is shown to users in `cinder --status` and the log.
- `before: "0.55.0"` ends a fix at that Cinder version. It is for a fault in Cinder itself, where the address is right.
- Several versions of Cinder can be wrong in different ways: each wrong answer gets a line of its own.
- `serial` goes up with every published change. Cinder keeps the newest file it has seen and takes only a
  higher serial, so a server can't bring back an old one. To withdraw a fix, publish the file without it.
- The signature is the patch maps' key and canonical JSON. One malformed or unknown entry refuses
  the whole file, as do more than 256 fixes. The runtime compares `head` with the binary before it uses an address.

## Correct something

```
python tools/buildfix.py add <discord-phoenix> click_hitbox_is_hovered --use 0x166b3230 --why "it took should_handle_scroll"
CINDER_FIXES=fixes/<file> cinder --rescan      # try it: a local file needs no signature
python tools/buildfix.py check fixes/<file> <discord-phoenix>
python tools/buildfix.py sign fixes/<file>     # Inimi's step
python tools/buildfix.py publish fixes/<file> --out <served folder>
```

`add` scans the binary, so it knows the wrong answer and the first bytes by itself. `check` says what each
fix does with the scanner in this checkout: *applies*, *not needed*, or *WRONG* (exit 1).

Then correct the finder in `scanner/` too. The fix is for the people on today's Cinder.

**Adding a function** needs nothing here: a line in `patcher/cinder_symbols.py`, its finder, and the
runtime code. It works for everybody who gets that Cinder, on every Discord build, with no maps to make again.

## When something goes wrong

| What happens | What the user gets |
|---|---|
| The server is down, slow or blocked | the scan, and the fixes seen before |
| A file is broken, unsigned, or for another build | the same; the log says why it was refused |
| The scanner takes a wrong function | that feature misbehaves until a fix or a new Cinder is out |
| Discord crashes right after it starts | Cinder looks for a fix at once. After two crashes Discord starts without Cinder, and a fix that comes out later brings Cinder back |
| The scan itself fails | Discord starts without Cinder |

## Code

- `patcher/fixes.py`: the file, `check`, `apply` and `Lookup`. It knows no platform.
- `patcher/linux.py`: `prepare` (scan and lookup side by side), `write_symbols`, `check_fixes`.
- `tools/buildfix.py`: add, check, sign, publish.
- Tests: `patcher/tests/test_linux_fixes.py`, `tools/test_buildfix.py`.

`CINDER_FIXES` names another server or a local file, or is `off`.

## Windows and Mac

`fixes.apply` takes any scan result, so a platform moves over when its scanner is good enough to run on
the user's PC: the whole scan in a few seconds, with the same answers as today's. Windows also needs its
byte edits worked out on the PC. Until then its maps stay as they are.
