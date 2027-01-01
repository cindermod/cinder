// What Vencord's plugins expect around them: its icons, the functions for class names and style sheets, and the constants
// that its build writes into the code. How an import of a .css file is resolved is in js_busy_test.cpp.
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const drawn = [];
const C = bootCinder({ now: () => 1000, themeColor: () => null, pluginEnabled: () => true, iconMarker: (path, svg, rgba, size, tip, name) => { drawn.push({ svg, rgba, size, name }); return "\u2009"; } });
const [icons, css, styles, sheet, messages, { Menu: menu }] = await bundle(["@components/Icons", "@utils/css", "@api/Styles", "cinder/styleSheet", "@api/MessageDecorations", "@webpack/common"], { imports: [...BOOT_IMPORTS, "cinder/vencordGlobals"] });
const { h } = C;
const draw = element => {
    drawn.length = 0;
    messages.addMessageDecoration("test", () => element);
    C.messageDecoration(JSON.stringify({ id: "1", channel_id: "2", author: { id: "3" } }));
    messages.removeMessageDecoration("test");
    return drawn[0];
};

// What is wrong with the source of an icon, or "". ARGS: how many numbers each command of a path takes.
const ARGS = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
function wrong(svg) {
    const root = /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"((?: [\w-]+="[^"<>]*")*)>((?:<path(?: [\w-]+="[^"<>]*")+><\/path>)+)<\/svg>$/.exec(svg);
    if (!root) return "no <svg> with paths in it";
    if (!/ viewBox="-?\d+ -?\d+ \d+ \d+"/.test(root[1])) return "no viewBox";
    for (const [, d] of root[2].matchAll(/ d="([^"]*)"/g)) {
        if (!/^[Mm]/.test(d)) return "a path that starts nowhere";
        const parts = d.match(/[a-z][^a-z]*/gi);
        if (parts.join("") !== d) return "a path with something else in it";
        for (const part of parts) {
            const need = ARGS[part[0].toUpperCase()];
            if (need === undefined) return `the command ${part[0]}`;
            // (an arc's two flags may stand without a space before the next number)
            const text = part.slice(1), N = "[\\s,]*[-+]?(?:\\d+\\.?\\d*|\\.\\d+)", F = "[\\s,]*[01]";
            const one = need === 7 ? N.repeat(3) + F.repeat(2) + N.repeat(2) : N.repeat(need);
            if (!new RegExp(need ? `^(?:${one})+\\s*$` : "^\\s*$").test(text)) return `the numbers of ${part.slice(0, 40)}`;
        }
    }
    if ((root[2].match(/ (fill|stroke)="#000"/g) ?? []).length !== root[2].match(/<path/g).length) return "a path without a colour";
    return "";
}
check("the check of the icons finds mistakes", ["<svg></svg>", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M1 2L3" fill="#000"></path></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M1 2a1 1 0 010 2Z" fill="#000"></path></svg>'].map(wrong), ["no <svg> with paths in it", "the numbers of L3", ""]);

const all = Object.entries(icons).filter(([, v]) => typeof v === "function");
ok("there are icons", all.length > 70, all.length);
check("every icon is drawn as valid SVG", all.map(([n, Icon]) => [n, wrong(draw(h(Icon, {}))?.svg ?? "")]).filter(e => e[1]), []);
check("24 pixels, but for one of Equicord's", all.map(([n, Icon]) => [n, draw(h(Icon, {})).size]).filter(e => e[1] !== 24), [["WarningIcon", 32]]);
check("a size and a colour of the plugin's", (({ rgba, size }) => [rgba.toString(16), size])(draw(h(icons.CopyIcon, { width: 16, height: 16, color: "#ff0000" }))), ["ff0000ff", 16]);
check("... also on one made of lines", draw(h(icons.HistoryIcon, { color: "#ff0000" })).rgba.toString(16), "ff0000ff");
check("the crown of a server's owner has its own colour", draw(h(icons.OwnerCrownIcon, {})).name, "status-warning");
ok("the field an icon is drawn in stays its own", draw(h(icons.PlusIcon, { viewBox: "0 0 1 1" })).svg.includes('viewBox="0 0 18 18"'));
check("a shape with a hole keeps it, one without is filled", [icons.InfoIcon, icons.UserIcon].map(Icon => (draw(h(Icon, {})).svg.match(/ fill-rule="[^"]*"/g) ?? []).map(r => r.trim())), [['fill-rule="evenodd"'], []]);
C.definePlugin({ name: "MenuOfTest", authors: [], contextMenus: { "guild-context"(children) {
    for (const name of ["InfoIcon", "TrashIcon", "BackupRestoreIcon"]) children.push(h(menu.MenuItem, { id: name, label: name, icon: icons[name] }));
} } });
C.sync();
check("in a menu Discord's own icon stands for them, where it has one", JSON.parse(C.navMenu("guild-context", "10")).filter(i => i.plugin === "MenuOfTest").map(i => i.icon), ["CircleInformation", "Trash", ""]);
check("the names of Discord's icons for menus", all.map(([, i]) => i.cinderIcon).filter(n => n !== undefined && !/^[A-Z][A-Za-z]+$/.test(n)), []);
check("DiscordIconSizes", icons.DiscordIconSizes, { xxs: 12, xs: 16, sm: 18, md: 24, lg: 32, refresh_sm: 20 });

const cl = css.classNameFactory("x-");
check("class names", [cl("a"), cl("a", ["b", "a"], { c: 1, d: 0 }, null, false, 0, ""), cl(), css.classNameFactory()("a", "b")], ["x-a", "x-a x-b x-c", "", "a b"]);
check("as a selector", [css.classNameToSelector("a b"), css.classNameToSelector("a b", "x-")], [".a.b", ".x-a.x-b"]);
const style = css.createAndAppendStyle("my-style", styles.managedStyleRootNode);
style.textContent = "a { color: red }";
style.remove();
check("a style sheet can be written", [style.id, style.textContent], ["my-style", "a { color: red }"]);
check("a style sheet is never on", [styles.enableStyle(sheet.default), styles.isStyleEnabled(sheet.default), styles.toggleStyle(sheet.default), styles.disableStyle(sheet.default)], [false, false, false, false]);
ok("@api/Styles has the class names too", styles.classNameFactory === css.classNameFactory);

const names = ["IS_WEB", "IS_EXTENSION", "IS_USERSCRIPT", "IS_DISCORD_DESKTOP", "IS_VESKTOP", "IS_EQUIBOP", "IS_DEV", "IS_REPORTER", "IS_ANTI_CRASH_TEST", "IS_STANDALONE", "IS_UPDATER_DISABLED", "VERSION"];
check("the constants", names.map(n => globalThis[n]), [...Array(9).fill(false), true, true, "0.0.0-test"]);
let kept = false;
try { globalThis.IS_WEB = true; } catch { kept = true; }
ok("... stay as they are", kept && globalThis.IS_WEB === false);
done();
