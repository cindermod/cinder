# Benchmarks

What the Linux version costs, compared with `main` before the Linux v1 work (0fd5dbe7, "before"; the branch at d12f86df is
"after"), measured on 2026-12-24. The crash counts, the update rows and the bundle's older side are from the day before, at
fce7db8f. **Only the part ["In the real client"](#in-the-real-client) was measured in a real Discord.** Everything else compares two
versions of Cinder and doesn't say how fast Discord feels: the starts use a small stand-in program that has what Cinder looks for
before `main()`, and the rest calls what Cinder's hooks call, with made-up data.

## In the real client

Discord 2.0.102170 for Linux against a stand-in server ([the rig](../runtime/test/live/README.md)), 2026-12-24, at b8a63b31:
Discord alone, Cinder as it is installed, and Cinder with every plugin on (130). **The graphics are
software Vulkan** (llvmpipe), so frame times are longer than with a graphics card and only the comparison means something.

### Where Cinder costs more than 5%

| What | Discord alone | Cinder, as installed | Cinder, all plugins on | Change | With all |
|---|---|---|---|---|---|
| Memory of its own after 5 minutes of traffic | 147 MB (146 to 151) | 156 MB (155 to 159) | 166 MB (165 to 169) | +6% | +13% |
| The same, 8 s after the start | 149 MB (145 to 150) | 155 MB (151 to 156) | 160 MB (159 to 161) | +4% | +8% |
| Memory (RSS) after 5 minutes of traffic | 504 MB (503 to 508) | 517 MB (514 to 521) | 537 MB (535 to 539) | +3% | +6% |
| Start: CPU of the main thread in the first 8 s | 593 ms (549 to 624) | 602 ms (569 to 639) | 763 ms (700 to 807) | noise | +29% |
| Nothing happens: CPU, of one core | 1.66% (1.44 to 1.90) | 1.71% (1.56 to 1.96) | 2.13% (1.75 to 2.58) | noise | +28% |
| 20 messages a second: the slowest 1% of the frames take at least | 12.5 ms (9.6 to 16.3) | 12.2 ms (10.0 to 16.1) | 16.4 ms (12.2 to 22.2) | noise | +31% |

At the default settings that is 9 MB of memory. Nothing else there was slower than the noise.

- **Memory:** nearly all of it lies outside Discord's own heap, where Cinder's JavaScript engine keeps its objects: 8 MB at the default
  settings, 15 MB with every plugin on, shortly after the start (one look at each process). In one longer run of each the difference to
  Discord alone was 12 to 14 MB after 10 and after 20 minutes at the default settings, so it stopped growing. With every plugin on
  it was 28 and 31 MB, about 1.5 KB for each new message, which is what MessageLogger keeps ([below](#what-got-faster-or-smaller)); that
  it is MessageLogger wasn't checked. Not changed.
- **20 messages a second, all plugins: one cause found and fixed.** TypingIndicator redrew the whole window, 20 to 30 ms, each time
  somebody began or stopped typing in any channel, also in text channels, whose rows Discord doesn't build again in such a redraw.
  It now asks only for voice and stage channels. In the session before the fix (12 runs, a quieter hour) the slowest 1% took
  23.6 ms against 10.5 ms for Discord alone, +126%. What is left is probably more to draw in each message: decorations, badges, the message
  box's buttons. The median frame (9.5 against 3.5 ms) isn't comparable: NoTypingAnimation stops the typing dots, and so half of the frames, the cheap ones.
- **Start, all plugins:** mostly Discord drawing what the plugins add, and one more repaint of the window (about 80 ms) when
  ClientTheme gets the light theme's colours. Not changed.
- **Nothing happens, all plugins:** half a percent of one core. The cause wasn't looked for further.

### Everything else

| What | Discord alone | Cinder, as installed | Cinder, all plugins on | Change | With all |
|---|---|---|---|---|---|
| Start to the first window drawn | 217 ms (178 to 238) | 199 ms (165 to 243) | 190 ms (175 to 242) | noise | noise |
| Start to the messages loaded | 420 ms (297 to 452) | 380 ms (248 to 462) | 418 ms (379 to 483) | noise | noise |
| Start to the channel on the screen | 799 ms (703 to 842) | 753 ms (671 to 820) | 816 ms (777 to 891) | noise | noise |
| CPU of the first 8 s | 1,451 ms (1,371 to 1,522) | 1,149 ms (1,071 to 1,258) | 1,431 ms (1,313 to 1,543) | -21% | noise |
| Memory (RSS) 8 s after the start | 504 MB (497 to 505) | 515 MB (507 to 517) | 526 MB (525 to 528) | +2% | +4% |
| Scrolling a long channel: a frame | 5.3 ms (4.1 to 7.2) | 5.5 ms (4.7 to 6.7) | 5.8 ms (4.4 to 7.7) | noise | noise |
| The same, the slowest 1% take at least | 8.2 ms (5.9 to 12.6) | 9.1 ms (7.2 to 12.3) | 10.2 ms (6.8 to 14.5) | noise | noise |
| The same: CPU, of one core | 99% (79 to 105) | 102% (92 to 108) | 100% (82 to 107) | noise | noise |
| 20 messages a second: CPU, of one core | 44% (39 to 51) | 43% (40 to 51) | 39% (33 to 45) | noise | noise |
| The same, the main thread's | 25% (21 to 31) | 24% (22 to 30) | 20% (17 to 25) | noise | -19% |
| Click on another channel until its messages are there | 40.7 ms (35.3 to 47.2) | 40.5 ms (37.0 to 46.2) | 42.9 ms (38.2 to 49.6) | noise | noise |
| Key to the letter on the screen | 10.5 ms (8.8 to 11.5) | 10.1 ms (9.1 to 11.8) | 11.2 ms (9.6 to 12.1) | noise | noise |
| 5 minutes of 4 messages a second: CPU | 72 s (65 to 83) | 74 s (66 to 86) | 36 s (33 to 42) | noise | -50% |

- **Less CPU at the start isn't Cinder being fast.** Cinder turns Discord's crash reports off, and Discord then leaves out a thread
  that starts with them, called `client-integrity`, which takes about 400 ms of CPU. Take that away and Cinder's own start costs
  about 100 ms of CPU, on other threads than the main one.
- **Less CPU in traffic with every plugin on** comes from NoTypingAnimation: the dots under the chat no longer move.
- **Scrolling with every plugin on:** in the quieter session before the fix the difference did count: 5.4 against 4.7 ms a frame,
  +13%, and 9.1 against 7.1 ms for the slowest 1%. Take it as real; here the noise hides it.

### How it was measured

- **Turns and noise:** as [below](#method), a client of its own for every sample, 20 for each start and use, 10 for the traffic. The
  virtual machine was up to a fifth slower in some hours than in others, for all three alike, so small differences drown.
- **Start:** a warm one, by the generated launcher for Cinder. The login is kept in a keyring and the channel is asked for on the
  command line. The times come from the client's own log ("startup milestone"), and the channel on the screen from the pixels.
  Discord's update check and a real network aren't in it.
- **Frames:** the client's own numbers for each (`draw_ms`), for which its log says more than usual. So all three write a little more.
- **Keys, clicks and scrolling** come from outside through XTest, on a virtual screen (Xvfb). The end is a change of the pixels, read
  every few milliseconds. A real screen adds its own delay.
- **Traffic:** 4 messages a second for 5 minutes half of them in the open channel, with the three sides running at
  the same time so they share the machine's hour.
- **Memory of its own:** what no other process shares (`Anonymous` in `smaps_rollup`).
- **Not measured:** a graphics card, Windows, macOS, Discord 2.0.101989, voice, an account with hundreds of servers, hours of use.

Repeat it (about two and a half hours; it stays on the machine and needs no account):

```
sh runtime/build.sh
python3 runtime/test/live/bench.py --phoenix ~/.local/opt/discord-phoenix --folder ~/cinder-bench --runs 20 --only start
python3 runtime/test/live/bench.py --phoenix ~/.local/opt/discord-phoenix --folder ~/cinder-bench --runs 20 --only use
python3 runtime/test/live/bench.py --phoenix ~/.local/opt/discord-phoenix --folder ~/cinder-bench --runs 10 --only traffic
```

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
- **Not measured in these parts:** anything in a real Discord, frame times, other compilers or distributions, the release container's build.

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
