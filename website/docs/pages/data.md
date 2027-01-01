# Events and data

React to what happens in Discord, look up servers and people, ask Discord or a website for something, and save your own data.

## Which one do I need?

- **Something happened, and I want to know:** the field [flux](/docs-fields#flux).
- **I want to change or drop it before Discord sees it:** the field [gateway](/docs-fields#gateway).
- **I want to change one of Discord's requests:** [httpRequest](/docs-fields#httprequest) and the fields after it.
- **I want to look up a server, channel, person or message:** the [stores](/docs-imports#webpack-common-stores).
- **I want to ask Discord for something:** [RestAPI](#ask-discord).
- **I want to ask another website:** [fetch](#ask-a-website).
- **I want to keep something for next time:** [DataStore](#api-datastore).

## Events

`flux` gives an event the way Discord's web client has it, with names such as `channelId`. `gateway` gives it as Discord's server sent it, with names such as `channel_id`. The names of the events are the same, for example `MESSAGE_CREATE`, `MESSAGE_DELETE`, `TYPING_START` and `VOICE_STATE_UPDATE`.

Discord's own documentation has the [list of events](https://discord.com/developers/docs/events/gateway-events) and what is in them.

### Listen only sometimes

The field `flux` listens while the plugin is on. To start and stop listening in between, use `FluxDispatcher`:

```ts
import { FluxDispatcher } from "@webpack/common";

const onMessage = ({ message }) => console.log(message.id);
FluxDispatcher.subscribe("MESSAGE_CREATE", onMessage);
FluxDispatcher.unsubscribe("MESSAGE_CREATE", onMessage);
```

### Things that may surprise you

- Your own message arrives twice as `MESSAGE_CREATE`: first with `optimistic: true`, before Discord has it, then as the real one.
- An event only arrives when Discord's server sends it. Things that only happen on your screen don't have an event.
- From version 1.3.0, `USER_SETTINGS_PROTO_UPDATE` has your settings unpacked in your own plugins, as in Vencord, but only `settings.proto.status` with your `status` and `showCurrentGame`. In `gateway` they are still packed.
- A handler in `gateway` can't wait. If you need to load something first, use `flux`.

## Ask Discord

`RestAPI` from `@webpack/common` sends a request through Discord's own app, so you never need a login or a token. It has `get`, `post`, `put`, `patch` and `del`.

```ts
import { RestAPI } from "@webpack/common";

const { body } = await RestAPI.get({
    url: `/channels/${channelId}/messages`,
    query: { limit: 10 }
});
```

### When a request fails

It throws an error with `status` and `body`. The status is 0 if there was no answer.

```ts
try {
    await RestAPI.del({ url: `/channels/${channelId}/messages/${messageId}` });
} catch (e) {
    if (e.status === 404) showToast("That message is already gone.");
}
```

While two accounts are signed in at once, only `get` works. Anything else throws an error with `twoAccounts: true`, and Cinder tells the user.

### Be careful with requests

Only send one because the user just did something. Requests in a loop, or ones that nobody asked for, can cost someone their account.

## Ask a website

`fetch` works like it does in a browser, but it isn't limited to one site and doesn't send any cookies.

```ts
const answer = await fetch("https://example.com/data.json");
if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
const data = await answer.json();
```

If your plugin sends something to a website, say so in [privacy](/docs-fields#privacy), with its address under `contacts`.

## Timers {guide: Timers belong to their plugin}

`setTimeout` and `setInterval` work as usual. They belong to your plugin, so Cinder clears the ones that are still running when it's turned off. A plugin that is off can't start new ones.

## `@api/DataStore`

Saves data for your plugin in `datastore.json`. Everything is `async`. Lists, objects, dates, Maps, Sets and BigInts are restored as they were.

```ts
import * as DataStore from "@api/DataStore";

await DataStore.set("MyPlugin_seen", ["one", "two"]);
const seen = await DataStore.get("MyPlugin_seen") ?? [];
```

All plugins share one store. Start your keys with the name of your plugin, or create your own store.

The number `1` and the text `"1"` are separate keys. Older versions saved both as text, so either key reads an old value until you write or delete it. Writing a number keeps the original text key too.

### Functions

- `get(key, store)`: the value saved under a key, or `undefined`.
- `set(key, value, store)`: saves a value.
- `update(key, updater, store)`: changes a value. `updater` gets the old one and returns the new one.
- `del(key, store)`: deletes a key.
- `getMany(keys, store)`: the values of several keys.
- `setMany(entries, store)`: saves several, as `[[key, value], …]`.
- `delMany(keys, store)`: deletes several keys.
- `keys(store)`: all keys.
- `values(store)`: all values.
- `entries(store)`: all keys with their values.
- `clear(store)`: deletes everything in the store. If you don't use your own store, that's the data of every plugin.
- `createStore(dbName, storeName)`: creates your own store, which you pass to the other functions as the last argument.

## `@api/Upload`

Sends files. A file is `{ name, data }`, or what `openFile` gives you. If the login changes during the selection, `openFile` returns `null`.

```ts
import { openFile, sendFiles, uploadSession } from "@api/Upload";

const current = uploadSession();
const file = await openFile({ title: "Choose a picture" });
if (file && current()) await sendFiles(channelId, [file], "Look at this");
```

### Functions

- `uploadSession()` {since: 1.1.0}: gives you a function to call after a wait. It returns `false` if the account changed or became uncertain.
- `openFile({ title })`: lets the user choose a file. You get `null` if they close the window.
- `openFile({ forUpload: false })` {since: 1.3.0}: the same for a file that you don't send to Discord, such as saved settings. It doesn't matter then if the login changes, or if nobody is logged in.
- `saveFile({ name, data })` {since: 1.1.0}: lets the user choose where to save a file. You get `false` if they close the window.
- `sendFiles(channelId, files, content, extra)`: sends a message with files.
- `addFilesToMessage(channelId, messageId, files)`: adds files to a message you sent. Cinder finishes edits to the same message one at a time, checking the current attachments before each save. If the files no longer fit, the edit fails.
- `uploadFiles(channelId, files)`: only uploads the files, and gives you what you need to add them to a message.
- `fetchMessage(channelId, messageId)`: loads one message from Discord.
- `contentTypeOf(name)`: the file type based on the file extension, for example `image/png`.

### Attachment limit

- `MAX_ATTACHMENTS` {since: 1.1.0}: a message can have up to 10 attachments, including the ones already on it.

## `@api/Gateway`

The `gateway` and `gatewaySend` fields as functions, for when you only need them some of the time.

### Functions

- `addGatewayInterceptor(type, fn)`: runs `fn` before Discord handles this event. It gives you a function that removes it.
- `removeGatewayInterceptor(type, fn)`: removes it by hand.
- `onlyChanged(places)` {since: 1.1.0}: what a handler gives back instead of `data` when it changed only some places of a big event, for example `onlyChanged([["user"]])` for `READY`. Discord then waits half as long.
- `addGatewaySendInterceptor(op, fn)`: the same for what Discord sends. It also gives you a function that removes it.
- `GatewayOpcodes`: the names of what Discord sends, for example `PRESENCE_UPDATE`.
- `watchGatewayDispatch` {inner}: only reads an event. In a plugin, use `flux` for that.

## `@api/Http`

### `addHttpInterceptor(kind, route, fn)`

The fields `httpRequest`, `httpResponse`, `httpBlock` and `httpUrl` as one function. `kind` is `"request"`, `"response"`, `"block"` or `"url"`. It gives you a function that removes it.

```ts
import { addHttpInterceptor } from "@api/Http";

const remove = addHttpInterceptor("block", "POST /channels/:id/typing", () => true);
remove();
```

## `@api/PluginManager`

- `plugins`: the other plugins, for example `plugins.MessageLogger`.
- `isPluginEnabled(name)`: tells you whether a plugin is on.
