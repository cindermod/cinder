// Test the entire route from the user's context menu to a fake clipboard.
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const copies = [];
let enabled = true;
const C = bootCinder({
    pluginEnabled: () => enabled,
    copy: text => { copies.push(text); return true; }
});
const { default: plugin } = await bundle("plugins/copyUserMention", { imports: BOOT_IMPORTS });
C.sync();

const menu = (id, guild = "") => JSON.parse(C.navMenu("user-context", id, guild));
const pick = item => C.menuAction(item.plugin, "user-context|" + item.id);
const [item] = menu("1234567890123456789", "20");
check("user menu item", [item.plugin, item.label, item.icon, item.disabled], ["CopyUserMention", "Copy User Mention", "Copy", false]);
check("opening the menu copies nothing", copies, []);
pick(item);
check("copies the exact ID even above Number.MAX_SAFE_INTEGER", copies, ["<@1234567890123456789>"]);
pick(menu("42")[0]);
check("the next user outside the server", copies, ["<@1234567890123456789>", "<@42>"]);
check("no channel menu item", JSON.parse(C.navMenu("channel-context", "10", "20")), []);
const rows = [];
for (const user of [null, {}]) plugin.contextMenus["user-context"](rows, { user });
check("no invalid mention for a missing user or ID", rows, []);
enabled = false;
C.sync();
check("switching the plugin off removes its item", menu("42"), []);
enabled = true;
C.sync();
check("switching on restores one item", menu("42").length, 1);
done();
