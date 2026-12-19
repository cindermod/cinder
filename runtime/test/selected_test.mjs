// Node test: SelectedChannelStore / SelectedGuildStore when the chat pane reports its channel before
// READY (Phoenix draws its cached channel first, so the channel's guild isn't known yet).
// Run: node test/selected_test.mjs (needs tools/npm install).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-selected-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, `export * as common from "@webpack/common";\n`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({ entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error" });

globalThis.__native = new Proxy({ now: () => 1000, pluginEnabled: () => true, log: () => { } },
    { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const { common } = await import(pathToFileURL(bundle).href);
const { SelectedChannelStore: SC, SelectedGuildStore: SG } = common;
let n = 0, bad = 0; const check = (name, ok, extra = "") => { n++; if (!ok) bad++; process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : "  " + extra) + "\n"); };
const send = (op, d) => { for (const f of C.gatewayInterceptors.get(C.sendKey(String(op))) ?? []) f(d); };

// CHANNEL_SELECTs dispatched, as plugins see them.
const selects = [];
const dispatch = C.dispatchFlux;
C.dispatchFlux = (type, d) => { if (type === "CHANNEL_SELECT") selects.push(d.channelId); return dispatch?.(type, d); };

// Phoenix's message fetch has already moved the selection to 100 (traffic before the pane reports),
// then the pane reports a cached guild channel before anything is known about it.
C.setSelected("100");
C.paneChannel("100");
check("first pane report: a CHANNEL_SELECT even though traffic got there first", JSON.stringify(selects) === '["100"]', JSON.stringify(selects));
check("pane: channel is selected", SC.getChannelId() === "100", SC.getChannelId());
check("pane before READY: no guild yet", SG.getGuildId() === undefined, SG.getGuildId());

// Phoenix subscribes to the guild it shows (op 37): names the guild without moving the channel.
send(37, { subscriptions: { "500": { channels: { "100": [[0, 99]] } } } });
check("op 37 for the open channel: guild filled in", SG.getGuildId() === "500", SG.getGuildId());
check("op 37: channel unchanged", SC.getChannelId() === "100", SC.getChannelId());
C.paneChannel("100");
check("the same channel reported again: no second CHANNEL_SELECT", selects.length === 1, JSON.stringify(selects));

// A subscription for another channel never moves the selection once the pane has reported.
send(37, { subscriptions: { "600": { channels: { "200": [[0, 99]] } } } });
check("op 37 for another channel: selection kept", SC.getChannelId() === "100" && SG.getGuildId() === "500", `${SC.getChannelId()} ${SG.getGuildId()}`);

// Switching to a channel the stores know: the guild comes from the channel.
C.storeFeed("GUILD_CREATE", { id: "700", name: "g", channels: [{ id: "300", type: 0, name: "c" }] });
C.paneChannel("300");
check("pane on a known channel: guild from the channel", SG.getGuildId() === "700", SG.getGuildId());

// A channel the stores learn about after the pane reported it (READY after the cached draw).
C.paneChannel("400");
check("pane on an unknown channel: no guild yet", SG.getGuildId() === undefined, SG.getGuildId());
C.storeFeed("GUILD_CREATE", { id: "800", name: "h", channels: [{ id: "400", type: 0, name: "d" }] });
check("READY/GUILD_CREATE later: guild derived", SG.getGuildId() === "800", SG.getGuildId());

// A DM has no guild.
C.storeFeed("CHANNEL_CREATE", { id: "900", type: 1, recipients: [] });
C.paneChannel("900");
check("DM: no guild", SG.getGuildId() === undefined, SG.getGuildId());

fs.rmSync(tmp, { recursive: true, force: true });
process.stdout.write(`${n - bad}/${n} passed\n`);
process.exit(bad ? 1 : 0);
