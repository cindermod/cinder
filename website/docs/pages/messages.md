# Messages and commands

Change messages before they're sent, send your own, add slash commands and show something next to a message.

## Change or stop a message

Use the field [onBeforeMessageSend](/docs-fields#onbeforemessagesend) if your plugin should always do this. The functions in [@api/MessageEvents](#api-messageevents) do the same, but you can add and remove them while the plugin runs.

```ts
onBeforeMessageSend(channelId, msg, options) {
    if (msg.content.includes("password")) return { cancel: true };
    msg.content = msg.content.trim();
}
```

- **msg** has the `content`, which is the text.
- **options** has `allowedMentions`, `flags`, `messageReference` for a reply and `stickerIds`.
- Return `{ cancel: true }` to keep the message from being sent. On Windows, and on Linux since Cinder 1.0.2, the text stays in the box, with a note.

### Things to know about sending

- An `async` function has 5 seconds. After that, the message is sent without its changes.
- On Windows, and on Linux since Cinder 1.0.2, your function runs when you press Enter. It doesn't know about files, stickers or the reply at that point, so it may run a second time.
- Because of that, don't count or pay for anything in it without checking first.

## Send something

```ts
import { sendMessage } from "@utils/discord";

await sendMessage(channelId, { content: "Hello!" });
```

This sends a message as you, and everyone in the channel can see it. For something only you can see, use [sendBotMessage](#api-commands-sendbotmessage). Files go through [@api/Upload](/docs-data#api-upload).

Only send something if the user just asked for it. Messages that send themselves can cost someone their account.

## Commands

A plugin lists its commands in the field [commands](/docs-fields#commands). This one takes an option:

```ts
import { ApplicationCommandOptionType, findOption, sendBotMessage } from "@api/Commands";
import definePlugin from "@utils/types";

export default definePlugin({
    name: "Roll",
    description: "Rolls a die.",
    authors: [{ name: "Alice" }],
    commands: [{
        name: "roll",
        description: "Rolls a die, only for you",
        options: [{
            name: "sides",
            description: "How many sides",
            type: ApplicationCommandOptionType.INTEGER
        }],
        execute(args, { channel }) {
            const sides = findOption(args, "sides", 6);
            const rolled = 1 + Math.floor(Math.random() * sides);
            sendBotMessage(channel.id, { content: `You rolled ${rolled}.` });
        }
    }]
});
```

You type `/roll sides:20` and press Enter. Discord’s own list of commands can’t show Cinder’s.

### How options are typed

- A command with a single text option takes the rest of the line: `/shout good morning`.
- Otherwise it is `name:value`, with quotes around a value with spaces: `/remind text:"buy milk" minutes:10`.
- Write a user as a mention or an ID, and yes or no as `true` or `false`.
- For a file option, only type its name: `/petpet image`. Cinder will then ask for the file.

### Answering

A command doesn't send anything on its own. Return `{ content }` with `inputType: ApplicationCommandInputType.BUILT_IN_TEXT` to send a message, like `/shrug` does. For anything else, call `sendBotMessage` or `sendMessage`.

## `@api/Commands`

### `registerCommand`

Adds a command while the plugin runs. The `commands` field does this for you, so you only need this for commands that aren't always there.

### `unregisterCommand`

Removes a command by its name.

### `sendBotMessage`

Shows a message in a channel that only you can see. It's from "Cinder", unless you give it a different `author`.

```ts
import { sendBotMessage } from "@api/Commands";

sendBotMessage(channelId, { content: "Only you can see this." });
```

### `findOption`

The value of an option in `args`. The last argument is what you get if the option is missing.

### More of `@api/Commands`

- `parseArgs` {inner}: reads the options from the typed text. Cinder calls it for you.
- `generateId`: makes an ID for a message that only exists on your computer.
- `RequiredMessageOption`: a ready-made option called `message` that has to be filled in.
- `OptionalMessageOption`: the same option, but it can be left out.
- `ApplicationCommandInputType`: how a command answers, for example `BUILT_IN_TEXT`.
- `ApplicationCommandOptionType`: the kinds of options, for example `STRING`, `USER` or `ATTACHMENT`.
- `ApplicationCommandType`: the kinds of commands. Cinder only runs typed ones.

## `@api/MessageEvents`

### `addMessagePreSendListener(listener)`

Runs `listener(channelId, msg, options, props)` before you send a message. It's the same as the `onBeforeMessageSend` field. It returns `listener`, so you can remove it later.

```ts
import { addMessagePreSendListener, removeMessagePreSendListener } from "@api/MessageEvents";

const listener = addMessagePreSendListener((channelId, msg) => {
    msg.content += "!";
});
removeMessagePreSendListener(listener);
```

### `addMessagePreEditListener(listener)`

Runs `listener(channelId, messageId, msg)` before an edited message is saved.

### `addMessageClickListener(listener)`

Runs `listener(message, channel, event)` for the same clicks as the field [onMessageClick](/docs-fields#onmessageclick).

### Removing a listener

- `removeMessagePreSendListener(listener)`: stops a listener for sent messages.
- `removeMessagePreEditListener(listener)`: stops a listener for edits.
- `removeMessageClickListener(listener)`: stops a listener for clicks.

## `@api/MessageAccessories`

An accessory is an element under a message. Cinder draws them for the newest 80 messages of the open channel.

### `addMessageAccessory(id, render, position, options)`

`render({ message, channel })` returns the element, or nothing. `id` is a name you choose. `options.top` puts it above the text instead of below it.

```tsx
import { addMessageAccessory } from "@api/MessageAccessories";
import { Span } from "@components/Span";

addMessageAccessory("letters", ({ message }) =>
    <Span>{message.content.length} letters</Span>
);
```

### `removeMessageAccessory(id)`

Removes the accessory. Do this in `stop()`.

### More of `@api/MessageAccessories`

- `accessories` {inner}: the list of all accessories.
- `_modifyAccessories` {stub}: Vencord’s web patches call it, and nothing on Cinder does.

## `@api/MessageDecorations`

A decoration is text or an icon after the time in the first line of a message.

### `addMessageDecoration(id, render)`

`render({ message, channel, author })` returns a string or an element. Cinder shows its text and icons, but no other styling. The result is reused for 3 seconds.

```ts
import { addMessageDecoration } from "@api/MessageDecorations";

addMessageDecoration("long", ({ message }) =>
    message.content.length > 1000 ? "long message" : null
);
```

### `removeMessageDecoration(id)`

Removes the decoration.

### More of `@api/MessageDecorations`

- `decorationsFactories` {inner}: the list of all decorations.

## `@api/MessageUpdater`

### `updateMessage`

Changes how a message looks on your screen. Nobody else sees it, and it only works for messages Cinder has seen.

```ts
import { updateMessage } from "@api/MessageUpdater";

updateMessage(channelId, messageId, { content: "Different text" });
```
