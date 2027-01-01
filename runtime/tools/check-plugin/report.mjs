// What the plugin needs that Cinder doesn't have, as Cinder says it before somebody adds the plugin: the same reader
// (tools/plugin-report/read.mjs), here with the files on the disk. This part only reads;
// check-plugin.mjs itself starts the plugin in simulated hosts.
import { lstatSync, readFileSync } from "node:fs";
import { basename, dirname, extname, resolve as absolute } from "node:path";
import { facts } from "../plugin-report/facts.mjs";
import { ENDS, ownFile, reader } from "../plugin-report/read.mjs";
import { translate } from "../plugin-report/translate.mjs";

const MOST_FILES = 400, MOST_BYTES = 8 * 1024 * 1024;
const headlines = {
    stops: "It can't start here.", nothing: "It most likely does nothing here.",
    some: "Some of what it needs isn't here. It may do little or nothing.",
    clear: "Nothing missing was found. Nobody tried it.", unread: "It could not be read.",
};
const labels = {
    none: "No definePlugin was found", module: "Modules", export: "Names that Cinder's modules don't have", plugin: "Code of other plugins",
    library: "Libraries", node: "Node's modules", file: "Files that aren't there", constant: "What Vencord's build sets",
    page: "Parts of the web page or the web client", patches: "Patches of the web client's code", event: "Events that don't come",
    action: "Actions that nothing handles", menu: "Menus that Cinder doesn't add to", finder: "Looked for in the web client",
    code: "Code that it makes or loads while it runs", member: "Parts that Cinder doesn't have", element: "Elements of a web page",
    field: "Fields of definePlugin that Cinder doesn't use", feature: "Not here on this system", style: "Style sheets",
};

// hosts: [{ id, info }]. needs: reports by id, or null when the plugin itself has a mistake in it. gone: what its main file
// imports of Vencord's and Cinder doesn't have, { "@webpack/common": { there, whole, names } } (compile.mjs).
export async function reports(file, hosts) {
    const slashes = path => path.replaceAll("\\", "/");
    const entry = slashes(absolute(file)), own = /^index\.[jt]sx?$/.test(basename(file)) ? slashes(dirname(entry)) : "";
    const sources = new Map();
    let bytes = 0;
    const has = path => {
        if (sources.has(path)) return sources.get(path) !== null;
        let source = null;
        try {
            const info = lstatSync(path);
            if (info.isFile() && sources.size < MOST_FILES && bytes + info.size <= MOST_BYTES) source = readFileSync(path, "utf8");
        } catch { /* it isn't there */ }
        sources.set(path, source);
        bytes += source?.length ?? 0;
        return source !== null;
    };
    const known = await facts(absolute(import.meta.dirname, "../..")), { scan, judge } = reader(known);
    const files = {}, native = own && ENDS.map(end => own + "/native" + end).find(has) || "";
    const todo = [entry, native].filter(path => path && has(path));
    while (todo.length) {
        const path = todo.pop();
        if (Object.hasOwn(files, path)) continue;
        files[path] = null;
        const ending = extname(path), code = ending === ".js" ? "=" + sources.get(path) : translate(sources.get(path), ending);
        if (code[0] !== "=") { if (path === entry) return { needs: null, gone: {} }; continue; }
        try { files[path] = scan(code.slice(1)); } catch { continue; }
        for (const spec of [...files[path].imports.map(i => i[0]), ...files[path].again.map(a => a[0]), ...files[path].dynamic]) {
            const next = ownFile(path, spec, own, has);
            if (next) todo.push(next);
        }
    }
    const gone = {};
    for (const [spec, imported] of files[entry]?.imports ?? []) {
        if (spec !== "~plugins" && !(spec[0] === "@" && known.folders.includes(spec.slice(1).split("/")[0])) || ownFile(entry, spec, own, has)) continue;
        const module = known.modules[spec.replace(/\.js$/, "")], asked = Object.values(imported).filter(n => /^[A-Za-z_$][\w$]*$/.test(n));
        const at = gone[spec] ??= { there: !!module, whole: false, names: [] };
        for (const name of asked) if (module && Object.hasOwn(module, name)) at.whole ||= name === "default"; else if (!at.names.includes(name)) at.names.push(name);
    }
    for (const spec of Object.keys(gone)) if (gone[spec].there && !gone[spec].names.length) delete gone[spec];
    return { needs: Object.fromEntries(hosts.map(({ id, info }) => [id, judge({ files, entry, native, own, host: info })])), gone };
}

// Each different report once, with the systems it is for.
export function lines(all, hosts) {
    const out = [], said = new Map();
    for (const { id, label } of hosts) {
        const text = JSON.stringify(all[id]);
        said.set(text, [...said.get(text) ?? [], label]);
    }
    for (const [text, systems] of said) {
        const { verdict, lines, words } = JSON.parse(text);
        out.push(`${systems.join(", ")}: ${headlines[verdict]}`);
        for (const { kind, names, more } of lines) {
            const shown = kind === "patches" ? [String(more)] : [...names.map(n => words[n] ?? n), ...(more ? [`${more} more`] : [])];
            out.push(`  ${labels[kind]}${shown.length ? ": " + shown.join(", ") : ""}`);
        }
    }
    return out;
}
