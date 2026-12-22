// Keeps the node tests inside a temporary folder of their own: Node's permission model refuses every
// write, move and delete outside it, and the home, app data and temporary folders of the environment
// point into it. Used by run_all.mjs (one folder for all tests) and keep_in_folder.mjs (one test).
// Not covered: what other programs do that a test starts (esbuild, a compiler). They get the same
// environment.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function makeFolder() {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "cinder-js-tests-")));
    const home = path.join(root, "home"), tmp = path.join(root, "tmp");
    const env = {
        HOME: home, USERPROFILE: home,
        LOCALAPPDATA: path.join(home, "AppData", "Local"), APPDATA: path.join(home, "AppData", "Roaming"),
        TEMP: tmp, TMP: tmp, TMPDIR: tmp,
    };
    for (const d of Object.values(env)) fs.mkdirSync(d, { recursive: true });
    const flags = ["--permission", "--allow-fs-read=*", `--allow-fs-write=${root}`, "--allow-child-process", "--allow-worker",
        "--disable-warning=SecurityWarning", "--disable-warning=ExperimentalWarning"];   // (they warn about the flags themselves)
    if (process.allowedNodeEnvironmentFlags.has("--allow-net")) flags.push("--allow-net");   // (Node 25 and later ask for it)
    return {
        flags,
        env: { ...process.env, ...env },
        remove() { fs.rmSync(root, { recursive: true, maxRetries: 5 }); },
    };
}
