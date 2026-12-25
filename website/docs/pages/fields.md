# Plugin fields

Everything you can write into `definePlugin({ … })`. Only `name`, `description` and `authors` belong into every plugin.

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

A field that isn't on this page does nothing. The [Vencord page](/docs-vencord) lists the ones of Vencord that Cinder leaves alone.

## About the plugin {group: fields}

### `name`

The name in the list of plugins. Settings are saved under it, so a new name loses them, except with [migratePluginSettings](/docs-settings#api-settings-migratepluginsettings).

### `description`

One sentence that says what the plugin does. It's shown under the name.

### `authors`

Who made it, as a list. Each author has a `name`.

### Your Discord ID {since: 1.0.1; guide: Your Discord ID}

An author can also have an `id`. Then your name in Cinder leads to your Discord profile. Everybody can see that ID, so only write your own.

```ts
authors: [{ name: "Alice", id: 100000000000000001n }]
```

The `n` at the end is needed. Without it, JavaScript changes the last digits of the number.

### `privacy` {since: 1.0.1; guide: Privacy and security notes}

What somebody should know about their privacy before they turn the plugin on. At most 5 notes, each up to 140 characters. An empty list says that there is nothing to know.

```ts
privacy: [
    { text: "Sends the text you translate to Google.", contacts: ["translate.googleapis.com"] }
]
```

### `security` {since: 1.0.1}

The same for security, for example when a plugin opens other programs or runs something it downloads. Cinder always shows these notes. Plugins that come with Cinder need both lists.

### `settings`

What [definePluginSettings](/docs-settings#api-settings-definepluginsettings) gives you. The settings page of the plugin is made from it.

### `options`

A short way to write settings: the same object, without `definePluginSettings` around it. Vencord's older plugins have it. Use `settings` in a new plugin.

### `enabledByDefault`

Turns the plugin on when nobody has chosen yet. No plugin that comes with Cinder may use it, and it does nothing in a user plugin.

### `required`

The plugin is always on and can't be switched off. It's for parts of Cinder itself and does nothing in a user plugin.

### `hidden`

Leaves the plugin out of the list. It does nothing in a user plugin.

## Start and stop {group: fields}

### `start()`

Runs when the plugin is switched on, and at every start of Discord while it is on. Do your setup here. It may be `async`.

### `stop()`

Runs when the plugin is switched off. Undo here what `start()` did. Fields such as `flux` and `commands` are taken away by themselves, and so are the plugin's timers.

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

A list of things that this plugin can't do without, for example `["clipboard"]`. If one is missing, the plugin can't be switched on and its page says why. Cinder finds out about the fields on this page by itself.

[features]

### `protects`

For a plugin that keeps something private, for example `["file names"]`. Its hooks run first, and a message is held back when one of them fails. Its words can be `file names`, `message text`, `typing`, `tracking` and `activities`.

## Events and requests {group: fields}

[Events and data](/docs-data) explains how these work together.

### `flux`

Runs a function when something happens in Discord. It gets the event in the form Discord's web client uses. It only watches: it can't change what Discord shows.

```ts
flux: {
    MESSAGE_CREATE({ channelId, message, optimistic }) {
        if (!optimistic) console.log("A new message");
    }
}
```

### `gateway`

Runs before Discord handles an event, with the data as Discord's server sent it. Return a changed object to change it, `null` to drop the event, or nothing to leave it alone. Keep it fast, because Discord waits.

```ts
gateway: {
    TYPING_START(d) {
        return null; // nobody is shown as typing
    }
}
```

### `gatewaySend`

The same for what Discord sends to its server, for example your status. Return a changed object to send that instead. You can't drop one.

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

Changes an answer before Discord reads it. It works like `httpRequest`, and the second argument also has the `status`. Discord waits for it, so don't load anything here.

### `httpBlock`

Return `true` to stop a request before it's sent. Discord never gets an answer then, so only block what nothing waits for, such as typing.

### `httpUrl` {on: Windows only}

Changes the address of a GET request. Return a new path with its query, such as `"/path?limit=50"`. The method and the server stay the same.

### `httpGuards`

For a plugin with `protects`: says if a request has anything in it to protect. Return `false` and the request isn't held back when your handler fails.

### `httpRefusable`

For a plugin with `protects`: a list of routes that may be refused when your handler fails. Only for requests that nobody waits for.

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

Return `true` and the message stays in the box when you press Enter. Unlike `onBeforeMessageSend`, it can't change the text. The function can ask the user something first and send the message later.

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

Runs for a double-click on a message, and for a click while Backspace is held. `event.detail` is the number of clicks. `event.preventDefault()` keeps Discord from handling the click.

### `messageAuthorName(message, name)`

Shows another name above a message. Return the text, up to 200 characters, or nothing to keep the name. Discord asks while it draws, so only look the answer up.

### `messageReplyName(answered, name, reply)`

The same for the small name above a reply. `answered` is the message that was replied to, with `id`, `channel_id`, `guild_id` and `author`. `reply` has the `id` and `timestamp` of the reply.

### `renderMessageDecoration({ message, channel, author })`

Text or an icon after the time of a message. Return a string or an element. See [@api/MessageDecorations](/docs-messages#api-messagedecorations).

### `renderMessageAccessory({ message, channel })`

An element under a message, for example a translation. See [@api/MessageAccessories](/docs-messages#api-messageaccessories).

### `stickerToDraft(channelId)` {on: Windows only}

Return `true` to put a chosen sticker into the message box instead of sending it at once. Cinder waits 100 ms for the answer.

## On screen {group: fields}

### `contextMenus`

Adds something to a right-click menu, or takes something out of it. The key is the [name of the menu](/docs-interface#menus).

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

The IDs of the menu items that you take out, for example `["edit", "reply"]`. The page of the plugin can then say what it hides. On a phone, nothing else can be hidden.

### `chatBarButton`

A button next to the message box. It has an `icon` and a `render` function. See [@api/ChatButtons](/docs-interface#api-chatbuttons).

### `renderMemberListDecorator(props)`

Text or an icon after a name in the list of members and in private chats. See [@api/MemberListDecorators](/docs-interface#api-memberlistdecorators).

### `channelListName(channel, name)` {on: Windows only}

Shows another name for a channel in the list of channels. Return a string or elements. Call [redrawChannelNames](/docs-imports#utils-misc-redrawchannelnames) when your answer changes.

### `onChannelClick(channel, event)` {on: Windows only}

Runs when somebody clicks a channel in the list, before Discord opens it. `event.preventDefault()` makes the click do nothing. `event.detail` is the number of clicks, or 0 for the keyboard.

### `userColor(kind, { guildId, userId, name })`

The colour of a name. Return `"#rrggbb"`, or nothing to keep Discord's colour. `kind` says where the name is: `author` (Windows only), `voice`, `mention`, `roleHeader` or `typing`.

### `roleHeaderNames()`

Goes with `userColor`. Returns the names of the roles you would colour in the list of members, so that Cinder only asks about those.

### `typingSeveralText()`

Your own text instead of "Several people are typing", up to 300 characters.

### `typingSeveralNames(text)`

Goes with `typingSeveralText`. Returns the two names in your text with their colours, as `[{ name, color }, { name, color }]`.

### `typingDecorate(text)`

Gets the text of the typing line and returns it with something added. It's made for TypingTweaks, which puts pictures in front of the names.

## Keys and links {group: fields}

### `keybinds` {on: Windows only}

The key combinations that the plugin wants. Discord doesn't see them while the plugin is on. Each has a `key`, and `ctrl`, `shift`, `alt`, `meta` or `primary` if you need them.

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

Set it to `true` when your keys only start a reply or an edit. Where Cinder can't do that, it leaves the keys to Discord.

### `onOpenLink(url)`

Runs before Discord opens a link. Return another address to open that one, `false` to open nothing, or nothing to go on as usual.

## Only for plugins that come with Cinder {group: fields}

### `choices`

A few decisions of Discord that a plugin can change, from a fixed list in Cinder. A new one has to be added to Cinder first, so a user plugin can't bring its own.
