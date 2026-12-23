// The declarations in types/ against the modules in js/: the same modules, the same exports, and the
// same members in the objects they export (ChannelStore.getChannel, Toasts.Type, ...). It finds the
// modules itself, so a new one or a new export fails here until types/ has it, with what to write.
// Then two plugins by a newcomer: one that has to pass, one whose mistakes have to be found.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { bootCinder, bundle, check, done, ok, R, tempDir } from "./harness.mjs";
import { enumTypes } from "../tools/enum_types.mjs";

const { build } = createRequire(join(R, "tools/package.json"))("esbuild");
const say = text => process.stdout.write(text + "\n");   // (console is Cinder's once it has booted)
// Made by the build (tools/embed_js.py), so it isn't in js/.
const GENERATED = { "cinder/version": ["gitHash", "version"] };

const files = (dir, end) => readdirSync(join(R, dir), { recursive: true }).map(f => f.replaceAll("\\", "/"))
    .filter(f => f.endsWith(end) && /^(@|cinder\/)/.test(f)).map(f => f.slice(0, -end.length)).sort();
const modules = files("js", ".js"), declared = files("types", ".d.ts");

const { metafile } = await build({ entryPoints: modules.map(m => join(R, "js", m + ".js")), outbase: join(R, "js"), outdir: "out", write: false, metafile: true, format: "esm", logLevel: "error" });
const exportsOf = { ...GENERATED };
for (const [file, { exports }] of Object.entries(metafile.outputs)) exportsOf[file.replaceAll("\\", "/").replace(/^.*?out\/(?=@|cinder\/)/, "").slice(0, -3)] = exports;
// (esbuild doesn't follow `export *` here)
const everything = m => [...new Set([...exportsOf[m], ...[...readFileSync(join(R, "js", m + ".js"), "utf8").matchAll(/^export \* from "(.+?)"/gm)].flatMap(([, from]) => everything(from).filter(n => n !== "default"))])];
for (const m of modules) exportsOf[m] = everything(m);

const stub = (m, names) => names.map(n => n === "default" ? "declare const _default: any; export default _default;" : `export const ${n}: any;`).join(" ");
const undeclared = modules.filter(m => !declared.includes(m));
check("every module in js/ has a declaration in types/", undeclared, []);
for (const m of undeclared) say(`     write types/${m}.d.ts, to start with: ${stub(m, exportsOf[m])}`);

// ---- tsc's own answers ------------------------------------------------------------------------------
const dir = tempDir();
const types = join(R, "types/tsconfig.json").replaceAll("\\", "/");
// Runs tsc over these files; gives [{ file, line, text }].
function tsc(sources, options = {}) {
    for (const [name, text] of Object.entries(sources)) writeFileSync(join(dir, name), text);
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ extends: types, compilerOptions: options, include: Object.keys(sources) }));
    const bin = createRequire(join(R, "tools/package.json")).resolve("typescript/package.json");
    const run = spawnSync(process.execPath, [join(bin, "..", JSON.parse(readFileSync(bin, "utf8")).bin.tsc), "-p", dir, "--pretty", "false"], { cwd: dir, encoding: "utf8" });
    if (run.error || run.stderr) throw run.error ?? new Error(run.stderr);
    const found = [...run.stdout.matchAll(/^(.+?)\((\d+),\d+\): error (.*(?:\n .*)*)/gm)].map(([, file, line, text]) => ({ file: file.replaceAll("\\", "/"), line: +line, text }));
    if (run.status && !found.length) throw new Error(run.stdout);
    return found;
}

// One line of TypeScript for each question; the line of an error says which one it was.
const lines = ["type Extra<Has, Real> = Exclude<Has, Real>; type Needed<T> = { [K in keyof T]-?: {} extends Pick<T, K> ? never : K }[keyof T]; type Real<T, M extends string> = string extends keyof T ? never : Extra<Needed<T>, M>; declare function none<T>(x: [T] extends [never] ? 0 : T): void;"], asked = [];
const ask = (text, what) => { lines.push(text); asked[lines.length] = what; };
const imports = modules.filter(m => declared.includes(m)).concat(Object.keys(GENERATED));
const typeOnly = declared.filter(m => !exportsOf[m]);
[...imports, ...typeOnly].forEach((m, i) => lines.push(`import * as m${i} from "${m}";`));

bootCinder({ now: () => 1000, pluginEnabled: () => false }, { allowErrors: true });
const real = imports.filter(m => !GENERATED[m]);
const loaded = await bundle(real);
const plain = v => v !== null && typeof v === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const word = k => /^[\w$]+$/.test(k) && !/^\d/.test(k);

imports.forEach((m, i) => {
    const names = exportsOf[m], quoted = names.map(n => JSON.stringify(n)).join(" | ") || "never";
    for (const n of names) ask(`m${i}[${JSON.stringify(n)}];`, `types/${m}.d.ts lacks ${n}: ${stub(m, [n])}`);
    ask(`none<Extra<keyof typeof m${i}, ${quoted}>>(0);`, `types/${m}.d.ts declares what js/${m}.js doesn't export`);
    for (const [name, value] of Object.entries(loaded[real.indexOf(m)] ?? {})) {
        let members;
        try { members = plain(value) ? Object.keys(value).filter(word) : []; } catch { continue; }
        if (!members.length) continue;
        for (const k of members) ask(`m${i}.${name}["${k}"];`, `types/${m}.d.ts: ${name} lacks ${k}`);
        ask(`none<Real<typeof m${i}.${name}, ${members.map(k => `"${k}"`).join(" | ")}>>(0);`, `types/${m}.d.ts: ${name} declares what js/${m}.js doesn't have in it`);
    }
});
typeOnly.forEach((m, i) => ask(`none<keyof typeof m${imports.length + i}>(0);`, `types/${m}.d.ts declares values, and there is no js/${m}.js: declare types only`));

const wrong = tsc({ "exports.ts": lines.join("\n") }, { skipLibCheck: false });
for (const e of wrong) say(`     ${e.file === "exports.ts" ? asked[e.line] ?? lines[e.line - 1] : e.file.replace(/^.*types\//, "types/") + ":" + e.line}\n       ${e.text.replace("' is not assignable to parameter of type '0'", "").split("\n")[0].slice(0, 300)}`);
check("types/ and js/ have the same exports and members", wrong.length, 0);
ok(`${imports.length} modules, ${asked.filter(Boolean).length} questions`, imports.length > 50 && asked.filter(Boolean).length > 1500, asked.filter(Boolean).length);
check("tools/enum_types.mjs was run", readFileSync(join(R, "types/@vencord/discord-types/enums.d.ts"), "utf8") === await enumTypes(), true);

// ---- a newcomer's plugins ---------------------------------------------------------------------------
const good = `
import { definePluginSettings } from "@api/Settings";
import { ErrorBoundary } from "@components/ErrorBoundary";
import { sendBotMessage, findOption, ApplicationCommandInputType, ApplicationCommandOptionType } from "@api/Commands";
import { openModal, ModalRoot, ModalContent, ModalHeader, ModalCloseButton } from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";
import type { Message, User } from "@vencord/discord-types";
import { ChannelStore, FluxDispatcher, Menu, React, RestAPI, showToast, Toasts, Tooltip, UserStore, useState, useStateFromStores } from "@webpack/common";
import type { ReactNode } from "react";
import { hostHas } from "cinder/host";
import { classNameFactory, isTruthy, LazyComponent } from "@utils/index";
import { getUserSettingLazy } from "@api/UserSettings";
import style from "./style.css?managed";
import help from "file://help.txt";
import hash from "~git-hash";

const cl = classNameFactory("vc-newcomer-"), developerMode = getUserSettingLazy("appearance", "developerMode");
const Late = LazyComponent(() => (props: { on?: boolean }) => <i className={cl("late", { on: props.on })}>{[help, hash, style].filter(isTruthy).join()}</i>);
const old: boolean | undefined = IS_WEB ? undefined : developerMode.getSetting();
const settings = definePluginSettings({
    greeting: { type: OptionType.STRING, description: "What it says", default: "Hello" },
    times: { type: OptionType.SLIDER, description: "How often", markers: [1, 2, 3], default: 1 },
    where: { type: OptionType.SELECT, description: "Where", options: [{ label: "Here", value: "here", default: true }, { label: "There", value: "there" }] },
    loud: { type: OptionType.BOOLEAN, description: "Loud", default: false, onChange(on) { showToast(on ? "Loud" : "Quiet"); } },
    seen: { type: OptionType.CUSTOM, default: {} as Record<string, number> },
}, { loud: { disabled() { return this.store.where === "there"; } } });
const text: string = settings.store.greeting, place: string = settings.store.where, times: number = settings.store.times;

function Counter({ user, children }: { user: User; children?: ReactNode }) {
    const [n, setN] = useState(0);
    const ref = React.useRef<number | null>(null);
    const name = useStateFromStores([UserStore], () => UserStore.getUser(user.id)?.globalName ?? user.username);
    return <div style={{ display: "flex", gap: 8 }} onClick={() => setN(v => v + 1)} onContextMenu={e => e.preventDefault()}>
        <Tooltip text={name}>{props => <span {...props}>{n} {children}</span>}</Tooltip>
        <><b>{ref.current}</b><svg width={16} height={16} fill="currentColor"><path d="M0 0" /></svg></>
    </div>;
}

export default definePlugin({
    name: "Newcomer",
    description: "Has a bit of everything",
    authors: [{ name: "You", id: 0n }],
    settings,
    cache: new Map<string, string>(),
    timer: undefined as number | undefined,
    start() { this.timer = setInterval(() => this.cache.clear(), 60_000); },
    stop() { clearInterval(this.timer); },
    count(message: Message) { settings.store.seen[message.id] = (settings.store.seen[message.id] ?? 0) + 1; },
    flux: {
        MESSAGE_CREATE({ message, optimistic }) { if (!optimistic) this.count(message); },
        SOMETHING_ELSE(e) { console.log(e.type); },
    },
    contextMenus: {
        message(children, { message }) {
            children.push(<Menu.MenuItem id="newcomer" label="Say hello" icon="Eye" action={() => sendBotMessage(message.channel_id, { content: text })} />);
        },
        "user-context"(children, { user }) { if (user) children.push(null); },
    },
    commands: [{
        name: "hello", description: "Says hello", inputType: ApplicationCommandInputType.BUILT_IN_TEXT,
        options: [{ name: "to", description: "Whom", type: ApplicationCommandOptionType.STRING }],
        execute(args, ctx) { return { content: \`\${text} \${findOption(args, "to", "you")} in \${ctx.channel.name}\`.repeat(times) }; },
    }],
    gateway: { TYPING_START(d) { return this.cache.has(d.user_id) ? null : undefined; } },
    httpResponse: { async "GET /users/:id/profile"(body, req) { return req.status === 200 ? { ...body } : undefined; } },
    keybinds: [{ key: "K", primary: true, shift: true }],
    onKeyDown(e) { if (e.repeat) return; openModal(props => <ModalRoot {...props}><ModalHeader><ModalCloseButton onClick={props.onClose} /></ModalHeader><ModalContent>{place}</ModalContent></ModalRoot>); },
    renderMessageAccessory: ErrorBoundary.wrap(({ message }) => <Counter user={message.author}><Late on={old} />{hostHas("menu.message") ? "yes" : null}</Counter>, { noop: true }),
    onBeforeMessageSend(channelId, msg, options) {
        if (ChannelStore.getChannel(channelId)?.isDM()) return;
        msg.content += "!"; options.flags |= 1 << 12;
        if (!msg.content.trim()) return { cancel: true };
    },
    async later() {
        const { body } = await RestAPI.get<{ id: string }>({ url: "/users/@me" });
        const reply = await fetch(new URL("https://example.com/"), { method: "POST", body: JSON.stringify(body) });
        if (!reply.ok) showToast("Failed", Toasts.Type.FAILURE);
        FluxDispatcher.dispatch({ type: "MESSAGE_CREATE", message: await reply.json() });
    },
});
`;
check("a plugin that uses a bit of everything type-checks (strict)", tsc({ "good.tsx": good }), []);

// Each line with a mistake ends in what is wrong with it.
const bad = `
import definePlugin, { OptionType } from "@utils/types";
import { definePluginSettings } from "@api/Settings";
import { ChannelStore, findByProps } from "@webpack/common"; // no such export
import { sleep } from "@utils/msic"; // no such module
import { useState } from "react"; // React has types only
const settings = definePluginSettings({ on: { type: OptionType.BOOLEAN, description: "On", default: true } });
export default definePlugin({ name: "Bad", description: "Bad", authors: [{ name: "You", id: 0n }], settings,
    start() {
        settings.store.of; // no such setting
        settings.store.on = "yes"; // a text for a switch
        ChannelStore.getChannel("1").name; // may be undefined
        document.title; // no DOM
        localStorage.x; // nor this
        fetch("https://example.com/").then(r => r.formData()); // not on Cinder
    },
    onBeforeMessageSend(channelId, msg) { msg.text = ""; }, // no such field
    flux: { MESSAGE_CREATE({ message }) { message.contents; } }, // no such field
    keybinds: "K", // not a list
});
export const el = <img src={1} />; // a link is a text
`;
const mistakes = bad.split("\n").flatMap((l, i) => / \/\/ /.test(l) ? [i + 1] : []);
check("the mistakes in a plugin are found, each on its line", [...new Set(tsc({ "bad.tsx": bad }).map(e => e.line))], mistakes);

// Ports keep Vencord's text, so the plugins that come with Cinder needn't all pass. The number is for whoever changes types/.
const bin = createRequire(join(R, "tools/package.json")).resolve("typescript/package.json");
const own = spawnSync(process.execPath, [join(bin, "..", JSON.parse(readFileSync(bin, "utf8")).bin.tsc), "-p", R, "--pretty", "false"], { cwd: R, encoding: "utf8" });
const ports = [...own.stdout.matchAll(/^plugins\S*?\/([^/]+)\/.*error TS/gm)].map(m => m[1]);
say(`     the plugins that come with Cinder: ${ports.length} type errors, in ${new Set(ports).size} plugins`);
ok("tsc runs over the plugins that come with Cinder", !own.error && !own.stderr && /^$|error TS/.test(own.stdout) && !own.stdout.includes("TS5"), own.stdout.slice(0, 400));
done();
