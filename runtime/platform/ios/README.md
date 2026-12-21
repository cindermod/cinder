# Cinder for iOS

The CinderRuntime framework runs the shared JavaScript plugin lifecycle in JavaScriptCore. The SwiftUI app is a development host for testing the framework on an iPhone or simulator. It processes drafts the user supplies. It has no access to another app’s session, message history or composer.

## Try it locally

Use macOS with Xcode, XcodeGen, Node.js, npm and Python 3. From this directory run the following commands.

```sh
./prepare.sh
open Cinder.xcodeproj
```

Choose the Cinder scheme and an iOS 16 or newer simulator, then run. For your own iPhone choose your team in Signing & Capabilities and use a unique bundle ID in `project.yml` if needed. Regenerate after changing the project definition or JavaScript sources. Xcode signs the app and embedded framework.

1. Tap **Choose plugins** and turn on **Text Replace**. Both plugins start disabled.
2. In **Compose**, enter `/brb`. The preview should say “be right back”.
3. Enable **Send Timestamps**, enter a time such as `` `18:00` `` and check for a Discord timestamp in the preview.
4. Use **Share draft** to choose a destination. Relaunch the app to check that the welcome stays dismissed and the settings persist.

Run the Cinder scheme’s tests with Command-U. The bridge also runs a Node smoke test during project generation. It packages only the two bundled plugins and the shared runtime. Drafts are passed as values to JavaScriptCore. No downloaded JavaScript is evaluated.

## Use the composer panel

The optional **CinderComposer** keyboard extension displays plugin controls in the keyboard area of an app that allows third-party keyboards. iOS makes it available systemwide after the user enables it. The panel only inserts the shortcut or timestamp the user taps. It has no typing keys, text-context reads, clipboard access, networking or send action. Its Info.plist sets `RequestsOpenAccess` to false.

1. In iOS Settings, choose **General → Keyboard → Keyboards → Add New Keyboard**. Select **Cinder**. Leave Full Access off.
2. Tap a text field in a supported app. Hold the globe key and select **Cinder**. The welcome appears on the first opening of this panel.
3. Choose plugins. Turn on **Text Replace**, choose a preset, and enable **Send Timestamps**. Tap **Done**.
4. Tap a shortcut or choose a time and tap **Insert**. The text appears as a draft. Use the globe to return to the regular keyboard.

The panel has its own local preferences. It cannot change the containing app's menu or appear at app launch. It needs a separate App ID and provisioning profile under the app's identifier. Set `CINDER_HOST_ID` and the version numbers to match the containing application. The embedded framework lives in that app's Frameworks directory.

## Share selected text with the action extension

The Cinder scheme includes a plain-text action extension. It runs in its own process and has separate plugin preferences. Select text in an app that offers the iOS share sheet, choose **Share**, then **Cinder** in the actions list. On first use choose plugins, then open **Plugin settings** to enable Text Replace or Send Timestamps. **Copy and close** writes the preview to the clipboard so you can paste it into a composer. Cancel leaves the clipboard unchanged.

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
- **Messages you send or edit** go through the enabled plugins first. They use the same saved settings as the settings screen, so a change counts from the next message.

It does not read other people's messages, keep or log yours, or change which client Discord shows for the account. When Discord runs its Phoenix client instead, Cinder does the same there without any React Native: a Cinder row at the end of User Settings, under Log Out, and the plugins on messages you send or edit.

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

### How the hook works

React Native hands its host each new JavaScript engine before the app's bundle loads (`-[RCTHost instance:didInitializeRuntime:]`). `Loader/Host.mm` runs `Loader/host.js` there. That script wraps the module system's `__d` and recognises three modules by what they export: the settings registry, `createList`, and the message actions. Nothing depends on module numbers. A module that changed leaves its part off.

Two things are tied to the Discord version:

- **Bytecode.** Discord's Hermes can't read source, so `bundle.mjs` compiles `host.js` with React Native's own compiler. 359.0 reads bytecode version 98.
- **`jsi.h`.** The bridge is C++ and must use the header Discord was built with. 359.0 has React Native 0.86.0, which `prepare.sh` downloads and checks. For 359.0 the header's virtual table was compared with the one in the app's `hermesvm`.

If the app dies while the hook goes in, the next launch leaves it out once. The app's `Cinder.iOS.host` preference says what is running: `started`, then `setting`, `section` and `messages`, and `composer` once the message box turns out to use the module that was hooked.

`Cinder.iOS.messages` counts what happened to messages, for finding out why one wasn't changed. It holds only counts, plugin names and fixed words, never text or ids:

- `send`, `edit`: calls of Discord's functions that Cinder wraps. `inner`: calls of the function every send ends in. If `inner` rises without `send`, something sends around the hook.
- `changed`, `same`, `off`: what the plugins did. `engine`, `limits`, `setup`, `too-long`, `plugin`: why they couldn't.
- `start-…`: how the plugin engine started. `plugins`: the ones that are on.

A loader for another Discord client calls `[CinderLoader messagesHooked]` once its messages really go through `CinderMessages`. Until then Cinder's settings say that plugins don't change messages.

iOS does not allow unsigned code changes at run time, so hooks into Discord's native code would have to be made in the package before signing. There are none.

### How the Phoenix hooks work

Phoenix's logic and interface are Rust (`PhoenixFatClient.framework`), but they run on a Swift host that draws with UIKit and sends with URLSession. Cinder hooks the host, not the Rust code. The host also asks Discord for updates to the Rust part, and an edit to the shipped binary would stop working after such an update without anyone noticing.

- **Messages** (`Loader/PhoenixMessages.m`). A sent message is a `POST` to `/channels/<id>/messages` and an edit a `PATCH` to `/channels/<id>/messages/<id>`, both with a JSON body. In announcement channels Phoenix's outbox can send the same message to `/messages/announcement`, so that counts too. Cinder changes `content` in requests that Phoenix's own code hands to URLSession, and nothing else. A message that is only a GIF or invite link stays as it is. Scheduled messages and the first message of a thread or forum post use other addresses and are not changed. Phoenix shows your text as you typed it until Discord answers with the sent message.
- **Settings** (`Loader/PhoenixSettings.m`). Phoenix names its rows for UI tests (`settings.row.account`, `settings.row.logout`). When a scroll view contains one, Cinder adds its row below the last item, in space made with the bottom inset. If Discord keeps undoing that inset, Cinder takes the row away instead of fighting over it. The row is not in search results.
- **Crashes** (`Loader/Recovery.m`). Before a part starts, and again before its first real use, it leaves a note on disk. If the app dies while the note is there, the next launch goes without that part. Another crash right after it is back doubles the launches without it, up to eight. Each launch that ends well takes one crash off the count, and a new build starts over.

`Cinder.iOS.host` lists what happened under `phoenixParts`: `messages-ready` and `settings-ready` once the hooks are in, `messages` once Phoenix's requests come past them, `settings` once the row was on screen. `-skipped` means left out after a crash, `-missing` that this Discord has no place for it. The packager warns about the last one before you install.

`PhoenixHost/run.sh` checks all of this on a Mac, without a phone or account: it runs the real Phoenix framework in a simulator with the network cut off, uses the row, and crashes the app on purpose. Run it for each new Discord version. Phoenix's settings page and sending need an account, so those two still need a try on a phone.
