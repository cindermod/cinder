#!/usr/bin/env node
// Looks for private details in what is about to be shared: added lines, file names and commit messages. See CONTRIBUTING.md.
//
//   node tools/private-check.mjs --staged [--message FILE]     what is staged, and the message (commit-msg hook)
//   node tools/private-check.mjs --range origin/main..HEAD     the commits of a branch
//   node tools/private-check.mjs --message FILE                only a text: a merge's message, a pull request's description
//
// Exits 1 and names each place. Values are never printed whole. It finds the common slips only; a line that is fine on
// purpose gets the words "private-check: ok" with a reason.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const EXAMPLE_USERS = /^(you|user|users|username|name|me|alice|bob|public|default|runner\w*|test\w*|private\w*|example\w*|someone|<.*|%.*|\$.*|\{.*|\.\.\.|x+|\*)$/i;
const EXAMPLE_HOSTS = /(^|\.)(example\.(com|org|net)|example|invalid|test|localhost|users\.noreply\.github\.com|noreply\.github\.com|anthropic\.com)$/i;

// Ids in examples are easy to recognise: few different digits, or a long run of zeros.
const madeUpId = id => new Set(id).size <= 4 || /0{6,}|123456789/.test(id);
const documentation = ip => /^(127\.|0\.|255\.|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.)/.test(ip);

export const RULES = [
    ["a user's folder", /(?:[A-Za-z]:[\\/]+Users[\\/]+|\/home\/|\/Users\/)([^\\/\s"'`:;,)]+)/g, m => !EXAMPLE_USERS.test(m[1])],
    ["a mail address", /\b[\w.+-]+@([\w-]+(?:\.[\w-]+)+)\b/g, m => !EXAMPLE_HOSTS.test(m[1]) && !/^\d/.test(m[1])],
    ["a Discord id", /(?<![\w.])(\d{17,20})(?![\w.])/g, m => !madeUpId(m[1])],
    ["a private address", /(?<![\w.])((?:10|100|172|192)(?:\.\d{1,3}){3})(?![\w.])/g,
        m => !documentation(m[1]) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(m[1])],
    ["a Discord token", /\b(?:mfa\.[\w-]{20,}|[MNO][\w-]{23,27}\.[\w-]{6}\.[\w-]{27,})\b/g, () => true],
    ["a private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/g, () => true],
    ["a webhook", /discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]{20,}/g, () => true],
    ["a link to an AI session", /claude\.ai\/(?:code\/|chat\/|share\/)?session[\w-]*/g, () => true],
];

// Lines that AI tools add about themselves. People as co-authors are fine.
const AI = String.raw`(?:claude|anthropic|chatgpt|gpt-?\d|openai|codex|copilot|gemini|cursor|devin|aider)`;
const ATTRIBUTION = [
    new RegExp(String.raw`^\W*[\w-]+-by\s*:.*\b${AI}\b`, "i"),
    new RegExp(String.raw`^\W*${AI}[\w ]*-(?:session|chat|thread|conversation|run|task)(?:-\w+)?\s*:`, "i"),
    new RegExp(String.raw`\b(?:generated|written|created|made|authored)\s+(?:with|by|using)\s+\W*${AI}\b`, "i"),
];

/** Whether a line of a message credits an AI tool or links to its session. */
export const isAttribution = line => !line.includes("private-check: ok") && ATTRIBUTION.some(p => p.test(line));

const short = text => text.length > 8 ? text.slice(0, 4) + "..." : text.slice(0, 2) + "...";

/** Every private detail in one line of text: [{ what, shown }]. */
export function findPrivate(line) {
    if (line.includes("private-check: ok")) return [];
    const found = [];
    for (const [what, pattern, counts] of RULES) for (const m of line.matchAll(pattern)) if (counts(m)) found.push({ what, shown: short(m[1] ?? m[0]) });
    return found;
}

/** The same for a diff: only what it adds, with the file and the line. */
export function findInDiff(diff) {
    const found = [];
    let file = "", line = 0, header = true;
    for (const row of diff.split(/\r?\n/)) {
        if (row.startsWith("diff --git ")) { header = true; continue; }
        if (header && row.startsWith("+++ ")) {
            file = row.slice(4).replace(/^b\//, "");
            if (file !== "/dev/null") for (const f of findPrivate("/" + file)) found.push({ ...f, where: "the file name " + file });
            continue;
        }
        const hunk = /^@@ -\S+ \+(\d+)/.exec(row);
        if (hunk) { header = false; line = Number(hunk[1]); continue; }
        if (header) continue;
        if (row.startsWith("+")) for (const f of findPrivate(row.slice(1))) found.push({ ...f, where: `${file}:${line}` });
        if (!row.startsWith("-") && !row.startsWith("\\")) line++;
    }
    return found;
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 29 });

/** The same for a message or a description, and the lines AI tools add there. A line that starts with "# " is git's own comment. */
export const findInText = (text, where) => text.split(/\r?\n/).filter(l => !/^#(\s|$)/.test(l)).flatMap(l => [
    ...(isAttribution(l) ? [{ what: "a line an AI tool added about itself", shown: short(l.trim()), where }] : []),
    ...(/^(Co-authored-by|Signed-off-by):/i.test(l) ? [] : findPrivate(l)).map(f => ({ ...f, where })),
]);

function main(args) {
    const value = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
    const range = value("--range"), message = value("--message");
    let found = [];
    if (range) {
        found = findInDiff(git("diff", "--no-color", "--no-ext-diff", range.includes("...") ? range : range.replace("..", "...")));
        for (const sha of git("rev-list", range).split("\n").filter(Boolean))
            found.push(...findInText(git("show", "-s", "--format=%B", sha), "the message of " + sha.slice(0, 10)));
    } else if (args.includes("--staged")) {
        found = findInDiff(git("diff", "--cached", "--no-color", "--no-ext-diff"));
        if (message) found.push(...findInText(fs.readFileSync(message, "utf8"), "the commit message"));
    } else if (message) {
        found = findInText(fs.readFileSync(message, "utf8"), "the text");
    } else {
        console.error("Usage: node tools/private-check.mjs --staged [--message FILE] | --range A..B | --message FILE");
        return 2;
    }
    if (!found.length) return 0;
    console.error("This doesn't belong here. Leave it out, or use a made-up example (CONTRIBUTING.md, \"Nothing private\" and \"No AI lines\"):");
    for (const f of found.slice(0, 40)) console.error(`  ${f.where}: ${f.what} (${f.shown})`);
    if (found.length > 40) console.error(`  and ${found.length - 40} more`);
    return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
