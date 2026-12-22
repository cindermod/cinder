// One replay run, inside the sandbox:  node run.mjs <kit> <out> [starts]
// Before the first line that changes anything, assertSealed() ends it on every machine but a Windows Sandbox without a network.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { assertSealed, watchSeal } from "../seal.mjs";
import { PretendDiscord } from "../discord.mjs";
import { Checks, LogTail } from "../check.mjs";
import { Desk } from "./desk.mjs";
import * as build5 from "../build5.mjs";

assertSealed();

const [kit, out, starts = "10"] = process.argv.slice(2);
const home = process.env.USERPROFILE, cinder = path.join(process.env.LOCALAPPDATA, "Cinder"), app = path.join(home, "phx");
fs.mkdirSync(out, { recursive: true });
const print = text => { console.log(text); fs.appendFileSync(path.join(out, "run.txt"), text + "\n"); };

let desk;
const end = (code, why) => { desk?.kill(); print(why); process.exit(code); };
process.on("uncaughtException", e => end(1, `stopped: ${e.stack}`));   // so a failed setup is in run.txt too
const discord = new PretendDiscord({ log: print, onAlarm: why => end(3, `stopped: ${why}`) });
watchSeal(why => end(3, `stopped: ${why}`));
const port = await discord.listen();

// This sandbox, and only it, trusts the CA made a moment ago in this process; its key is never written.
const ca = path.join(home, "replay-ca.pem");
fs.writeFileSync(ca, discord.authority.ca);
execFileSync("certutil.exe", ["-f", "-addstore", "Root", ca]);
// Windows' own proxy setting, which Discord and Cinder both follow.
const internet = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";
execFileSync("reg.exe", ["add", internet, "/v", "ProxyServer", "/t", "REG_SZ", "/d", `127.0.0.1:${port}`, "/f"]);
execFileSync("reg.exe", ["add", internet, "/v", "ProxyEnable", "/t", "REG_DWORD", "/d", "1", "/f"]);

fs.cpSync(path.join(kit, "app"), app, { recursive: true });
fs.cpSync(path.join(kit, "cinder"), cinder, { recursive: true });
fs.copyFileSync(path.join(kit, "replay", "probe.js"), path.join(cinder, "userplugins", "ReplayProbe.js"));

const log = new LogTail(path.join(cinder, "vpcore.log"));
desk = new Desk({ exe: path.join(app, "Discord.exe"), cinder, out, discord, log });
await desk.settings(Object.fromEntries(build5.plugins.map(p => [p, { enabled: true }])));

const checks = new Checks({ discord, log, desk, print });
let failed = "";
try {
    print(`the pretend Discord listens on 127.0.0.1:${port}`);
    await desk.start();
    print("signed in");
    await build5.run(checks, { starts: Number(starts) });
} catch (e) { failed = `the run stopped: ${e.message}`; print(failed); await desk.shot("where-it-stopped").catch(() => { }); }

fs.writeFileSync(path.join(out, "result.json"), JSON.stringify({ failed, ...checks.summary() }, null, 2));
fs.writeFileSync(path.join(out, "requests.json"), JSON.stringify({ requests: discord.requests, gateway: discord.sent }, null, 1));
await desk.stop().catch(() => { });
for (const [from, to] of [[path.join(cinder, "vpcore.log"), "vpcore.log"], [path.join(process.env.LOCALAPPDATA, "DiscordPhoenix", "logs", "libdiscord.log"), "libdiscord.log"]])
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(out, to));
end(failed || checks.results.some(r => r.verdict === "FAIL") ? 1 : 0, "done");
