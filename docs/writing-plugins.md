# Writing Cinder plugins

Cinder plugins look like Vencord plugins. A plugin is a folder with an `index.tsx` (or `.ts`,
`.jsx`, `.js`) whose default export is `definePlugin({...})`:

```tsx
import definePlugin, { OptionType } from "@utils/types";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { Menu } from "@webpack/common";
import { findGroupChildrenByChildId } from "@api/ContextMenu";
import { copyWithToast } from "@utils/clipboard";

const settings = definePluginSettings({
    withLink: { type: OptionType.BOOLEAN, description: "Copy a link instead of the id", default: false },
});

export default definePlugin({
    name: "CopyMessageThing",
    description: "Adds a message menu item that copies something",
    authors: [Devs.Inimi],
    settings,

    contextMenus: {
        message(children, { message }) {
            findGroupChildrenByChildId("copy-id", children)?.push(
                <Menu.MenuItem id="cmt-copy" label="Copy Thing" icon="Copy"
                    action={() => copyWithToast(settings.store.withLink ? `https://discord.com/channels/@me/${message.channel_id}/${message.id}` : message.id)} />
            );
        },
    },

    flux: {
        MESSAGE_CREATE({ message, channelId }) {
            console.log("new message in", channelId, message.content);
        },
    },

    start() { },
    stop() { },
});
```

## Where plugins live

| | Vencord | Cinder |
|---|---|---|
| Built-in | `src/plugins/<name>/index.tsx` | `runtime/plugins/<name>/index.tsx` (bundled into `vpcore.dll` by `runtime\build.cmd`) |
| User | `src/userplugins/<name>/` | `%LOCALAPPDATA%\Cinder\userplugins\<name>.js` or `<name>\index.js` (plain JS, ES module) |

Built-in plugins are compiled with esbuild (TypeScript + JSX), like Vencord's build. User plugins
are loaded as-is, so they must be JavaScript (no JSX: call `Menu.MenuItem({ id, label, action })`).
A plugin can also be C++ (`index.cpp`, see `plugins/messageLogger`) when it needs native hooks.

## API

Imports use Vencord's paths. What exists:

| Module | Exports |
|---|---|
| `@utils/types` | `definePlugin` (default), `OptionType`, `StartAt`, `defineDefault` |
| `@api/Settings` | `definePluginSettings`, `Settings` (`Settings.plugins.<Name>.<key>`) |
| `@api/ContextMenu` | `addContextMenuPatch`, `removeContextMenuPatch`, `findGroupChildrenByChildId` |
| `@webpack/common` | `Menu`, `FluxDispatcher`, `Toasts`, `showToast`, `Clipboard`, `React` (`createElement` only) |
| `@utils/constants` | `Devs` (any name works) |
| `@utils/Logger` | `Logger` |
| `@utils/clipboard` | `copyToClipboard`, `copyWithToast` |
| `@utils/misc` | `sleep`, `pluralise`, `openUrl`, ... |

Globals: `console`, `setTimeout`/`setInterval`, `queueMicrotask`, `Promise`, all of ES2023.

### definePlugin fields
- `name`, `description`, `authors`, `enabledByDefault`, `required`, `hidden`: as in Vencord.
- `settings` (`definePluginSettings`): `BOOLEAN`, `STRING`, `NUMBER`, `SELECT` and `SLIDER`
  get native editors on the settings page. Values are in `settings.store.<key>`, stored in
  `%LOCALAPPDATA%\Cinder\settings.json` under `plugins.<Name>`.
- `start()` / `stop()`: run when the plugin is enabled/disabled (also at startup).
- `flux: { EVENT_TYPE(action) {...} }`: gateway dispatches, shaped like Discord's Flux actions
  (`MESSAGE_CREATE` gets `{ channelId, guildId, message, optimistic }`, `MESSAGE_DELETE` gets
  `{ id, channelId, guildId }`, others get the payload with camelCase keys). Handlers observe;
  they cannot change what Phoenix sees.
- `contextMenus: { message(children, props) {...} }`: `children` holds Phoenix's stock items as
  `{ props: { id } }` in groups (ids: `reply`, `forward`, `thread`, `copy-text`, `copy-link`,
  `tts`, `mark-unread`, `bookmark`, `report`, `copy-id`, ... see `core/context_menu.h`).
  Remove one to hide it, push `<Menu.MenuItem id label icon action color="danger"/>` to add one.
  `icon` is a Phoenix icon name (`"Eye"`, `"Trash"`, `"Copy"`, `"Clock"`, ...). `props.message`
  is the cached message (`id`, `channel_id`, `content`, `author`, `deleted`, `editHistory`) or
  just `{ id }` when Cinder has not seen it.
- `FluxDispatcher.dispatch({ type, ... })` hands Phoenix a gateway event that the server never
  sent (e.g. a `MESSAGE_UPDATE` to change how a message looks locally).

### Not available (Phoenix is not a web app)
`patches` (webpack find/replace), React components, `managedStyle`/CSS, modals, chat bar
buttons, message accessories. See `docs/vencord-triage.md` for which Vencord plugins port.
