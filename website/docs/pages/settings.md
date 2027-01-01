# Settings

A plugin lists its settings, and Cinder creates the page for them. The values are saved automatically.

```ts
import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";

const settings = definePluginSettings({
    loud: { type: OptionType.BOOLEAN, description: "Write in capitals", default: false }
});

export default definePlugin({
    name: "Loud",
    description: "Writes your messages in capitals.",
    authors: [{ name: "Alice" }],
    settings,
    onBeforeMessageSend(channelId, msg) {
        if (settings.store.loud) msg.content = msg.content.toUpperCase();
    }
});
```

Read a value with `settings.store.loud` each time you need it. That way, a change takes effect right away, without a restart.

## Types of settings {group: types}

These are the values of `OptionType` from `@utils/types`.

### `BOOLEAN`

A switch. The value is `true` or `false`.

### `STRING`

A text field. With `multiline: true`, it has several lines.

### `NUMBER`

A field for a number.

### `SELECT`

A list to choose from. Give it `options`, each with a `label` and a `value`, and put `default: true` on one of them.

```ts
size: {
    type: OptionType.SELECT,
    description: "How big",
    options: [
        { label: "Small", value: "s", default: true },
        { label: "Large", value: "l" }
    ]
}
```

### `SLIDER`

A slider with fixed steps. Give it `markers`, a list of the steps. [makeRange](/docs-imports#utils-types-makerange) makes one for you.

### `COMPONENT`

Your own element on the settings page. Give it a `component`, which receives `setValue`, `setError` and `option`. It's drawn after the other settings.

### `CUSTOM`

Any value that doesn't have a field on the page, such as a list. Changes inside it are saved too, for example `settings.store.words.push("hi")`. Cinder doesn't check the value, so check it yourself.

### `BIGINT`

A very large whole number. Cinder's settings page has no editor for it. For an ID, `STRING` is easier.

## What a setting can have {group: options}

- `type`: one of the types above.
- `description`: the text next to the setting.
- `default`: the value until someone changes it. A `SELECT` marks one of its options instead.
- `options`: the choices of a `SELECT`.
- `markers`: the steps of a `SLIDER`. Without a `default`, the first one is used.
- `multiline`: gives a `STRING` several lines.
- `hidden`: `true` leaves the setting off the page. If it's a function, it decides again each time something changes.
- `disabled()`: a function that returns `true` while the setting can't be used.
- `isValid(value)` {since: 1.0.1}: says whether a value is allowed. Cinder only checks this when someone imports settings from Vencord, not while they type.
- `onChange(value)`: runs after every change, even while the plugin is off.
- `component`: the element for a `COMPONENT`.
- `ifUnreadable`: the value to use when the saved one can't be read. Use it if the default would show or send more than someone wanted.
- `unavailable`: explains why a Vencord plugin's setting doesn't work on Cinder yet. The page shows the setting greyed out, with this text.

## `@api/Settings`

### `definePluginSettings`

Creates a plugin's settings from their descriptions. Put the result in the `settings` field. The second argument can hold `hidden` and `disabled` functions, as in Vencord.

You get an object with these parts:

- **store** has the values, which you can read and change: `settings.store.loud = true`.
- **plain** is a copy of all values.
- **use()** gives you the `store` inside a component.
- **withPrivateSettings()** is for values that aren't on the page. In TypeScript, you give it their types.

### `Settings`

The settings for all plugins: `Settings.plugins.<Name>.<setting>`. It also has a few of Cinder's own settings, such as `Settings.notifications`.

### `useSettings`

Gives you `Settings` inside a component.

### `SettingsStore` {since: 1.3.0}

Tells you when a plugin's setting changes, whether the plugin changed it or you did on its page. The value is saved by then.

```ts
import { SettingsStore } from "@api/Settings";

const onColor = (color: string) => console.log(color);
SettingsStore.addChangeListener("plugins.MyPlugin.color", onColor);
SettingsStore.removeChangeListener("plugins.MyPlugin.color", onColor);
```

`addPrefixChangeListener("plugins.MyPlugin", fn)` hears of every setting of one plugin, and `addGlobalChangeListener(fn)` of all plugins. Cinder's own settings and switching a plugin on or off don't count.

For a setting of your own plugin, `onChange` is easier.

### `PlainSettings` {since: 1.3.0}

Only what is saved, without the defaults, as in `PlainSettings.plugins.MyPlugin`. It's for moving old settings over. What you change in it is saved, but `enabled` stays as it is: only you switch a plugin on.

Ask for a plugin by its name. `PlainSettings.plugins` can't list them: `Object.keys` and `{ ...PlainSettings.plugins }` give nothing, unlike in Vencord.

### `migratePluginSettings`

For a plugin with a new name. It copies the settings from the old name if the new one doesn't have any yet. Call it before `definePlugin`.

```ts
import { migratePluginSettings } from "@api/Settings";

migratePluginSettings("NewName", "OldName");
```

### `migratePluginSetting`

The same for a single setting with a new name.

### `savedValue`

The saved value of a setting, without checking whether it fits. Use it to move a value over if the setting used to be a different type.

### `setUiElement`

Shows or hides a plugin's button, for example in the chat bar. Cinder's settings page uses it.

## Good to know

- Settings are saved in `settings.json`, under `plugins.<Name>`.
- If a value doesn't fit its type, the default is used instead. The file isn't changed.
- After you add a setting, restart Discord. For a built-in plugin, [reload](/docs-files#reload-while-discord-runs) it, then restart.
