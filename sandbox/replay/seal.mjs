// The lock around the pretend Discord. Everything that could put a login on the internet, or change
// this machine, first asks here. All of this has to be true:
//   - the machine is thrown away or set back afterwards: Windows Sandbox (its account has a fixed
//     name), or the test VM, whose set-up wrote MARKER with this machine's own name in it, so that a copy
//     of that file means nothing on another machine, or the Linux sandbox (guest/linux/enter.sh), which has a
//     name and a file of its own as well,
//   - it has no network at all: no address but loopback,
//   - at the start, nobody has ever signed in to a Discord on it.
// So a wrong .wsb file, a run on a PC, a VM whose cable is in, or a network that comes up later all end the run.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const MARKER = "C:\\ProgramData\\cinder-test\\disposable-vm.json";
export const PURPOSE = "cinder replay, disposable";
// The Linux sandbox: a file in its own /run, its machine name, and the kernel's list of its interfaces.
export const LINUX = { marker: "/run/cinder-replay.json", machine: "cinder-replay" };

function readMarker(platform) {
    try { return JSON.parse(fs.readFileSync(platform === "linux" ? LINUX.marker : MARKER, "utf8").replace(/^\uFEFF/, "")); } catch { return null; }
}
// Every interface the kernel has, up or down (os.networkInterfaces() leaves out what has no address).
function readDevices(platform) {
    if (platform !== "linux") return [];
    return fs.readFileSync("/proc/net/dev", "utf8").split("\n").slice(2).map(l => l.split(":")[0].trim()).filter(Boolean);
}

export function whyNotSealed({ user = os.userInfo().username, machine = os.hostname(), platform = process.platform, marker = readMarker(platform), interfaces = os.networkInterfaces(), devices = readDevices(platform) } = {}) {
    const vm = marker?.purpose === PURPOSE && typeof marker.machine === "string" && marker.machine !== "" && marker.machine.toLowerCase() === machine.toLowerCase();
    if (platform === "linux") {
        if (!vm || machine !== LINUX.machine) return "this is not the Linux sandbox (guest/linux/enter.sh)";
        const net = devices.find(d => d !== "lo");
        if (net) return `the sandbox has a network (${net})`;
    } else if (platform !== "win32" || !(user === "WDAGUtilityAccount" || vm)) return "this is neither the Windows Sandbox nor the test VM";
    for (const [name, list] of Object.entries(interfaces))
        for (const a of list ?? [])
            if (!a.internal) return `the machine has a network (${name})`;
    return "";
}

// Folders in which a Discord keeps its login, of every user. Only their names are looked at, never what is in them.
const DATA = [...["Roaming/discord", "Roaming/discordptb", "Roaming/discordcanary", "Roaming/DiscordPhoenix", "Roaming/DiscordPhoenixPTB", "Roaming/DiscordPhoenixCanary",
    "Local/DiscordPhoenix", "Local/DiscordPhoenixPTB", "Local/DiscordPhoenixCanary"].map(d => `AppData/${d}`),
    ".config/discord", ".config/discordptb", ".config/discordcanary", ".local/share/discord-phoenix", ".cache/discord-phoenix"];
export function whyNotFresh(users = process.platform === "linux" ? "/home" : "C:\\Users") {
    for (const u of fs.readdirSync(users))
        for (const d of DATA)
            if (fs.existsSync(path.join(users, u, d))) return `a Discord has been used here (${d}); start from the checkpoint without one`;
    return "";
}

const refuse = why => { if (why) throw new Error(`refused: ${why}. Nothing was started or changed.`); };
export const assertSealed = state => refuse(whyNotSealed(state));
export const assertFresh = users => refuse(whyNotFresh(users));

// Looks again all the time; onBroken(why) once if a network appears.
export function watchSeal(onBroken, { every = 500, look = whyNotSealed } = {}) {
    const timer = setInterval(() => {
        const why = look();
        if (!why) return;
        clearInterval(timer);
        onBroken(why);
    }, every);
    return () => clearInterval(timer);
}
