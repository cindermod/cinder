# Plugin reference

Everything a Cinder plugin can use, with a short example for each part. New to this? [Learn it step by step](/developers) in your browser.

## What are you looking for?

- **Where does my file go, and why doesn't it load?** See [files and logs](/docs-files).
- **Which fields can a plugin have?** See [plugin fields](/docs-fields).
- **How do I add a setting?** See [settings](/docs-settings).
- **How do I change, send or cancel a message, or add a command?** See [messages and commands](/docs-messages).
- **How do I show a button, a menu item, a window or a notice?** See [things on screen](/docs-interface).
- **How do I get events, servers and people, use the web or save something?** See [events and data](/docs-data).
- **What can I import?** See [all imports](/docs-imports).
- **Can I use C++?** See [native C++](/docs-native).
- **How do I test it?** See [tests](/docs-testing).
- **How do I bring a Vencord plugin over?** See [Vencord plugins](/docs-vencord).
- **How do I make a theme?** See [Make a theme](/docs-themes). You don't need to write code.

## A whole plugin

This one adds a wave to every message you send. It has the fields every plugin needs, one setting and one hook.

```ts wave.ts
import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";

const settings = definePluginSettings({
    wave: {
        type: OptionType.STRING,
        description: "What to add to a message",
        default: "👋"
    }
});

export default definePlugin({
    name: "AlwaysWave",
    description: "Adds a wave to every message you send.",
    authors: [{ name: "Alice" }],
    privacy: [],
    security: [],
    settings,
    onBeforeMessageSend(channelId, msg) {
        if (msg.content) msg.content += " " + settings.store.wave;
    }
});
```

## Two kinds of plugins

- **A user plugin** is a file in a folder on your computer. It has to be plain JavaScript, and it's only for you and the people you give it to.
- **A built-in plugin** is part of Cinder's source. It can be TypeScript with JSX, and it can have C++ next to it.

Both use the same fields and imports. The examples here are TypeScript, and [files and logs](/docs-files) tells you what to change for a user plugin.

## How to read an entry

- A label such as `Windows only` tells you where something is limited. If there's no label, the code and the plugin guide don't mention a limit.
- **From the next version** means that it isn't in the version you can download yet. You can find it on the `develop` branch.
- **Does nothing here** means that the name only exists so Vencord plugins can load.
- **All details** opens the full text of the [plugin guide on GitHub](https://github.com/cindermod/cinder/blob/main/docs/writing-plugins.md).

Cinder is out for Windows. Labels for other systems describe what the source can do there today.
