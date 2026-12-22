# The host contract

A plugin is one file. It must run unchanged on Windows, macOS, Linux and phones. For that, everything a plugin can do goes through one interface, and each platform implements it. This page describes that interface.

- **Runtime**: `runtime/js/cinder.js`, the shims next to it (`@api/*`, `@webpack/common`, `cinder/*`) and the built plugins. The same files everywhere.
- **Host**: the native side that runs them. Today that is the C++ core on desktop. On phones there are two hosts in one app, one for each of Discord's clients (React Native and Phoenix).

Status: the functions exist on desktop. The phone side is being built in `runtime/host` and `runtime/platform`. On desktop a message can't be cancelled yet: the request is already on its way when plugins see it.

## How the two sides talk

- The runtime calls the host through `globalThis.__native`.
- The host calls the runtime through `globalThis.__cinder`.
- Values are strings, numbers and booleans. Anything bigger is JSON text.

Both sides are grouped into **features**, for example `toast` or `menu.message`. A host offers a feature completely or not at all. The list is at the end of this page and, for programs, in `runtime/host/contract.json`.

Names say what a feature does, not how one system does it. A menu is `menu.message`, whether a right click or a long press opens it.

## Asking what a host can do

The host has one function for this:

```js
__native.hostInfo() // JSON:
{
  "contract": 1,
  "platform": "ios",          // windows, macos, linux, ios, android
  "client": "react-native",   // or "phoenix"
  "arch": "arm64",
  "features": {
    "toast": "yes",
    "menu.message": "starting",
    "keys": "no",
    "text.typing": "missing",
    "hook.linkTrust": "yes"
  }
}
```

| State | Meaning | Shown to the user |
| --- | --- | --- |
| `yes` | It works. | nothing |
| `starting` | Discord hasn't loaded that part yet. | nothing |
| `no` | This platform doesn't have it. | "Not available on this platform: keyboard shortcuts" |
| `missing` | The host has it, but didn't find its place in this version of Discord. | "Doesn't work with this version of Discord: typing text" |

Rules:

- A feature that isn't in the list counts as `no`.
- A name that begins with `hook.` is a change that only one or two plugins need, for example `hook.linkTrust` for AlwaysTrust.
- The answer can change. The host then calls `__cinder.hostChanged()`.

How a state changes:

```
           found                    engine restarts, or the other client starts
starting ---------> yes ------------------------------------------------> starting
    |                ^
    | not there      | found after all
    +---> missing ---+
```

- When a feature becomes `yes`, its module is told once (`connected`). There it sends the client what is wanted now, for example the list of events.
- When it stops being `yes`, for any reason, its module is told once (`disconnected`). There it forgets everything that belonged to that client.
- Neither changes a saved setting.
- A plugin that can’t work without the feature (`needs`) keeps running while its state is `starting`, for example because the client is being replaced. When the state becomes `no` or `missing`, the plugin stops, and it starts again by itself, once, when the feature is there. So changing the client never leaves two listeners.
- A client says everything it reports anew when it is told that it is wanted, also “nothing”: for example which channel is open. What the client before it said doesn’t count any more.
- A host without `hostInfo` is an old desktop core. There the runtime takes a feature as `yes` when its functions exist.
- `hostInfo` holds no names, ids or account data.

For plugins that want to ask, there is one function. Most never need it:

```js
import { hostHas } from "cinder/host";
if (hostHas("menu.message")) { ... }
```

`IS_WINDOWS`, `IS_MAC` and `IS_LINUX` in `@utils/constants` come from `platform`. On a host without `hostInfo` that is Windows. `IS_MOBILE` is Cinder’s own addition: iOS or Android.

## Choices

Many small plugins only want Discord to decide one thing differently: which page the GIF picker opens on, whether the typing dots move. Such a plugin says so in `definePlugin`, and needs no code for a system:

```js
choices: { "gifs.tap": "insert" }
choices: { "links.trusted": () => settings.store.domain }   // depends on an option
```

- **A choice is a value from the list below, never code.** Only this name with this value goes to a client. A name or value that isn't in the list is ignored, with one line in the log. The client checks it again.
- Most choices have a list of values. A number has a range with steps instead, `{ min, max, step }`: it is brought to the nearest step inside the range, on both sides. Something that is no number, `NaN` and infinity are refused. `0` is a value like any other.
- A function runs in the runtime, when a plugin starts or stops or an option changes. `false`, `null` and `undefined` mean "no opinion".
- **A choice is the same everywhere.** The function isn't told a server or a channel and isn't asked again when the user goes to another one. So a plugin that decides by server, channel or message must not use a choice, because its value would be wrong after the next switch. That needs a feature that gets the server or the message in its question, such as `text.channelRow`.
- With two plugins that want different values, the first one in the settings list (by name) decides. The page of the other says so: "GifPaste decides here: a tap on a GIF".
- The client keeps the values. Discord's code reads one where it decides, so nothing waits or is asked while Discord draws or the user types.
- A new choice needs an entry under `choices` in `contract.json` and the place in Discord that reads it, `react-native/hook.<name>.js` with `choice("...")` from `lib/choices.js`. Several choices can belong to one place. The build sees which hook a plugin's choices need.
- A choice must not take away a warning that protects the user. `links.trusted` answers "You are leaving Discord" and nothing else: warnings about dangerous files and blocked sites stay.
- Where a plugin does less on phones, its line under `notes` in `plugins.json` says so on its page.
- Don't confuse a plugin's `choices` with the values of a setting. Those are the setting's `options`, as in Vencord.

**On desktop later:** `native.cpp` of these plugins asks "is GifPaste on" and reads its options itself. The runtime's half (`features/choices.js`, `lib/choose.js`) has nothing about phones in it. If the desktop core takes the same `set({ name: value })`, keeps the text and offers `cinder_choice("gifs.tap")`, a hook reads that instead of a plugin's name and settings. Then the C++ belongs to the place in Discord, not to one plugin, and another plugin can make the same choice.

<!-- choices -->

| Choice | Values | What it decides |
| --- | --- | --- |
| `links.trusted` | `true` | Every domain counts as trusted. Warnings about files and blocked sites stay. |
| `gifs.startPage` | `"favorites"` | The page the GIF picker of a chat opens on. |
| `gifs.tap` | `"insert"` | What picking a GIF in a chat does: put its link into the message box. |
| `composer.counter` | `"always"` | When the message box shows how long the text is. |
| `emojis.first` | `"favorites"` | The emoji list while typing “:”. The user’s own favorites, as Discord knows them, before the others. |
| `emojis.shown` | `"unicode"` `"currentServer"` | The emoji list while typing “:”: no emoji of servers, or only those of the server whose channel is typed in. |
| `time.rounding` | `"down"` | 7.6 years ago is “7 years ago”. |
| `messages.imageLink` | `"show"` | Whether a message that is only the link of a picture shows the link too. |
| `typing.dots` | `"still"` | Whether the dots of the typing indicator move. |
| `forums.layout` | `"list"` `"gallery"` | How a forum looks until the user picks something there. |
| `forums.order` | `"activity"` `"created"` | How a forum is sorted until the user picks something there. |
| `app.badge` | `"none"` | The number on the app icon, as far as the app sets it itself. One that comes with a push is the system’s. |
| `calls.idle` | `"stay"` | Whether a private call that nobody else is in ends by itself after three minutes. |
| `calls.timer` | `"stopwatch"` `"human"` | How long this device has been in its call, behind the title of the voice panel: 01:02:03 or 1h 2m 3s. |
| `calls.maxVolume` | 1 to 5 in steps of 0.5 | Where the volume sliders of a user and a stream end, as a multiple of Discord’s own end. The account never gets more than Discord’s own. |
| `requests.friendCount` | `"hidden"` | Whether the row that leads to the friend requests says how many there are. The row stays. |
| `requests.messageCount` | `"hidden"` | Whether the button of the message requests says how many there are. The button stays. |
| `sounds.volume` | 0 to 100 in steps of 1 | Discord’s own sounds while the app is open, in percent of its volume. 0 is silent. Not the soundboard, warnings or notifications. |

<!-- /choices -->

## What a plugin needs

The author writes nothing. The build finds the features from what the file uses (`runtime/host/needs.mjs`), every time, so there is no copy that could be out of date:

- fields of `definePlugin` (`contextMenus.message` → `menu.message`, `httpResponse` → `http.response`), and the hook behind each of its `choices`;
- imports (`showToast` → `toast`, `openModal` → `modal`), and `fetch` and `__native` in its code.

What starts the plugin is what it needs, and one of those is enough. A plugin that says what it `protects` needs everything it does that with. (For file names that is `http.request`: a file gets its name in its upload, so `message.send` may be missing.) A C++ file next to a plugin only runs on desktop. If the plugin has a choice, that takes its place on a phone.

`runtime/host/plugins.json` holds only what a person has to decide, one line with the reason each: which plugins phones leave out, and what a plugin's page has to say. A plugin that isn't in it needs nothing.

The result decides three cases:

1. **Everything is there.** The plugin runs.
2. **Something is missing, but something can still start it.** The plugin runs. Its settings page has one line for each missing part: "Not available on this platform: buttons next to the message box".
3. **Nothing that starts it is there**, or something it `requires` is missing. The switch is off and can't be used, with the same line. The saved setting stays as it is, so the plugin is on again on a platform that has it.

An author who knows better can add `requires: ["speech"]` to `definePlugin`. Without those features it is always case 3. Use it for a plugin with a `start()`, which counts as something that starts it even when what it sets up there is missing. `requires: ["signin"]` says that a plugin signs in somewhere, which phones don't have.

A call to a missing function does nothing, returns the "didn't work" value of that function, and is logged once per plugin with the name of the feature. It never throws and never looks like it worked.

## Rules for every host

**Thread and order**
- All JavaScript of the runtime runs on one thread. Calls never overlap.
- The host gives copies of events in the order Discord got them.
- Only plugins that are switched on are started, and an event is only copied while something listens to it (`fluxWant`, `gatewayWant`).

**Cancelling**
- If a plugin cancels a message, it isn't sent. That is final, on every platform. No failure, timeout or late answer after it sends the message.
- The first plugin that cancels decides; the plugins after it aren't asked.
- The same goes for `http.block` and `composer.refuse`.

**Failure**
- Only a failure of Cinder itself falls back to Discord's original: the runtime throws, answers with something invalid, or takes longer than 5 seconds. And only if nothing was cancelled and no plugin that protects something is on there (see “Answers after a failure or a timeout”).
- A message is changed at most once.
- A host that crashed Discord at start leaves out its hooks next time.

**Answers that come later**
- `__cinder.http` answers with one of: `""` (leave it), a new body, `CANCEL` (don't send it), or `{"pending": 7}`. After the last one, the runtime calls `__native.httpDone(7, answer)` with one of the first three.
- The first answer counts. `httpDone` returns false for every other one.
- The host remembers which client asked. If that client has restarted or been replaced since, the answer is dropped, even if a new client uses the same number.
- `httpDone` never comes before `__cinder.http` has returned the number. Messages and edits share one queue: they are answered in the order the user sent them.
- After 4.5 seconds the runtime answers by itself, with what the plugins that finished made of it. If nothing has come after 5 seconds, the host sends the original, or holds it back where a plugin protects something. A later answer is dropped.
- If a plugin is switched off while it works on an answer, its part is left out and the others go on.

**Privacy**
- Messages, ids and names aren't written to a log.
- What plugins print, and the texts of errors, can hold anything: a service may repeat what it was sent. On phones the system's log gets a fixed word (`error`, `warning`, `note`, `exception`) and the name of the plugin or the feature, never the text. `log(level, text, who)` has that name as its third value, and the host takes only names it knows. The text is in Cinder's own log: in memory, 300 lines at most, open to the user in Cinder's settings, never on disk and never sent.
- An error a plugin makes says what kind it was and its status, not the message or the service's answer.
- `fetch` never uses Discord's session or cookies. On phones it takes only https addresses without a login in them, 16 MB at most. A redirect is checked again, and another host doesn't get the request's own headers, because a key can be in them.
- Pictures in an element tree that Cinder draws itself (its settings) follow the same rules, with 8 MB at most, and come only from Discord's picture servers: `cdn.discordapp.com`, `media.discordapp.net`, `images-ext-1.discordapp.net` and `images-ext-2.discordapp.net`. Any other server would learn who looks at a picture, and when. A picture from elsewhere stays empty. A plugin that needs another server gets it added to `Pictures.hosts` (`runtime/platform/ios/Framework/Pictures.swift`) and here.

**What is stored on phones**
- The settings, in the app's preferences. Plugins' data (`@api/DataStore`), in a file of the app that stays out of the phone's backups: it holds ids, and plugins make it again. Settings are in backups, without the secrets. [Crash notes](crash-notes.md), without any text.
- A setting with `secret: true` (a key, a password) is only in the keychain, on this device alone, and readable only while it is unlocked. Its page shows it as a password. Cinder's log replaces it with dots, and `pluginSettings` leaves it out. One that is still in the plain settings moves, and is deleted there once the keychain has it. If the keychain doesn't take a new one, the secret is in memory until the app closes. If it doesn't delete one, or an earlier one is still in it, that one is never used again and is deleted at the next start that can. The page says each of these. Desktop treats it as any other text for now.
- Switching a plugin off deletes nothing. Its page says so where the plugin saves lists or data of its own (`keeps`, found out by `runtime/host/build.mjs`).
- "Reset Cinder" deletes all of it: the settings of this and of earlier versions, the keychain entries, the plugins' data, the crash notes and the log. It asks first and says what is lost. The plugins are stopped and the runtime starts anew, so nothing that one still had in memory can be saved again. Afterwards Cinder looks up what is still stored (`stored` in `Host.swift`), and says so if there is anything or if it can't tell. If the app ends in the middle of it, the next start finishes it first.
- The system can start the app after a reboot before the phone was unlocked once. Saved settings look empty then. Until the first unlock Cinder uses none and saves none, so nothing is written over them.
- On phones, Cinder never handles the token. `rest` hands a request to the client's own function, which adds the sign-in itself. A host that can't do that doesn't have `rest`.

**Gateway events on phones**
- Plugins get the fields that `runtime/host/gateway.json` names for each event, and nothing else. Everything else is dropped, and an event that isn't named isn't passed on, so a field Discord adds later never gets through by itself. A name alone (`id`) lets a value through, or a list of values, but never an object. `author:user` lets an object through, with the fields of the shape `user`. The host drops the rest on its own side, before anything goes to the runtime. `runtime/host/gateway.mjs` does this in JavaScript; a host in another language uses the same list.
- Sign-in data never gets through, also not inside an allowed field: tokens of any kind, the resume address, session hashes, tokens of voice and stream servers.
- `session_id` is `this-device` for the session of this device, and `other-device-1`, `other-device-2` and so on for the others, in the order they came. The stores compare them to find this device's voice state and to keep the others apart. A number stays the same while the app runs. It is never made from the real id, so no hash either.
- `gateway.send` isn't available on phones.

**What the account shows, on phones**
- `activity.hide` can only take away. A plugin has `hidesActivity({ type, application_id, name })` and says yes or no for each activity. It never gets the list that Discord sends and never gives one back.
- The client's half keeps Discord's own objects and compares the shorter list with Discord's, piece by piece, before it is used. If it isn't only less, Discord's own list goes out unchanged.
- A custom status is never asked about and never hidden.
- Each change of the settings has a number, and so has each answer. The newest settings win: an answer with an older number is thrown away, and an activity that went and came back is asked about again.
- Discord connects before Cinder is ready. While a plugin that hides activities is on in the saved settings, no activity goes out until it has been asked, only the status and the custom status.
- Without a good answer an activity isn't shown, for as long as it takes. After 5 seconds the plugin's page says "Cinder isn't answering, activities are held back", and Cinder's log has a line. The user's way out is switching the plugin off. The client looks at the saved settings for that itself, so it works also when the runtime doesn't answer.
- If such a plugin is off after a crash, activities stay out until the user decides about it, whatever other plugins say.
- `activity.own` shows one activity of the user's own, and only CustomRPC can use it. The host makes it itself, field by field, from the profile that is saved and selected in that plugin's settings. The plugin isn't asked. When it began is the only thing that may come from the clock, if the user chose that.
- It belongs to one account: each has its own profiles on phones, and Discord's side looks again whose it is right before it shows it. It is taken away at once, with everything that was still waiting, when the plugin is off and when the user signs out. It is only kept in memory, so nothing is left after a crash.
- A change waits until the user has stopped typing for 3 seconds, and 15 seconds after the last one.

**Requests on phones** (`http.*`, `rest`)
- `runtime/host/routes.mjs` says which addresses of Discord's API are open to plugins. Signing in, tokens, MFA, the account, payments, purchases and experiments are closed, and so is every address that isn't listed. A client's half checks this itself, before anything goes to the runtime.
- Whatever changes something is closed by default: deleting or leaving servers, giving them away, deleting channels, roles or many messages, bans, kicks, removing friends, accepting invites. A plugin that needs one gets a rule for exactly that, with its name next to it. Only one's own messages can be deleted.
- Plugins see the address, the query, the body and the status. They never see a header. Fields like `token` and `session_id` are taken out first and put back into a changed body. If one is further down, plugins only learn that the request happened.
- A stopped request ends. Where Discord only wants to hear that it arrived (typing, tracking, read marks), it gets an empty success. Anywhere else it gets a refusal, because a made-up success would be a lie. `stopped` in `routes.mjs` has the answer for every client.
- Only a request that a plugin which is on asked for waits, for one second at most, then it goes on unchanged, or isn’t sent where a plugin protects something. The same again for its answer. How often that happens is counted as `http-late`. A plugin that says it needs longer (`pending`) has 5 seconds. Discord itself never stands still. What only Cinder's stores read doesn't wait at all.
- `rest` takes only a path of Discord's API: no other host, no `..`, no `//`, no hidden slash.
- After a 429, requests to that address wait as long as Discord says. Only a GET is asked again, once. Files can't be sent yet; such a call fails and says so.
- What a plugin asks with `rest` doesn't go through `http.*`.
- `http.request` leaves out sending and editing messages: `message.send` had them already.

**The message box and commands on phones** (`composer.*`, `commands`, `slot.chatbar`)
- A refused message stays in the box with its text, its files and its reply. A message cancelled later (`message.send`) has left the box by then, so it is put back: text and files in front of what was added since, the reply unless there is a new one, or into the draft of its channel. Nothing the user has typed or attached since is ever lost, also not when a command or a slow plugin empties the box later.
- Only a plugin that is on and has `refuseSend` makes a message wait, for a second at most. Without an answer it is sent, and counted as `refuse-late`.
- A command never goes out as a message. Plugins' commands are in Discord's own list. One typed by hand is run too. If it can't run, the text stays in the box and a short message says so. Only when nothing has ever said which commands there are is a text with `/` a message like any other.
- A command that needs a file isn't in the list yet.
- What is typed goes to the runtime only once a plugin has asked for it, and never into a log.
- Buttons next to the box have an icon and a name that is read out (`aria-label`, or the tooltip). A long press is the right click.

**Changing what Discord receives** (`gateway.rewrite`, `gateway.inject`, `http.response`)
- On phones this comes last.
- It never touches sign-in, experiments, Discord's rollout, what an account has bought, Nitro, or whether a client is modified.
- `runtime/host/changes.json` says which events and fields plugins can change (`gateway.rewrite`) or make up (`gateway.inject`), and which plugin needs each. `runtime/host/changes.mjs` says how far each field can go: a file can be marked as a spoiler, a link preview gets another title and picture, files, previews, stickers and buttons can be hidden and shown again. The host starts from Discord's own object and takes only that from the plugin. Anything else a plugin changes stays as Discord has it, so also permissions, relationships, channels and voice.

- For now `gateway.rewrite` and `gateway.inject` are off in Discord's React Native client on iOS (`without` in `Loader/Loader.m`), until reading events has proven stable. Plugins that need one say “Not available on this platform”.

**Events on their way to Discord** (`gateway.rewrite` on phones)
- Only while a plugin that is on asks for the event. Every other event goes straight through.
- Discord gets all events in the order they came. One that waits for a plugin holds up those after it, for half a second at most. Then Discord gets the original (`gateway-late`). After three in a row, plugins aren't asked for a minute (`gateway-paused`).
- If a plugin or Cinder fails, Discord gets the original, in its place.
- Only a new message of somebody else can be left out. READY, RESUMED and everything else always arrive as they are. What Discord tells the gateway about the events it got doesn't change: it has counted them before.
- What the host hands to `gateway.events` is what Discord got, so Cinder's stores and Discord agree.

**Showing something only here** (`gateway.inject` on phones)
- Nothing is sent. It goes into Discord's list of messages on this device and nowhere else, so it is gone when Discord loads the messages again, and Discord doesn't save it on the phone.
- A made-up message has only text. It comes from you or from a bot called Cinder, never from somebody else, and never takes the place of a real one.
- It carries Discord's own mark for "only you can see this" (flag 64). It can't be answered, forwarded, edited or reported, and a request that would change something with it is stopped before it is sent. Deleting it takes it off this screen.
- A change can only be made to a message that is on screen.
- `ValidUser` and `ValidReply` add a name or a message that Discord doesn't have. As soon as Discord has its own, that one counts.

**Answers only you see** (`answer`)
- A plugin calls `sendBotMessage` of `@api/Commands` as on desktop. Where `gateway.inject` works for it, the message goes into the chat. Where it doesn’t, the same text comes in a note above the message box, with “Only you can see this”, a button to copy it and one to close it. The plugin can’t tell the difference and does nothing for it.
- Only the code that the user’s command or tap started may answer it. That is carried along as the owner is (`js/cinder.js`, `takeAnswer`), also over an `await` or a `setTimeout`. What else the plugin does at the same time, such as hearing of a message, isn’t part of it, and neither is an interval. What a plugin says by itself isn’t shown; the log says that once, without the text.
- One command or tap allows three answers, in the chat and the account it came from: a command while it runs and for 10 seconds after, a tap for 10 seconds.
- An answer goes away when the user opens another chat or switches the account.
- If the user is in another chat by the time the answer comes, a note there says only “/petpet is done”, with a way back. The answer waits in its own chat until the user is there, closes that note, or switches the account.
- Several stand below each other in one list that scrolls, the newest first, at most 20.
- The text goes to the note and nowhere else: it isn’t sent, saved or logged. When a command fails, the log gets the kind of error and where it was, on desktop too; the reason is only in the answer.
- It shows what `Parser` makes of the markdown (lists, headings, code, quotes, lines in bold), the title and fields of an embed, and the names of files. Its first five links stand below the text, where they can be tapped. Copy gives the text as the plugin wrote it.
- The client’s half is asked first (`react-native/answer.js`), then the system’s (`System/answer.swift`), for a client that has no place for it. If neither can show it, its text comes as a toast, cut after 200 characters; when the user is in another chat by then, only that it is done. The system’s goes away after two minutes, because it may not hear that the chat was left.

Discord’s apps keep servers in a cache, so in `READY` most servers come with only what has changed (`data_mode: "partial"`), without channels, roles or a name. The runtime then asks the client for each, one at a time: `complete(id)`, answered with `server(id, frame)`. The frame has the fields of a `GUILD_CREATE` from `gateway.json`, taken from Discord’s own stores after it has worked through `READY`, and reading them must not make a request. If roles, channels or the user’s own membership are missing, the answer is `null` and the runtime asks again. Until a server is complete, the stores don’t know its channels and no permission counts as given.

Desktop differs here today: it passes whole gateway events, with only the token replaced, and it has `gateway.send`.

**Answers after a failure or a timeout**

A timeout or a failing plugin only undoes that plugin’s own changes. What plugins that finished changed stays.
1. Cinder keeps the request body as it stood after the last handler (and, for messages, the last pre-send listener) that finished. A handler that fails, runs out of time (4.5 s), whose plugin is switched off while it works, or that makes something Discord can’t take, counts for nothing; its edits, also ones made in place, are never sent. The answer, given at once or through `httpDone(n, …)`, is that last finished body (`""` when nothing changed it). Only a failure in Cinder itself, before any handler finished, answers `""` (the original).
2. A handler or listener that finished with cancel stands. The answer is `CANCEL`, exactly once, also if the limit passes afterwards.
   What Discord can’t take, a host says through `__cinder.checkBody(key, first, now)`, asked after every handler (phones: `features/lib/checks.js`): a text that is empty, too long or no text, files that are gone, mixed up or without a name. It goes on with the last body that can be sent, never with the original. If a protecting plugin made it, that plugin has failed (4). Desktop sets no `checkBody`.
3. Requests that belong together stay consistent: a file named in its upload slot (`POST /channels/:id/attachments`) carries the same name in the message that sends it. Renames are kept per upload (channel and file): uploads waiting at the same time keep their own names. On phones that holds in any order (`features/lib/names.js`): also when the message is made first, when either is sent again, for messages without a text of the user (a voice message, one sent again), and when message changes are switched off in between.
4. Plugins that protect something declare it (`definePlugin({ protects: ["file names"] })`: AnonymiseFileNames, SilentTyping, NoTrack), with words of a fixed list (`protects` in `contract.json`, below). Every protecting handler and listener runs before every ordinary one, across both kinds (raw request handlers and pre-send/pre-edit listeners). If one of them fails, or is on but hasn’t finished when the time runs out (whether at work or not yet started), the request is not sent without it. A host that can stop a request gets `CANCEL` and a short toast; it must keep the message in the box (text, attachments, reply target). A host that can’t (desktop today) sends it as before and logs it. A failing protecting block still blocks.
5. Once the host has its answer, nothing that finishes later changes it. Every pending `n` gets exactly one `httpDone`.

What a client has to do:
- `CANCEL` on a message means: not sent, and the message box stays as it was.
- If the runtime gives no answer at all in time, or one that makes no sense, the original goes out, unless a plugin that is on protects something in it. Then it waits, and the user is asked.
- **What the user’s switch says decides**, and nothing else: `isOn(name)` reads the saved settings, so it is right before the runtime has started, when it fails, and when a part of Cinder is missing. A switch that can’t be read is as it was the last time, and else on. The runtime’s lists (`guarded(true)` for `message.send`, the third list of `wanted(...)`) only say that such a plugin really runs. One that is on and not in them gives no answer.
- **What exactly waits, the plugin’s words say** (`protects` in `contract.json`), so a plain text goes out while only file names are at risk. A word that isn’t in the list, or a plugin that does nothing for its word, breaks the build. A plugin that is loaded without that check counts as protecting everything it could touch.
- **A plugin that protects something has to have done it.** An answer proves nothing: it is the same when the runtime never asked the plugin. So answers have `saw`, the protecting plugins that have seen the request to the end, and without its name there it counts as no answer. And what Discord does afterwards is another matter: it names a file anew while it uploads it. So there is a last look, right before a request leaves (`react-native/always/gate.js`, `lib/http.js`, `lib/filenames.js`). It isn’t a feature, and nothing can switch it off. It remembers under which name each upload went out, and gives every file in any later request exactly that name: a message, an edit, a forum post, a command, or a way nobody knows yet. It looks at everything a request carries, also beside the body, in forms, in texts that are JSON and at any depth. A file whose upload it didn’t see waits for the user, and so does anything that can’t be read to its end. In a request for places only the list of files has names, and those are the plugins’ answer. The file itself goes wherever Discord said for one that has its name. While nothing is on that protects names, nothing is looked at. An address counts as the same however it is written (another of Discord’s hosts, a port, a detour such as `/./`, a space around it), and a plugin’s own upload (`rest`) goes the same way as Discord’s. Of a hidden name only the ending stays, and only one that says what kind of file it is (a list in `js/cinder/fileTypes.js`), with the number of a part of a split archive: in “J.Smith” there is none. The mark of a spoiler (`SPOILER_`) is never lost with the name. Only the user takes it away: by the file’s own name or the made-up one without it, before the upload begins. A text that is JSON keeps every letter except the names that change.
- What Discord reports about its use has things in it that plugins never see (an event’s session). They get each event without that, and can only leave events out; Discord’s own go out for the rest. What can’t be read at all is stopped at once, answered as if it had arrived, and nobody is told: nothing waits, and nothing is kept for later. That is also so for a report with the name of a file in it: it stays here as a whole, and there is never a question about it, because it is no message of the user’s.
- Several held messages go back into the box in the order they were written, before what was typed since. A held message must have a way out: once that plugin, or Cinder, is off in the saved settings, it goes out, also when the runtime is what fails.
- On, and not working, is any of these: off after a crash (`isOff(name)`, see [crash-notes.md](crash-notes.md)), a part it needs is left out or isn’t in this version of Discord, it doesn’t run, it failed, or there was no answer. Then:
  - What Discord reports by itself (typing, tracking) is stopped without a word. Discord hears that it arrived, so nothing piles up.
  - Something the user sends waits, and is back in the box meanwhile. One question, in the same words in each client that asks: “Try again” (after a crash it runs the plugin again, `decide(name, true)`), “Send anyway”, “Not now”, and after a crash also “Switch it off” (`decide(name, false)`).
  - “Send anyway” sends exactly what is in the box, once, without any plugin, and lets its files go with it. That belongs to these files themselves, not to their names, and to that message in its chat: it ends when the message has gone, fails, is cancelled (for good, also if Discord uses the same object again) or is sent anew, and other messages don’t touch it. Nothing is put into a name or a request for it: the file only notes that its name is read while Discord makes its request. So another file of the same name still waits, and one that Discord converts first isn’t asked about twice. A file the user took out meanwhile doesn’t go: then nothing is sent, and the rest stays in the box. The next message is asked about again, and a question is only ever about one message. If Discord has renamed what `message.send` needs, the client only notes which files are sent together, so that there is still one question for them. If `message.send` is left out after a crash, nothing touches Discord’s functions for messages, and there is a question for each file. It is never saved.
  - Cinder’s page shows such a plugin as on, says that it holds something back, and can always switch it off. “Change my messages” switched off is a way out for files, not for typing and tracking.
- When Discord’s functions for requests can’t be found, or nothing of Cinder runs in a start, nothing can be held. Then the user is told in a dialog, once in each such start.
- **That is how it is in Discord’s React Native client. In Phoenix on iOS nothing is held back yet:** a message goes out as it is when there is no answer, and uploads, typing and tracking don’t come by Cinder. So every plugin that protects something says on its page there that it protects nothing, and shows no “Protects” line. The user is also told in a dialog when switching one on, and once at the start about one that is on already.

**Links**
- Links to Discord itself (`https://discord.com/users/<id>`, `/channels/...`, invites) are opened inside the client that is running. On a phone the system could otherwise open another Discord app.
- `features/links.js` sends such a link to the client, even when the system side has `links`. If the client can't, the system side gets `openInside` instead of `open`: it must then stay in this app, for example in a browser view, and never become a "universal link".
- Of those, only channels, messages, profiles, invites, server templates and events do something in the client. A link that signs in, connects a device or changes the build is only ever a web page.
- Other links only with the schemes in `core/link_schemes.h`.

**Limits**
- Nothing works around paid features, DRM or what Discord has rolled out to an account.
- On phones, plugins are part of the app. No plugin code is downloaded.

## Desktop actions on phones

The runtime sees the same event. The host decides what the user does for it.

| On desktop | On a phone |
| --- | --- |
| Right click | Long press |
| Click with a key held, or double click | Double tap. It counts as a double click with Ctrl held |
| Hover | Nothing. What hovering shows goes into the text or the menu |
| Button that appears on hover | Entry in the menu |
| Keyboard shortcut | A button or a swipe, where Discord has none already |
| Window of a plugin | A sheet from the bottom |
| Account panel, bottom left | The own profile sheet |

## Details some plugins depend on

- **`message.send`:** a listener gets and may change the text, `tts`, the flags (`SilentMessageToggle`) and the mentions of a reply (`NoReplyMention`). It can read which message is replied to, the stickers, and whether there are attachments. A host passes all of these, under the names of Discord's API.
- **Icons in menus** are names from Phoenix's icon list, for example `At`. A host without that icon shows the entry without one.
- **`navigate(path, inClient)`** opens `/channels/<server or @me>/<channel>[/<message>]` or `/users/<id>` in the client that runs, and returns whether it did. Where the client works on another thread (phones), true only means that it was asked. If it can't, the page opens in Discord's own browser instead, and `navigate` returns false for that kind from then on. With `inClient`, a host that can't do that returns false and doesn't hand the link to the system; the runtime then decides what to do. On phones it never goes to the system, with or without `inClient`.
- **`openUserProfile`** with a server opens that server's profile. In a menu entry, plugins give it as `phoenixAction`. On phones the host does it through `navigate`.
- **Timers** stop while the phone keeps Discord in the background, and go on when it is open again.

## Hiding Discord's own rows

A plugin hides one of Discord's rows in the menu of a message by taking it out of its group, as in Vencord. The runtime passes on the ids as `hide`.

- The ids are the same on every host: `STOCK_MESSAGE_GROUPS` in `cinder.js`, listed in [writing-plugins.md](writing-plugins.md). A host leaves out an id it doesn't know, and only hides what it recognises for sure.
- `report`, `copy-id`, and everything about blocking, ignoring or safety can't be hidden, on any platform (`mayHideRow`).
- Rows are only hidden, never replaced or disabled. What any plugin hides is gone.
- If nothing would be left, Discord's menu stays as it was.
- The menu doesn't say that a row is hidden. The plugin's settings do: `hidesMenuItems` in `definePlugin` names the ids, and on a phone a plugin can hide no others.
- `hidesMenuItems` is an array of ids. It counts as it is when the plugin is defined, and anything else in it is ignored (`hidesRows`): the settings and the menu use the same list.
- A menu that is open is asked again after `requestRedraw()`, so a plugin can show at once what it has, and the rest when it is there (`WhoReacted`: “loading”, then the names). Phoenix on a computer shows it from the next time the menu opens.
- When it isn't certain which row is meant, nothing is hidden. In React Native a row is recognised by its label in Discord's own translation, which is also how Discord knows which one was tapped. A label that two rows have in this language hides neither.

## Message contents

On a phone, what is in messages reaches Cinder only while a plugin that is on reads messages. On a fresh install none does.

- **Who reads:** a plugin with `readsMessages: true`, and one that protects something in what is sent (`protects`, with a listener for sending). It is taken when the plugin is defined.
- **What stays with Discord otherwise:** everything but the head of a message: `HEAD` in `runtime/host/message.mjs`. Its id, channel, server, type, flags, times, author, and the id of the message it answers. A message without contents has `bare: true`. In the runtime its contents are empty, and a plugin that reads them all the same is named once in the log.
- **How a client knows:** it asks when it starts, `from(session, ":host", "contents", "[]")`, which gives `true` or `false`, and it gets `:host` `contents(on)` at each change. As long as it doesn't know, it is false.
- **Every way in:** the gateway, the rows of the chat, the menu, a tap, sending and editing, the message box, Discord's answers with messages in them, and what a plugin asks Discord for itself, where a message is known by its shape, whatever the address. A reaction says which emoji and who, also while nobody reads messages. In React Native, `messageOf` and `cinder.contents()` decide it for all of them. A new feature that passes on a message uses those.
- **Sending:** the client asks only when a plugin listens (`listening(["send", "edit"])`). While none that is on reads messages, and as long as the runtime hasn't said whether one does, it gives the body without text and file names, and takes only the other fields back, such as the flags. A file keeps the name of its upload in every request, whichever plugins are on by then (`react-native/lib/filenames.js`).
- **When the last one goes off,** the runtime forgets the messages it kept. When the first goes on, it loads those of the open chat once.
- The build (`build.mjs`) refuses a plugin that reads contents without saying so, or that changes whole messages without having them.
- On desktop nothing is held back. The settings of the Settings plugin list the same plugins there.
- The settings count a plugin that the user has on, also when it hasn't started: it will read messages as soon as it does.

`runtime/test/phone_contents_test.mjs` uses all of these ways with every plugin that doesn't say it reads messages.

## Still to do in the shared runtime

1. `speech` as a host function, taken out of VcNarrator's C++.
2. Cancelling a message on desktop.

The menus already tell a host with `hostInfo` more than Phoenix's flat ones need: `messageMenu` and `navMenu` also say which submenus an item is in (`path`), its own label (`text`), and whether it is a switch, a choice or only text (`type`, `checked`, `plain`). An item that can't be read is left out alone. An icon that a plugin draws is there as SVG text (`svg`).

In an element tree such a host gets icons and pictures by themselves: `{ t: "text", s: label, icon: { name | svg, color, size } }`, and a box with `img`, the address. In SVG text every colour is `#000` and stands for the colour of the icon, except inside a `<mask>`. In React Native, `lib/picture.js` draws both kinds of icons, for every feature.

## How to add a host function

On phones, a feature has two halves, because plugins and Discord run in two JavaScript engines (or in one engine and Phoenix's native code). Only text goes between them.

| Half | File | Same for |
| --- | --- | --- |
| The runtime's | `runtime/host/features/<id>.js` | every phone, every client |
| Discord's React Native client | `runtime/host/react-native/<id>.js` | Android and iOS |
| Discord's Phoenix client | `runtime/platform/ios/Phoenix/<id>.m` | iOS |
| The system (no hook in Discord) | `runtime/platform/ios/System/<id>.swift` | iOS |

`<id>` is the name of the feature in `contract.json`. **The file is the registration**: there is no list to add it to, so several people can add features at the same time without changing the same file. A client without the file answers `no`.

### Example: toast

A plugin calls `showToast("Copied")`. The shim calls `__native.toast(text, kind)`.

**1. The runtime's half**, `runtime/host/features/toast.js`:

```js
export default host => ({
    native: {
        toast: (text, kind = 0) => host.send("show", String(text), Number(kind) || 0),
    },
});
```

- `native` has exactly the functions that `contract.json` lists for the feature, in `functions` and in `phone` (those that desktop doesn’t have, because it does the same in another way). Only `gatewayWant` and `gatewayUnwant` belong to several features: each of those has them, and answers true if the call was for it.
- `host.send(name, ...args)` goes to the running client, or to the system side if that has the feature. It returns false when neither can do it, and logs that once per plugin.
- `from: { clicked(id) { host.cinder("notificationClick", id); } }` takes calls from the other half. `host.cinder(entry, ...args)` calls the runtime. `gaveUp` is taken.
- `connected()` and `disconnected()` are explained above.
- `onlySystem: true` says that no client brings this feature: without a system half it is `no` from the start (`files.pick`, `image.decode`).
- `host.sendClient(...)` is `host.send` to the client even if the system side has the feature.
- `host.later(n, convert)` passes on an answer that comes later (see `message.send.js`). `host.asking` is the client that asks, while a `from` function runs.
- A client only copies what something listens to: `features/lib/wanted.js` sends it that list (see `gateway.events.js`). Code that several files share goes into a `lib` folder.

**2. The React Native half**, `runtime/host/react-native/toast.js`:

```js
export default cinder => {
    let showToast;
    return {
        module(exports, { path }) {
            if (path !== "../discord_common/js/packages/design/components/Toast/toastUtils.shared.tsx") return;
            showToast = cinder.value(exports, "showToast");
            if (typeof showToast === "function") cinder.ready();
        },
        on: {
            show(text, kind) { showToast({ text, variant: VARIANTS[kind] || VARIANTS[0] }); },
        },
    };
};
```

- `module` sees every module Discord loads, until you call `cinder.ready()`. Discord's modules say their own source path while they load, so find them by `path`, and then check that they have what you need. Never use module numbers: they change with every build.
- Read with `cinder.value(object, name)`. It never runs a getter, which could load a module too early.
- `cinder.missing()` says that this Discord doesn't have it. Without `ready()` that happens by itself after a minute, unless the module has `late: true` because Discord loads its part only when it is used.
- `cinder.ask(ms, name, ...args)` asks the runtime's half without holding up Discord: a promise for the answer, `null` when it failed, `undefined` when none came in time.
- With `several: true`, `module` goes on after `ready()`, for a feature with more than one place.
- **Discord loads most modules only when they are first used**, a sheet when it first opens. So choose a module that loads with the screen, or use `late: true`. `cinder.find(path)` gives the exports of a module that has loaded. `cinder.load(path, like)` loads one that hasn't, found by what it depends on; read its comment in `react-native/kernel.js` first.
- What several features share is in `react-native/lib` and `features/lib` (files there are no features): `ui.js` has Discord's rows, sheets, text and icons, `menu.js` the entries of plugins in a menu, `tree.js` draws an element tree, `picture.js` the icons of plugins, `colors.js` turns their colours into those of the theme.
- `cinder.call(name, ...args)` asks the runtime's half and waits. `cinder.post(name, ...args)` doesn't wait: use it for everything that needs no answer.
- An error here never reaches Discord. The feature goes on looking, and gives up after ten.

**3. The Phoenix half**, `runtime/platform/ios/Phoenix/toast.m`: a class named `CinderPhoenix_toast` (dots in the id become `_`) with the protocol `CinderFeature`, described in `runtime/platform/ios/Framework/Feature.swift`. A system half is the same with `CinderSystem_<id>`.

**4. The test.** `runtime/test/phone.mjs` runs the real runtime, the real plugin files and both halves against a small copy of Discord:

```js
import { startPhone } from "./phone.mjs";
const shown = [];
const phone = await startPhone({
    plugins: ["copyFileContents"],
    discord: {
        "../discord_common/js/packages/design/components/Toast/toastUtils.shared.tsx": () => ({
            showToast(toast) { shown.push(toast.text); },
        }),
    },
});
```

Put it in a file of its own, `runtime/test/phone_<id>_test.mjs`. For what draws, `phone_react.mjs` is a small React, and `phone_discord.mjs` has Discord's sheets, rows, menus and links. For the runtime's half alone, or a Phoenix half, use `client: ["toast"]` instead of `discord`: `phone.sent` then holds what the client would get.

Run it with `node runtime/test/run_all.mjs phone`.

### Things Discord draws often: rows and lists

The names and texts in rows of messages, members, chats and channels, the typing text and the colours of names. Discord draws them while the user scrolls, so **drawing never waits for a plugin**. Don't use `cinder.call` there.

A row takes the last answer it has, at once. New questions go to the plugins together, and a row is drawn again only when its answer has changed. The runtime's halves are done and tested. For React Native, `react-native/lib/drawn.js` does the other side, and `react-native/lib/lists.js` does all of it for what React draws. `react-native/text.memberRow.js` is a short example:

```js
import { beside, lists } from "./lib/lists.js";

export default cinder => {
    const row = lists(cinder);
    return {
        late: true, several: true,
        on: row.on,
        module(exports, { path }) {
            if (path === LIST) row.list(exports, "default");      // starts anew when a plugin is switched on
            if (path !== ROW) return;
            const hooked = row.component(exports, "default", (tree, { user }) =>
                // Behind the name, an element of our own. Only that is drawn again when the answer comes.
                beside(cinder, tree, isName, row.h(row.After, { id: user.id, question: [user.id] })));
            if (hooked) cinder.ready(); else cinder.missing();
        },
    };
};
```

| Feature | Question | Answer |
| --- | --- | --- |
| `text.messageHeader` | `message` | text after the time |
| `text.authorName` | `message, name` | the new name |
| `text.replyName` | `answered, name, reply` | the new name in the line above a reply |
| `text.memberRow` | `"text", guildId, userId, isOwner` or `"crown", guildId` | text after the name, or the id of the owner |
| `text.dmRow` | `channelId, userId` | text after the name |
| `text.channelRow` | `channelId, name` | the new name |
| `text.typing` | `"several", who` or `"some", name` | the new text, for the whole line or for one of its names |
| `color.user` | `kind, guildId, userId, name` | `"#rrggbb"` |

- `get` gives `undefined` for "leave it as it is".
- **While no plugin adds anything, do nothing.** The runtime tells the client with `wanted(what)`: `false`, `true`, or the kinds of question that a running plugin would answer (`["text", "crown"]`). A feature gives `drawn` a function for it. In a React Native half, `names.wanted` and `names.wants(kind)` say it, `get` asks nothing, and `drawn(cinder, changed, { started })` calls `started` when a plugin begins. A client that ignores `wanted` stays right, only slower.
- Keep the objects of a question. The same ones cost nothing, other ones are compared as text.
- **`who`** is any text that changes when other people type, so that a new answer is asked for. The plugin doesn't get it.
- **`kind`** of a colour is `voice`, `mention`, `typing` or `roleHeader` (the title of a role in the member list, which has no `userId`). A phone says whose name it is; desktop's `mention` and `typing` only have the name. `name` is without the @.
- A colour is used as Discord uses the colour of a role: only if the user has role colours in names switched on, and mixed with black or white where it couldn't be read on the theme's background (`react-native/lib/colour.js`).
- `text.dmRow` isn't asked about groups: with an empty `userId` the runtime would take the first person in it.
- A text is `{ parts: ["12 ms ", { icon }], tip }`. Pictures only come when `image.inline` is `yes`, which a client says when it can draw them.
- **A place that can't show pictures** says so with `onlyWords: true`. Then it gets the label of each icon (`aria-label`, or the text of its tooltip): "delay of 3 seconds". So a plugin's icon should have one.
- `message` is written as Discord's API does (`channel_id`, not `channelId`), with only the fields of the shape `message` in `gateway.json`.
- `redraw` needs nothing from a client. The runtime's half does it alone.
- **Elements** (`slot.message`, `slot.serverList`, `slot.account`, `slot.settingsFooter`) come by themselves: `on.set(name, tree)` gets the tree of a place, or null when it is empty. A tap goes back with `cinder.post("click", id)`, typing with `cinder.post("input", id, text)`. `react-native/lib/slot.js` does this, and draws the tree.
- **A double tap** (`message.click`) is no drawing: there `cinder.call("click", message)` is right. Discord's own double tap, a reaction, happens unless the answer says `prevented`.
- An empty file in `react-native/` would claim that the feature is being looked for. Add it when it finds something.

**Drawing again**

A row keeps its answer until something says that the answer may be another one. That says what it is about, and only those questions are asked again (`features/redraw.js`):

| Changed | Asked again |
| --- | --- |
| the status, name, nickname, roles or timeout of somebody, also when it runs out | what is about that user |
| who types, which channel is open, a muted channel | rows of channels, and for the open one the line of who types |
| another server is open | colours |
| a role, one that you get or lose yourself, a server and its owner, a blocked user or a friend’s nickname, a new connection, another account | everything |
| an option of a plugin, a plugin that starts or stops | everything |

- So somebody who types, or somebody who isn’t on screen and comes online, touches no row of a message.
- A feature says whom a question is about with the fourth argument of `drawn` (`host/features/lib/drawn.js`): an id (or a list, in which `"typing"` stands for who types), `null` for nobody, or `undefined` when that isn’t known. An unknown one is asked with every change about a user.
- `runtime/test/phone_rows_test.mjs` makes each of these changes with every plugin that draws in rows, also a new one, and compares the rows with what they show after everything was asked again. If your plugin shows something that depends on another event, add that change there.
- A plugin whose answer depends on something else calls `requestRedraw()` from `@utils/misc` when that changes, or `requestRedraw("text.messageHeader")` with the features it draws in.

`runtime/test/phone_drawn_test.mjs` has an example for every one of these. For React Native, `phone_lists.mjs` has Discord's lists, and counts how often each of its components is drawn. `node --jitless runtime/test/phone_lists_cost.mjs` measures what a hooked row costs.

### Rows of messages in React Native

A message in a chat is a native view. Its React Native side is only data, made by `generateMessageRowData` and sent as JSON. `react-native/lib/rows.js` is the one place that changes it, for the time, the name and what is above and below a message. A new addition to messages is a `list.add({ wanted, change })` there, not another hook.

- Discord makes the data of every message again at each change, but sends only the rows whose message changed. So changing the data isn't enough: `list.again(ids)` sends the rows it is about, through the function Discord has for keeping "5 minutes ago" right. When Discord holds back changes, it tries again after a second.
- `change` gets the fields as Discord made them and returns the ones to be different. It must not change what it gets: Discord keeps the text of a message for the next time.
- What a row can show is what the native side knows: texts, markup, embeds. The time and the name are plain texts. Unknown markup is skipped there, but an embed without a field it needs could lose the whole row: `lib/blocks.js` has the ones it needs.
- A text with `onClick` becomes a link whose target is an object. `lib/taps.js` gets the tap before Discord does.
- `runtime/test/phone_chat.mjs` is a chat for tests. Like the native list, it only shows what it was sent.

### Before you open a pull request

- If plugins get the feature through a function they import, it has its place in `IMPORTS` in `runtime/host/needs.mjs`. If they get it through a field of `definePlugin`, in `FIELD_FEATURES` in `runtime/js/cinder.js`.
- `node runtime/host/table.mjs --check` and `node runtime/test/run_all.mjs phone` pass.
- `runtime/test/phone_plugins_test.mjs` runs every plugin of phones in the whole fake phone, with what the iOS app has today: each alone, all together, off again, without internet. It fails when `table.mjs --plugins` promises something that doesn't happen, when a plugin calls a native function that phones don't have, and when two plugins get in each other's way. If a feature changes what they do, give the fake phone (`phone_everything.mjs`) that part of Discord.
- `phone_busy.mjs` measures what many presences and messages cost, and `phone_memory.mjs` what stays in memory over a long day. They are for comparing and can't fail.
- The real module paths and arguments come from Discord's own bundle, not from another mod.
- Your test covers: it works, this Discord doesn't have it, and it fails without breaking anything of Discord's.

## All features

Made by `node runtime/host/table.mjs`. "Called from" are the files under `runtime/js`, and the plugins, that use the functions directly.

Some things stay closed to plugins on phones and can never be `yes`. A plugin that needs one isn’t available there. So far that is `signin`: addresses of Discord’s API that sign in, list logins or give a token, also another service’s.

Two functions belong to no feature: `hostInfo`, and `httpDone` for answers that come later.

Some features share functions: `gateway.send` and all of `http.*` are switched on with `gatewayWant`, and every `slot.*` and `modal` is filled with `uiSet`.

<!-- features -->

| Feature | What it does | `__native` | `__cinder` | Called from |
| --- | --- | --- | --- | --- |
| `core` | Log, clock, timers, settings, plugin data, the list of plugins. Every host has it. | `log` `now` `wake` `settingGet` `settingSet` `pluginSettings` `pluginEnabled` `settingsGen` `optionState` `dataLoad` `dataSave` `dataKeepBad` `nativeHelpers` `nativeCall` | `tick` `describe` `sync` `syncOne` `settingChanged` `settingsExpanded` `beginReload` `endReload` `afterInterrupt` | @api/DataStore, @api/Settings, @webpack/common, cinder, cinder/stores, cinder/welcome |
| `wait` | Hold a request until a plugin’s async code has an answer. | `runJobs` `waitIO` | - | @api/MessageEvents, cinder |
| `settings.open` | A way into Cinder’s settings from Discord’s own. | - | - | - |
| `settings.pages` | A list of the plugins and a page for each, made from describe(). | - | - | - |
| `settings.component` | A plugin’s own component on its settings page: an element tree in the slot setting:<plugin>:<key>. | `uiSet` `pointerInside` | `uiSchedule` `uiClick` `uiInput` | @api/MessageAccessories, cinder/ui |
| `fetch` | The plugin’s own web requests. Never with Discord’s session. | `fetch` | `fetchDone` | cinder |
| `gateway.events` | Copies of what the gateway sends, for flux handlers and for all of Cinder’s stores. | `fluxWant` `fluxUnwant` | `flux` `feedEarly` `fluxBegin` `fluxPiece` `fluxStep` `fluxAbort` `dispatchFlux` | @webpack/common, cinder/stores |
| `gateway.rewrite` | Change or drop a gateway event before Discord handles it. | `gatewayWant` `gatewayUnwant` | `intercept` | @api/Gateway, @api/Http |
| `gateway.send` | Change what Discord sends to the gateway (presence, voice state). | - | `intercept` | - |
| `activity.hide` | Leave activities out of what your account shows. It can only take away: a plugin says yes or no for each of Discord’s own. | - | - | - |
| `activity.own` | Show one activity on your profile, made of what you typed in CustomRPC’s settings. No other plugin can use it. | - | - | - |
| `gateway.inject` | Hand Discord an event as if the gateway had sent it: update a message, show a local bot message. | `inject` | - | @webpack/common |
| `answer` | Answer the user’s own command or tap, with something only they see. Where gateway.inject can’t, in a note above the message box. | - | `answerClosed` `answerCopy` | - |
| `rest` | Requests to Discord’s API through Discord’s own client, so with its session, rate limits and headers. | `rest` | `restDone` | cinder/rest |
| `http.request` | Change the body of an API request. | - | `http` | - |
| `http.response` | Change the answer to an API request before Discord sees it. | - | `http` | - |
| `http.block` | Don’t send an API request. | - | `http` | - |
| `http.url` | Change the address and query of an API GET request. | - | `http` | - |
| `message.send` | Run the send and edit listeners on a message the user typed, once. The runtime builds it on http.request; a host may call it earlier. | - | `http` | - |
| `message.cancel` | Stop a message the user sent before it goes out, the message box kept as it was. A host has this only if it can really keep a message from going out. Phones can. The desktop core can where its hook at Enter is in, which composerAtEnter says. | `composerAtEnter` | - | - |
| `clipboard` | Copy text. | `copy` | - | @webpack/common |
| `links` | Open a web link. | `openUrl` | - | cinder |
| `navigate` | Go to a channel, a message or a profile. | `navigate` | `paneChannel` | @webpack/common, cinder |
| `links.hook` | See, change or stop a link Discord is about to open. | - | `openLink` | - |
| `toast` | A short message on screen. | `toast` | - | @api/Notifications, @webpack/common, cinder |
| `notice` | The bar across the top, with a button. | `noticeShow` `noticeClear` | `noticeEvent` | @api/Notices |
| `notify` | A system notification while the app is open, and the notification log. | `notify` `appFocused` `notifLogAdd` `notifLogGet` | `notificationClick` | @api/Notifications |
| `menu.message` | Entries in the menu of a message. | - | `messageMenu` `menuAction` | - |
| `menu.user` | Entries in the menu of a user. | - | `navMenu` `menuAction` | - |
| `menu.channel` | Entries in the menu of a channel, thread or group. | - | `navMenu` `menuAction` | - |
| `menu.guild` | Entries in the menu of a server. | - | `navMenu` `menuAction` | - |
| `menu.role` | Entries in the menu of a role (Vencord’s dev-context). | - | `navMenu` `menuAction` | - |
| `menu.expression` | Entries in the menu of an emoji or sticker. | - | `navMenu` `menuAction` | - |
| `menu.element` | A menu that a plugin’s own element opens. | `contextMenuOpen` | `menuAction` | cinder |
| `modal` | A plugin’s own window: an element tree, text fields, pictures. | `modalOpen` `modalClose` | `modalClosed` `uiClick` `uiInput` | @utils/modal |
| `commands` | Slash commands: run them when sent, and list them while typing. | - | `hasCommand` `runCommand` | - |
| `composer.text` | Read, add to and replace the text in the message box. | `draftText` `appendDraftText` `replaceDraftText` | `draftChanged` | @utils/discord, cinder/stores |
| `composer.refuse` | Keep a typed message from being sent. | - | `refuseSend` | - |
| `composer.stickerToDraft` | Put a sticker picked in the sticker picker into the message box instead of sending it. | - | `stickerToDraft` | - |
| `slot.chatbar` | Buttons next to the message box. | - | - | - |
| `slot.message` | Elements under a message, or above its text. | `messageTopSlot` | - | @api/MessageAccessories |
| `slot.serverList` | Elements in the server list. | - | - | - |
| `slot.account` | Elements above the account panel. | - | - | - |
| `slot.settingsFooter` | Text under Discord’s settings list. | - | - | - |
| `message.click` | A click on a message with its keys and count, and the reply and edit it can start. | `messageClicksOn` | `messageClick` | cinder |
| `channel.click` | A click on a channel in a server’s channel list, which a plugin can take over. | - | `channelClick` | - |
| `text.messageHeader` | Text and icons after the time of a message. | - | `messageDecoration` | - |
| `text.authorName` | The author’s name on a message. | - | `messageAuthorName` | - |
| `text.replyName` | The name in the line above a reply, of the message it answers. | - | `messageReplyName` | - |
| `text.memberRow` | Text after a name in the member list, and the owner’s crown. | - | `memberDecoration` `guildOwner` | - |
| `text.dmRow` | Text after a name in the list of private chats. | - | `dmDecoration` | - |
| `text.channelRow` | The name of a channel in a server’s list. | `channelListRows` | `channelListName` | - |
| `text.typing` | The text of the typing indicator. | - | `typingSeveral` `typingDecorate` | - |
| `color.user` | The colour of a name where Discord doesn’t use the role colour. | - | `userColor` | - |
| `message.authorColor` | The colour of the author’s name on a message. | - | `userColor` | - |
| `redraw` | Draw again after something a plugin shows has changed. | `requestRedraw` `decorationsChanged` | - | @api/MemberListDecorators, @api/MessageDecorations, @utils/misc, cinder, cinder/stores |
| `image.inline` | A small icon or picture inside a line of text. | `iconMarker` `imageMarker` | - | cinder, cinder/ui |
| `image.decode` | The pixels of a picture, to draw on a canvas. | `decodeImage` | - | cinder/canvas |
| `files.pick` | Let the user choose a file. | `openFile` | `fileDone` | @api/Upload |
| `speech` | Speak a text aloud. New: today it is inside VcNarrator’s C++. | - | - | - |
| `theme` | Read and change the client’s colours. | `themeTokens` `themePluginColors` | - | - |
| `assets` | Replace pictures of Discord’s own. | `assetOverrides` `assetOverridesPlatform` | - | @api/Assets |
| `loading.quotes` | The sentences on the loading screen. | `loadingQuotes` `loadingQuotesPlatform` | - | @api/LoadingQuotes |
| `keys` | Keyboard shortcuts. | `keyPressedWithin` `keyWant` `dropKeyCommands` | `keyDown` | cinder |
| `voice.elapsed` | How long this account has been in its call, for the native timer. | - | `voiceElapsed` | - |
| `choices` | What Discord decides differently while a plugin is on: values from a fixed list, not code. | - | - | - |
| `native.lists` | Lists that C++ plugins ask the runtime for while Discord draws. | - | `messageExtraKinds` `favoriteEmojis` | - |
| `updater` | Cinder’s own updates through its launcher. | `updateInfo` `updateRequest` `updateSetMode` `updateQuit` | - | - |

<!-- /features -->
