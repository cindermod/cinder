// The translator for the user's own plugins: Sucrase (tools/package.json) as one script, out/gen/translator.js, which
// embed_js.py puts into Cinder. core/translate.h runs it in a QuickJS engine of its own, so a plugin that somebody drops
// into the userplugins folder can be the same TypeScript and JSX as one in runtime/plugins.
//
// It gives the global translate(code, ending): "=" and the JavaScript, every line where it was, or "<line>:<what is wrong>".
// out/gen/plugin_report.js is a second script for the same engine, for when somebody asks what a plugin needs that Cinder
// doesn't have (tools/plugin-report/read.mjs): needs(code) is what a file of JavaScript uses, as JSON, "" when it can't be read,
// and report(plugin) the report from what needs() said about each file, and this host.
// Three of Sucrase's own packages are left out: it uses them to check its options, for source maps and to print tokens.
import { build } from "esbuild";
import { join } from "node:path";
import { facts } from "./plugin-report/facts.mjs";

const translator = `
import { translate } from "./plugin-report/translate.mjs";
globalThis.translate = translate;`;
const report = found => `
import { reader } from "./plugin-report/read.mjs";
const { scan, judge } = reader(${JSON.stringify(found)});
globalThis.needs = code => { try { return JSON.stringify(scan(code)); } catch { return ""; } };
globalThis.report = plugin => JSON.stringify(judge(JSON.parse(plugin)));`;
const left = {
    "ts-interface-checker": "const no = () => ({}); export { no as union, no as array, no as iface, no as opt, no as lit, no as func, no as param, no as name, no as enumtype }; export const createCheckers = () => ({ Options: { strictCheck() {} } });",
    "lines-and-columns": "export default class {}",
    "@jridgewell/gen-mapping": "export class GenMapping {} export const maybeAddSegment = () => {}, toEncodedMap = () => ({});",
};

export async function buildTranslator(root) {
    const script = (name, contents, plugins = []) => build({
        stdin: { contents, resolveDir: join(root, "tools"), sourcefile: name },
        absWorkingDir: root,
        outfile: join(root, "out", "gen", name),
        bundle: true, format: "iife", target: "es2023", platform: "neutral", mainFields: ["module", "main"],
        minify: true, charset: "utf8", legalComments: "none", logLevel: "warning", plugins,
    });
    await script("translator.js", translator, [{
        name: "left out", setup(b) {
            b.onResolve({ filter: /^(ts-interface-checker|lines-and-columns|@jridgewell\/gen-mapping)$/ }, a => ({ path: a.path, namespace: "left-out" }));
            b.onLoad({ filter: /.*/, namespace: "left-out" }, a => ({ contents: left[a.path] }));
        },
    }]);
    await script("plugin_report.js", report(await facts(root)));
}
