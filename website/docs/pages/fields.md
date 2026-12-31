# Plugin fields

Everything you can put in `definePlugin({ … })`. Every plugin needs `name`, `description` and `authors`. The rest is optional.

```ts The smallest plugin
import definePlugin from "@utils/types";

export default definePlugin({
    name: "MyPlugin",
    description: "What it does, in one sentence.",
    authors: [{ name: "Alice" }],
    privacy: [],
    security: []
});
```

A field that isn't on this page does nothing. The [Vencord page](/docs-vencord) lists Vencord's fields that Cinder ignores.

## About the plugin {group: fields}

### `name`

The name in the list of plugins. Settings are saved under it, so if you change the name, they're lost unless you use [migratePluginSettings](/docs-settings#api-settings-migratepluginsettings).

### `description`

One sentence that says what the plugin does. It's shown under the name.

### `authors`

Who made it, as a list. Each author has a `name`.

### Your Discord ID {since: 1.0.1; guide: Your Discord ID}

An author can also have an `id`, which links their name in Cinder to their Discord profile. Everyone can see that ID, so only add your own.

```ts
authors: [{ name: "Alice", id: 100000000000000001n }]
```

You need the `n` at the end. Without it, JavaScript changes the last digits of the number.

### `privacy` {since: 1.0.1; guide: Privacy and security notes}

What people should know about their privacy before they turn the plugin on. You can add up to 5 notes of up to 140 characters each. An empty list means there's nothing to know.

```ts
privacy: [
    { text: "Sends the text you translate to Google.", contacts: ["translate.googleapis.com"] }
]
```

### `security` {since: 1.0.1}

The same for security, for example when a plugin opens other programs or runs something it downloads. Cinder always shows these notes. Plugins that come with Cinder need both lists.

### `settings`

What [definePluginSettings](/docs-settings#api-settings-definepluginsettings) gives you. Cinder uses it to create the plugin's settings page.

### `options`

A shorter way to write settings, using the same object without `definePluginSettings` around it. Vencord's older plugins use it. Use `settings` in a new plugin.

### `version` {since: 1.1.0}

Your plugin's version, such as `"1.2.0"`. It decides whether a user plugin takes the place of a built-in one with [the same name](/docs-files#replace-a-built-in-plugin).

### `enabledByDefault`

Turns the plugin on if the user hasn't chosen yet. No plugin that comes with Cinder may use it, and it does nothing in a user plugin.

### `required`

Keeps the plugin on, so it can't be turned off. It's for parts of Cinder itself and does nothing in a user plugin.

### `hidden`

Leaves the plugin out of the list. It does nothing in a user plugin.

## Start and stop {group: fields}

### `start()`

Runs when the plugin is turned on, and each time Discord starts while it's on. Do your setup here. It may be `async`.

### `stop()`

Runs when the plugin is turned off. Undo what `start()` did here. Fields such as `flux` and `commands` are removed automatically, and so are the plugin's timers.

```ts
let timer: number;

export default definePlugin({
    name: "Clock",
    description: "Writes a line to the log every minute.",
    authors: [{ name: "Alice" }],
    start() {
        timer = setInterval(() => console.log("One more minute"), 60_000);
    },
    stop() {
        clearInterval(timer);
    }
});
```

### `requires`

A list of things this plugin can't work without, for example `["clipboard"]`. If one is missing, the plugin can't be turned on and its page says why. You don't need to list the fields on this page, because Cinder detects them automatically.

[features]

### `protects`

For a plugin that keeps something private, for example `["file names"]`. Its hooks run first, and a message is held back if one of them fails. The possible words are `file names`, `message text`, `typing`, `tracking` and `activities`.

## Events and requests {group: fields}

[Events and data](/docs-data) explains how these work together.

### `flux`

Runs a function when something happens in Discord. It gets the event in the form Discord's web client uses. It only watches, so it can't change what Discord shows.

```ts
flux: {
    MESSAGE_CREATE({ channelId, message, optimistic }) {
        if (!optimistic) console.log("A new message");
    }
}
```

### `gateway`

Runs before Discord handles an event, with the data as Discord's server sent it. Return a changed object to change it, `null` to drop the event, or nothing to leave it alone. Keep it fast, because Discord waits: a handler that takes too long is stopped, and its change is lost.

```ts
gateway: {
    TYPING_START(d) {
        return null; // nobody is shown as typing
    }
}
```

### `gatewaySend`

The same for what Discord sends to its server, for example your status. Return a changed object to send that instead. You can't drop an event here.

### `httpRequest`

Changes a request before it goes to Discord. The key is the method and the path, with `:id` for every ID. The function gets the body and `{ method, path, route }`, and can return a new body.

```ts
httpRequest: {
    "POST /channels/:id/messages"(body) {
        return { ...body, flags: (body.flags ?? 0) | 1 << 12 };
    }
}
```

### `httpResponse`

Changes a response before Discord reads it. It works like `httpRequest`, and the second argument also has the `status`. Discord waits for it, so don't load anything here.

### `httpBlock`

Return `true` to stop a request before it's sent. Discord won't get an answer, so only block requests that nothing waits for, such as typing.

### `httpUrl` {on: Windows only}

Changes the address of a GET request. Return a new path with its query, such as `"/path?limit=50"`. The method and the server stay the same.

### `httpGuards`

For a plugin with `protects`. It says whether a request contains anything to protect. If you return `false`, the request isn't held back when your handler fails.

### `httpRefusable`

For a plugin with `protects`. It's a list of routes that may be refused when your handler fails. Only use it for requests that nobody waits for.

## Messages {group: fields}

### `onBeforeMessageSend(channelId, msg, options)`

Runs before you send a message. Change `msg.content` to change the text, or return `{ cancel: true }` to keep it from being sent. It may be `async`, for up to 5 seconds.

```ts
onBeforeMessageSend(channelId, msg) {
    msg.content = msg.content.replace(/\bbrb\b/g, "be right back");
}
```

### `onBeforeMessageEdit(channelId, messageId, msg)`

The same when you save an edited message.

### `refuseSend(channelId, text)`

Return `true` to keep the message in the box when you press Enter. Unlike `onBeforeMessageSend`, it can't change the text. The function can ask the user something first and send the message later.

### `commands`

Slash commands. They run when you send a message that starts with their name, because Discord's own list of commands can't show them. See [commands](/docs-messages#commands).

```ts
commands: [{
    name: "hello",
    description: "Says hello, only to you",
    execute(args, { channel }) {
        sendBotMessage(channel.id, { content: "Hello!" });
    }
}]
```

### `onMessageClick(msg, channel, event)`

Runs when you double-click a message, or click one while holding Backspace. `event.detail` is the number of clicks. `event.preventDefault()` keeps Discord from handling the click.

### `messageAuthorName(message, name)`

Shows a different name above a message. Return the text, up to 200 characters, or nothing to keep the name. Discord asks while it draws, so only look up the answer and don't load anything.

### `messageReplyName(answered, name, reply)`

The same for the small name above a reply. `answered` is the message that was replied to, with `id`, `channel_id`, `guild_id` and `author`. `reply` has the `id` and `timestamp` of the reply.

### `renderMessageDecoration({ message, channel, author })`

Text or an icon after the time of a message. Return a string or an element. See [@api/MessageDecorations](/docs-messages#api-messagedecorations).

### `renderMessageAccessory({ message, channel })`

An element under a message, for example a translation. See [@api/MessageAccessories](/docs-messages#api-messageaccessories).

### `stickerToDraft(channelId)` {on: Windows only}

Return `true` to put a chosen sticker in the message box instead of sending it right away. Cinder waits 100 ms for the answer.

## On screen {group: fields}

### `contextMenus`

Adds something to a right-click menu, or removes something from it. The key is the [name of the menu](/docs-interface#menus).

```tsx
contextMenus: {
    message(children, { message }) {
        children.push(
            <Menu.MenuItem id="my-copy" label="Copy text" icon="Copy"
                action={() => copyWithToast(message.content)} />
        );
    }
}
```

### `hidesMenuItems`

The IDs of the menu items you remove, for example `["edit", "reply"]`. That way, the plugin's page can say what it hides. On a phone, only the items listed here can be hidden.

### `chatBarButton`

A button next to the message box. It has an `icon` and a `render` function. See [@api/ChatButtons](/docs-interface#api-chatbuttons).

### `headerBarButton` {on: Windows only}

A button at the top of a channel, to the left of Discord's own. It has an `icon`, a `render` function and a `priority`. See [@api/HeaderBar](/docs-interface#api-headerbar).

### `messagePopoverButton` {on: Windows only}

A button in the bar over a message under the mouse. It has an `icon` and a `render` function. See [@api/MessagePopover](/docs-interface#api-messagepopover).

### `renderMemberListDecorator(props)`

Text or an icon after a name in the member list and in private chats. See [@api/MemberListDecorators](/docs-interface#api-memberlistdecorators).

### `channelListName(channel, name)` {on: Windows only}

Shows a different name for a channel in the channel list. Return a string or elements. Call [redrawChannelNames](/docs-imports#utils-misc-redrawchannelnames) when the name you return changes.

### `onChannelClick(channel, event)` {on: Windows only}

Runs when someone clicks a channel in the list, before Discord opens it. `event.preventDefault()` makes the click do nothing. `event.detail` is the number of clicks, or 0 for the keyboard.

### `userColor(kind, { guildId, userId, name })`

The colour of a name. Return `"#rrggbb"`, or nothing to keep Discord's colour. `kind` tells you where the name is: `author` (Windows only), `voice`, `mention`, `roleHeader` or `typing`.

### `roleHeaderNames()`

Used together with `userColor`. It returns the names of the roles you want to colour in the member list, so Cinder only asks about those.

### `typingSeveralText()`

Your own text instead of "Several people are typing", up to 300 characters.

### `typingSeveralNames(text)`

Used together with `typingSeveralText`. It returns the two names in your text with their colours, as `[{ name, color }, { name, color }]`.

### `typingDecorate(text)`

Gets the text of the typing line and returns it with something added. It's made for TypingTweaks, which puts pictures in front of the names.

## Keys and links {group: fields}

### `keybinds` {on: Windows only}

The key combinations the plugin uses. Discord doesn't see them while the plugin is on. Each has a `key`, and `ctrl`, `shift`, `alt`, `meta` or `primary` if you need them.

```ts
keybinds: [{ key: "ArrowUp", ctrl: true }],
onKeyDown(event) {
    console.log("Ctrl and arrow up");
}
```

`primary` is Cmd on a Mac and Ctrl everywhere else.

### `onKeyDown(event)` {on: Windows only}

Runs when one of the `keybinds` is pressed. `event` has `key`, `code`, `ctrlKey`, `shiftKey`, `altKey` and `repeat`.

### `keybindsNeedMessageClicks`

Set this to `true` if your keys only start a reply or an edit. If Cinder can't do that on a system, it leaves the keys to Discord.

### `onOpenLink(url)`

Runs before Discord opens a link. Return a different address to open that one instead, `false` to open nothing, or nothing to continue as usual.

## Only for plugins that come with Cinder {group: fields}

### `choices`

A few of Discord's decisions that a plugin can change, from a fixed list in Cinder. A new one has to be added to Cinder first, so a user plugin can't add its own.
