# Benchmarks

What the Linux version costs, compared with `main` before the Linux v1 work (0fd5dbe7, "before"; the branch at fce7db8f is
"after"), measured on 2026-12-23. **None of it was measured in a real Discord.** The starts use a small stand-in program that has
what Cinder looks for before `main()`; the rest calls what Cinder's hooks call, with made-up data. So these numbers compare
two versions of Cinder. They don't say how fast Discord feels.

## What got slower

| What | Before | After | Change |
|---|---|---|---|
| READY of 12 MB, no plugin that changes it: CPU on Discord's gateway thread | 34.5 ms (33.6 to 38.7) | 39.6 ms (38.6 to 41.2) | +15% |
| The same, 3.6 MB | 10.8 ms (10.2 to 11.3) | 12.3 ms (11.6 to 15.1) | +14% |
| READY of 12 MB, all CPU, other threads included | 424 ms (412 to 438) | 440 ms (429 to 456) | +4% |
| The same, 3.6 MB | 125 ms (121 to 131) | 142 ms (136 to 150) | +13% |
| Starting the plugins after they are loaded, default settings | 0.8 ms (0.7 to 1.1) | 14.0 ms (13.8 to 15.7) | 17 times |
| The same, 127 plugins on | 12.3 ms (11.3 to 13.6) | 33.3 ms (30.8 to 42.8) | 2.7 times |
| Library in memory (code, data and bss; `size`) | 4.74 MB | 7.25 MB | +53% |
| `cinder-scan`, built here (the release's is static) | 12.5 MB | 12.9 MB | +3% |

- **READY:** Cinder now reads through the whole event to be sure which one it is, before it hides the login token from plugins.
  Alone that takes 7 ms for 12 MB. Where the rest of the added CPU time goes, on Cinder's own threads, wasn't looked into.
- **Starting the plugins:** loading them got faster by more than this, so the two together are still quicker (below). Most of the
  added time is avoidable: `noteGuarded` in `runtime/js/cinder.js` goes through every plugin again for each plugin that is loaded
  or stays off. In a trial that skipped it for plugins that protect nothing, loading and starting together took 34 instead of
  50 ms (15 runs each). That trial isn't in this version.
- **Library in memory:** it has the built-in JavaScript as bytecode and as source now. The memory that a process really uses
  after the start is about the same (15.7 against 15.5 MB).

## What got faster or smaller

Median, and in brackets the 10th and 90th percentile.

| What | Before | After | Change |
|---|---|---|---|
| Click to `main()`, with the generated launcher | 14.0 ms (12.4 to 16.1) | 7.7 ms (6.7 to 8.7) | -45% |
| The same, when an update check is due | 15.4 ms (13.6 to 16.4) | 8.3 ms (7.5 to 9.6) | -46% |
| Click until the plugins have started | 94.5 ms (83.7 to 117) | 68.9 ms (59.9 to 99.3) | -27% |
| First start after a Discord update, a server that never answers | 15.0 s (14.9 to 15.3) | 3.9 s (3.8 to 4.0) | -74% |
| JavaScript: loading and starting the plugins, default settings (CPU) | 68.2 ms (65.8 to 79.4) | 49.1 ms (48.3 to 59.0) | -28% |
| READY of 12 MB with FakeNitro: CPU on the gateway thread | 369 ms (359 to 439) | 50.0 ms (46.8 to 63.1) | -86% |
| The same, 3.6 MB | 110 ms (108 to 121) | 14.4 ms (13.6 to 15.5) | -87% |
| Longest wait of a click while a 12 MB READY is read, 127 plugins on | 598 ms (472 to 872) | 36.6 ms (27.3 to 49.4) | -94% |
| Opening a channel (50 messages): how long Discord waits, default settings | 8.3 ms (6.3 to 10.8) | 0.04 ms (0.04 to 0.05) | -100% |
| The same, all CPU, other threads included | 8.0 ms (6.0 to 9.2) | 2.2 ms (1.9 to 2.6) | -72% |
| The same wait, 127 plugins on | 21.2 ms (20.1 to 21.8) | 11.2 ms (10.7 to 11.5) | -47% |
| Right-click on a message, MessageLogger on (CPU) | 4.8 ms (4.7 to 5.8) | 0.07 ms (0.07 to 0.13) | -98% |
| The same, 127 plugins on | 6.5 ms (6.4 to 6.6) | 1.9 ms (1.8 to 2.9) | -72% |
| Memory (RSS) after a READY of 12 MB, default settings | 150 MB | 129 MB | -14% |
| The same with FakeNitro | 237 MB | 141 MB | -41% |
| Memory after a READY of 3.6 MB, default settings | 56 MB | 50 MB | -11% |
| The same with FakeNitro | 82 MB | 54 MB | -35% |
| MessageLogger, each message it keeps | 6.5 KB | 1.5 KB | -77% |
| `libcinder.so` as it is released | 53.8 MB | 7.0 MB | -87% |
| Linux bundle (`tar.gz` of the library, scanner and patcher) | 22.6 MB | 6.1 MB | -73% |
| Symbols the library exports | 584 | 4 | |

## Crashes before `main()`

| Starts | Before | After |
|---|---|---|
| One at a time | 0 of 300 | 0 of 300 |
| Eight at a time, with four other busy processes on four cores | **19 of 300** | 0 of 300 |
| Through the launcher, during the timings above | **3 of 123** | 0 of 120 |

All were SIGSEGV. An earlier try of the launcher part ended when the older version crashed twice in a row and its launcher then left
Cinder out. How often a real Discord was hit isn't known.

## No difference beyond the noise

- The library alone, without the launcher, adds about 0.5 ms before `main()` in both.
- The first start after a Discord update when the network refuses at once: 932 against 864 ms.
- An update check that finds nothing: 90 ms of CPU in both. What changed is when it runs: 20 s after Discord started, no longer
  at the same moment.
- READY of 12 MB with 127 plugins on, gateway thread: 518 against 423 ms, but both spread widely (394 to 609, 344 to 535).

## Method

- **Machine:** 4 cores of an Intel Xeon in a virtual machine, Linux 6.18, g++ 13.3. Both versions built with their own `build.sh`,
  same compiler. The machine had other work at times (load 2 to 4), so CPU times are more reliable here than wall times.
- **Turns:** every sample is a process of its own, and the versions take turns (before, after, after, before), so other work hits both.
  At least 15 samples each; 40 for the launcher.
- **Noise:** a difference counts when the 99% interval of the difference of the medians (bootstrap) leaves out 0. With this many rows, one
  that counts can still be chance.
- **Libraries:** each as its own release has it, so the older one with its debug information.
- **"Click":** the start of the launcher script. Discord's own part (window, network, login) isn't in it.
- **Stand-in after a Discord update:** padded to 460 MB, about as big as Discord. It has almost no code to scan, so the time of a
  real scan isn't in it.
- **"127 plugins on":** every plugin that both versions have.
- **Not measured:** anything in a real Discord, frame times, other compilers or distributions, the release container's build.

## Repeat it

Build both checkouts, each in a folder of its own ([building.md](building.md)), and for the start after a Discord update also their
scanner. Then:

```
git worktree add ../cinder-main origin/main
(cd ../cinder-main && git submodule update --init && sh runtime/build.sh && cd scanner && cargo build --release)
sh runtime/build.sh && (cd scanner && cargo build --release)
python3 runtime/test/bench_compare.py ../cinder-main . --out bench.json
```

It takes about 25 minutes, sends nothing to the network and touches no installed Cinder. `--only launcher,crash` runs parts of
it, `--runs` and `--starts` say how often, and `--show bench.json` prints the table again. For one build by itself there is
`sh runtime/test/perf_bench.sh`, which also fails when something became several times slower.
