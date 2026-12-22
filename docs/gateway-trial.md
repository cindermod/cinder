# Trying `gateway.inject` and `gateway.rewrite` on the phone

Both are finished in Discord's React Native client, but off in every build (`notReady` in `runtime/platform/ios/Loader/Loader.m`). This page says what has to be proven before each is switched on, what the tests already prove, and what only a real Discord can show.

## The switch

Only a build that says so tries them, and only for the plugins it names:

```
python tools/ios_package.py Discord.ipa <frameworks> <out> --try gateway.inject=PreviewMessage
```

This writes `CinderTry` into the app's `Info.plist`. Every other plugin that needs the feature still says “Not available on this platform”. There is no setting for it in the app, and without `--try` nothing changes. If Discord crashes at the start with it, the crash notes ([crash-notes.md](crash-notes.md)) switch the feature off, as any other. Such a build is only for ourselves.

## The order

1. **`gateway.inject` with PreviewMessage.** It does something only when the user taps the button or sends `/preview`, it changes nothing but the list of messages on the screen, and nothing waits for it.
2. **`gateway.rewrite` with iLoveSpam.** Every new message passes it, so it shows how fast and how stable it is, and it changes almost none of them (only those of accounts marked as spammers). It comes when 1. has run without a fault.

After that one plugin more at a time. `notReady` loses a feature only when everything below is proven for it.

## What has to be proven

| What | Tests on the fake phone | In the simulator |
| --- | --- | --- |
| Discord gets every event once, in its order | 3000 events in a row, with answers that come out of order | Chat in a busy server while somebody writes. No gaps, nothing twice |
| A plugin that fails, or answers nonsense, changes nothing | 11 kinds of broken plugin, each followed by an ordinary event | Not needed |
| A connection that is resumed | What was missed, `RESUMED`, then what is new | Airplane mode for 20 seconds, then for 10 minutes. The app in the background for the same times |
| A new session, or Discord's engine starting again | 20 new sessions while a message waits; a new engine | Switch accounts isn't tried (one account). Reload Discord, if it offers that |
| A huge event | A message of 600 KB goes on unasked (`gateway-big`). A server of 20 MB behind a message that waits stays Discord's own object | Open the app with the largest server the account is in |
| Memory over time | 30000 messages: the last 20000 add less than 8 MB | An hour in a busy channel. Memory at the start, after 10 minutes and at the end |
| Speed | None late | `gateway-ms-100` and `gateway-late` stay away |
| What is shown only here stays here | No request with a made-up message goes out | Preview, then answer, forward, react, edit, delete, copy the link: none does anything to the server. Leave the channel, come back, start the app again |

## What to look at in a run

The app counts fixed words, in its defaults under `Cinder.iOS.messages`. They hold no text, names or ids. Each of these with a number comes once, when that number is first reached.

`gateway.inject`:

| Word | Meaning | |
| --- | --- | --- |
| `inject-shown-1`, `-10`, `-100` | So many messages were shown | expected |
| `inject-changed-1`, `-10`, `-100` | So many messages on screen were changed | expected with plugins that change some, not with PreviewMessage |
| `inject-stopped` | A request that would have done something with a made-up message was stopped | expected when you try it |
| `inject-lost` | A message couldn't be shown: the channel isn't loaded | once when it really isn't, else a fault |
| `inject-open` | Requests can't be stopped here | a fault: stop the run |

`gateway.rewrite`:

| Word | Meaning | |
| --- | --- | --- |
| `gateway-asked-1` to `-10000` | So many events went to plugins | expected |
| `gateway-changed-1`, `-10`, `-100` | So many came back changed | expected with iLoveSpam only where there are spammers |
| `gateway-ms-10`, `-50`, `-100`, `-250` | The longest answer took at least so long | 10 and 50 are fine, more has to be explained |
| `gateway-held-10`, `-100`, `-1000` | So many events waited at once | 10 is fine after a reconnect, more has to be explained |
| `gateway-late`, `gateway-paused` | No answer in half a second; three times in a row | a fault |
| `gateway-big` | An event was too big to ask about | rare |
| `gateway` | An error in this part. Discord got the original | a fault |

## The first run

1. Build with `--try gateway.inject=PreviewMessage`, start it, and look at the plugin's page: `/preview` shows its message in the chat, the answers of CustomCommands come in a note above the message box, ValidUser says “Not available on this platform”.
2. Without using it: the same words and the same start time as the build before. `inject-` words must not be there.
3. `/preview hello` in a direct message with yourself, then in a server: the message is there, says “Only you can see this”, and a second device doesn't have it.
4. The last line of the table above, one by one.
5. Background and reconnect, then an hour with the app open.

Only then the same with `--try gateway.rewrite=iLoveSpam`, and with both.

Not compiled yet when this was written: the lines for `CinderTry` in `Host.swift` and `Loader.m`. The app's own check of each feature's state (`gateway.inject=yes`) shows whether they work.
