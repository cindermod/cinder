# Benchmarks

What the Linux version costs, measured on 2026-12-24 and 25, after `develop` was merged into the Linux v1 work. Two comparisons:

- **[In the real client](#in-the-real-client)**: Discord with and without this Cinder (at c9542719). Only this part was measured in
  a real Discord.
- **[Against `develop`](#against-develop)**: this Cinder (at 323f43e4) and `develop` as it was merged (6fa8e096). It doesn't say how fast
  Discord feels: the starts use a small stand-in program that has what Cinder looks for before `main()`, and the rest calls what
  Cinder's hooks call, with made-up data.

In short: as installed, Cinder costs 3 to 7 MB of memory of its own (5 to 12 MB of RSS), and nothing else was slower than the noise. With all 136 plugins on
it draws and computes more, as listed below.

## In the real client

Discord 2.0.102170 for Linux against a stand-in server ([the rig](../runtime/test/live/README.md)): Discord alone, Cinder as it is
installed, and Cinder with every plugin on (136). **The graphics are software Vulkan** (llvmpipe), so frame times are longer than with
a graphics card and only the comparison means something. Median, and in brackets the 10th and 90th percentile.

### Where Cinder costs more

| What | Discord alone | Cinder, as installed | Cinder, all plugins on | Change | With all |
|---|---|---|---|---|---|
| Memory of its own after 5 minutes of traffic | 148 MB (147 to 150) | 155 MB (155 to 156) | 169 MB (167 to 170) | +5% | +14% |
| The same, 8 s after the start | 149 MB (148 to 149) | 152 MB (151 to 156) | 160 MB (157 to 161) | +2% | +8% |
| Memory (RSS) after 5 minutes of traffic | 516 MB (512 to 518) | 528 MB (525 to 528) | 550 MB (547 to 552) | +2% | +7% |
| Start: CPU of the main thread in the first 8 s | 523 ms (506 to 540) | 538 ms (524 to 554) | 744 ms (721 to 767) | noise | +42% |
| Start: CPU of all threads in the first 8 s | 1,309 ms (1,285 to 1,373) | 1,025 ms (1,010 to 1,039) | 1,407 ms (1,359 to 1,422) | -22% | +7% |
| Nothing happens: CPU, of one core | 1.29% (1.22 to 1.46) | 1.34% (1.27 to 1.46) | 1.85% (1.72 to 1.95) | noise | +43% |
| 20 messages a second: the slowest 1% of the frames take at least | 8.08 ms (7.60 to 10.3) | 8.27 ms (7.77 to 8.79) | 10.5 ms (10.1 to 13.2) | noise | +30% |
| Click on another channel until its messages are there | 34.5 ms (32.9 to 37.8) | 34.6 ms (32.9 to 35.6) | 38.3 ms (34.9 to 49.6) | noise | +11% |
| Key to the letter on the screen | 8.27 ms (7.86 to 8.89) | 8.21 ms (7.70 to 8.76) | 8.91 ms (8.57 to 9.80) | noise | +8% |

- **Memory:** an earlier version was looked at closer: nearly all of it lay where Cinder's JavaScript engine keeps its objects. With every
  plugin on it grows with the messages, probably those that MessageLogger keeps, about 1.5 KB each.
- **Start, all plugins:** mostly Discord drawing what the plugins add. One cause was found and fixed, for the default settings too:
  each start redrew the whole window for the lines at the end of Discord's settings, which weren't open. That was about 25 ms.
- **Less CPU at the start isn't Cinder being fast.** Cinder turns Discord's crash reports off, and Discord then leaves out a thread
  that starts with them, called `client-integrity`, which took about 400 ms of CPU when it was looked at in an earlier version. Without that, Cinder's
  own start costs roughly 100 ms of CPU, nearly all on other threads than the main one.
- **Nothing happens, all plugins:** once a second Cinder asks the plugins for what they show in Discord's window, most of all under each
  message of the open channel (MessageAccessories). That takes 4 to 8 ms. In one run without it the difference to
  Discord alone was gone. Not changed, but for a small saving.
- **20 messages a second, all plugins:** probably more to draw in each message (decorations, badges, the message box's buttons). The median frame isn't
  comparable: NoTypingAnimation stops the typing dots, and so half of the frames, the cheap ones.

### Everything else

| What | Discord alone | Cinder, as installed | Cinder, all plugins on | Change | With all |
|---|---|---|---|---|---|
| Start to the first window drawn | 200 ms (145 to 210) | 169 ms (166 to 201) | 185 ms (173 to 211) | noise | noise |
| Start to the messages loaded | 358 ms (349 to 422) | 252 ms (244 to 362) | 394 ms (314 to 448) | -30% | noise |
| Start to the channel on the screen | 732 ms (718 to 778) | 668 ms (658 to 720) | 825 ms (699 to 887) | -9% | noise |
| Memory (RSS) 8 s after the start | 514 MB (511 to 515) | 519 MB (517 to 527) | 537 MB (532 to 538) | +1% | +4% |
| Scrolling a long channel: a frame | 3.26 ms (2.92 to 3.93) | 3.37 ms (2.97 to 3.89) | 3.92 ms (3.40 to 4.21) | noise | noise |
| The same, the slowest 1% take at least | 5.15 ms (4.53 to 6.78) | 5.24 ms (4.66 to 5.88) | 5.89 ms (5.59 to 6.56) | noise | noise |
| The same: CPU, of one core | 74% (70 to 87) | 73% (69 to 81) | 81% (74 to 88) | noise | noise |
| 20 messages a second: CPU, of one core | 35% (32 to 40) | 35% (32 to 38) | 32% (29 to 35) | noise | -8% |
| The same, the main thread's | 18% (17 to 22) | 18% (16 to 20) | 16% (14 to 17) | noise | -15% |
| 5 minutes of 4 messages a second: CPU | 58 s (57 to 62) | 59 s (58 to 63) | 32 s (31 to 33) | noise | -45% |

- **Less CPU in traffic with every plugin on** comes from NoTypingAnimation: the dots under the chat no longer move.
- **Scrolling with every plugin on:** 0.7 ms more for each frame. That is within the noise here, but the session before this one showed the same,
  and in an earlier one it counted. Take it as real.

### Does it stay up

`runtime/test/live/soak.py`, on 2.0.102170 and on 2.0.101989: 20 starts of each, half of them with every plugin on, and a walk of 15 minutes with
every plugin on (menus, settings, plugins and themes switched, lost connections, 10 things a second from other people), and 5 minutes on
Wayland (2.0.102170). It found no crash, no hang and no error in Cinder's log.

**Memory still grew at the end of the walk**: from 172 MB of its own to between 266 and 278 MB, by 1.6 to 2.1 MB a minute. This Cinder before the
merge did the same on the same walk (171 to 264 MB, 1.8 MB a minute), so the merge didn't bring it. Whether it stops, and what
keeps it, wasn't found out.

### How it was measured

- **Turns and noise:** as [below](#method), a client of its own for every sample, 12 for each start and use, 5 for the traffic.
- **Start:** a warm one, by the generated launcher for Cinder. The login is kept in a keyring and the channel is asked for on the
  command line. The times come from the client's own log ("startup milestone"), and the channel on the screen from the pixels.
  Discord's update check and a real network aren't in it.
- **Frames:** the client's own numbers for each (`draw_ms`), for which its log says more than usual. So all three write a little more.
- **Keys, clicks and scrolling** come from outside through XTest, on a virtual screen (Xvfb). The end is a change of the pixels, read
  every few milliseconds. A real screen adds its own delay.
- **Traffic:** 4 messages a second for 5 minutes, half of them in the open channel, with the three sides running at
  the same time so they share the machine's hour.
- **Memory of its own:** what no other process shares (`Anonymous` in `smaps_rollup`).
- **Not measured:** a graphics card, Windows, macOS, voice, an account with hundreds of servers, hours of use. The times on 2.0.101989.

Repeat it (about an hour and a half; it stays on the machine and needs no account):

```
sh runtime/build.sh && (cd scanner && cargo build --release)
python3 runtime/test/live/bench.py --phoenix ~/.local/opt/discord-phoenix --folder ~/cinder-bench --runs 12 --only start,use
python3 runtime/test/live/bench.py --phoenix ~/.local/opt/discord-phoenix --folder ~/cinder-bench --runs 5 --only traffic
```

## Against `develop`

### What is slower or bigger

| What | `develop` | This version | Change |
|---|---|---|---|
| Longest wait of a click while a 12 MB READY is read, MessageLogger on | 15.6 ms (13.1 to 18.9) | 21.8 ms (16.0 to 36.6) | +40% |
| Starting the plugins after they are loaded, all 136 on | 35.4 ms (34.6 to 35.8) | 36.6 ms (35.9 to 36.9) | +3% |
| Looking for Discord's functions after a Discord update, 2.0.102170 | 0.86 s (0.82 to 0.87) | 1.26 s (1.22 to 1.34) | +47% |
| Library in memory (code, data and bss; `size`) | 5.55 MB | 7.71 MB | +39% |
| `cinder-scan`, built here (the release's is static) | 12.9 MB | 13.7 MB | +6% |

- **Longest wait of a click:** about 6 ms more, once, at the login of a very big account. With the default settings and with all plugins
  it points the same way, within the noise; with FakeNitro it is 41% shorter. The cause wasn't found.
- **Looking for Discord's functions:** once after each Discord update, 5 runs each. It looks for more of them now, for the plugins that
  work on Linux.
- **Library in memory:** it has the built-in JavaScript as bytecode and as source now, and more hooks. A process that only loads Cinder's
  JavaScript with the default settings uses a little less memory than before (16.7 against 17.3 MB).

### What is faster or smaller

| What | `develop` | This version | Change |
|---|---|---|---|
| Click to `main()`, with the generated launcher | 14.5 ms (14.0 to 14.9) | 6.76 ms (6.51 to 7.14) | -53% |
| The same, when an update check is due | 15.4 ms (15.1 to 17.5) | 7.21 ms (6.92 to 7.79) | -53% |
| Click until the plugins have started | 126 ms (125 to 126) | 57.4 ms (57.0 to 58.3) | -54% |
| First start after a Discord update, a server that never answers | 15.0 s (14.9 to 15.1) | 3.96 s (3.87 to 4.00) | -74% |
| The same, a network that refuses at once | 765 ms (762 to 797) | 724 ms (718 to 752) | -5% |
| JavaScript: loading and starting the plugins, default settings (CPU) | 99.7 ms (99.2 to 101) | 36.5 ms (36.2 to 37.2) | -63% |
| The same, all 136 plugins on | 133 ms (132 to 134) | 67.8 ms (67.1 to 68.2) | -49% |
| READY of 12 MB: CPU on Discord's gateway thread, default settings | 105 ms (99.9 to 108) | 54.7 ms (49.8 to 65.1) | -48% |
| The same with FakeNitro | 505 ms (498 to 583) | 60.9 ms (56.5 to 76.1) | -88% |
| The same, all plugins on | 519 ms (513 to 526) | 336 ms (329 to 347) | -35% |
| READY of 3.6 MB, default settings | 29.8 ms (29.1 to 30.5) | 14.8 ms (13.5 to 15.5) | -50% |
| READY of 12 MB, all CPU, other threads included, default settings | 506 ms (491 to 549) | 454 ms (439 to 488) | -10% |
| Opening a channel (50 messages): how long Discord waits, default settings | 3.20 ms (3.15 to 3.24) | 0.04 ms (0.04 to 0.05) | -99% |
| The same, all plugins on | 15.0 ms (14.9 to 15.1) | 8.61 ms (8.50 to 8.72) | -42% |
| The same, all CPU, other threads included, default settings | 3.45 ms (3.34 to 3.57) | 1.65 ms (1.58 to 1.80) | -52% |
| Right-click on a message, MessageLogger on (CPU) | 0.24 ms (0.24 to 0.24) | 0.08 ms (0.08 to 0.08) | -68% |
| The same, all plugins on | 7.06 ms (7.03 to 7.08) | 2.08 ms (2.07 to 2.10) | -71% |
| Memory (RSS) after a READY of 12 MB, default settings | 156 MB (156 to 156) | 130 MB (129 to 130) | -17% |
| The same with FakeNitro | 243 MB (243 to 243) | 142 MB (142 to 142) | -42% |
| The same, all plugins on | 286 MB (286 to 286) | 164 MB (164 to 164) | -43% |
| MessageLogger, each message it keeps | 6.5 KB | 1.5 KB | -77% |
| `libcinder.so` as it is released | 65.4 MB | 7.5 MB | -89% |
| Linux bundle (`tar.gz` of the library, scanner and patcher) | 26.8 MB | 6.7 MB | -75% |
| Symbols the library exports | 631 | 4 | |

**READY** (what Discord sends at the login) was read through several times on the way in: by the check for a repeated event, by the guard of
the login token, and by the code that tells accounts apart. It is read fewer times now, and in blocks of 64 bytes on x86-64.
Right after the merge, before that change, this version took 88 ms for 12 MB.

### Crashes before `main()`

| Starts | `develop` | This version |
|---|---|---|
| One at a time | 0 of 300 | 0 of 300 |
| Eight at a time, with four other busy processes on four cores | **6 of 300** | 0 of 300 |
| Through the launcher, during the timings | 0 of 90 | 0 of 90 |

All were SIGSEGV. How often a real Discord is hit isn't known.

### No difference beyond the noise

- The library alone, without the launcher, adds about 0.5 ms before `main()` in both.
- An update check that finds nothing takes 80 ms of CPU in both. What changed is when it runs: 20 s after Discord started, no longer
  at the same moment.

## Method

- **Machine:** 4 cores of an Intel Xeon in a virtual machine, Linux 6.18, g++ 13.3. Both versions built with their own `build.sh`,
  same compiler. No other work ran beside the measurements.
- **Turns:** every sample is a process of its own, and the versions take turns (before, after, after, before), so other work hits both.
  At least 15 samples each; 30 for the launcher.
- **Noise:** a difference counts when the 99% interval of the difference of the medians (bootstrap) leaves out 0. With this many rows, one
  that counts can still be chance.
- **Libraries:** each as its own release has it, so `develop`'s with its debug information.
- **"Click":** the start of the launcher script. Discord's own part (window, network, login) isn't in it.
- **Stand-in after a Discord update:** padded to 460 MB, about as big as Discord. It has almost no code to scan, so the time of a
  real scan isn't in it.
- **"All plugins on":** the 136 that both versions have.
- **Not measured in these parts:** anything in a real Discord but the search for its functions, frame times, other compilers or distributions, the
  release container's build.

## Repeat it

Build both checkouts, each in a folder of its own ([building.md](building.md)), and for the start after a Discord update also their
scanner. Then:

```
git worktree add --detach ../cinder-before 6fa8e096
(cd ../cinder-before && git submodule update --init && sh runtime/build.sh && cd scanner && cargo build --release)
sh runtime/build.sh && (cd scanner && cargo build --release)
python3 runtime/test/bench_compare.py ../cinder-before . --out bench.json
```

It takes about 25 minutes, sends nothing to the network and touches no installed Cinder. `--only launcher,crash` runs parts of
it, `--runs` and `--starts` say how often, and `--show bench.json` prints the table again. For one build by itself there is
`sh runtime/test/perf_bench.sh`, which also fails when something became several times slower.
