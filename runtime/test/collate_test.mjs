// Node test: Cinder's localeCompare (js/cinder/collate.js) sorts names the way Chromium's ICU
// collation does. Node has the same ICU, so Intl.Collator("en") is the reference.
// Run: node test/collate_test.mjs
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { compare, Collator } = await import(pathToFileURL(path.join(R, "js/cinder/collate.js")).href);

let failed = 0;
const check = (what, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`}`);
};

// Made-up server names, as ExpressionManager's clone dialog would list them.
const servers = ["Quartz Lab", "maple corner", "~/attic/shelf", "Binary: Workshop", "LANTERN", "La tortuga verde",
    "Otto's Garden", "PixelART Help Desk", "Some Quiet Afternoon", "apple", "Apple", "Äpple", "zebra", "Zebra",
    "1st server", "10 things", "2 things", "_under", " space", "émile", "Emile", "emile", "ångström", "Ångström"];
const icu = new Intl.Collator("en");
check("server names sort like ICU", [...servers].sort(compare), [...servers].sort(icu.compare));
check("maple corner sorts before Quartz Lab", compare("maple corner", "Quartz Lab"), -1);

// numeric: digit runs by value
const items = ["item 10", "item 2", "item 1", "Item 3", "item 02"];
const icuNum = new Intl.Collator("en", { numeric: true });
check("numeric option", [...items].sort((a, b) => compare(a, b, { numeric: true })), [...items].sort(icuNum.compare));

// sensitivity
for (const sensitivity of ["base", "accent", "case", "variant"]) {
    const ref = new Intl.Collator("en", { sensitivity });
    const pairs = [["a", "A"], ["a", "á"], ["a", "b"], ["résumé", "Resume"], ["abc", "ABC"], ["x", "x"]];
    check(`sensitivity ${sensitivity}`, pairs.map(([a, b]) => compare(a, b, { sensitivity })), pairs.map(([a, b]) => Math.sign(ref.compare(a, b))));
}

check("Collator class", ["b", "A", "a"].sort(new Collator("en").compare), ["a", "A", "b"]);

if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log("all passed");
