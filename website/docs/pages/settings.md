# Settings

A plugin says which settings it has, and Cinder makes the page for them. The values are saved by themselves.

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

Read a value with `settings.store.loud` each time you need it. Then a change counts at once, without a restart.

## Types of settings {group: types}

These are the values of `OptionType` from `@utils/types`.

### `BOOLEAN`

A switch. The value is `true` or `false`.

### `STRING`

A text field. With `multiline: true` it has several lines.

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

A number between fixed steps. Give it `markers`, a list of the steps. [makeRange](/docs-imports#utils-types-makerange) makes one for you.

### `COMPONENT`

Your own element on the settings page. Give it a `component`, which gets `setValue`, `setError` and `option`. It's drawn after the other settings.

### `CUSTOM`

Any value that has no field on the page, such as a list. Changes inside it are saved too, for example `settings.store.words.push("hi")`. Cinder doesn't check the value, so check it yourself.

### `BIGINT`

A very large whole number. Cinder's settings page has no editor for it. For an ID, `STRING` is easier.

## What a setting can have {group: options}

- `type`: one of the types above.
- `description`: the text next to the setting.
- `default`: the value until somebody changes it. A `SELECT` marks one of its options instead.
- `options`: the choices of a `SELECT`.
- `markers`: the steps of a `SLIDER`. Without a `default`, the first one counts.
- `multiline`: gives a `STRING` several lines.
- `hidden`: `true` leaves the setting off the page. A function decides each time something changes.
- `disabled()`: a function that returns `true` while the setting can't be used.
- `isValid(value)` {since: 1.0.1}: says if a value is allowed. Cinder only asks it when somebody brings settings over from Vencord, not while they type.
- `onChange(value)`: runs after every change, also while the plugin is off.
- `component`: the element of a `COMPONENT`.
- `ifUnreadable`: the value to use when the saved one can't be read. Use it when the default would show or send more than somebody wanted.
- `unavailable`: why a setting of a Vencord plugin doesn't work on Cinder yet. The page shows the setting greyed out, with this text.

## `@api/Settings`

### `definePluginSettings`

Makes the settings of a plugin from their descriptions. Put the result into the field `settings`. The second argument can hold `hidden` and `disabled` functions, as in Vencord.

What you get back has these parts:

- **store** has the values, for reading and changing: `settings.store.loud = true`.
- **plain** is a copy of all values.
- **use()** gives you the `store` inside a component.
- **withPrivateSettings()** is for values that aren't on the page. In TypeScript you give it their types.

### `Settings`

The settings of all plugins: `Settings.plugins.<Name>.<setting>`. It also has a few of Cinder's own, such as `Settings.notifications`.

### `useSettings`

Gives you `Settings` inside a component.

### `migratePluginSettings`

For a plugin that got a new name. Takes over the settings from its old name, if the new one has none yet. Call it before `definePlugin`.

```ts
import { migratePluginSettings } from "@api/Settings";

migratePluginSettings("NewName", "OldName");
```

### `migratePluginSetting`

The same for one setting that got a new name.

### `savedValue`

What is saved for a setting, without checking if it fits. It's for moving a value over when the setting used to be of another kind.

### `setUiElement`

Shows or hides a button of a plugin, for example in the chat bar. Cinder's settings page uses it.

## Good to know

- Settings are saved in `settings.json`, under `plugins.<Name>`.
- A value that doesn't fit its type counts as the default. The file keeps what it has.
- A new setting needs a restart of Discord, or a [reload](/docs-files#reload-while-discord-runs) and a restart for a built-in plugin.
