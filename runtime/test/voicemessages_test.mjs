// Node test: VoiceMessages' waveform for SILK and hybrid audio. estimateMeta decodes the SILK frames
// (plugins/voiceMessages/silk.ts) and must give Vencord's waveform: the fixtures' expected.json
// holds Vencord's own waveform of each file, from libopus's decode (fixtures/voicemessages/make.mjs).
// Also: the work yields to other JS between packets, and damaged files never throw.
// Run: node runtime/test/voicemessages_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIX = path.join(R, "test/fixtures/voicemessages");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-voicemessages-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, [
    `export { estimateMeta } from ${JSON.stringify(path.join(R, "plugins/voiceMessages/index.ts"))};`,
    `export { opusTimeline, opusTimelineAsync } from ${JSON.stringify(path.join(R, "plugins/voiceMessages/opusLevels.ts"))};`,
].join("\n"));
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

let now = 1000;
globalThis.__native = new Proxy({
    now: () => now, pluginEnabled: () => true, log: () => { }, settingGet: () => undefined, settingSet: () => { },
}, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const { estimateMeta, opusTimeline, opusTimelineAsync } = await import(pathToFileURL(bundle).href);

let n = 0, bad = 0;
const check = (name, ok, detail = "") => {
    n++;
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok || !detail ? "" : `\n    ${detail}`) + "\n");
};
// Runs a promise to the end, firing Cinder's timers as its JS thread would; returns [value, timer rounds].
async function run(p) {
    let done = false, value, rounds = 0;
    p.then(v => { done = true; value = v; });
    while (!done) {
        await new Promise(r => setImmediate(r));
        if (!done) { now += 1; C.tick(); rounds++; }
        if (rounds > 100000) throw new Error("never finished");
    }
    return [value, rounds];
}
const pearson = (a, b) => {
    const k = a.length, ma = a.reduce((x, y) => x + y) / k, mb = b.reduce((x, y) => x + y) / k;
    let num = 0, da = 0, db = 0;
    for (let i = 0; i < k; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
    return num / Math.sqrt(da * db);
};
function oggPackets(b) {
    const out = [];
    let part = [], pos = 0;
    while (pos + 27 <= b.length) {
        const segs = b[pos + 26];
        let body = pos + 27 + segs;
        for (let i = 0; i < segs; i++) {
            const len = b[pos + 27 + i];
            part.push(...b.subarray(body, body + len));
            body += len;
            if (len < 255) { out.push(Uint8Array.from(part)); part = []; }
        }
        pos = body;
    }
    return out;
}

// ---- the waveform, against Vencord's
const expected = JSON.parse(fs.readFileSync(path.join(FIX, "expected.json"), "utf8"));
for (const [file, want] of Object.entries(expected)) {
    const bytes = new Uint8Array(fs.readFileSync(path.join(FIX, file)));
    const [meta] = await run(estimateMeta(bytes));
    const got = [...Buffer.from(meta.waveform, "base64")];
    const r = got.length === want.length ? pearson(got, want) : 0;
    const mad = got.length === want.length ? got.reduce((s, v, i) => s + Math.abs(v - want[i]), 0) / got.length : 255;
    check(`${file}: waveform matches Vencord's (r ${r.toFixed(3)}, mean error ${mad.toFixed(1)} of 255)`, r >= 0.995 && mad <= 4,
        `want ${want.join(",")}\n    got  ${got.join(",")}`);
    check(`${file}: duration`, Math.abs(meta.duration - 3.2) < 0.01, `got ${meta.duration}`);
}

// ---- sync and async give the same levels; the async one lets other timers run in between
{
    const packets = oggPackets(new Uint8Array(fs.readFileSync(path.join(FIX, "silk-nb-10ms.ogg")))).slice(2);
    const sync = opusTimeline(packets, 312);
    let other = 0;
    setTimeout(() => other++, 0);
    const [async, rounds] = await run(opusTimelineAsync(packets, 312));
    check("async: same levels as sync", JSON.stringify(async) === JSON.stringify(sync));
    check("async: yields between packets (320 SILK frames, a pause each 50)", rounds >= 6 && other === 1, `rounds ${rounds}, other timer ran ${other}x`);
}

// ---- damaged files: no exception, a waveform anyway
{
    let seed = 7, threw = 0, finite = 0, runs = 0;
    const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;
    for (const file of Object.keys(expected)) {
        for (let k = 0; k < 6; k++) {
            const packets = oggPackets(new Uint8Array(fs.readFileSync(path.join(FIX, file)))).slice(2);
            for (const p of packets) for (let j = 0; j < 3; j++) p[1 + Math.floor(rnd() * (p.length - 1))] ^= 1 << (j + k);
            runs++;
            try {
                const tl = opusTimeline(packets, 312);
                if (!tl || tl.every(f => Number.isFinite(f.ms) && f.ms >= 0)) finite++;
            } catch { threw++; }
        }
    }
    check(`damaged packets: no exception, levels finite (${runs} files)`, threw === 0 && finite === runs, `threw ${threw}, finite ${finite}`);
}

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
