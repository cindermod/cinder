// A Vencord settings export (Vencord Settings > Backup & Restore) into Cinder's settings.
// The file is only read at first: Cinder's page draws what it would change (slot "import:vencord",
// ui/native_page.cpp under Backup & Restore), and nothing is set before "Import these settings".
// The settings as they were are saved to a file first; without that file nothing is imported.
// Names in the file can be anything: at most MANY of them are listed, each cut at LONG characters.
// Plugins and options that Cinder doesn't have are listed, and never written.
import { FormSwitch } from "@components/FormSwitch";
import { Button } from "@components/Button";
import { NoticeColors, showNotice } from "@api/Notices";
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
            // The old MemberCount switches are import-only now. Keep the
            // original boolean check even without a visible option definition.
            const legacyCount = name === "MemberCount" && (key === "memberList" || key === "toolTip");
            if ((legacyCount && typeof value !== "boolean") || (option && !valid(option, value, p.settings))) {
                plan.unknownOptions.push({ plugin: name, key, why: "a value Cinder doesn't take" });
                continue;
            }
            const from = stored(name, key) ?? (option ? C.defaultOf(option) : undefined);
            if (!same(from, value)) plan.options.push({ plugin: name, key, from, to: value });
        }
        if (typeof enabled !== "boolean" || p.required) continue;
        // (the saved switch: a plugin that can't run on this system keeps its own)
        if (N.pluginEnabled(name, !!p.enabledByDefault) !== enabled) plan[enabled ? "on" : "off"].push(name);
    }
    const parts = { themes: "themes", enabledThemes: "themes", themeLinks: "themes", quickCss: "QuickCSS", notifications: "notification style", cloud: "cloud settings", uiElements: "hidden buttons" };
    const given = v => v != null && v !== "" && !(typeof v === "object" && !Object.keys(v).length);
    for (const from of root === file ? [root] : [file, root])
        for (const [key, words] of Object.entries(parts)) if (given(own(from, key)) && !plan.other.includes(words) && typeof from[key] !== "boolean") plan.other.push(words);
    return plan;
}

// Cinder's own part works on the disk on a thread of its own and answers here ("": it failed).
let asked = 0;
const waiting = new Map();
export const ask = (what, ...args) => new Promise(done => {
    const id = String(++asked);
    waiting.set(id, done);
    if (!N[what]?.(id, ...args)) { waiting.delete(id); done(""); }
});
C.settingsDone = (id, answer) => { waiting.get(id)?.(answer); waiting.delete(id); };

/**
 * Applies a plan. Resolves to { ok, backup }. ok false without a backup: nothing was changed. With one: the
 * settings were changed, but they are not (all) in the file. still: asked once the backup is there, before
 * anything is changed; false: { ok: false, stale: true }, and nothing was changed.
 */
export async function applyImport(plan, withOff, still = () => true) {
    const backup = await ask("settingsBackup");
    if (!backup) return { ok: false };
    if (!still()) return { ok: false, stale: true };
    // Options before switches, so a plugin that starts now starts with them.
    let ok = true;
    const set = (...change) => { if (!N.settingSet(...change)) ok = false; };
    for (const { plugin, key, to } of plan.options) set(plugin, key, JSON.stringify(to));
    for (const name of plan.on) set(name, "enabled", "true");
    if (withOff) for (const name of plan.off) set(name, "enabled", "false");
    const written = ask("settingsFlush");   // (settingSet only takes the change; this writes the file)
    for (const name of new Set(plan.options.map(o => o.plugin))) C.refreshHidden(C.plugins.find(p => p.name === name)?.settings);
    if (!await written) ok = false;
    return { ok, backup };
}

// ---- the page ------------------------------------------------------------------------------------
let shown = null;   // { text, plan, withOff, result, stale, problem, busy, app, spent, left }
let aside = null;   // what Cinder's page had to show when the welcome's preview (app) took its place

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

// There is a list, and the person hasn't said yes to it yet.
const undecided = at => !!at.plan && !at.problem && !at.result?.backup;
const changes = ({ plan, withOff }) => plan.on.length + plan.options.length + (withOff ? plan.off.length : 0);
// Something can still be said no to; with nothing to import the button only closes.
const closing = at => undecided(at) && changes(at) ? "Cancel" : "Close";
const choice = size => shown.busy ? [line("Importing...")] : [
    changes(shown) ? h(Button, { size, onClick: confirm }, "Import these settings") : null,
    h(Button, { size, variant: "secondary", onClick: hide }, closing(shown))];

function ImportPage({ footer }) {
    const { plan, withOff, result, stale, problem, app } = shown;
    const close = h(Button, { size: "small", variant: "secondary", onClick: hide }, closing(shown));
    const box = (...children) => h("div", { style: { display: "flex", flexDirection: "column", gap: 12, padding: 12, borderRadius: 8, background: "var(--background-secondary)" } }, ...children);
    if (problem) return box(line(problem), h("div", { style: { display: "flex", flexDirection: "row" } }, close));
    if (!plan) return box(line("That file is not a Cinder or Vencord settings backup. Nothing was changed."), h("div", { style: { display: "flex", flexDirection: "row" } }, close));
    if (result?.ok) return box(
        group(`${app ?? "Vencord"} settings imported`, line("Restart Discord so that every plugin uses them."),
            line(`Your settings from before are in ${result.backup}. To go back, choose that file with Import Settings.`)),
        h(LeftOut, { plan }), h("div", { style: { display: "flex", flexDirection: "row" } }, close));
    if (result?.backup) return box(
        line("Could not save imported settings. Check that Cinder's folder is writable and has free space.", { color: "var(--status-danger)" }),
        line(`Some of them may be set until Discord closes. Your settings from before are in ${result.backup}. To go back, choose that file with Import Settings.`),
        h("div", { style: { display: "flex", flexDirection: "row" } }, close));

    const options = new Map();
    for (const o of plan.options) options.set(o.plugin, [...options.get(o.plugin) ?? [], optionWords(o)]);
    // (Cinder's page says it with each plugin; the welcome is the first that somebody sees)
    const idle = app ? plan.on.filter(name => !C.host.usable(C.plugins.find(p => p.name === name))) : [];
    return box(
        group("What this file would change",
            line(`Nothing is changed yet, and nothing is sent anywhere. Cinder has ${count(plan.matched, "plugin", "plugins")} of this file.`, MUTED)),
        stale ? line("Your settings have changed since this list was made. This is the new list, nothing was imported yet.", { color: "var(--status-danger)" }) : null,
        plan.on.length ? group(`Switch on (${plan.on.length})`, line(plan.on.join(", ")),
            idle.length ? line(`${idle.length === 1 ? "This one does" : "These do"} nothing here yet: ${idle.join(", ")}`, MUTED) : null) : null,
        plan.off.length ? h(FormSwitch, {
            title: `Also switch off (${plan.off.length})`, description: `On in Cinder, off in Vencord: ${plan.off.join(", ")}`,
            value: withOff, hideBorder: true, onChange: v => { shown.withOff = v; renderAll(); },
        }) : null,
        options.size ? group(`Options (${plan.options.length})`, ...[...options].map(([plugin, list]) => line(`${plugin}: ${list.join("; ")}`))) : null,
        changes(shown) ? null : line("Your settings are like that already."),
        h(LeftOut, { plan }),
        result ? line("Your settings of now could not be saved to a file, so nothing was imported. Check Cinder's folder.", { color: "var(--status-danger)" }) : null,
        footer ? null : h("div", { style: { display: "flex", flexDirection: "row", gap: 8 } }, ...choice("small")));
}

async function confirm() {
    const at = shown;
    if (!at?.plan || at.result?.backup || at.busy) return;
    // The page can stay open while settings change elsewhere: only what was shown is imported.
    const still = () => {
        const now = planImport(at.text);
        at.stale = !same(now, at.plan);
        if (at.stale) Object.assign(at, { plan: now, result: null });
        return !at.stale && at === shown;   // (another file may have been picked meanwhile)
    };
    if (still()) {
        at.busy = true;
        renderAll();
        const result = await applyImport(at.plan, at.withOff, still);
        at.busy = false;
        if (!result.stale) at.result = result;
        if (result.ok) at.spent?.();
        if (at.left) {   // the welcome was closed meanwhile: a yes is still a yes, and what came of it is said another way
            if (at === shown) hide();
            N.toast?.(result.ok ? `${at.app} settings imported. Restart Discord to use them all.` : result.backup ? "Could not save imported settings." : `The settings of ${at.app} were not imported.`, result.ok ? 1 : 2);
        }
    }
    renderAll();
}
const page = C.unowned(() => h(ImportPage));
function hide() {
    shown = shown?.app ? aside : null;
    aside = null;
    if (!shown) removeSlotRenderer(SLOT, page);
    renderAll();
}
// For the first welcome (js/cinder/welcome.js), after the person asked to see it: what the settings file of this one
// ("Vesktop") would change, in the welcome's own window instead of on Cinder's page. wanted: asked once the file is read,
// whether that window is still open. spent: called when there is nothing to look at again: it was imported, or has nothing for Cinder.
export async function previewOther(app, wanted, spent) {
    const text = await ask("otherSettingsRead", app);
    if (!wanted()) return;
    const plan = planImport(text);
    if (shown && !shown.app) aside = shown;
    shown = { text, plan, withOff: false, result: null, stale: false, app, spent,
        problem: !text ? `The settings of ${app} could not be read. Nothing was changed.` : plan ? null : `Cinder can't use the settings file of ${app}. Nothing was changed.` };
    if (!plan || !changes({ plan, withOff: true })) spent();
    renderAll();
}
// That preview, or null while there is none. buttons: yes and no, for the window's footer, where a long list can't push them
// out of sight; null when there is nothing to decide.
export const previewedOther = () => shown?.app ? { page: h(ImportPage, { footer: true }), buttons: undecided(shown) ? choice().reverse() : null } : null;
// The welcome is closed. An import that was said yes to goes on, and what Cinder's page has to show stays.
export function leavePreview() {
    if (!shown?.app) return;
    if (shown.busy) shown.left = true;
    else hide();
}

const PROBLEMS = {
    big: "is larger than 4 MB, which is too large for a Vencord settings file",
    unreadable: "could not be read",
};
// From the native side (core/js.cpp cinder_js_preview_vencord): a file picked with Import Settings that isn't
// Cinder's own ("page"), or import-vencord.json found at the start ("file": nobody is looking at the page
// then). why: one of PROBLEMS, and the text is empty.
C.previewVencordImport = (text, from, why) => {
    hide();
    const problem = why ? `${from === "file" ? "import-vencord.json in Cinder's folder" : "That file"} ${PROBLEMS[why] ?? PROBLEMS.unreadable}. Nothing was changed.` : null;
    shown = { text, plan: problem ? null : planImport(text), withOff: false, result: null, stale: false, problem };
    addSlotRenderer(SLOT, page);
    renderAll();
    if (from === "file") showNotice({
        message: problem ?? "Cinder found a Vencord settings file. See what it would change in User Settings → Cinder Settings, under Backup & Restore. Later, choose import-vencord.read.json there with Import Settings.",
        color: NoticeColors.BRAND, buttonText: "OK", callback: ({ dismiss }) => dismiss(),
    });
};
