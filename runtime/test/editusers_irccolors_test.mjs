// Node test: EditUsers and IrcColors together: a colour of your own for somebody wins over the generated one, and neither
// makes Cinder ask about other painted text. Run: node runtime/test/editusers_irccolors_test.mjs
import { bootCinder, bundle, check, done } from "./harness.mjs";

const C = bootCinder({ pluginEnabled: () => true, settingGet: (p, k) => `${p}.${k}` === "EditUsers.users" ? JSON.stringify({ 2: { usernameColor: "ff0000" } }) : undefined });
await bundle(["plugins/editUsers/index.tsx", "plugins/ircColors/index.ts"]);   // (the order of the folders, as in a build)
C.sync();
const color = id => C.rowColor("5", id, "Alice", "");
check("the colour picked for 2, a generated one for 3", [color("2"), Number(color("3")) > 0 && color("3") !== color("2")], [String(0xff0000), true]);
check("no other text is asked about", JSON.parse(C.userColorTexts()), { headers: [] });
done();
