// The native gateway filter (platform/ios/Loader/GatewayFilter.c) gives plugins exactly what
// host/gateway.mjs does, and both survive broken data. Needs a C compiler; without one it is skipped.
//   node gateway_filter_test.mjs        also fuzzes the decoder when prepare.sh has fetched Zstandard
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeFilter } from "../host/gateway.mjs";
import { gatewayTables } from "../platform/ios/gateway_tables.mjs";
import { check, done } from "./harness.mjs";

const cc = ["clang", "cc", "gcc"].find(c => spawnSync(c, ["--version"]).status === 0);
if (!cc) { console.log("SKIP: no C compiler"); process.exit(0); }
const ios = fileURLToPath(new URL("../platform/ios/", import.meta.url));
const list = JSON.parse(readFileSync(new URL("../host/gateway.json", import.meta.url), "utf8"));

// The same events each time.
let seed = 12345;
const below = n => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0, Math.floor(seed / 4294967296 * n));
const one = a => a[below(a.length)];
const NAMES = ["token", "email", "phone", "new_field", "analytics_token", "endpoint", "__proto__", "constructor", "a\"b", "é"];
const value = () => one([null, true, false, 0, -1.5, 1e21, "", "text", "\u2028 \"quoted\" \\ \n\u0001", "😀 å", "123456789012345678", [], ["1", 2, null], [["x"], {}], {}, { secret: "s" }]);
function make(names, depth) {
    const out = {};
    for (const name of names) {
        if (below(3) === 0) continue;
        const [field, shape] = name.split(":");
        if (field === "session_id") { out[field] = one(["mine", "pc", "tablet", "all", "", null, 5, { x: 1 }, ["mine"]]); continue; }
        const object = () => shape && depth < 5 ? below(6) ? make(list.shapes[shape], depth + 1) : value() : value();
        out[field] = one([object, object, value, () => [object(), object()], () => [[object()]]])();
    }
    for (let i = below(3); i--;) Object.defineProperty(out, one(NAMES), { value: one([value(), { id: "1", token: "s" }]), enumerable: true, configurable: true });
    return out;
}
const events = [["READY", { session_id: "mine", user: { id: "1" } }]];
for (const [type, fields] of Object.entries(list.events)) for (let i = 0; i < 60; i++) {
    const names = typeof fields === "string" ? list.shapes[fields] : fields;
    events.push([type, below(12) ? make(names, 0) : one([value(), [make(names, 0), make(names, 0)]])]);
}
for (const type of ["VOICE_SERVER_UPDATE", "RESUMED", "toString", "READY_"]) events.push([type, { token: "s", id: "1" }]);
let deep = { id: "deep" };
for (let i = 0; i < 60; i++) deep = { id: String(i), referenced_message: deep };
events.push(["MESSAGE_CREATE", deep]);

const lines = events.map(([t, d], i) => i % 2 ? JSON.stringify({ t, s: i, op: 0, d }) : JSON.stringify({ d, op: 0, s: i, t }));
const pick = makeFilter(list);
const want = events.map(([t, d]) => { const out = pick(t, d); return out === undefined ? "1" : `0 ${JSON.stringify(out)}`; });

const dir = mkdtempSync(join(tmpdir(), "cinder-gateway-"));
try {
    writeFileSync(join(dir, "GatewayFields.h"), gatewayTables());
    const zstd = join(ios, "vendor/zstd/lib"), full = existsSync(join(zstd, "zstd.h"));
    const tool = join(dir, "tool"), c = part => readdirSync(join(zstd, part)).filter(f => f.endsWith(".c")).map(f => join(zstd, part, f));
    const sanitize = process.platform === "win32" ? [] : ["-fsanitize=address,undefined", "-fno-sanitize-recover=all"];
    execFileSync(cc, ["-std=c11", "-D_GNU_SOURCE", "-O1", "-g", "-Wall", "-Wextra", "-Werror", ...sanitize, `-I${dir}`, `-I${join(ios, "Loader")}`,
        join(ios, "Tests/gateway_tool.c"), join(ios, "Loader/GatewayFilter.c"),
        ...full ? ["-DCINDER_ZSTD", "-DZSTD_DISABLE_ASM=1", `-I${zstd}`, join(ios, "Loader/GatewayStream.c"), ...["common", "compress", "decompress"].flatMap(c)] : [], "-o", tool], { stdio: "inherit" });
    const run = (args, text) => execFileSync(tool, args, { input: text.join("\n") + "\n", encoding: "utf8", maxBuffer: 1 << 28 });

    // As JSON.parse sees it: numbers and escapes may be written differently.
    const same = text => text.startsWith("0 ") ? JSON.stringify(JSON.parse(text.slice(2))) : text.trim();
    const got = run(["filter"], lines).trimEnd().split("\n").map(same);
    const wrong = want.map((w, i) => [w, got[i], lines[i]]).filter(([w, g]) => same(w) !== g);
    check(`${want.length} events come out the same`, wrong.slice(0, 1), []);
    check("some of them with something in it", want.filter(w => w.length > 60).length > 1000, true);

    const bad = ["", "{", "[]", "null", "{\"op\":0,\"t\":\"READY\",\"d\":{\"user\":}}", "{\"op\":0,\"t\":\"READY\",\"d\":{\"user\":{}}", "{\"op\":0,\"t\":\"READY\",\"d\":{}}x",
        "{\"op\":0,\"t\":\"READY\",\"d\":{\"session_id\":\"x}}", "{\"op\":01,\"t\":\"READY\",\"d\":{}}", "{\"op\":0,\"t\":\"READY\",\"d\":{\"a\":\"\\q\"}}", `{"op":0,"t":"READY","d":${"[".repeat(5000)}${"]".repeat(5000)}}`];
    check("not JSON", run(["filter"], bad.slice(1)).trimEnd().split("\n").map(l => l.trim()), bad.slice(1).map(() => "2"));
    check("not an event", run(["filter"], ["{}", "{\"op\":10,\"d\":{\"heartbeat_interval\":1}}", "{\"op\":11}", "{\"op\":1,\"t\":\"READY\",\"d\":{}}"]).trimEnd().split("\n").map(l => l.trim()), ["1", "1", "1", "1"]);

    if (full) console.log("fuzz:", run(["fuzz", "1", "20000"], lines.filter(l => l.length < 20000)).trim());
    else console.log("SKIP the decoder: no Zstandard, see platform/ios/prepare.sh");
} finally { rmSync(dir, { recursive: true, force: true }); }
done();
