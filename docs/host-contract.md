# The host contract

A plugin is one file. It must run unchanged on Windows, macOS, Linux and phones. For that, everything a plugin can do goes through one interface, and each platform implements it. This page describes that interface.

- **Runtime**: `runtime/js/cinder.js`, the shims next to it (`@api/*`, `@webpack/common`, `cinder/*`) and the built plugins. The same files everywhere.
- **Host**: the native side that runs them. Today that is the C++ core on desktop. On phones there are two hosts in one app, one for each of Discord's clients (React Native and Phoenix).

Status: the functions exist on desktop. `hostInfo`, the notes in the settings and async answers are **proposed** here and not built yet.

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
    "text.typing": "missing"
  },
  "plugins": { "AlwaysTrust": "yes" }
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
- The answer can change. The host then calls `__cinder.hostChanged()`.
- `plugins` lists the plugins whose own hook this host has. On desktop those are the C++ files next to a plugin.
- A host without `hostInfo` is an old desktop core. There the runtime takes a feature as `yes` when its functions exist.
- `hostInfo` holds no names, ids or account data.

For plugins that want to ask, there is one function. Most never need it:

```js
import { hostHas } from "cinder/host";
if (hostHas("menu.message")) { ... }
```

`IS_WINDOWS`, `IS_MAC` and `IS_LINUX` in `@utils/constants` must come from `platform`. Today they are fixed to Windows.

## What a plugin needs

The author writes nothing. The plugin build finds the features from what the file uses:

- fields of `definePlugin` (`contextMenus.message` → `menu.message`, `httpResponse` → `http.response`);
- imports (`showToast` → `toast`, `openModal` → `modal`);
- a `.cpp` file next to the plugin → its own hook.

The result decides three cases:

1. **Everything is there.** The plugin runs.
2. **Something is missing, but something can still start it.** The plugin runs. Its settings page has one line for each missing part: "Not available on this platform: buttons next to the message box".
3. **Nothing that starts it is there**, or its own hook is missing. The switch is off and can't be used, with the same line. The saved setting stays as it is, so the plugin is on again on a platform that has it.

An author who knows better can add `requires: ["speech"]` to `definePlugin`. Without those features it is always case 3.

A call to a missing function does nothing, returns the "didn't work" value of that function, and is logged once per plugin with the name of the feature. It never throws and never looks like it worked.

## Rules for every host

**Thread and order**
- All JavaScript of the runtime runs on one thread. Calls never overlap.
- The host gives copies of events in the order Discord got them.
- Only plugins that are switched on are started, and an event is only copied while something listens to it (`fluxWant`, `gatewayWant`).

**Failure**
- If the runtime throws, answers with something invalid or takes too long, Discord gets its original data.
- A message the user sends is changed at most once, and is always sent.
- A host that crashed Discord at start leaves out its hooks next time.

**Privacy**
- The token never reaches the runtime. In gateway commands the host replaces it with a fixed text, and it adds the real one afterwards. Request headers aren't passed on.
- Messages, ids and names aren't written to a log.
- `fetch` never uses Discord's session or cookies.

**Links**
- Links to Discord itself (`https://discord.com/users/<id>`, `/channels/...`) are opened inside the client that is running. On a phone the system could otherwise open another Discord app.
- Other links only with the schemes in `core/link_schemes.h`.

**Limits**
- Nothing works around paid features, DRM or what Discord has rolled out to an account.
- On phones, plugins are part of the app. No plugin code is downloaded.

## Desktop actions on phones

The runtime sees the same event. The host decides what the user does for it.

| On desktop | On a phone |
| --- | --- |
| Right click | Long press |
| Click with a key held, or double click | Double tap |
| Hover | Nothing. What hovering shows goes into the text or the menu |
| Button that appears on hover | Entry in the menu |
| Keyboard shortcut | A button or a swipe, where Discord has none already |
| Window of a plugin | A sheet from the bottom |
| Account panel, bottom left | The own profile sheet |

## Changes to the shared runtime

These go into their own pull request against `main`, so that they are tested on desktop first:

1. `hostInfo`, `hostChanged`, `cinder/host`, and the platform constants.
2. The build step that finds what each plugin needs, and the lines on the settings pages.
3. **Async answers.** Some plugins wait for the internet inside a request (GifProviderSwitcher, and Translate when it translates before sending). On desktop the runtime runs its waiting jobs in the middle of a call (`runJobs`, `waitIO`). Apple's JavaScript engine can't do that. So `__cinder.http` may answer `{"pending": 7}`, and the runtime later calls `__native.httpDone(7, answer)`. After 5 seconds the host goes on with the original. Both phone clients send requests asynchronously, so nothing is blocked.
4. `speech` as a host function, taken out of VcNarrator's C++.
5. Opening a profile through `navigate` and not as a web link.

## Tests

- `node runtime/host/table.mjs` fails when a function in `js.cpp` belongs to no feature, or a plugin has no entry.
- Each host runs the same test file with the real plugin files, against the functions it says it has. A feature may only be `yes` if its test passes. This test file is not written yet.

## All features

Made by `node runtime/host/table.mjs`. "Called from" are the files under `runtime/js`, and the plugins, that use the functions directly.

Some features share functions: `gateway.send` and all of `http.*` are switched on with `gatewayWant`, and every `slot.*` and `modal` is filled with `uiSet`.

<!-- features -->

| Feature | What it does | `__native` | `__cinder` | Called from |
| --- | --- | --- | --- | --- |
| `core` | Log, clock, timers, settings, plugin data, the list of plugins. Every host has it. | `log` `now` `wake` `settingGet` `settingSet` `pluginSettings` `pluginEnabled` `settingsGen` `optionState` `dataLoad` `dataSave` `dataKeepBad` `nativeHelpers` `nativeCall` | `tick` `describe` `sync` `syncOne` `settingChanged` `settingsExpanded` `beginReload` `endReload` `afterInterrupt` | @api/DataStore, @api/Settings, @webpack/common, cinder, cinder/stores, cinder/welcome, plugin GifProviderSwitcher, plugin ShowHiddenChannels |
| `wait` | Hold a request until a plugin’s async code has an answer. | `runJobs` `waitIO` | - | @api/MessageEvents, plugin GifProviderSwitcher |
| `settings.pages` | A list of the plugins and a page for each, made from describe(). | - | - | - |
| `settings.component` | A plugin’s own component on its settings page: an element tree in the slot setting:<plugin>:<key>. | `uiSet` `pointerInside` | `uiSchedule` `uiClick` `uiInput` | @api/MessageAccessories, cinder/ui |
| `fetch` | The plugin’s own web requests. Never with Discord’s session. | `fetch` | `fetchDone` | cinder |
| `gateway.events` | Copies of what the gateway sends, for flux handlers and for all of Cinder’s stores. | `fluxWant` `fluxUnwant` | `flux` `feedEarly` `fluxBegin` `fluxPiece` `fluxStep` `fluxAbort` `dispatchFlux` | @webpack/common, cinder/stores |
| `gateway.rewrite` | Change or drop a gateway event before Discord handles it. | `gatewayWant` `gatewayUnwant` | `intercept` | @api/Gateway, @api/Http |
| `gateway.send` | Change what Discord sends to the gateway (presence, voice state). | - | `intercept` | - |
| `gateway.inject` | Hand Discord an event as if the gateway had sent it: update a message, show a local bot message. | `inject` | - | @webpack/common |
| `rest` | Requests to Discord’s API through Discord’s own client, so with its session, rate limits and headers. | `rest` | `restDone` | cinder/rest |
| `http.request` | Change the body of an API request. | - | `http` | - |
| `http.response` | Change the answer to an API request before Discord sees it. | - | `http` | - |
| `http.block` | Don’t send an API request. | - | `http` | - |
| `http.url` | Change the address and query of an API GET request. | - | `http` | - |
| `message.send` | Run the send and edit listeners on a message the user typed, once. The runtime builds it on http.request; a host may call it earlier. | - | `http` | - |
| `clipboard` | Copy text. | `copy` | - | @webpack/common |
| `links` | Open a web link. | `openUrl` | - | @components/Button, @components/Link, @utils/misc, cinder |
| `navigate` | Go to a channel, a message or a profile. | `navigate` | - | @webpack/common, plugin JumpToTop, plugin KeepCurrentChannel |
| `links.hook` | See, change or stop a link Discord is about to open. | - | `openLink` | - |
| `toast` | A short message on screen. | `toast` | - | @api/Notifications, @webpack/common |
| `notice` | The bar across the top, with a button. | `noticeShow` `noticeClear` | `noticeEvent` | @api/Notices |
| `notify` | A system notification while the app is open, and the notification log. | `notify` `appFocused` `notifLogAdd` `notifLogGet` | `notificationClick` | @api/Notifications |
| `menu.message` | Entries in the menu of a message. | - | `messageMenu` `menuAction` | - |
| `menu.user` | Entries in the menu of a user. | - | `navMenu` `menuAction` | - |
| `menu.channel` | Entries in the menu of a channel, thread or group. | - | `navMenu` `menuAction` | - |
| `menu.guild` | Entries in the menu of a server. | - | `navMenu` `menuAction` | - |
| `menu.role` | Entries in the menu of a role (Vencord’s dev-context). | - | `navMenu` `menuAction` | - |
| `menu.expression` | Entries in the menu of an emoji or sticker. | - | `navMenu` `menuAction` | - |
| `menu.element` | A menu that a plugin’s own element opens. | `contextMenuOpen` | `menuAction` | cinder |
| `modal` | A plugin’s own window: an element tree, text fields, pictures. | `modalOpen` `modalClose` | `modalClosed` | @utils/modal |
| `commands` | Slash commands: run them when sent, and list them while typing. | - | `hasCommand` `runCommand` | - |
| `composer.text` | Read, add to and replace the text in the message box. | `draftText` `appendDraftText` `replaceDraftText` | `draftChanged` | @utils/discord, cinder/stores, plugin BetterFormatting |
| `composer.refuse` | Keep a typed message from being sent. | - | `refuseSend` | - |
| `slot.chatbar` | Buttons next to the message box. | - | - | - |
| `slot.message` | Elements under a message, or above its text. | `messageTopSlot` | - | @api/MessageAccessories |
| `slot.serverList` | Elements in the server list. | - | - | - |
| `slot.account` | Elements above the account panel. | - | - | - |
| `slot.settingsFooter` | Text under Discord’s settings list. | - | - | - |
| `message.click` | A click on a message with its keys and count, and the reply and edit it can start. | `messageClicksOn` | `messageClick` | cinder |
| `text.messageHeader` | Text and icons after the time of a message. | - | `messageDecoration` | - |
| `text.authorName` | The author’s name on a message. | - | `messageAuthorName` | - |
| `text.memberRow` | Text after a name in the member list, and the owner’s crown. | - | `memberDecoration` `guildOwner` | - |
| `text.dmRow` | Text after a name in the list of private chats. | - | `dmDecoration` | - |
| `text.channelRow` | The name of a channel in a server’s list. | `channelListRows` | `channelListName` `paneChannel` | plugin ShowHiddenChannels |
| `text.typing` | The text of the typing indicator. | - | `typingSeveral` `typingDecorate` | - |
| `color.user` | The colour of a name where Discord doesn’t use the role colour. | - | `userColor` | - |
| `redraw` | Draw again after something a plugin shows has changed. | `requestRedraw` `decorationsChanged` | - | @utils/misc, cinder/stores, plugin Updater |
| `image.inline` | A small icon or picture inside a line of text. | `iconMarker` `imageMarker` | - | cinder, cinder/ui, plugin TypingTweaks |
| `image.decode` | The pixels of a picture, to draw on a canvas. | `decodeImage` | - | cinder/canvas |
| `files.pick` | Let the user choose a file. | `openFile` | `fileDone` | @api/Upload |
| `speech` | Speak a text aloud. New: today it is inside VcNarrator’s C++. | - | - | - |
| `theme` | Read and change the client’s colours. | `themeTokens` `themePluginColors` | - | plugin ClientTheme, plugin ShikiCodeblocks |
| `assets` | Replace pictures of Discord’s own. | `assetOverrides` `assetOverridesPlatform` | - | @api/Assets |
| `loading.quotes` | The sentences on the loading screen. | `loadingQuotes` `loadingQuotesPlatform` | - | @api/LoadingQuotes |
| `keys` | Keyboard shortcuts. | `keyPressedWithin` `keyWant` `dropKeyCommands` | `keyDown` | cinder, plugin NoF1 |
| `voice.elapsed` | How long this account has been in its call, for the native timer. | - | `voiceElapsed` | - |
| `native.lists` | Lists that C++ plugins ask the runtime for while Discord draws. | - | `messageExtraKinds` `favoriteEmojis` | - |
| `updater` | Cinder’s own updates through its launcher. | `updateInfo` `updateRequest` `updateSetMode` `updateQuit` | - | plugin Updater |

<!-- /features -->
