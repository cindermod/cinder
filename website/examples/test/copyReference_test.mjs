import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

let copied;
const C = bootCinder({
    pluginEnabled: () => true,
    copy: text => { copied = text; }
});
await bundle("plugins/copyReference/index.tsx", { imports: BOOT_IMPORTS });
C.sync();

const data = { id: "50", channel_id: "10", author: { id: "7" }, content: "" };
const menu = JSON.parse(C.messageMenu("CopyReference", JSON.stringify(data)));
const item = menu.add.find(row => row.label === "Copy reference");
check("action available", !!item, true);
check("opening the menu does not copy", copied, undefined);
C.menuAction("CopyReference", item.id);
check("copied after click", copied, "10/50");
done();
