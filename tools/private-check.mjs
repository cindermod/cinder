#!/usr/bin/env node
// Looks for private details in what is about to be shared: added lines, file names and commit messages. See CONTRIBUTING.md.
//
//   node tools/private-check.mjs --staged [--message FILE]     what is staged, and the message (commit-msg hook)
//   node tools/private-check.mjs --range origin/main..HEAD     every commit of a branch, also what a later one removes again
//   node tools/private-check.mjs --message FILE                only a text, such as a pull request's description
//
// Exits 1 and names each place and the kind of the detail. The detail itself is never printed, not even a part of it. In a
// merge only what is in none of its parents counts. It finds the common slips only, and it can't read pictures or other binary
// files. A line that is fine on purpose gets the words "private-check: ok" with a reason.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const ALLOW = "private-check: ok";
const EXAMPLE_USERS = /^(you|user|users|username|your-?name|name|me|u|alice|bob|public|shared|default|linuxbrew|runner\w*|test\w*|private\w*|example\w*|someone|x+)$/i;
const EXAMPLE_HOSTS = /(^|\.)(example\.(com|org|net)|example|invalid|test|localhost|noreply\.github\.com)$/i;
// The project's own addresses, which its website shows on purpose; the README and the contribution guide name the one for questions. Only there.
const ourAddress = (address, file) => /^website\//.test(file) && /^(?:security|contact)@inimi\.dev$/i.test(address)
    || /^(?:README|CONTRIBUTING)\.md$/.test(file) && /^contact@inimi\.dev$/i.test(address);
const CODE_HOSTS = /^(ssh\.)?(github\.com|gitlab\.com|bitbucket\.org|codeberg\.org)$/i;

// A placeholder such as <name>, %USER%, $USER or {user} doesn't start with a letter or a digit.
const realUser = name => /^[\p{L}\p{N}_]/u.test(name) && !EXAMPLE_USERS.test(name);
const inWebAddress = m => /\bhttps?:\/\/\S*$/i.test(m.input.slice(Math.max(0, m.index - 300), m.index));
// "name@4.1.0" is a version and "icon@2x.png" a picture: a mail address ends in letters.
const mailHost = host => /\.(?:[a-z]{2,}|xn--[\w-]+)$/i.test(host) && !/^(?:v?\d+\.\d+\.\d+[-+]|\d+x\.)/i.test(host);
// Ids in examples are easy to recognise: few different digits, or a long run. These two stand in Discord's documentation.
const DOCUMENTED_IDS = new Set(["175928847299117063", "80351110224678912"]); // private-check: ok, both are public examples
const madeUpId = id => new Set(id).size <= 4 || /0{6,}|123456789|987654321/.test(id) || DOCUMENTED_IDS.has(id);
// An id holds the time it was made, in milliseconds since 2015. A number from the future is something else.
const possibleId = id => Number(BigInt(id) >> 22n) + 1420070400000 < Date.now() + 86400000;
const privateAddress = ip => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip)
    && ip.split(".").every(n => Number(n) <= 255) && !ip.endsWith(".0");

/** [the kind, what it looks like, whether a match counts] */
export const RULES = [
    ["a user's folder", /(?:[A-Za-z]:[\\/]+users[\\/]+|\\+users\\+|\/[A-Za-z]\/users\/+)([^\\/\s"'`:;,)]+)/gi, m => realUser(m[1])],
    ["a user's folder", /(?:\/home\/+|\\+home\\+|\/Users\/+)([^\\/\s"'`:;,)]+)/g, m => realUser(m[1]) && !inWebAddress(m)],
    ["a mail address", /(?<![\w.+-])([\w.+-]+)@([\w-]+(?:\.[\w-]+)+)/g,
        (m, file) => mailHost(m[2]) && !ourAddress(m[0], file) && !EXAMPLE_HOSTS.test(m[2]) && !/^no-?reply$/i.test(m[1]) && !(m[1] === "git" && CODE_HOSTS.test(m[2]))],
    ["a Discord id", /(?<![\da-f]|\d\.)(\d{17,20})(?![\da-f]|\.\d)/gi, m => possibleId(m[1]) && !madeUpId(m[1])],
    ["a private address", /(?<![A-Za-z\d]|\d\.)(\d{1,3}(?:\.\d{1,3}){3})(?!\d|\.\d)/g, m => privateAddress(m[1])],
    ["a Discord token", /\b(?:mfa\.[\w-]{20,}|[MNO][\w-]{23,27}\.[\w-]{6}\.[\w-]{27,})/g, () => true],
    ["a GitHub token", /(?<![A-Za-z\d])(?:gh[opusr]_[A-Za-z\d]{36,}|github_pat_\w{50,})/g, () => true],
    ["a private key", /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/g, () => true],
    ["a webhook", /discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]{20,}/gi, () => true],
    ["a link to an AI chat", new RegExp("(?<![\\w-])(?:" + [
        String.raw`claude\.(?:ai|com)\/(?:(?:code|chat|share|public|project)\/[\w-]|session)`,
        String.raw`(?:chatgpt\.com|chat\.openai\.com)\/(?:c|g|s|share|codex)\/[\w-]`,
        String.raw`gemini\.google\.com\/(?:app|share)\/[\w-]`, String.raw`g\.co\/gemini\/share\/[\w-]`,
        String.raw`(?:aistudio|jules)\.google\.com\/(?:app\/)?(?:prompts|tasks?|sessions?)\/[\w-]`,
        String.raw`copilot\.microsoft\.com\/(?:chats|shares)\/[\w-]`, String.raw`github\.com\/copilot\/(?:c|share|tasks)\/[\w-]`,
        String.raw`cursor\.com\/(?:agents|share|s)[\/?][\w-]`, String.raw`app\.devin\.ai\/sessions\/[\w-]`,
        String.raw`perplexity\.ai\/(?:search|page)\/[\w-]`, String.raw`grok\.com\/(?:chat|share|c)\/[\w-]`,
        String.raw`chat\.(?:deepseek\.com|mistral\.ai)\/(?:a\/)?(?:chat|share)\/[\w-]`, String.raw`v0\.(?:dev|app)\/chat\/[\w-]`, String.raw`poe\.com\/s\/[\w-]`,
    ].join("|") + ")", "gi"), () => true],
];

// Lines that AI tools add about themselves. Some of the names are ordinary words too: those need their capital letter. Some are
// first names: with a surname, or in front of a person's own address, it is a person.
const TOOL = String.raw`(?:[Aa]nthropic|ANTHROPIC|[Cc]hat ?[Gg][Pp][Tt]|CHATGPT|[Gg][Pp][Tt]-?\d|[Oo]pen ?[Aa][Ii]|[Cc]odex|CODEX|[Cc]opilot|COPILOT|[Gg]emini|GEMINI|[Dd]eep[Ss]eek|[Aa]ider|[Cc]odeium|[Tt]abnine|[Oo]pen[Cc]ode|Cursor|Windsurf|Cline|Grok|Kiro|Junie|Qwen|Mistral|Replit|Amazon Q)`;
const FIRST_NAME = String.raw`(?:[Cc]laude|CLAUDE|[Dd]evin|DEVIN|Jules|Cody)`;
const PRODUCT = String.raw`(?:[\s_-]+(?:[Cc]ode|[Aa][Ii]|[Aa]gents?|[Bb]ot|CLI|[Aa]ssistant|[Oo]pus|[Ss]onnet|[Hh]aiku|[Ff]able|\d)|\[bot\])`;
const VENDORS = /@(?:[\w-]+\.)*(?:anthropic\.com|claude\.ai|openai\.com|cursor\.(?:com|sh)|devin\.ai|cognition\.(?:ai|com)|windsurf\.com|codeium\.com|aider\.chat)$/i;
const tool = new RegExp(String.raw`(?<![\w])${TOOL}(?![A-Za-z])`);
const product = new RegExp(String.raw`(?<![\w])${FIRST_NAME}${PRODUCT}`);
const onlyFirstName = new RegExp(String.raw`^\W*${FIRST_NAME}\W*$`);
const SESSION = new RegExp(String.raw`^\W*(?:${TOOL}|${FIRST_NAME})[\w ]*[- ](?:[Ss]ession|[Cc]hat|[Tt]hread|[Cc]onversation|[Rr]un|[Tt]ask)(?:[- ]\w+)?\s*:`);
const TRAILER = /^\W*(?:[\w-]+-(?:by|with)|co-?authors?)\s*:\s*(.*)$/i;
const HELPED = String.raw`(?:\b(?:[Gg]enerated|[Ww]ritten|[Cc]reated|[Mm]ade|[Aa]uthored|[Bb]uilt|[Ii]mplemented|[Dd]eveloped|[Cc]oded|[Dd]rafted|[Pp]roduced|[Pp]repared|[Aa]ssisted|[Rr]eviewed|[Ff]ixed)\s+(?:with|by|using|via)|\b[Ww]ith\s+(?:the\s+|some\s+)?(?:help|assistance|support)\s+(?:of|from|by))\s+(?:the\s+(?:help|assistance)\s+of\s+)?`;
const WORDS = String.raw`(?:[\w'’-]+\s+){0,2}[^\w\s]*`;
const CREDIT = [new RegExp(`${HELPED}${WORDS}${TOOL}(?![A-Za-z])`), new RegExp(`${HELPED}${WORDS}${FIRST_NAME}(?:${PRODUCT}|(?![\\w-])(?!\\s+\\p{Lu}\\p{Ll}))`, "u")];

function creditsTool(who) {
    const address = /<([^<>]*)>/.exec(who)?.[1] ?? "", name = who.replace(/<[^<>]*>/g, " ");
    if (tool.test(name) || product.test(name)) return true;
    const mailbox = address.split("@")[0], automatic = /^no-?reply$|agent|bot\b/i.test(mailbox);
    if (tool.test(mailbox.replace(/^\d+\+/, "")) || (automatic && VENDORS.test(address))) return true;
    return onlyFirstName.test(name) && (!address || automatic || VENDORS.test(address));
}

/** Whether a line of a message credits an AI tool or links to its session. People as co-authors are fine. */
export function isAttribution(line) {
    if (line.includes(ALLOW)) return false;
    const trailer = TRAILER.exec(line);
    return (trailer ? creditsTool(trailer[1]) : false) || SESSION.test(line) || CREDIT.some(p => p.test(line));
}

/** The kinds of private details in one line of text. The detail itself stays in here. */
export function findPrivate(line, file = "") {
    if (line.includes(ALLOW)) return [];
    const kinds = new Set();
    for (const [what, pattern, counts] of RULES) for (const m of line.matchAll(pattern)) if (counts(m, file)) { kinds.add(what); break; }
    return [...kinds];
}

const hasPrivateName = file => findPrivate("/" + file).length > 0;

// git puts a name with special characters in quotes, and a tab behind one with a space.
function fileName(text) {
    let name = text.replace(/\t$/, "");
    if (/^".*"$/.test(name)) {
        const bytes = [];
        for (const m of name.slice(1, -1).matchAll(/\\([0-7]{3})|\\(.)|([^\\]+)/g)) {
            if (m[1]) bytes.push(parseInt(m[1], 8));
            else bytes.push(...Buffer.from(m[3] ?? ({ n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", v: "\v", f: "\f" })[m[2]] ?? m[2]));
        }
        name = Buffer.from(bytes).toString("utf8");
    }
    return name.replace(/^b\//, "");
}

/** What a diff adds: [{ what, where }]. `place(file)` says how a file is called in the output. In a merge's combined diff, only lines that no parent has. */
export function findInDiff(diff, place = file => hasPrivateName(file) ? "a file whose name is private" : file) {
    const found = [];
    let file = "", line = 0, parents = 0;                      // parents 0: between two files, in the header
    for (const row of diff.split("\n")) {
        if (/^diff --(git|cc|combined) /.test(row)) { parents = 0; continue; }
        const hunk = /^(@@+) .*?\+(\d+)(?:,\d+)? \1/.exec(row);
        if (hunk) { parents = hunk[1].length - 1; line = Number(hunk[2]); continue; }
        if (!parents) { if (row.startsWith("+++ ")) file = fileName(row.slice(4)); continue; }
        if (row.startsWith("\\")) continue;
        const signs = row.slice(0, parents);
        if (signs === "+".repeat(parents)) for (const what of findPrivate(row.slice(parents), file)) found.push({ what, where: `${place(file)}, line ${line}` });
        if (!signs.includes("-")) line++;
    }
    return found;
}

// The name and the address of a co-author are meant to be there. What else is in such a line isn't, also not a second address.
const ADDRESS = String.raw`[^\s<>@\\/]+@[\w.-]+`;
const PERSON = /^((?:co-authored|signed-off)-by:)\s*(.*)$/i, BRACKETS = new RegExp(`<(${ADDRESS})>`), ONLY_ADDRESS = new RegExp(`^${ADDRESS}$`);
function withoutPerson(line) {
    const [, start, who] = PERSON.exec(line) ?? [], address = who && BRACKETS.exec(who);
    if (!who) return line;
    if (!address) return ONLY_ADDRESS.test(who.trim()) ? start : line;
    const [first, ...others] = who.slice(0, address.index).trim().split(/\s+/);
    const name = first.toLowerCase() === address[1].toLowerCase() ? others : [first, ...others];
    return `${start} ${name.join(" ")} ${who.slice(address.index + address[0].length)}`;
}

/** The same for a message or a description, and the lines AI tools add there. */
export const findInText = (text, where) => text.split(/\r?\n/).flatMap(l => [
    ...(isAttribution(l) ? ["a line an AI tool added about itself"] : []),
    ...findPrivate(withoutPerson(l)),
].map(what => ({ what, where })));

/**
 * A message as it is in the editor, without what git itself put there and takes out again. A hook can't see all of git's options, so
 * only two things are left out, and everything else is read: the block of comments in which git says that it ignores them, and below
 * a scissors line what is in `diff` too, the lines of the staged change.
 */
export function withoutGitsPart(text, diff = new Set()) {
    const lines = text.split(/\r?\n/), hint = end => l => { const m = /^(\S+) .*\bwith '(\S+)' will be (ignored|kept)\b/.exec(l); return m?.[1] === m?.[2] && m?.[3] === end; };
    const scissors = lines.findIndex(l => /^\S+ -{24} >8 -{24}$/.test(l)), said = lines.some(hint("kept")) ? -1 : lines.findLastIndex(hint("ignored"));
    let from = said, to = said;
    if (said >= 0) {
        const sign = lines[said].split(" ")[0];
        while (from > 0 && lines[from - 1].startsWith(sign)) from--;
        while (to + 1 < lines.length && lines[to + 1].startsWith(sign)) to++;
    }
    return lines.filter((l, i) => !(said >= 0 && i >= from && i <= to) && !(scissors >= 0 && i > scissors && diff.has(l))).join("\n");
}

// Errors of git and of node name the range, the branch or the folder they were given. Only these sentences are printed.
class Stop extends Error {}
const SETTINGS = ["core.quotePath=false", "diff.relative=false", "diff.renames=true", "diff.suppressBlankEmpty=false", "log.showRoot=true", "log.showSignature=false"].flatMap(s => ["-c", s]);
const DIFF = ["--no-color", "--no-ext-diff", "--no-textconv", "--submodule=short", "--src-prefix=a/", "--dst-prefix=b/", "-U0"];
function git(args, problem, input = "") {
    try { return execFileSync("git", [...SETTINGS, ...args], { encoding: "utf8", maxBuffer: 1 << 29, input, stdio: ["pipe", "pipe", "ignore"] }); }
    catch { throw new Stop(problem); }
}
function read(file) {
    try { return fs.readFileSync(file, "utf8"); } catch { throw new Stop("can't read the message file"); }
}

/** The lines of what is staged, as "commit -v" shows them. What they hold is read as a change, or it is in the history already. */
function stagedLines() {
    const show = parent => {
        try { return execFileSync("git", ["diff", "--cached", "--no-color", "--no-ext-diff", ...parent, "--"], { encoding: "utf8", maxBuffer: 1 << 29, stdio: ["ignore", "pipe", "ignore"] }).split(/\r?\n/); }
        catch { return []; }
    };
    return new Set([...show([]), ...show(["HEAD^"])]);          // the second one is for --amend
}

/** What a commit's message will be. git sets GIT_EDITOR to ":" for its hooks when there was no editor: then it added nothing. */
function messageOfCommit(file) {
    const text = read(file);
    return process.env.GIT_EDITOR === ":" ? text : withoutGitsPart(text, />8/.test(text) ? stagedLines() : undefined);
}

/** `--name-status -z`: [{ name, isNew }], in the order git lists them. */
function changedNames(parts) {
    const names = [];
    for (let i = 0; i + 1 < parts.length; i++) {
        const status = parts[i].trim();
        if (/^[RC]\d*$/.test(status)) i++;                      // the old name comes first
        names.push({ name: parts[++i], isNew: /^(?:[ACR]\d*)+$/.test(status) });
    }
    return names;
}

/** File names and added lines of one change. A name that is private itself is only given by its number. */
function findInChange(names, diff, change, list) {
    const number = file => names.findIndex(n => n.name === file) + 1;
    const place = file => !hasPrivateName(file) ? file : number(file) ? `file ${number(file)} in "${list}"` : "a file whose name is private";
    return [
        ...names.filter(n => n.isNew).flatMap(n => findPrivate("/" + n.name).map(what => ({ what, where: `the name of ${place(n.name)}` }))),
        ...findInDiff(diff, place),
    ].map(f => ({ ...f, where: change + f.where }));
}

function findStaged() {
    const problem = "git can't show what is staged";
    // A merge brings in what others wrote. Only what is new against each of its parents counts.
    let others = [];
    try { others = fs.readFileSync(git(["rev-parse", "--git-path", "MERGE_HEAD"], problem).trim(), "utf8").split("\n").filter(Boolean); } catch (e) { if (e instanceof Stop) throw e; }
    const all = [[], ...others.map(o => [o])].map(parent => ({
        names: changedNames(git(["diff", "--cached", "--name-status", "-z", ...parent, "--"], problem).split("\0")),
        diff: git(["diff", "--cached", ...DIFF, ...parent, "--"], problem),
    }));
    // The names come from the first list in each case, so that the same place has the same words.
    const found = all.map(({ names, diff }) => findInChange(all[0].names.map(n => ({ ...n, isNew: names.some(o => o.name === n.name && o.isNew) })), diff, "", "git diff --cached --name-only"));
    const key = f => `${f.where}\n${f.what}`, rest = found.slice(1).map(l => new Set(l.map(key)));
    return found[0].filter(f => rest.every(r => r.has(key(f))));
}

function findInRange(range) {
    const problem = "git can't read this range";
    if (range.startsWith("-")) throw new Stop(problem);
    const commits = git(["rev-list", range.replace("...", ".."), "--"], problem).split("\n").filter(Boolean), found = [];
    for (let i = 0; i < commits.length; i += 50) {
        // The mark is new each time: nothing in a message or a file can look like it.
        const mark = randomUUID(), log = (...args) => git(["log", "--no-walk=unsorted", "--stdin", "--encoding=UTF-8", "-c", ...args], problem, commits.slice(i, i + 50).join("\n") + "\n");
        const names = new Map(), patches = log(...DIFF, "-p", `--format=${mark}%H%n%B%n${mark}`).split(mark);
        for (const part of log("--name-status", "-z", `--format=${mark}%H`).split(mark).slice(1)) names.set(part.slice(0, 40), changedNames(part.slice(40).replace(/^[\0\n]+/, "").split("\0")));
        for (let p = 1; p + 1 < patches.length; p += 2) {
            const sha = patches[p].slice(0, 40), short = sha.slice(0, 10);
            found.push(...findInText(patches[p].slice(41), `commit ${short}, its message`), ...findInChange(names.get(sha) ?? [], patches[p + 1], `commit ${short}, `, `git show --name-only --format= ${short}`));
        }
    }
    return { found, commits: commits.length };
}

function main(args) {
    const usage = () => { console.error("Usage: node tools/private-check.mjs --staged [--message FILE] | --range A..B | --message FILE"); return 2; };
    const given = {};
    for (let i = 0; i < args.length; i++) {
        if (args[i] === "--staged") given.staged = true;
        else if (/^--(range|message)$/.test(args[i]) && args[i + 1]) given[args[i].slice(2)] = args[++i];
        else return usage();
    }
    if (given.range ? given.staged || given.message : !given.staged && !given.message) return usage();
    let found, commits = 0;
    try {
        if (given.range) ({ found, commits } = findInRange(given.range));
        else if (given.staged) {
            found = findStaged();
            if (given.message) found.push(...findInText(messageOfCommit(given.message), "the commit message"));
        } else found = findInText(read(given.message), "the text");
    } catch (e) {
        console.error(`private-check: ${e instanceof Stop ? e.message : "something went wrong, nothing was checked"}.`);
        return 2;
    }
    const lines = [...new Set(found.map(f => `  ${f.where}: ${f.what}`))];
    if (!lines.length) {
        if (given.range) console.log(`Nothing found in ${commits} commit${commits === 1 ? "" : "s"}.`);
        return 0;
    }
    console.error("This doesn't belong here. Leave it out, or use a made-up example (CONTRIBUTING.md, \"Nothing private\" and \"No AI lines\"):");
    console.error(lines.slice(0, 40).join("\n"));
    if (lines.length > 40) console.error(`  and ${lines.length - 40} more`);
    return 1;
}

// Also when it is started through a link to this file or its folder.
function startedDirectly() {
    try { return fs.realpathSync.native(process.argv[1]) === fs.realpathSync.native(fileURLToPath(import.meta.url)); } catch { return false; }
}
if (process.argv[1] && startedDirectly()) process.exitCode = main(process.argv.slice(2));
