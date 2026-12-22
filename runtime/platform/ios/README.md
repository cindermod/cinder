# Cinder for iOS

The CinderRuntime framework runs Cinder's normal runtime and the normal plugin files in JavaScriptCore: `runtime/js/cinder.js`, the modules next to it and `runtime/plugins/*`. There is no iOS version of a plugin. What a plugin can do on a phone, and how to add more, is in [the host contract](../../../docs/host-contract.md); which plugins can work is in [the phone table](../../../docs/mobile-plugins.md).

The SwiftUI app is a development host for testing the framework on an iPhone or simulator. It processes drafts the user supplies. It has no access to another app’s session, message history or composer.

| Part | What it is |
| --- | --- |
| `Framework/Host.swift` | Runs the runtime on a thread of its own and connects it to the system and to Discord's clients |
| `Framework/Store.swift`, `Secrets.swift` | The settings, in the layout of desktop's `settings.json`, and the secret ones, in the keychain |
| `Framework/Log.swift` | What plugins print: in memory for the user, a fixed word for the system's log |
| `Framework/Web.swift`, `Pictures.swift` | Requests of plugins and pictures: only https, with limits |
| `Framework/Settings.swift`, `Tree.swift` | The plugin list, and pages made from what each plugin says about its options |
| `System/<id>.swift` | Host functions that iOS does itself: clipboard, links, requests |
| `Phoenix/<id>.m` | Host functions for Discord's Phoenix client |
| `Loader/` | Starts Cinder inside Discord |
| `bundle.mjs` | Makes `Generated/cinder.bin`, which the linker puts into the framework, and the script for Discord's engine |

## Try it locally

Use macOS with Xcode, XcodeGen, Node.js, npm and Python 3. From this directory run the following commands.

```sh
./prepare.sh
open Cinder.xcodeproj
```

Choose the Cinder scheme and an iOS 16 or newer simulator, then run. For your own iPhone choose your team in Signing & Capabilities and use a unique bundle ID in `project.yml` if needed. Regenerate after changing the project definition or JavaScript sources. Xcode signs the app and embedded framework.

1. Tap **Choose plugins** and open **TextReplace**. Turn it on and add a rule, for example `/brb` with “be right back”.
2. In **Compose**, enter `/brb`. The preview should say “be right back”.
3. Turn on **SendTimestamps**, enter a time such as `` `18:00` `` and check for a Discord timestamp in the preview.
4. Use **Share draft** to choose a destination. Relaunch the app to check that the welcome stays dismissed and the settings persist.

Run the Cinder scheme’s tests with Command-U. `node runtime/test/run_all.mjs phone` runs the same runtime and plugin files in Node against a small copy of Discord. Drafts are passed as values to JavaScriptCore. No downloaded JavaScript is evaluated.

## Use the composer panel

The optional **CinderComposer** keyboard extension displays plugin controls in the keyboard area of an app that allows third-party keyboards. iOS makes it available systemwide after the user enables it. The panel only inserts the shortcut or timestamp the user taps. It has no typing keys, text-context reads, clipboard access, networking or send action. Its Info.plist sets `RequestsOpenAccess` to false.

1. In iOS Settings, choose **General → Keyboard → Keyboards → Add New Keyboard**. Select **Cinder**. Leave Full Access off.
2. Tap a text field in a supported app. Hold the globe key and select **Cinder**. The welcome appears on the first opening of this panel.
3. Choose plugins. Turn on **Text Replace**, choose a preset, and enable **Send Timestamps**. Tap **Done**.
4. Tap a shortcut or choose a time and tap **Insert**. The text appears as a draft. Use the globe to return to the regular keyboard.

The panel has its own local preferences. It cannot change the containing app's menu or appear at app launch. It needs a separate App ID and provisioning profile under the app's identifier. Set `CINDER_HOST_ID` and the version numbers to match the containing application. The embedded framework lives in that app's Frameworks directory.

## Share selected text with the action extension

The Cinder scheme includes a plain-text action extension. It runs in its own process and has separate plugin preferences. Select text in an app that offers the iOS share sheet, choose **Share**, then **Cinder** in the actions list. On first use choose plugins, then open **Plugin settings** to turn on TextReplace or SendTimestamps. **Copy and close** writes the preview to the clipboard so you can paste it into a composer. Cancel leaves the clipboard unchanged.

The action doesn't alter another app's menus, read its account, replace a message in place or send messages. Availability depends on the source app offering text sharing. The system may put the action under **Edit Actions**.

When embedding in your own app, set `CINDER_HOST_ID` to the app identifier, give the extension a matching version and build number, and use the same signing team for both targets. The containing app embeds the framework in its Frameworks directory. The action links to that copy. The simulator tests check the embedded extension’s identifier and text-only activation rule.

## Embed in a source project

Link and embed CinderRuntime in the app target. A UIKit host owns one `CinderClient` per session. Use the same instance for launch, settings and draft previews. The client also exposes an Objective-C interface in `CinderRuntime-Swift.h`.

```swift
import UIKit
import CinderRuntime

@MainActor
final class ClientPresentation {
    private let cinder = CinderClient()

    func onFirstAppearance(in host: UIViewController) {
        guard host.presentedViewController == nil,
              let welcome = cinder.welcomeControllerIfNeeded() else { return }
        host.present(welcome, animated: true)
    }

    func showPluginSettings(in host: UIViewController) {
        host.present(cinder.settingsController(), animated: true)
    }

    func preview(_ draft: String) throws -> String {
        try cinder.previewDraft(draft)
    }
}
```

Call the presentation methods from the host's own view lifecycle and settings action. Call `preview` on the original draft once and show the result to the user. Cinder leaves navigation and sending to the app. A SwiftUI host can instead own a `CinderRuntime` and use `CinderWelcome`, `CinderSettings` and `transform` directly. These entry points require app source integration. Shipping the framework in an IPA alone does not call them.

Handle errors before offering to share. The input and result each have a 4,000 UTF-16 code unit limit. See [the example host](Host/CinderApp.swift) and [lifecycle tests](Tests/RuntimeTests.swift).

## Build a patch map artifact

Run `./build-runtime.sh` to build an unsigned arm64 iPhone release and stage the framework executable for the [map pipeline](../../../docs/patch-maps.md#bundling-a-runtime). The map carries the binary. The embedding app supplies the framework bundle and code signature. A successful framework test does not qualify a Discord build for live verification.


## Verify a reference IPA

From the repository root, run `python3 tools/ios_map.py /path/to/stock.ipa /path/to/map.json` before signing. It verifies the signed target against both bundle version numbers, compares the stock framework hash, rejects binary edits and checks the exact staged runtime. It reads two fixed ZIP members without extracting the IPA.

For an isolated development fixture, supply an independently trusted test public key with `--development-public-key /path/to/development.pub`. Only experimental maps work in this mode. This check does not publish maps, install apps, or establish that a plugin ran inside a particular host.

## Run it inside a Discord IPA on your own phone

`CinderLoader` starts Cinder in an app that was not built from source. It shows the welcome once the app is active and adds Cinder to Discord's React Native client:

- **User Settings** gets a Cinder section at the top. Its row opens Cinder's settings. Touching and holding with three fingers opens them too.
- **Messages you type or edit** go through the enabled plugins first, each one once. They use the same saved settings as the settings screen, so a change counts from the next message. Each plugin acts as it does on desktop: TextReplace and SendTimestamps change what you send, Unindent and ClearURLs also what you edit. Sending a failed message again, GIF links and things without text are left alone. If a plugin fails, or its result is empty or longer than Discord allows, your own text is sent.

**Change my messages** in Cinder's settings switches the message part off at once. The next start then leaves that hook out completely. After switching it on again, close and reopen Discord.

Cinder's settings say when messages stay as they are, and why. They claim that messages are changed only after the message box has been seen to use the module that was hooked, which happens when a chat is first opened. In Phoenix it is once its own requests come past the plugins.

It does not read other people's messages, keep or log yours, or change which client Discord shows for the account. When Discord runs its Phoenix client instead, Cinder does the same there without any React Native. The Cinder row is then at the end of User Settings, under Log Out.

You need an IPA you already have whose binaries are not encrypted. Nothing here decrypts an App Store app, and the packager refuses one.

```sh
./prepare.sh
xcodebuild -project Cinder.xcodeproj -scheme CinderLoader -configuration Release \
  -destination 'generic/platform=iOS' -derivedDataPath "$PWD/build/release" CODE_SIGNING_ALLOWED=NO build
python3 ../../../tools/ios_package.py Discord.ipa build/release/Build/Products/Release-iphoneos out
./sign-app.sh out/Payload/DiscordTest.app dev.inimi.DiscordTest
xcrun devicectl device install app --device <udid> out/Payload/DiscordTest.app
```

The copy gets its own bundle id and sits next to the App Store Discord. It has no extensions, so no push notification previews, share sheet or screen broadcast, and `discord://` links keep opening the original. A free Apple account's signature lasts seven days and allows three apps per phone; installing again over the app keeps its login. Using a modified client is against Discord's terms.

Checked with Discord 359.0 (127764) on an iPhone, in its React Native client: the start, the Cinder section in User Settings, and sent messages. With a rule from `/hi` to `hello`, `/hi` was sent as `hello`, and `` `18:00` `` as a timestamp. Editing a message, sending a failed one again, GIF links, the **Change my messages** switch and the recovery after a bad start are covered by tests only, not yet by use on a phone.

In the same version's Phoenix client, on an iPhone: the Cinder row in User Settings was on screen, and the same rule and time changed sent messages.

Both clients were also tested in the iOS 27.3 simulator with a test account: sending, a time in backticks, editing, replying, a mention, a photo caption, a GIF, the settings row and the **Change my messages** switch. In Phoenix also the settings search, a message that is only `/hi`, and that the changed text is there from the first frame. Not tested there: slow mode and a real crash with the account. The first message of a new forum post was not changed in that build; the request hook does it now, tested with made-up requests only. In React Native, Discord's command list takes over when a message starts with `/` and you press send, with or without Cinder.

The packager warns about any other version: the loader may crash there at the start, or find nothing to hook. Read the next section before you try one.

### How the hook works

React Native hands its host each new JavaScript engine before the app's bundle loads (`-[RCTHost instance:didInitializeRuntime:]`). `Loader/Host.mm` runs `runtime/host/react-native` there. It wraps the module system's `__d` and shows each module to the features that look for one. They recognise it by its source path, which Discord's modules say while they load, or by what it exports. Nothing depends on module numbers. Whatever looks like the message actions is hooked until the message box turns out to depend on one of them. A module that changed leaves its part off.

Two things are tied to the Discord version:

- **Bytecode.** Discord's Hermes can't read source, so `bundle.mjs` compiles that script with React Native's own compiler. 359.0 reads bytecode version 98.
- **`jsi.h`.** The bridge is C++ and must use the header Discord was built with. 359.0 has React Native 0.86.0, which `prepare.sh` downloads and checks. For 359.0 the header's virtual table was compared with the one in the app's `hermesvm`.

`Loader/HookWatch.m` keeps a bad hook from locking you out. A note is on disk before a new engine is touched, and it goes away once Discord's code runs in it. If the app crashes in between, or hangs and you close it after eight seconds or more, the next start leaves React Native alone. Each further failure in a row doubles the starts without the hook, up to eight. Closing the app in the first seconds doesn't count.

Before that, [crash notes](../../../docs/crash-notes.md) say what was running when Discord closed. If they name a plugin or a feature, only that is off in the next start, the settings say why, and the whole hook stays in. `CrashHost/run.sh` checks this with real crashes, as a plain program on a Mac.

The app's `Cinder.iOS.host` preference says what is running: `started`, `running` once Discord's code runs, then each feature with its state, for example `settings.open=yes`. `message.send=yes` means that the message box turned out to use what was hooked. `skipped` means this start goes without the hook.

`Cinder.iOS.messages` counts what happened to messages, for finding out why one wasn't changed. It holds only counts and fixed words, never text or ids:

- `send`, `edit`: calls of Discord's functions that Cinder wraps. `inner`: calls of the function every send ends in. If `inner` rises without `send`, something sends around the hook. `bridge`: a call to Cinder failed and the message went out unchanged.
- `changed`, `same`, `off`, `cancelled`: what the plugins did. `draft`: changed in Phoenix's message box, before the send. `empty`, `too-long`: Discord would refuse the result. `plugin`: the result wasn't a text.
- `blocked-<kind>`: a request that a plugin stopped, or that Discord makes by itself and nobody misses. `held-<kind>`: something the user did that wasn't sent, because a plugin protects something in it. The kinds are `tracking`, `metrics`, `typing`, `read`, `upload`, `message` and `other`; the address is never named.
- `unread-<kind>`, `unanswered-<kind>`: why it was stopped: plugins can't read what is in it, or Cinder gave no answer. `names-differ`: a file would have gone out under another name than the plugins gave it, so its message was held.
- `exception`: something in Cinder's engine failed. `engine`: it didn't start.
- `gateway-waiting`: ready to read events, but Discord hasn't connected since. `gateway-reading`: it reads. `gateway-stopped-...`: it met something it couldn't read. `gateway-skipped`: left out after a crash. `gateway-missing`: this build has nothing to hook. `gateway-not-needed`: no plugin that is on needs events.
- `setting`, `section`, `messages`: parts of Discord that were found.

A loader for another Discord client connects to `CinderHost` and calls `[CinderLoader messagesHooked]` once its messages really go through it. Until then Cinder's settings say that messages stay as they are. It should leave its hook out when `CinderHost.shared.changesMessages` says no.

iOS does not allow unsigned code changes at run time, so hooks into Discord's native code would have to be made in the package before signing. There are none.

### How the Phoenix hooks work

Phoenix's logic and interface are Rust (`PhoenixFatClient.framework`), but they run on a Swift host that draws with UIKit and sends with URLSession. Cinder hooks the host, not the Rust code. The host also asks Discord for updates to the Rust part, and an edit to the shipped binary would stop working after such an update without anyone noticing.

- **Message box** (`Loader/PhoenixDraft.m`). Phoenix shows a message the moment you send it, from the text in its message box. Cinder runs the plugins on that text right before Phoenix hears about the send, whether you tap the button, press Return on a keyboard or use VoiceOver. Nothing changes while you type. If Phoenix doesn't take the message, for example in slow mode, your own text is back after three seconds. Cinder leaves the box alone when the result could be wrong there: while a Japanese keyboard still has unfinished text, inside a mention, and for commands. The request then gets the change, as below, and the message shows as you typed it for a moment.
- **Requests** (`Loader/PhoenixMessages.m`). A sent message is a `POST` to `/channels/<id>/messages` and an edit a `PATCH` to `/channels/<id>/messages/<id>`, both with a JSON body. In announcement channels Phoenix's outbox can send the same message to `/messages/announcement`, so that counts too. Cinder changes `content` in requests that Phoenix's own code hands to URLSession, and nothing else. It skips a message that was already changed in the message box or by the React Native hook. To know them again it keeps fingerprints and the plugins' new words of the last 200 in memory, never the messages. A message that is only a GIF, invite or gift link stays as it is. Scheduled messages and the first message of a thread or forum post use other addresses and are not changed here. A new forum post is a `POST` to `/channels/<id>/threads` with the message inside; its title stays as it is. When a plugin cancels a message, the press isn't passed on and the text stays in the box; if that isn't possible, the request is stopped before it starts. Discord waits a quarter of a second for the plugins at most. While the app starts and Cinder's runtime isn't up yet, it doesn't wait at all unless a plugin that is on does something with messages. If one needs longer, the message is held and goes out when it is ready, unless the text has changed meanwhile. When no answer comes within five seconds, the message goes out as Discord wrote it: a broken Cinder must not keep anyone from using Discord. Only when a plugin that is on protects something in messages, or when nobody can tell because the settings can't be read, it is held. Discord's code then waits as for a slow connection, and a question offers **Try again**, **Send anyway** (once, as it was written, without the plugins) and **Not now**. For a plugin that a crash has switched off also **Switch it off**. The same goes for a message request that Cinder can't read, for example a compressed one. Whether something is protected is worked out with every change of the settings, so the answer is there at once; `Cinder.iOS.protects` keeps a yes for a start in which the settings can't be read.
- **Settings** (`Loader/PhoenixSettings.m`). Phoenix names its rows for UI tests (`settings.row.account`, `settings.row.logout`). When a scroll view contains one, Cinder adds its row below the last item, in space made with the bottom inset. If Discord keeps undoing that inset, Cinder takes the row away instead of fighting over it. The row is not in search results.
- **Toast** (`Loader/Toast.m`). Phoenix draws its own in Rust, so Cinder shows a view above it that takes no touches.
- **Menu of a message** (`Loader/PhoenixMenus.m`, `Phoenix/menu.message.m`). The menu doesn't say which message it is for, but the row that was held does: its views are named `message.content:<id>`. Cinder notes that at the press, and the next menu within three seconds belongs to it. A row that doesn't say exactly one id, or a menu that opens in another way, gets no entries. The message comes from `Loader/PhoenixSeen.m`, which keeps the last ones Discord received in memory. The entries stand below Discord's own rows.
- **Events** (`Loader/Gateway.m`, `Phoenix/gateway.events.m`). The host opens Discord's gateway with URLSession. If a plugin that is on needs events, Cinder hooks that when the app starts, before Phoenix connects, and gets a copy of each message Discord receives. Nothing Discord sends is looked at. `GatewayStream.c` unpacks the copy with Zstandard, and `GatewayFilter.c` copies only the fields named in `runtime/host/gateway.json`. Session ids are replaced by made-up names. One message may be 32 MB packed and 64 MB unpacked. After anything it can't read Cinder stops reading until the next start, and Discord notices nothing. If the app dies while it reads the first events, the next start goes without. A plugin that is switched on later gets its events after a restart.
- **Crashes** (`Loader/Recovery.m`). Before a part starts, and again before its first real use, it leaves a note on disk. If the app dies while the note is there, the next launch goes without that part. Another crash right after it is back doubles the launches without it, up to eight. Each launch in which the part got through takes one crash off the count, and a new build starts over. The React Native hook uses the same notes, and Cinder's settings say when a part comes back.

`Cinder.iOS.host` lists what happened under `phoenixParts`: `messages-ready` and `settings-ready` once the hooks are in, `messages` once Phoenix's requests come past them, `settings` once the row was on screen. `draft-ready` means messages are changed in the message box, `draft-missing` only in the request. `-skipped` means left out after a crash, `-missing` that this Discord has no place for it, and `messages-off` that **Change my messages** was off at the start. The packager warns about the last one before you install.

`PhoenixHost/run.sh` checks all of this on a Mac, without a phone or account: it runs the real Phoenix framework in a simulator with the network cut off, uses the row, and crashes the app on purpose. It also uses the sign-in form to check that a text changed right before a press is the one Phoenix sends. Run it for each new Discord version. Chats and Phoenix's settings page need an account, so they need a phone.
