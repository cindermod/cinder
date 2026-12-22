// Keep the tutorial and its generated reference in the regular JS suite.
import "./keep_in_folder.mjs";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const generator = fileURLToPath(new URL("../../docs/portable-plugin/features.mjs", import.meta.url));
execFileSync(process.execPath, [generator, "--check"], { stdio: "inherit" });
if (existsSync(new URL("./phone.mjs", import.meta.url))) {
    const phone = fileURLToPath(new URL("../../docs/portable-plugin/phone_test.mjs", import.meta.url));
    execFileSync(process.execPath, ["--import", new URL("./quickjs_env.mjs", import.meta.url).href, phone], { stdio: "inherit" });
}
// The example ends the process with the assertion summary. Run it last.
await import("../../docs/portable-plugin/example_test.mjs");
