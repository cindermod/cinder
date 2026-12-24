# The live test rig

Runs the real Linux client, with Cinder in it, against a made-up Discord on this machine: three servers, 40 members,
channels, a forum, private conversations and one message of every kind. Nobody in it exists.

It is for testing Cinder **offline**. It never talks to Discord and needs no account:

- the client gets a network namespace of its own (`unshare -n`) that contains nothing but the made-up server, so it
  can't reach the network even where it ignores the proxy settings. The machine's services that would look a name up or
  open a page for it (systemd-resolved, nscd, D-Bus, avahi) are hidden from it. Without namespaces it isn't started;
- the server (`server.mjs`) is an HTTPS proxy that answers for Discord's names itself. It opens no connection to
  anywhere, and refuses every other name;
- the client trusts only a certificate authority made for the run. Its home, keyring and settings are empty ones in the
  run's folder. Don't type a real password into it: there is no reason to.

The client and the binary aren't changed for it. The made-up account is one that takes part in the rollout of the new
client, as Discord's server would say it.

## Start it

Needs Linux, node 22.15 or newer, Python 3, openssl, unshare (util-linux), dbus-run-session, Xvfb, xdotool and
ImageMagick's `import`; openbox is nice to have, `--wayland` needs weston. No root: an ordinary user will do, only
Ubuntu 24.04 and newer have to be told to allow it (the message says how). The first start reads the
whole client and takes longer. Once in a fresh checkout ([building](../../../docs/building.md) has the details):

    git submodule update --init
    sh runtime/build.sh
    (cd scanner && cargo build --release)

Then:

    python3 runtime/test/live/run.py --phoenix ~/.local/opt/discord-phoenix

It fills in the login form and opens #general; Ctrl+C ends it. The options that matter:

| Option | |
|---|---|
| `--folder DIR` | everything of this rig: home, logs, certificates, `rig.json`. One rig per folder, kept between starts |
| `--display :91` | the X display; started if it isn't there. Default: a free one from :200. On your own desktop's display a click on a link can reach your running browser |
| `--shot FILE --once` | log in, wait (`--wait 8`), take a picture, end |
| `--open NAME` | the channel or friend to open: `showcase`, `ideas`, `"Pixel Pancake"`, `friends` |
| `--no-cinder` | Discord alone, to compare |
| `--plugins A,-B` | plugins on and off, kept in the folder; `--plugins=-B` when the first one goes off. A name that no plugin has is pointed out |
| `--settings FILE` | a Cinder settings.json to put over the folder's |
| `--installed` | the Cinder that `linux.py --install` put into the folder's home, started by its launcher |
| `--keyring` | with a keyring, so the login is kept from start to start. Needs gnome-keyring |
| `--quiet` | nobody types or writes on their own |
| `--keep-notices` | the bars at the top stay. Without it those of the first 20 seconds get a click on their close button, Cinder's too |
| `--wayland` | the client in weston, which fills the display |
| `--repo DIR`, `--runtime FILE` | another checkout or build |
| `--env NAME=VALUE`, `-- ARGS` | for the client. `--env BROWSER=/bin/true` when a browser opens over it at the start |
| `--login` | stay at the login form |

Several at once: each needs its own `--folder`; displays and ports are picked free by themselves.

Without `--phoenix` the options act on the rig that runs in `--folder`:

    python3 run.py --folder F --shot now.png
    python3 run.py --folder F --send '{"t": "TYPING_START", "d": {...}}'
    python3 run.py --folder F --ask /world
    python3 run.py --folder F --ask /message --body '{"channel": "general", "author": "Pixel Pancake", "content": "hi"}'
    python3 run.py --folder F --stop

## Click and type

    export DISPLAY=:91
    xdotool mousemove 700 813 click 1 type --delay 20 "hello"; xdotool key Return
    xdotool mousemove 600 450 click 3            # a context menu
    xdotool mousemove 600 450 click --repeat 5 4 # scroll up (5: down)

The window is 1280 by 800 at (60, 50) on the 1400 by 900 display; with `--wayland` it fills the display.

## The control port

HTTP on 127.0.0.1, the port is in `rig.json`. Channels and people go by name or id.

| | |
|---|---|
| `GET /state`, `GET /world` | who is connected, what the client missed; every id |
| `GET /sent?op=4&since=N` | gateway frames the client sent, tokens hidden |
| `GET /requests?path=/messages&since=N` | REST requests, with bodies |
| `GET /missing` | what it asked for and the server doesn't have |
| `GET /messages?channel=general&limit=5` | what is stored |
| `POST /event {t, d}` | any gateway event, as is |
| `POST /message {channel, author, content, ...}` | somebody writes; other fields go into the message |
| `POST /history {channel, count}` | older messages before the channel's own, to scroll through |
| `POST /typing {channel, author}`, `POST /reaction {channel, message, author, emoji, remove}` | |
| `POST /presence {user, status, activities}` | |
| `POST /voice {user, channel, self_mute, ...}` | joins, moves, or leaves with `channel: null` |
| `POST /call {channel, end}` | a friend calls |
| `POST /reconnect {fresh}` | the client has to resume, or log in again |
| `POST /down {seconds, forget}` | the server is gone for so long: every connection breaks, new ones too. `forget`: the client has to log in again |
| `POST /web {url, body or base64, status, type}` | an answer for another site, for plugins that ask one (`SITES` in `run.py`): every address that starts with `url` gets it. Without one the site is refused |
| `POST /ready {field: value}` | put over READY at the next login |

## How fast it is

    python3 runtime/test/live/bench.py --phoenix ~/.local/opt/discord-phoenix --folder ~/cinder-bench

Discord alone, Cinder as installed and Cinder with every plugin on take turns: start, idle, scrolling, 20 messages a
second, changing channels, typing, minutes of traffic. It takes about two hours and wants a machine that does nothing
else; `--only start --runs 5` is a short part. What it found and how it counts: [benchmarks.md](../../../docs/benchmarks.md#in-the-real-client).

## Does it stay up

    python3 runtime/test/live/soak.py --phoenix ~/.local/opt/discord-phoenix --folder ~/cinder-soak --starts 25
    python3 runtime/test/live/soak.py --phoenix ~/.local/opt/discord-phoenix --folder ~/cinder-soak --minutes 25

Starts (four clients at a time), or a long walk with every plugin on: channels, menus, settings pages, plugins and
themes switched, the window resized and minimised, the connection lost, while people write all the time. It ends with 1
after a crash, a hang, or a line in Cinder's log that isn't expected, and writes the memory every half minute.
`--side alone` walks the same steps in Discord alone, `--wayland` in weston, `--seed` picks other steps.

## Files

`data.mjs` the made-up world, `gateway.mjs` the websocket, `rest.mjs` the routes, `server.mjs` proxy, pictures and
control port, `voice.mjs` the voice server's websocket, `images.mjs`, `etf.mjs`, `ws.mjs`, `proto.mjs` helpers without
dependencies. `../live_rig_test.mjs` tests them, and that there is no way out of the client's namespace, without a
client. Ids of servers, channels, roles and people are the same on every start, those of messages aren't.

## Known gaps

- The login isn't kept, except with `--keyring`: there is no keyring in the rig. The bar in which the client says so is closed by `run.py`,
  also the one that offers the last voice channel again.
- Voice: a joined channel says "Voice Connected", and other people's voice states and calls show. Nobody makes a sound,
  no stream has a picture, and there is no key exchange for the end-to-end encryption.
- Videos, the shop, quests, Nitro pages and the QR login are empty or missing; server settings open, mostly empty.
- Drawing is done by the CPU (llvmpipe): frame times say nothing about a real graphics card.
