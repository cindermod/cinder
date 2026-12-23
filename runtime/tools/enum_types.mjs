// Writes types/@vencord/discord-types/enums.d.ts from js/@vencord/discord-types/enums.js (test/types_test.mjs
// checks that it was run). The enums are plain numbers and texts, so what they are is all there is to declare.
import { writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const at = "@vencord/discord-types/enums";

export async function enumTypes() {
    const enums = await import(pathToFileURL(path.join(root, "js", `${at}.js`)).href);
    const name = k => /^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k);
    const one = ([type, values]) => `export declare enum ${type} {\n` + Object.entries(values)
        .filter(([k]) => !/^-?\d+$/.test(k))   // (an enum of numbers has its names by number too)
        .map(([k, v]) => `    ${name(k)} = ${JSON.stringify(v)},\n`).join("") + "}\n";
    return "// From @vencord/discord-types (Vencord's packages/discord-types, https://github.com/Vendicated/Vencord),\n"
        + "// licensed under the GNU LGPL v3 or later; see THIRD_PARTY_NOTICES.md.\n// SPDX-License-Identifier: LGPL-3.0-or-later\n"
        + `// Made by tools/enum_types.mjs from js/${at}.js. Do not edit.\n`
        + Object.entries(enums).map(one).join("");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
    writeFileSync(path.join(root, "types", `${at}.d.ts`), await enumTypes());
