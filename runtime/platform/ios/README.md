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

`CinderLoader` starts Cinder in an app that was not built from source. It shows the welcome once the app is active, and a three-finger touch and hold opens the settings. It does not change menus, read messages or alter what is sent, and it does not turn on a client Discord has not enabled for the account.

You need an IPA you already have whose binaries are not encrypted. Nothing here decrypts an App Store app, and the packager refuses one.

```sh
xcodegen generate
xcodebuild -project Cinder.xcodeproj -scheme CinderLoader -configuration Release \
  -destination 'generic/platform=iOS' -derivedDataPath "$PWD/build/release" CODE_SIGNING_ALLOWED=NO build
python3 ../../../tools/ios_package.py Discord.ipa build/release/Build/Products/Release-iphoneos out
./sign-app.sh out/Payload/DiscordTest.app dev.inimi.DiscordTest
xcrun devicectl device install app --device <udid> out/Payload/DiscordTest.app
```

The copy gets its own bundle id and sits next to the App Store Discord. It has no extensions, so no push notification previews, share sheet or screen broadcast, and `discord://` links keep opening the original. A free Apple account's signature lasts seven days and allows three apps per phone. Using a modified client is against Discord's terms.

iOS does not allow unsigned code changes at run time, so hooks into Discord's native code have to be made in the package before signing. There are none yet: the bundled plugins only act on drafts passed to `CinderClient`.
