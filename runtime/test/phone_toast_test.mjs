// Toasts on the phone (runtime/host/*/toast.js), from a plugin's normal file.
import { startPhone } from "./phone.mjs";
import { makeDiscord } from "./phone_discord.mjs";
import { check, done } from "./harness.mjs";

const SHARED = "../discord_common/js/packages/design/components/Toast/toastUtils.shared.tsx";
{
    const d = makeDiscord();
    const p = await startPhone({ discord: d.files });
    const { showToast, Toasts } = p.shim("@webpack/common");
    check("ready", p.state("toast"), "yes");
    showToast("one", Toasts.Type.MESSAGE); showToast("two", Toasts.Type.SUCCESS); showToast("three", Toasts.Type.FAILURE);
    await p.settle();
    check("with Discord's own text and kinds", d.log, [["toast", "one", "default"], ["toast", "two", "success"], ["toast", "three", "critical"]]);
    check("nothing failed", p.failed, []);
}
{   // ---- a Discord without it ----
    const d = makeDiscord({ without: [SHARED] });
    const p = await startPhone({ discord: { ...d.files, ...Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`m${i}.tsx`, () => ({ i })])) } });
    p.discord.fire(60000);
    check("missing", p.state("toast"), "missing");
    check("answers false", globalThis.__native.toast("x"), false);
}
{   // ---- Discord's function fails ----
    const d = makeDiscord();
    const p = await startPhone({ discord: { ...d.files, [SHARED]: () => ({ showToast() { throw Error("broken"); } }) } });
    globalThis.__native.toast("private text");
    await p.settle();
    check("reported without the text", p.failed, ["toast show: broken"]);
}
done();
