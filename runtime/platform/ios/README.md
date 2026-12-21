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

## Share selected text with the action extension

The Cinder scheme includes a plain-text action extension. It runs in its own process and has separate plugin preferences. Select text in an app that offers the iOS share sheet, choose **Share**, then **Cinder** in the actions list. On first use choose plugins, then open **Plugin settings** to enable Text Replace or Send Timestamps. **Copy and close** writes the preview to the clipboard so you can paste it into a composer. Cancel leaves the clipboard unchanged.

The action doesn't alter another app's menus, read its account, replace a message in place or send messages. Availability depends on the source app offering text sharing. The system may put the action under **Edit Actions**.

When embedding in your own app, set `CINDER_HOST_ID` to the app identifier, give the extension a matching version and build number, and use the same signing team for both targets. The containing app embeds the framework in its Frameworks directory. The action links to that copy. The simulator tests check the embedded extension’s identifier and text-only activation rule.

## Embed in a source project

Link and embed the CinderRuntime framework in the target. Own one instance per session on the main actor. Show `CinderWelcome` while `welcomeSeen` is false, call `completeWelcome()` when the user chooses to proceed, and present `CinderSettings(runtime: runtime)` for plugin configuration.

```swift
import CinderRuntime

@MainActor
func preview(_ draft: String, using runtime: CinderRuntime) throws -> String {
    try runtime.transform(draft)
}
```

Handle errors before offering to share. The input and result each have a 4,000 UTF-16 code unit limit. See [the example host](Host/CinderApp.swift) and [lifecycle tests](Tests/RuntimeTests.swift).

## Build a patch map artifact

Run `./build-runtime.sh` to build an unsigned arm64 iPhone release and stage the framework executable for the [map pipeline](../../../docs/patch-maps.md#bundling-a-runtime). The map carries the binary. The embedding app supplies the framework bundle and code signature. A successful framework test does not qualify a Discord build for live verification.
