#!/usr/bin/env node
// Checks commit titles (and PR titles) against Cinder's style: Conventional Commits, plus
// "plugin(PluginName): ..." for plugin work. See CONTRIBUTING.md.
//
//   node tools/commit-title.mjs "fix(mac): keep the symbol map"     check one title
//   node tools/commit-title.mjs --file .git/COMMIT_EDITMSG           check a message file (commit-msg hook)
//   node tools/commit-title.mjs --range origin/main..HEAD            check every commit in a range (not its merges)
//
// Exits 1 and prints what is wrong when a title does not match.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findPrivate, isAttribution } from "./private-check.mjs";

// The Conventional Commits types (as in @commitlint/config-conventional), plus Cinder's "plugin".
// Older commits used "plugins"; tools/version.py still counts those, but new titles use "plugin".
export const TYPES = ["feat", "fix", "docs", "style", "refactor", "perf", "test", "build", "ci", "chore", "revert", "plugin"];
const MAX_LENGTH = 100;

// Plugin names as plugins declare them (definePlugin's name), for a hint on a misspelt scope.
function pluginNames() {
    const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "runtime", "plugins");
    const names = new Set();
    names.declared = new Set();   // found inside definePlugin({ ... }): only these may be lowercase
    let dirs = [];
    try { dirs = fs.readdirSync(root); } catch { return names; }
    for (const d of dirs) {
        for (const f of ["index.ts", "index.tsx", "index.js", "index.jsx"]) {
            let text;
            try { text = fs.readFileSync(path.join(root, d, f), "utf8"); } catch { continue; }
            // The name definePlugin declares; earlier name: keys (command options, settings) are not it.
            const at = text.search(/\bdefinePlugin\s*\(\s*\{/);
            const m = (at >= 0 ? text.slice(at) : text).match(/\bname:\s*["'`]([^"'`]+)["'`]/);
            if (m) names.add(m[1]);
            if (m && at >= 0) names.declared.add(m[1]);
            break;
        }
    }
    return names;
}

// Titles git or GitHub write themselves, left as they are.
function exempt(title) {
    return /^Merge (pull request|branch|remote-tracking branch|tag|commit) /.test(title)
        || /^Revert ".*"$/.test(title)
        || /^(fixup|squash|amend)! /.test(title);
}

// Returns a list of problems (empty when the title is fine) and warnings.
export function checkTitle(title, known = null) {
    const problems = [], warnings = [];
    if (exempt(title)) return { problems, warnings };
    const m = title.match(/^([a-z]+)(?:\(([^()]*)\))?(!)?: (.*)$/);
    if (!m) {
        problems.push('not "type(scope): subject" or "type: subject"');
        return { problems, warnings };
    }
    const [, type, scope, , subject] = m;
    if (type === "plugins") problems.push('the type is "plugin" (singular): "plugin(PluginName): ..."');
    else if (!TYPES.includes(type)) problems.push(`unknown type "${type}" (one of: ${TYPES.join(", ")})`);
    if (type === "plugins") return { problems, warnings };
    if (scope !== undefined && !scope.trim()) problems.push("empty scope: leave out the parentheses");
    if (type === "plugin") {
        if (scope === undefined) problems.push('plugin needs the plugin\'s name: "plugin(PluginName): ..."');
        else {
            const names = scope.split(",").map(s => s.trim());
            for (const n of names) {
                // PascalCase, or a name a plugin declares as it is (petpet, iLoveSpam).
                if (!/^[A-Z][A-Za-z0-9]*$/.test(n) && !(known?.declared?.has(n) && /^[A-Za-z][A-Za-z0-9]*$/.test(n))) problems.push(`"${n}": use the plugin's name as it is declared, e.g. ShowAllMessageButtons`);
                else if (known && known.size && !known.has(n)) warnings.push(`"${n}" is not a plugin in runtime/plugins (fine if the commit removes or renames it)`);
            }
        }
    } else if (scope !== undefined && scope.trim() && !/^[a-z0-9][a-z0-9._/-]*(, ?[a-z0-9][a-z0-9._/-]*)*$/.test(scope)) {
        problems.push(`scope "${scope}": lowercase, e.g. mac, linux, windows, core, installer, patcher, settings (plugin work: "plugin(PluginName)")`);
    }
    if (!subject.trim()) problems.push("empty subject");
    else {
        if (/^\s|\s$/.test(subject)) problems.push("subject starts or ends with a space");
        if (/\.$/.test(subject) && !/\.\.\.$/.test(subject)) problems.push("subject ends with a full stop");
        // Lowercase first word, unless it is a name or identifier (RestAPI, IDENTIFY, ws_buffer, 2.0.101652...).
        const first = subject.split(/\s/)[0];
        if (/^[A-Z][a-z]+[,:;]?$/.test(first)) problems.push(`subject starts with "${first}": start lowercase (imperative: "add", "fix", "keep"...)`);
    }
    if (title.length > MAX_LENGTH) problems.push(`${title.length} characters, at most ${MAX_LENGTH}`);
    return { problems, warnings };
}

// The website shows a commit's "X-Milestone: ..." line on its About page (website/milestones.py). Git only takes such a line
// from the last paragraph, and once it is merged nobody can change it. Returns a list of problems.
export function checkMilestone(message) {
    const isOne = l => /^x-milestone\s*:/i.test(l), lines = message.replace(/\r/g, "").trimEnd().split("\n");
    const found = lines.filter(isOne), last = lines.slice(lines.lastIndexOf("") + 1);
    if (!found.length) return [];
    if (found.length > 1) return ["more than one X-Milestone line"];
    const text = found[0].slice(found[0].indexOf(":") + 1).trim(), problems = [];
    if (!lines.includes("") || !last.some(isOne) || !last.every(l => /^([A-Za-z0-9-]+\s*:|\s)/.test(l))) problems.push("X-Milestone belongs in the last paragraph, with nothing but such lines");
    if (/^\s/.test(lines[lines.lastIndexOf(found[0]) + 1] ?? "")) problems.push("X-Milestone has to fit on one line");
    if (text.length < 10 || text.length > 140) problems.push(`X-Milestone has ${text.length} characters: 10 to 140`);
    if (!/^[\p{Lu}\d]/u.test(text) || !/[.!]$/.test(text)) problems.push("X-Milestone is a sentence: a capital letter or a number first, a full stop at the end");
    if (/[\u2013\u2014\ufffd<>`]/.test(text)) problems.push("X-Milestone is plain text, without dashes, tags or backticks");
    return problems;
}

function reportMilestone(label, message) {
    const problems = checkMilestone(message);
    if (problems.length) process.stderr.write(`${label}:\n${problems.map(p => `  - ${p}\n`).join("")}`);
    return !problems.length;
}

function report(label, title, known) {
    const { problems, warnings } = checkTitle(title, known);
    // The problems name words of the title, so neither is shown when tools/private-check.mjs finds something in it.
    if (findPrivate(title).length || isAttribution(title)) {
        if (problems.length) process.stderr.write(`${label}: doesn't match the style. It isn't shown, because it holds something that doesn't belong here (tools/private-check.mjs)\n`);
        return !problems.length;
    }
    for (const w of warnings) process.stderr.write(`warning: ${label}: ${w}\n`);
    if (!problems.length) return true;
    process.stderr.write(`${label}: "${title}"\n${problems.map(p => `  - ${p}\n`).join("")}`);
    return false;
}

function stop(problem) {
    process.stderr.write(`commit-title: ${problem}.\n`);
    process.exit(2);
}

const HELP = `Commit titles: "type(scope): subject" (Conventional Commits).
  types: ${TYPES.join(", ")}
  plugin work: plugin(PluginName): subject   e.g. plugin(ShowAllMessageButtons): show the delete button
  other scopes are lowercase and optional: fix(mac): ..., feat(installer): ..., docs: ...
  breaking change: feat(core)!: ...
A big step for users can have a last line for the website: X-Milestone: Themes work on Linux.
See CONTRIBUTING.md.
`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const args = process.argv.slice(2);
    const known = pluginNames();
    let ok = true;
    if (args[0] === "--file") {
        let text;
        try { text = fs.readFileSync(args[1], "utf8"); } catch { stop("can't read the message file"); }
        const title = text.split(/\r?\n/).find(l => l.trim() && !l.startsWith("#")) ?? "";
        ok = report("commit title", title.trimEnd(), known);
        ok = reportMilestone("milestone", text.split(/\r?\n/).filter(l => !l.startsWith("#")).join("\n")) && ok;
    } else if (args[0] === "--range") {
        // A merge commit's title says nothing about a change, and an old one can't be reworded without rewriting
        // the branch. (The commit-msg hook still checks a new one; tools/private-check.mjs reads them all.)
        // Errors of git and node name the range or the folder, so only a sentence of our own is printed.
        let out;
        try { out = execFileSync("git", ["log", "--no-merges", "--no-show-signature", "--format=%H %s", args[1], "--"], { encoding: "utf8", maxBuffer: 1 << 29, stdio: ["ignore", "pipe", "ignore"] }); } catch { stop("git can't read this range"); }
        for (const line of out.split("\n").filter(Boolean)) {
            const sha = line.slice(0, 40), title = line.slice(41);
            ok = report(`commit ${sha.slice(0, 7)}`, title, known) && ok;
        }
        let bodies;
        try { bodies = execFileSync("git", ["log", "-z", "--no-show-signature", "--format=%H %B", args[1], "--"], { encoding: "utf8", maxBuffer: 1 << 29, stdio: ["ignore", "pipe", "ignore"] }); } catch { stop("git can't read this range"); }
        for (const one of bodies.split("\0").filter(Boolean)) ok = reportMilestone(`commit ${one.slice(0, 7)}`, one.slice(41)) && ok;
    } else if (args.length) {
        ok = report("title", args.join(" "), known);
    } else {
        process.stdout.write(HELP);
        process.exit(0);
    }
    if (!ok) { process.stderr.write("\n" + HELP); process.exit(1); }
}
