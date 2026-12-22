// What the runtime writes into the crash notes (docs/crash-notes.md): the plugin whose code runs now.
// What the next start makes of it is Swift: platform/ios/CrashHost crashes for real.
import { startPhone } from "./phone.mjs";
import { check, done, ok } from "./harness.mjs";

const fnv = name => [...new TextEncoder().encode(name)].reduce((h, b) => Math.imul(h ^ b, 16777619), 2166136261) >>> 0;
const LANE = 8;

{
    check("the number of a name (FNV-1a's own examples)", [fnv("a"), fnv("foobar")], [0xe40c292c, 0xbf9cf968]);
    const p = await startPhone({ plugins: ["textReplace", "unindent"] });
    const now = () => p.trail[LANE], C = p.C;
    check("nothing runs", [now(), p.trail[LANE + 2]], [0, 0]);
    const seen = [];
    const b = C.plugins.find(x => x.name === "Unindent");
    C.runAs("TextReplace", () => {
        seen.push(now());
        C.runAs("Unindent", () => seen.push(now()));
        seen.push(now());
        C.runAs(null, () => seen.push(now()));
        seen.push(now());
    });
    check("the innermost, and the outer one again", seen, [fnv("TextReplace"), fnv("Unindent"), fnv("TextReplace"), 0, fnv("TextReplace")]);
    check("nothing afterwards", now(), 0);
    try { C.runAs("Unindent", () => { throw Error("x"); }); } catch { }
    check("nor after an error", now(), 0);

    let later;
    C.runAs("TextReplace", () => { Promise.resolve().then(() => { later = now(); }); setTimeout(() => { seen.push(now()); }, 10); });
    await p.settle();
    check("what comes later is still the plugin's", later, fnv("TextReplace"));
    p.tick(20);
    check("and its timers", seen.at(-1), fnv("TextReplace"));

    b.started = true;
    let starting;
    b.stop = () => { starting = now(); };
    p.setPlugin("Unindent", false);
    check("a plugin that stops", starting, fnv("Unindent"));
    b.start = () => { starting = now() + 1; };
    p.setPlugin("Unindent", true);
    check("a plugin that starts", starting, fnv("Unindent") + 1);
    ok("only numbers of its own lane", p.trail.every((v, i) => i === LANE || v === 0));
}
{   // ---- a feature that changes Discord ----
    const p = await startPhone({ discord: {
        "a.tsx": () => ({ x: 1 }),
        "config.tsx": () => ({ SETTING_RENDERER_CONFIG: Object.freeze({ ACCOUNT: {}, ADVANCED: {} }) }),
        "lists.tsx": () => ({ createPressable: x => x, createList: x => x }),
    } });
    check("says so while it does, and only then", p.notes, ["settings.open", "", "settings.open", "", "slot.settingsFooter", ""]);
}
{   // ---- a host without them (desktop) ----
    const p = await startPhone({ plugins: ["textReplace"] });
    p.C.noteOwner = null;
    let ran = false;
    p.C.runAs("TextReplace", () => { ran = true; });
    check("nothing is written", [ran, p.trail[LANE]], [true, 0]);
}
done();
