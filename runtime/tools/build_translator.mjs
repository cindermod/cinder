// The translator for the user's own plugins: Sucrase (tools/package.json) as one script, out/gen/translator.js, which
// embed_js.py puts into Cinder. core/translate.h runs it in a QuickJS engine of its own, so a plugin that somebody drops
// into the userplugins folder can be the same TypeScript and JSX as one in runtime/plugins.
//
// It gives the global translate(code, ending): "=" and the JavaScript, every line where it was, or "<line>:<what is wrong>".
// Three of Sucrase's own packages are left out: it uses them to check its options, for source maps and to print tokens.
import { build } from "esbuild";
import { join } from "node:path";

const entry = `
import { transform } from "sucrase";
const options = { jsxRuntime: "classic", jsxPragma: "__cinder.h", jsxFragmentPragma: "__cinder.Fragment", production: true, disableESTransforms: true };
const transforms = { ".ts": ["typescript"], ".tsx": ["typescript", "jsx"], ".jsx": ["jsx"] };
globalThis.translate = (code, ending) => {
    try { return "=" + transform(code, { ...options, transforms: transforms[ending] }).code; } catch (e) {
        if (e.name === "RangeError" || e.name === "InternalError") return "0:it is nested too deeply";
        return (e.loc?.line ?? 0) + ":" + String(e.message).replace(/ \\(\\d+:\\d+\\)$/, "");
    }
};`;
const left = {
    "ts-interface-checker": "const no = () => ({}); export { no as union, no as array, no as iface, no as opt, no as lit, no as func, no as param, no as name, no as enumtype }; export const createCheckers = () => ({ Options: { strictCheck() {} } });",
    "lines-and-columns": "export default class {}",
    "@jridgewell/gen-mapping": "export class GenMapping {} export const maybeAddSegment = () => {}, toEncodedMap = () => ({});",
};

export async function buildTranslator(root) {
    await build({
        stdin: { contents: entry, resolveDir: join(root, "tools"), sourcefile: "translator.mjs" },
        absWorkingDir: root,
        outfile: join(root, "out", "gen", "translator.js"),
        bundle: true, format: "iife", target: "es2023", platform: "neutral", mainFields: ["module", "main"],
        minify: true, charset: "utf8", legalComments: "none", logLevel: "warning",
        plugins: [{
            name: "left out", setup(b) {
                b.onResolve({ filter: /^(ts-interface-checker|lines-and-columns|@jridgewell\/gen-mapping)$/ }, a => ({ path: a.path, namespace: "left-out" }));
                b.onLoad({ filter: /.*/, namespace: "left-out" }, a => ({ contents: left[a.path] }));
            },
        }],
    });
}
