# Events and data

React to what happens in Discord, look up servers and people, ask Discord or a website for something, and save your own data.

## Which one do I need?

- **Something happened, and I want to know:** the field [flux](/docs-fields#flux).
- **I want to change or drop it before Discord sees it:** the field [gateway](/docs-fields#gateway).
- **I want to change a request of Discord:** [httpRequest](/docs-fields#httprequest) and its relatives.
- **I want to look up a server, channel, person or message:** the [stores](/docs-imports#webpack-common-stores).
- **I want to ask Discord for something:** [RestAPI](#ask-discord).
- **I want to ask another website:** [fetch](#ask-a-website).
- **I want to keep something for next time:** [DataStore](#api-datastore).

## Events

`flux` gives an event the way Discord's web client has it, with names such as `channelId`. `gateway` gives it as Discord's server sent it, with names such as `channel_id`. The names of the events are the same, for example `MESSAGE_CREATE`, `MESSAGE_DELETE`, `TYPING_START` and `VOICE_STATE_UPDATE`.

Discord's own documentation has the [list of events](https://discord.com/developers/docs/events/gateway-events) and what is in them.

### Listen only sometimes

The field `flux` listens while the plugin is on. To start and stop in between, use `FluxDispatcher`:

```ts
import { FluxDispatcher } from "@webpack/common";

const onMessage = ({ message }) => console.log(message.id);
FluxDispatcher.subscribe("MESSAGE_CREATE", onMessage);
FluxDispatcher.unsubscribe("MESSAGE_CREATE", onMessage);
```

### Things that may surprise you

- Your own message comes twice as `MESSAGE_CREATE`: first with `optimistic: true`, before Discord has it, then the real one.
- An event only comes when Discord's server sends it. Things that only happen on your screen have no event.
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

It throws an error with `status` and `body`. The status is 0 when there was no answer.

```ts
try {
    await RestAPI.del({ url: `/channels/${channelId}/messages/${messageId}` });
} catch (e) {
    if (e.status === 404) showToast("That message is already gone.");
}
```

While two accounts are signed in at once, only `get` works. Anything else throws with `twoAccounts: true`, and Cinder tells the user.

### Be careful with requests

Only send one because the user just did something. Requests in a loop, or ones that nobody asked for, can cost somebody their account.

## Ask a website

`fetch` works as in a browser. It isn't bound to one site, and it doesn't send any cookies.

```ts
const answer = await fetch("https://example.com/data.json");
if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
const data = await answer.json();
```

If your plugin sends something to a website, say so in [privacy](/docs-fields#privacy), with its address under `contacts`.

## Timers {guide: Timers belong to their plugin}

`setTimeout` and `setInterval` work as everywhere. They belong to your plugin: when it is switched off, Cinder clears the ones that are still running. A plugin that is off can't start new ones.

## `@api/DataStore`

Saves data for your plugin in `datastore.json`. Everything is `async`. Lists, objects, dates, Maps, Sets and BigInts come back as they were.

```ts
import * as DataStore from "@api/DataStore";

await DataStore.set("MyPlugin_seen", ["one", "two"]);
const seen = await DataStore.get("MyPlugin_seen") ?? [];
```

All plugins share one store. Start your keys with the name of your plugin, or make your own store.

### Functions

- `get(key, store)`: what is saved under a key, or `undefined`.
- `set(key, value, store)`: saves a value.
- `update(key, updater, store)`: changes a value. `updater` gets the old one and returns the new one.
- `del(key, store)`: deletes a key.
- `getMany(keys, store)`: the values of several keys.
- `setMany(entries, store)`: saves several, as `[[key, value], …]`.
- `delMany(keys, store)`: deletes several keys.
- `keys(store)`: all keys.
- `values(store)`: all values.
- `entries(store)`: all keys with their values.
- `clear(store)`: deletes everything in the store. Without a store of your own, that is the data of every plugin.
- `createStore(dbName, storeName)`: makes a store of your own, for the last argument of the others.

## `@api/Upload`

Sends files. A file is `{ name, data }`, or what `openFile` gives you.

```ts
import { openFile, sendFiles } from "@api/Upload";

const file = await openFile({ title: "Choose a picture" });
if (file) await sendFiles(channelId, [file], "Look at this");
```

### Functions

- `openFile`: lets the user choose a file. You get `null` when they close the window.
- `sendFiles(channelId, files, content, extra)`: sends a message with files.
- `addFilesToMessage(channelId, messageId, files)`: adds files to one of your own messages.
- `uploadFiles(channelId, files)`: only uploads them, and gives you what a message needs to have them.
- `fetchMessage(channelId, messageId)`: loads one message from Discord.
- `contentTypeOf(name)`: the kind of a file by its ending, for example `image/png`.

## `@api/Gateway`

The fields `gateway` and `gatewaySend` as functions, for when you only sometimes need them.

### Functions

- `addGatewayInterceptor(type, fn)`: runs `fn` before Discord handles this event. It gives you a function that removes it.
- `removeGatewayInterceptor(type, fn)`: removes it by hand.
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
- `isPluginEnabled(name)`: says if a plugin is on.
