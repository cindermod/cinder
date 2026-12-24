# Benchmarks

What the Linux version costs, compared with `main` before the Linux v1 work (0fd5dbe7, "before"; the branch at d12f86df is
"after"), measured on 2026-12-24. The crash counts, the update rows and the bundle's older side are from the day before, at
fce7db8f. **None of it was measured in a real Discord.** The starts use a small stand-in program that has what Cinder looks for before `main()`; the rest calls what Cinder's hooks call, with made-up data. So these numbers compare
two versions of Cinder. They don't say how fast Discord feels.

## What got slower

| What | Before | After | Change |
|---|---|---|---|
| READY of 12 MB, no plugin that changes it: CPU on Discord's gateway thread | 33.5 ms (32.9 to 34.3) | 38.4 ms (37.3 to 39.6) | +15% |
| The same, 3.6 MB | 9.9 ms (9.3 to 10.6) | 11.6 ms (10.7 to 12.7) | +17% |
| READY of 12 MB, all CPU, other threads included | 414 ms (403 to 427) | 434 ms (414 to 449) | +5% |
| The same, 3.6 MB | 119 ms (116 to 122) | 123 ms (119 to 129) | +3% |
| Starting the plugins after they are loaded, default settings | 0.6 ms (0.5 to 0.6) | 5.0 ms (4.9 to 5.1) | 9 times |
| The same, 127 plugins on | 9.7 ms (9.4 to 10.5) | 26.8 ms (26.4 to 27.9) | 2.8 times |
| Library in memory (code, data and bss; `size`) | 4.74 MB | 7.26 MB | +53% |
| `cinder-scan`, built here (the release's is static) | 12.5 MB | 12.9 MB | +3% |

- **READY:** Cinder now reads through the whole event to be sure which one it is, before it hides the login token from plugins.
  Alone that takes 7 ms for 12 MB. Where the rest of the added CPU time goes, on Cinder's own threads, wasn't looked into.
- **Starting the plugins:** loading them got faster by more than this, so the two together take about half as long at the default
  settings (below) and a quarter less with 127 plugins on (55 instead of 74 ms).
- **Library in memory:** it has the built-in JavaScript as bytecode and as source now. The memory that a process really uses
  after the start is about the same (15.6 against 15.4 MB).

## What got faster or smaller

Median, and in brackets the 10th and 90th percentile.

| What | Before | After | Change |
|---|---|---|---|
| Click to `main()`, with the generated launcher | 11.5 ms (11.2 to 11.8) | 6.4 ms (6.2 to 6.8) | -44% |
| The same, when an update check is due | 12.2 ms (11.9 to 13.3) | 6.7 ms (6.6 to 7.2) | -45% |
| Click until the plugins have started | 82.0 ms (81.8 to 82.6) | 46.8 ms (46.5 to 47.1) | -43% |
| First start after a Discord update, a server that never answers | 15.0 s (14.9 to 15.3) | 3.9 s (3.8 to 4.0) | -74% |
| JavaScript: loading and starting the plugins, default settings (CPU) | 63.8 ms (63.3 to 64.6) | 32.5 ms (32.0 to 33.1) | -49% |
| READY of 12 MB with FakeNitro: CPU on the gateway thread | 350 ms (346 to 353) | 45.4 ms (43.6 to 47.5) | -87% |
| The same, 3.6 MB | 105 ms (104 to 108) | 13.4 ms (12.5 to 13.9) | -87% |
| Longest wait of a click while a 12 MB READY is read, 127 plugins on | 448 ms (439 to 470) | 28.4 ms (26.8 to 33.0) | -94% |
| Opening a channel (50 messages): how long Discord waits, default settings | 5.4 ms (5.3 to 6.4) | 0.04 ms (0.04 to 0.05) | -99% |
| The same, all CPU, other threads included | 5.9 ms (5.7 to 6.8) | 1.8 ms (1.7 to 2.0) | -69% |
| The same wait, 127 plugins on | 12.9 ms (12.6 to 13.2) | 6.9 ms (6.7 to 7.0) | -47% |
| Right-click on a message, MessageLogger on (CPU) | 4.8 ms (4.7 to 4.8) | 0.07 ms (0.07 to 0.08) | -98% |
| The same, 127 plugins on | 6.4 ms (6.4 to 6.6) | 1.8 ms (1.8 to 1.8) | -72% |
| READY of 12 MB with 127 plugins on: CPU on the gateway thread | 364 ms (358 to 374) | 328 ms (322 to 331) | -10% |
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
| Through the launcher, during the timings of the day before | **3 of 123** | 0 of 120 |

All were SIGSEGV. An earlier try of the launcher part ended when the older version crashed twice in a row and its launcher then left
Cinder out. How often a real Discord was hit isn't known.

## No difference beyond the noise

- The library alone, without the launcher, adds about 0.5 ms before `main()` in both.
- The first start after a Discord update when the network refuses at once: 932 against 864 ms.
- An update check that finds nothing: 90 ms of CPU in both. What changed is when it runs: 20 s after Discord started, no longer
  at the same moment.

## Method

- **Machine:** 4 cores of an Intel Xeon in a virtual machine, Linux 6.18, g++ 13.3. Both versions built with their own `build.sh`,
  same compiler. Nothing else ran on it, except during the rows from the day before (load 2 to 4).
- **Turns:** every sample is a process of its own, and the versions take turns (before, after, after, before), so other work hits both.
  At least 15 samples each; 30 for the launcher.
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
