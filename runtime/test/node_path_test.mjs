// What a user's plugin gets for `import ... from "path"` and "util" (js/cinder/nodePath.js, nodeUtil.js), against Node's own.
// Run: node runtime/test/node_path_test.mjs (needs npm install in runtime/tools).
import node from "node:path";
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const of = async platform => { bootCinder({ hostInfo: () => JSON.stringify({ platform }) }); return (await bundle(["js/cinder/nodePath.js", "js/cinder/nodeUtil.js"], { imports: BOOT_IMPORTS })); };
const [windows] = await of("windows"), [path, util] = await of("linux");
check("the system's own", [windows.sep, windows.join("a", "b"), path.sep, path.join("a", "b"), path.default.join("a", "..", "b.txt")], ["\\", "a\\b", "/", "a/b", "b.txt"]);

let seed = 7;
const r = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n, NAMES = ["a", "b.txt", ".", "..", "", ".hid", "c.d.e", "x.", " ", "D"];
// (on Windows one "/" or "\\" at a time: Node reads a server's name out of several, in ways of its own)
function made(win) {
    let out = (win ? ["", "/", "C:\\", "c:/", "\\", "./", "../", "\\\\srv\\sh\\"] : ["", "/", "//", "./"])[r(win ? 8 : 4)];
    for (let i = r(5); i >= 0; i--) out += (win ? NAMES[r(NAMES.length)] || "e" : NAMES[r(NAMES.length)]) + (i ? win ? "/\\"[r(2)] : ["/", "//"][r(2)] : "");
    return out + (r(4) ? "" : "/");
}
for (const name of ["posix", "win32"]) {
    const ours = path[name], theirs = node[name], wrong = {};
    const same = (fn, ...args) => {
        const want = JSON.stringify(theirs[fn](...args));
        let got;
        try { got = JSON.stringify(ours[fn](...args)); } catch (e) { got = e.message; }
        if (got !== want) (wrong[fn] ??= []).push([args, want, got]);
    };
    for (let i = 0; i < 20000; i++) {
        const a = made(name === "win32"), b = made(name === "win32"), whole = (name === "win32" ? "C:\\" : "/") + NAMES[r(5)] + "/" + NAMES[r(10)];
        for (const fn of ["normalize", "isAbsolute", "basename", "dirname", "extname", "parse"]) same(fn, a);
        same("basename", a, ".txt");
        same("format", theirs.parse(a));
        same("resolve", whole, a);
        same("relative", whole, whole + "/" + NAMES[r(10)]);
        same("relative", theirs.resolve(whole, NAMES[r(10)]), whole);
        if (name === "posix" || !/:/.test(b) && !/^\.[\\/]|^\.$/.test(a)) same("join", a, b);
    }
    check(`path.${name}: as Node's, for 20000 made-up paths`, Object.entries(wrong).map(([fn, all]) => [fn, all.length, all[0]]), []);
    check("... and nothing to join", [ours.join(), ours.normalize(""), ours.dirname("")], [".", ".", "."]);
}
const says = fn => { try { return fn(); } catch (e) { return e.message; } };
check("a path from the folder that it runs in: there is none", says(() => path.resolve("a")), "This plugin asks for the folder that it runs in. Cinder doesn't have one.");
check("no text", says(() => path.join("a", undefined)), 'The "path" argument must be of type string');

const read = (name, done) => name ? done(null, `${name}!`) : done(Error("no name"));
check("promisify", [await util.promisify(read)("a"), await util.promisify(read)("").catch(e => e.message), await util.promisify(() => { throw Error("at once"); })().catch(e => e.message), says(() => util.promisify(1))],
    ["a!", "no name", "at once", 'The "original" argument must be of type function']);
check("... keeps what the function has for it", util.default.promisify(Object.assign(() => { }, { [util.promisify.custom]: read })) === read, true);
done();
