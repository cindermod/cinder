// One replay run, inside the test machine:  node run.mjs <kit> <results>
// Before the first line that changes anything, the lock (seal.mjs) ends it on every machine but a
// disposable one without a network and without a Discord login.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { assertFresh, assertSealed, watchSeal } from "../seal.mjs";
import { PretendDiscord } from "../discord.mjs";
import { Checks, cinderLog } from "../check.mjs";
import { Desk } from "./desk.mjs";
import { allowAll } from "./userplugins.mjs";
import * as build5 from "../build5.mjs";

assertSealed();
assertFresh();

const [kit, out] = process.argv.slice(2);
const home = process.env.USERPROFILE, local = process.env.LOCALAPPDATA, cinder = path.join(local, "Cinder"), app = path.join(home, "phx");
fs.mkdirSync(out, { recursive: true });
const add = (file, text) => fs.appendFileSync(path.join(out, file), text + "\n");
const print = text => { console.log(text); add("run.txt", text); };
const { only } = JSON.parse(fs.readFileSync(path.join(kit, "run.json"), "utf8"));

const end = (code, why) => {
    // Cinder.exe first: while it still patches it would start Discord after the run, with nobody watching.
    for (const exe of ["Cinder.exe", "Discord.exe"]) try { execFileSync("taskkill.exe", ["/F", "/IM", exe], { stdio: "ignore" }); } catch { /* none runs */ }
    print(why);
    add("done.txt", String(code));
    process.exit(code);
};
process.on("uncaughtException", e => end(1, `stopped: ${e.stack}`));   // so a failed setup is in run.txt too
// Everything the client sends is written down at once, so it is there after a crash as well.
const discord = new PretendDiscord({ log: print, onAlarm: why => end(3, `stopped: ${why}`), onRecord: (kind, record) => add(`${kind}.jsonl`, JSON.stringify(record)) });
watchSeal(why => end(3, `stopped: ${why}`));
const port = await discord.listen();

// This machine, and only until it is thrown away or set back, trusts the CA made a moment ago in this process; its key is never written.
const ca = path.join(home, "replay-ca.pem");
fs.writeFileSync(ca, discord.authority.ca);
execFileSync("certutil.exe", ["-f", "-addstore", "Root", ca]);
// Windows' own proxy setting, which Discord and Cinder both follow.
const internet = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";
execFileSync("reg.exe", ["add", internet, "/v", "ProxyServer", "/t", "REG_SZ", "/d", `127.0.0.1:${port}`, "/f"]);
execFileSync("reg.exe", ["add", internet, "/v", "ProxyEnable", "/t", "REG_DWORD", "/d", "1", "/f"]);

const installed = path.join(cinder, "app", "Cinder.exe"), launcher = fs.existsSync(installed) ? installed : undefined;
if (!launcher) fs.cpSync(path.join(kit, "app"), app, { recursive: true });
fs.mkdirSync(path.join(cinder, "userplugins"), { recursive: true });
fs.cpSync(path.join(kit, "userplugins"), path.join(cinder, "userplugins"), { recursive: true });
fs.writeFileSync(path.join(cinder, "user-plugins.json"), allowAll(path.join(cinder, "userplugins")));

const log = cinderLog(cinder);
const desk = new Desk({ exe: path.join(app, "Discord.exe"), launcher, cinder, out, discord, log });
await desk.settings(Object.fromEntries(build5.plugins.map(p => [p, { enabled: true }])));

const checks = new Checks({ discord, log, desk, print });
let failed = "";
try {
    print(`the pretend Discord listens on 127.0.0.1:${port}; the client is started ${launcher ? "with the installed Cinder.exe" : "directly, from the kit"}`);
    await desk.start({ ms: 20 * 60e3 });   // the installed Cinder may have to patch Discord first
    print("signed in");
    await build5.run(checks, { only });
} catch (e) { failed = `the run stopped: ${e.message}`; print(failed); await desk.screen("where-it-stopped").catch(() => { }); }

fs.writeFileSync(path.join(out, "result.json"), JSON.stringify({ failed, ...checks.summary() }, null, 2));
await desk.stop().catch(() => { });
for (const from of [log.file, path.join(cinder, "launcher.log"), path.join(local, "DiscordPhoenix", "logs", "libdiscord.log")])
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(out, path.basename(from)));
end(failed || checks.results.some(r => r.verdict === "FAIL") ? 1 : 0, "done");
