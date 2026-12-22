// The lock around the pretend Discord. Everything that could put a made-up login on the internet, or
// change this machine, first asks here. Two things have to be true at the same time:
//   - this is a Windows Sandbox (its account has a fixed name), which is thrown away afterwards,
//   - the machine has no network at all: no address but loopback (<Networking>Disable</Networking>).
// So a wrong .wsb file, a run on the PC itself or a network that comes up later all end the run.
import os from "node:os";

export function whyNotSealed({ user = os.userInfo().username, interfaces = os.networkInterfaces(), platform = process.platform } = {}) {
    if (platform !== "win32" || user !== "WDAGUtilityAccount") return "this is not the Windows Sandbox";
    for (const [name, list] of Object.entries(interfaces))
        for (const a of list ?? [])
            if (!a.internal) return `the sandbox has a network (${name})`;
    return "";
}

export function assertSealed(state) {
    const why = whyNotSealed(state);
    if (why) throw new Error(`refused: ${why}. Nothing was started or changed.`);
}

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
