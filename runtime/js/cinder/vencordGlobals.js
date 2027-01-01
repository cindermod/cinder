// The constants that Vencord's build writes into a plugin's code, for the user's own plugins: what is true in Cinder.
import { version } from "cinder/version";
import "cinder/page";

const now = {
    IS_WEB: false, IS_EXTENSION: false, IS_USERSCRIPT: false,
    // Discord's older desktop app, which is a web page with a DiscordNative beside it, and Vencord's and Equicord's own apps
    IS_DISCORD_DESKTOP: false, IS_VESKTOP: false, IS_EQUIBOP: false,
    IS_DEV: false, IS_REPORTER: false, IS_ANTI_CRASH_TEST: false,
    // Not run from a folder with its source, and without Vencord's updater
    IS_STANDALONE: true, IS_UPDATER_DISABLED: true,
    VERSION: version,
};
// (configurable: Cinder can start a second time in one process, as some tests do)
for (const [name, value] of Object.entries(now)) Object.defineProperty(globalThis, name, { value, configurable: true });
