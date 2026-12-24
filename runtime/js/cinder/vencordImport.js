// A Vencord settings export (Vencord Settings > Backup & Restore) into Cinder's settings.
// The file is only read at first: Cinder's page draws what it would change (slot "import:vencord",
// ui/native_page.cpp under Backup & Restore), and nothing is set before "Import these settings".
// The settings as they were are saved to a file first; without that file nothing is imported.
// Names in the file can be anything: at most MANY of them are listed, each cut at LONG characters.
// Plugins and options that Cinder doesn't have are listed, and never written.
import { FormSwitch } from "@components/FormSwitch";
import { Button } from "@components/Button";
import { NoticeColors, showNotice } from "@api/Notices";
import { closeModal, hasModalOpen, ModalContent, ModalHeader, ModalRoot, ModalSize, openModal } from "@utils/modal";
import { addSlotRenderer, removeSlotRenderer, renderAll } from "cinder/ui";

const C = globalThis.__cinder;
const N = globalThis.__native;
const { h, OptionType } = C;
const SLOT = "import:vencord";

const isObject = v => !!v && typeof v === "object" && !Array.isArray(v);
const LONG = 60, MANY = 50;
const clip = s => { const all = Array.from(s.slice(0, 2 * LONG + 2).replace(/\s+/g, " ")); return all.length > LONG ? all.slice(0, LONG).join("") + "..." : all.join(""); };
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Whether Cinder's option can take this value.
function fits(def, value) {
    if (typeof value === "number" && !Number.isFinite(value)) return false;   // (1e999 in the file)
    if (![OptionType.CUSTOM, OptionType.COMPONENT, OptionType.BIGINT].includes(def.type)) return C.optionFits(def, value);
    // The plugin's own data. Where there is a default, of its kind.
    const d = def.default;
    return d == null || (Array.isArray(d) === Array.isArray(value) && typeof d === typeof value);
}
function valid(def, value, settings) {
    if (!fits(def, value)) return false;
    if (typeof def.isValid !== "function") return true;
    try { const r = def.isValid.call(settings, value); return r === true || r === undefined; } catch { return false; }
}

function stored(name, key) {
    const raw = N.settingGet(name, key);
    if (raw === undefined || raw === null || raw === "null") return undefined;
    try { return JSON.parse(raw); } catch { return undefined; }
}

/**
 * What a Vencord export would change here, or null when the text isn't one.
 * on / off: plugins to switch; options: [{ plugin, key, from, to }]; unknownOn / unknownOff: plugins
 * Cinder doesn't have, by their state in Vencord; unknownOptions: [{ plugin, key, why }]; other: the
 * export's other parts; matched: how many of its plugins Cinder has.
 */
export function planImport(text) {
    let file;
    try { file = JSON.parse(text); } catch { return null; }
    if (!isObject(file) || own(file, "cinder") !== undefined) return null;
    const root = isObject(own(file, "settings")) ? file.settings : file;
    const theirs = own(root, "plugins");
    if (!isObject(theirs)) return null;

    const have = new Map(C.plugins.map(p => [p.name, p]));
    const plan = { matched: 0, on: [], off: [], options: [], unknownOn: [], unknownOff: [], unknownOptions: [], other: [] };
    for (const [theirName, values] of Object.entries(theirs)) {
        if (!isObject(values)) continue;
        // A plugin renamed since that export, unless the export has the new name too.
        let name = theirName;
        const renamed = C.renamedPlugins?.get(theirName);
        if (renamed && !isObject(own(theirs, renamed))) name = renamed;
        const p = have.get(name);
        const enabled = own(values, "enabled");
        if (!p) { (enabled === true ? plan.unknownOn : plan.unknownOff).push(theirName); continue; }
        plan.matched++;

        const def = p.settings?.def ?? {};
        for (const [key, value] of Object.entries(values)) {
            if (key === "enabled" || value === null) continue;
            const option = own(def, key);
            if (!option && !p.settings?.privateKeys?.includes(key)) { plan.unknownOptions.push({ plugin: name, key, why: "not in Cinder" }); continue; }
            if (option && !valid(option, value, p.settings)) { plan.unknownOptions.push({ plugin: name, key, why: "a value Cinder doesn't take" }); continue; }
            const from = stored(name, key) ?? (option ? C.defaultOf(option) : undefined);
            if (!same(from, value)) plan.options.push({ plugin: name, key, from, to: value });
        }
        if (typeof enabled !== "boolean" || p.required) continue;
        // The saved switch: a plugin that can't run on this system, or that this version of Discord broke
        // (N.pluginEnabled says off for it, core/broken.h), keeps its own.
        if ((stored(name, "enabled") ?? !!p.enabledByDefault) !== enabled) plan[enabled ? "on" : "off"].push(name);
    }
    const parts = { themes: "themes", enabledThemes: "themes", themeLinks: "themes", quickCss: "QuickCSS", notifications: "notification style", cloud: "cloud settings", uiElements: "hidden buttons" };
    const given = v => v != null && v !== "" && !(typeof v === "object" && !Object.keys(v).length);
    for (const from of root === file ? [root] : [file, root])
        for (const [key, words] of Object.entries(parts)) if (given(own(from, key)) && !plan.other.includes(words) && typeof from[key] !== "boolean") plan.other.push(words);
    return plan;
}

/**
 * Applies a plan. Returns { ok, backup }. ok false without a backup: nothing was changed. With one: the
 * settings were changed, but they are not (all) in the file.
 */
export function applyImport(plan, withOff) {
    const backup = N.settingsBackup();
    if (typeof backup !== "string" || !backup) return { ok: false };
    // Options before switches, so a plugin that starts now starts with them.
    let ok = true;
    const set = (...change) => { if (!N.settingSet(...change)) ok = false; };
    for (const { plugin, key, to } of plan.options) set(plugin, key, JSON.stringify(to));
    for (const name of plan.on) set(name, "enabled", "true");
    if (withOff) for (const name of plan.off) set(name, "enabled", "false");
    if (!N.settingsFlush()) ok = false;   // (settingSet only takes the change; this writes the file)
    for (const name of new Set(plan.options.map(o => o.plugin))) C.refreshHidden(C.plugins.find(p => p.name === name)?.settings);
    return { ok, backup };
}

// ---- the page ------------------------------------------------------------------------------------
let shown = null;   // { text, plan, withOff, result, stale, problem }

const SECRET = /key|token|bearer|secret|pass|pwd|auth|session|cookie|webhook|cred|login|private/i;
const ADDRESS = /^\s*([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)(.*)$/is;
// An address can hold a name and password, or a key: only the server is shown.
function serverOf(v) {
    const [, scheme, host, rest] = ADDRESS.exec(v) ?? [];
    return scheme && (rest.length > 1 || host.includes("@")) ? `${scheme}${host.slice(host.lastIndexOf("@") + 1)}/...` : v;
}
function words(key, v) {
    if (v === undefined || v === "") return "nothing";
    if (typeof v === "boolean") return v ? "on" : "off";
    if (typeof v !== "object" && SECRET.test(key)) return "(hidden)";
    if (typeof v === "string") return JSON.stringify(clip(serverOf(v)));
    if (Array.isArray(v)) return `a list of ${v.length}`;
    if (typeof v === "object") return `${Object.keys(v).length} value(s)`;
    return String(v);
}
function optionWords({ plugin, key, from, to }) {
    const def = own(C.plugins.find(p => p.name === plugin)?.settings?.def ?? {}, key);
    const say = v => def?.type === OptionType.SELECT ? def.options.find(o => o.value === v)?.label ?? words(key, v) : words(key, v);
    const a = say(from), b = say(to);
    return a === b ? `${key}: changed` : `${key}: ${a} → ${b}`;
}

const MUTED = { color: "var(--text-muted)" };
const line = (text, style) => h("div", { style: { fontSize: 14, ...style } }, text);
const group = (title, ...lines) => h("div", { style: { display: "flex", flexDirection: "column", gap: 2 } },
    h("div", { style: { fontSize: 14, fontWeight: 600 } }, title), ...lines);
// These names, of `all`.
const listed = (names, all = names.length) => names.slice(0, MANY).map(clip).join(", ") + (all > MANY ? ` and ${all - MANY} more` : "");
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function LeftOut({ plan }) {
    const byPlugin = new Map();
    for (const { plugin, key, why } of plan.unknownOptions.slice(0, MANY)) byPlugin.set(plugin, [...byPlugin.get(plugin) ?? [], why === "not in Cinder" ? clip(key) : `${clip(key)} (${why})`]);
    const more = plan.unknownOptions.length - MANY;
    if (!plan.unknownOn.length && !plan.unknownOff.length && !byPlugin.size && !plan.other.length) return null;
    return group("Left out, nothing is changed for these",
        plan.unknownOn.length ? line(`Plugins Cinder doesn't have, on in Vencord: ${listed(plan.unknownOn)}`, MUTED) : null,
        plan.unknownOff.length ? line(`Plugins Cinder doesn't have, off in Vencord: ${listed(plan.unknownOff)}`, MUTED) : null,
        ...[...byPlugin].map(([plugin, keys]) => line(`Options of ${plugin}: ${keys.join(", ")}`, MUTED)),
        more > 0 ? line(`and ${count(more, "more option", "more options")}`, MUTED) : null,
        plan.other.length ? line(`Other parts of the file: ${plan.other.join(", ")}`, MUTED) : null);
}

function ImportPage() {
    const { plan, withOff, result, stale, problem } = shown;
    const close = h(Button, { size: "small", variant: "secondary", onClick: hide }, result?.backup ? "Close" : "Cancel");
    const box = (...children) => h("div", { style: { display: "flex", flexDirection: "column", gap: 12, padding: 12, borderRadius: 8, background: "var(--background-secondary)" } }, ...children);
    if (problem) return box(line(problem), h("div", { style: { display: "flex", flexDirection: "row" } }, close));
    if (!plan) return box(line("That file is not a Cinder or Vencord settings backup. Nothing was changed."), h("div", { style: { display: "flex", flexDirection: "row" } }, close));
    if (result?.ok) return box(
        group("Vencord settings imported", line("Restart Discord so that every plugin uses them."),
            line(`Your settings from before are in ${result.backup}. To go back, choose that file with Import Settings.`)),
        h(LeftOut, { plan }), h("div", { style: { display: "flex", flexDirection: "row" } }, close));
    if (result?.backup) return box(
        line("Could not save imported settings. Check that Cinder's folder is writable and has free space.", { color: "var(--status-danger)" }),
        line(`Some of them may be set until Discord closes. Your settings from before are in ${result.backup}. To go back, choose that file with Import Settings.`),
        h("div", { style: { display: "flex", flexDirection: "row" } }, close));

    const options = new Map();
    for (const o of plan.options) options.set(o.plugin, [...options.get(o.plugin) ?? [], optionWords(o)]);
    const changes = plan.on.length + plan.options.length + (withOff ? plan.off.length : 0);
    return box(
        group("What this file would change",
            line(`Nothing is changed yet, and nothing is sent anywhere. Cinder has ${count(plan.matched, "plugin", "plugins")} of this file.`, MUTED)),
        stale ? line("Your settings have changed since this list was made. This is the new list, nothing was imported yet.", { color: "var(--status-danger)" }) : null,
        plan.on.length ? group(`Switch on (${plan.on.length})`, line(plan.on.join(", "))) : null,
        plan.off.length ? h(FormSwitch, {
            title: `Also switch off (${plan.off.length})`, description: `On in Cinder, off in Vencord: ${plan.off.join(", ")}`,
            value: withOff, hideBorder: true, onChange: v => { shown.withOff = v; renderAll(); },
        }) : null,
        options.size ? group(`Options (${plan.options.length})`, ...[...options].map(([plugin, list]) => line(`${plugin}: ${list.join("; ")}`))) : null,
        changes ? null : line("Your settings are like that already."),
        h(LeftOut, { plan }),
        result ? line("Your settings of now could not be saved to a file, so nothing was imported. Check Cinder's folder.", { color: "var(--status-danger)" }) : null,
        h("div", { style: { display: "flex", flexDirection: "row", gap: 8 } },
            changes ? h(Button, { size: "small", onClick: confirm }, "Import these settings") : null, close));
}

function confirm() {
    if (!shown?.plan || shown.result?.backup) return;
    // The page can stay open while settings change elsewhere: only what was shown is imported.
    const now = planImport(shown.text);
    shown.stale = !same(now, shown.plan);
    if (shown.stale) Object.assign(shown, { plan: now, result: null });
    else shown.result = applyImport(shown.plan, shown.withOff);
    renderAll();
}
const page = C.unowned(() => h(ImportPage));
const DIALOG = "vencord-import";
function hide() {
    shown = null;
    removeSlotRenderer(SLOT, page);
    closeModal(DIALOG);
}
// The same in a dialog, for who asked for it in the welcome: no way to the page to find first.
function dialog(app) {
    return h(ModalRoot, { size: ModalSize.MEDIUM },
        h(ModalHeader, {}, h("span", { style: { fontSize: 22, fontWeight: 700 } }, `Your ${app} settings`)),
        h(ModalContent, {}, shown ? h(ImportPage) : null));
}

const PROBLEMS = {
    big: "is larger than 4 MB, which is too large for a Vencord settings file",
    unreadable: "could not be read",
};
// From the native side (core/js.cpp cinder_js_preview_vencord): a file picked with Import Settings that isn't
// Cinder's own ("page"), or import-vencord.json found at the start ("file": nobody is looking at the page
// then). why: one of PROBLEMS, and the text is empty. app: from the welcome, whose
// settings these are; returns whether they are shown in a dialog.
C.previewVencordImport = (text, from, why, app) => {
    hide();
    const problem = why ? `${from === "file" ? "import-vencord.json in Cinder's folder" : "That file"} ${PROBLEMS[why] ?? PROBLEMS.unreadable}. Nothing was changed.` : null;
    shown = { text, plan: problem ? null : planImport(text), withOff: false, result: null, stale: false, problem };
    addSlotRenderer(SLOT, page);
    renderAll();
    if (app) return hasModalOpen(openModal(() => dialog(app), { modalKey: DIALOG, onCloseCallback: () => shown && hide() }));
    if (from === "file") showNotice({
        message: problem ?? "Cinder found a Vencord settings file. See what it would change in User Settings → Cinder Settings, under Backup & Restore. Later, choose import-vencord.read.json there with Import Settings.",
        color: NoticeColors.BRAND, buttonText: "OK", callback: ({ dismiss }) => dismiss(),
    });
};
