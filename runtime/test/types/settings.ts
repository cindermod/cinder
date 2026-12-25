// definePluginSettings: every value has the type of its setting.
import { Settings, definePluginSettings, migratePluginSettings } from "@api/Settings";
import definePlugin, { OptionType, defineDefault, makeRange } from "@utils/types";
import { type Same, is } from "./same";

const settings = definePluginSettings({
    text: { type: OptionType.STRING, description: "a", default: "b", onChange(value) { is<Same<typeof value, string>>(true); } },
    maybe: { type: OptionType.STRING, description: "a" },
    amount: { type: OptionType.NUMBER, description: "a", default: 1 },
    id: { type: OptionType.BIGINT, description: "a", default: 1n },
    on: { type: OptionType.BOOLEAN, description: "a", default: true, disabled() { return !this.store.text; } },
    slide: { type: OptionType.SLIDER, description: "a", markers: makeRange(0, 1, 0.1) },
    choice: { type: OptionType.SELECT, description: "a", options: [{ label: "A", value: "a", default: true }, { label: "B", value: "b" }] },
    open: { type: OptionType.SELECT, description: "a", options: [{ label: "One", value: 1 }, { label: "Two", value: 2 }] },
    list: { type: OptionType.CUSTOM, default: defineDefault<Record<string, string[]>>({}) },
    own: { type: OptionType.COMPONENT, component: ({ setValue }) => { setValue("a"); return null; } },
}, {
    text: { hidden() { return this.store.on; } },
    amount: { disabled() { return this.store.choice === "b"; } },
}).withPrivateSettings<{ last?: number }>();

const { store } = settings;
is<Same<typeof store.text, string>>(true);
is<Same<typeof store.maybe, string | undefined>>(true);
is<Same<typeof store.amount, number>>(true);
is<Same<typeof store.id, bigint>>(true);
is<Same<typeof store.on, boolean>>(true);
is<Same<typeof store.slide, number>>(true);
is<Same<typeof store.choice, "a" | "b">>(true);
is<Same<typeof store.open, 1 | 2 | undefined>>(true);
is<Same<typeof store.list, Record<string, string[]>>>(true);
is<Same<typeof store.last, number | undefined>>(true);
is<Same<ReturnType<typeof settings.use>["on"], boolean>>(true);
store.text = "c";
store.choice = "b";

// @ts-expect-error there is no setting with this name
void store.txet;
// @ts-expect-error a switch isn't a text
store.on = "yes";
// @ts-expect-error "c" isn't in the list
store.choice = "c";
// @ts-expect-error it can be that nothing was chosen yet
store.open.toFixed();
// @ts-expect-error a text setting has a text as its default
definePluginSettings({ a: { type: OptionType.STRING, description: "a", default: 1 } });
// @ts-expect-error a list needs its options
definePluginSettings({ a: { type: OptionType.SELECT, description: "a" } });
// @ts-expect-error a slider needs its markers
definePluginSettings({ a: { type: OptionType.SLIDER, description: "a", default: 1 } });
// @ts-expect-error a setting needs a type
definePluginSettings({ a: { description: "a", default: 1 } });
// @ts-expect-error the second part only knows settings of the first
definePluginSettings({ a: { type: OptionType.STRING, description: "a" } }, { b: { disabled: () => true } });

migratePluginSettings("New", "Old");
void Settings.plugins.New.enabled;
definePlugin({ name: "A", description: "b", authors: [], settings, start() { const text: string = settings.store.text; void text; } });
