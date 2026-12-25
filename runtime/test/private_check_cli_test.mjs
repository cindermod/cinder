// tools/private-check.mjs as people start it: every commit of a range, file names, merges, the hook, errors. Nothing it finds may be in its output.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { check, done, tempDir } from "./harness.mjs";

const TOOLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../tools");
const CHECK = path.join(TOOLS, "private-check.mjs"), TITLE = path.join(TOOLS, "commit-title.mjs");

// All made up, and put together here, so that this file holds nothing the check would find.
const NAME = "marthavale", ID = ["48271905", "3364817293"].join(""), AT = NAME + "@" + "mail-provider.net";
const IP = ["192", "168", "7", "20"].join("."), WIN = `C:\\${"Us" + "ers"}\\${NAME}\\AppData`;
const token = (start, n) => start + "aB3dE6gH9k".repeat(8).slice(0, n);

// Each case has a new repository in a temporary folder. git can't reach one outside it, and none of the user's settings count.
const dir = tempDir(), config = path.join(dir, "gitconfig");
fs.writeFileSync(config, "[user]\n\tname = Alice\n\temail = alice@example.com\n[core]\n\tautocrlf = false\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgSign = false\n");
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))), GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1", GIT_CEILING_DIRECTORIES: dir };
let repo = dir, repos = 0;
const start = (cmd, args, cwd = repo) => spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
const git = (...args) => { const r = start("git", args); if (r.status) throw new Error(`git ${args[0]}: ${r.stderr}`); return r.stdout.trim(); };
const write = (name, text) => { const f = path.join(repo, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const commit = (message = "test: a step") => { git("add", "-A"); git("commit", "-q", "--allow-empty", "-m", message); return git("rev-parse", "--short=10", "HEAD"); };
function newRepo() {
    repo = path.join(dir, `repo${++repos}`);
    fs.mkdirSync(repo);
    git("init", "-q");
    write("a.txt", "one\ntwo\nthree\n");
    write("old.txt", `kept ${ID}\n${"line\n".repeat(20)}`);
    commit();
    git("tag", "base");
}

// Every value this test uses, and pieces of them: none may be in any output.
const SECRET = [NAME, "martha", ID, ID.slice(0, 4), AT, "mail-provider", IP, IP.slice(0, 8), "aB3d", "01abc", path.basename(dir)];
// "ab3d", "4827" and "01abc" can also be in a commit's hash. So a whole word that is a commit of this repository, or at least its first
// seven signs, is taken out before. Everything else counts, also a hash that isn't one of them and a word with more around the hash.
function leaked(text, cwd = repo) {
    const holds = t => SECRET.some(s => t.toLowerCase().includes(s.toLowerCase()));
    if (!holds(text)) return false;
    const hashes = (start("git", ["rev-list", "--all", "--reflog"], cwd).stdout ?? "").split("\n").filter(Boolean);
    return holds(text.replace(/(?<![\p{L}\p{N}_])[\da-f]{7,40}(?![\p{L}\p{N}_])/gu, w => hashes.some(h => h.startsWith(w)) ? "(a commit)" : w));
}
let leaks = 0, runs = 0;
function run(args, script = CHECK, cwd = repo) {
    const r = start(process.execPath, [script, ...args], cwd), text = r.stdout + r.stderr;
    runs++;
    if (leaked(text, cwd)) { leaks++; console.log("a detail is in the output of", args[0]); }
    return { code: r.status, text, places: text.split("\n").filter(l => l.startsWith("  ")).map(l => l.trim()) };
}

newRepo();
check("nothing to find", [run(["--range", "base..HEAD"]).code, run(["--staged"]).code], [0, 0]);

// Commits whose hash holds a piece of a detail: the second in which one was made is chosen for that.
function commitWith(piece) {
    write("b.txt", `x\n${WIN} ${piece}\n`); git("add", "-A");
    const tree = git("write-tree"), parent = git("rev-parse", "HEAD");
    for (let second = 1700000000; second < 1720000000; second++) {
        const who = `Alice <alice@example.com> ${second} +0000`, body = `tree ${tree}\nparent ${parent}\nauthor ${who}\ncommitter ${who}\n\ntest: a step\n`;
        const at = createHash("sha1").update(`commit ${Buffer.byteLength(body)}\0${body}`).digest("hex").slice(0, 10).indexOf(piece);
        if (at < 0) continue;
        const date = `${second} +0000`;
        const r = spawnSync("git", ["commit", "-q", "-m", "test: a step"], { cwd: repo, env: { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }, encoding: "utf8" });
        return r.status ? r.stderr : git("rev-parse", "--short=10", "HEAD");
    }
    return "none found";
}
for (const piece of ["ab3d", ID.slice(0, 4), "01abc"]) {
    const sha = commitWith(piece), r = run(["--range", "HEAD~1..HEAD"]), before = leaks;
    check(`a hash with ${piece} in it is no detail`, [sha.includes(piece), r.places, leaked(r.text), before], [true, [`commit ${sha}, b.txt, line 2: a user's folder`], false, 0]);
    check("... but the same piece beside it is, in a longer word, and in another hash",
        [`${r.text} ${piece}`, r.text.replace(sha, `${sha}${piece}`), r.text.replace(sha, `x${sha}`), r.text.replace(sha, [...sha].reverse().join("") + piece)].map(t => leaked(t)), [true, true, true, true]);
}

// Each kind, in a file and in a message.
const samples = [WIN, AT, `${ID}.`, `${IP}.`, token("gh" + "p_", 36), token("mf" + "a.", 40), ["-----BEGIN PGP", "PRIVATE", "KEY BLOCK-----"].join(" "),
    "https://discord.com/api/v10/web" + `hooks/1/${token("", 40)}`, "https://claude" + ".ai/chat/01abc"];
const credit = "Gene" + "rated by GitHub Copilot";
write("s.txt", samples.join("\n") + "\n");
let sha = commit(`test: a\n\n${[...samples, credit].join("\n")}`), r = run(["--range", "base..HEAD"]);
check("each kind in a file, with its line", [r.code, samples.map((_, i) => r.places.some(p => p.startsWith(`commit ${sha}, s.txt, line ${i + 1}: `)))], [1, samples.map(() => true)]);
check("and in its message", r.places.filter(p => p.startsWith(`commit ${sha}, its message: `)).length, samples.length + 1);

newRepo();
write("a.txt", `one\n${WIN}\n`); sha = commit();
write("a.txt", "one\n"); commit();
check("a detail that a later commit removes", run(["--range", "base..HEAD"]).places, [`commit ${sha}, a.txt, line 2: a user's folder`]);
check("also with three dots", run(["--range", "base...HEAD"]).code, 1);

newRepo();
write("b.txt", "x\n"); write(`pic-${ID}.png`, Buffer.from([137, 80, 0, 1])); write(`${ID}/empty.txt`, ""); write(`z ${ID} é.txt`, `${IP}\n`);
git("mv", "old.txt", `kept_${ID}.txt`);
git("add", "-A");
const names = places => places.map(l => l.replace(/^commit \w+, /, "")).filter(l => l.startsWith("the name of"));
r = run(["--staged"]);
check("names of pictures, of empty and of renamed files", names(r.places).length, 4);
const listed = git("diff", "--cached", "--name-only", "-z").split("\0");
check("the number leads to the file", names(r.places).every(l => listed[Number(/file (\d+) in/.exec(l)[1]) - 1].includes(ID)), true);
check("a find inside such a file", r.places.filter(l => /^file \d+ in ".*", line 1: a private address$/.test(l)).length, 1);
commit(); r = run(["--range", "base..HEAD"]);
check("the same in a commit", [names(r.places).length, r.places.filter(l => /, line 1: a private address$/.test(l)).length], [4, 1]);
check("a renamed file's old lines aren't new", r.places.some(l => /, line \d+: a Discord id/.test(l)), false);

// A merge: the other branch has a detail already.
newRepo();
git("checkout", "-q", "-b", "theirs"); write("theirs.txt", `${ID}\n`); write("a.txt", `one\ntwo\nthree\n${WIN}\n`); commit();
git("checkout", "-q", "-b", "work", "base"); write("mine.txt", "x\n"); commit();
git("merge", "-q", "--no-commit", "--no-ff", "theirs");
r = run(["--staged"]);
check("a merge isn't stopped by what is there already", [r.code, r.places], [0, []]);
write("a.txt", `one\ntwo\nthree\n${WIN}\n${IP}\n`); write(`new-${ID}.txt`, "");
git("add", "-A");
check("but by what the merge adds itself", run(["--staged"]).places.map(l => l.replace(/ in ".*"/, "")), ["the name of file 2: a Discord id", "a.txt, line 5: a private address"]);
git("commit", "-q", "-m", "chore: merge"); sha = git("rev-parse", "--short=10", "HEAD");
r = run(["--range", "theirs..HEAD"]);
check("the same in a range", [r.places.length, r.places.every(l => l.startsWith(`commit ${sha}, `))], [2, true]);

// The hook, the errors, and a start through a link.
newRepo();
const file = path.join(dir, `${NAME}.txt`);
fs.writeFileSync(file, `Fix ${ID} for ${AT}\n\n# Lines starting with '#' will be ignored, and an empty message aborts\n#\tnew file: ${WIN}\n`);
check("--message finds it", run(["--message", file]).code, 1);
check("--staged --message too, without git's comments", run(["--staged", "--message", file]).places, ["the commit message: a mail address", "the commit message: a Discord id"]);
check("the title check doesn't show such a title", [run(["--file", file], TITLE).code, run([`Fix ${ID}`], TITLE).code], [1, 1]);
check("what a refused title gets to read is for everybody, not only for the team", /X-Milestone|maintaining/.test(spawnSync(process.execPath, [TITLE, "Bad title"], { encoding: "utf8" }).stderr), false);
commit(`Fix ${ID}`);
check("nor in a range", run(["--range", "base..HEAD"], TITLE).code, 1);
check("the private check comes first in the hook", /private-check[\s\S]*&&[\s\S]*commit-title/.test(fs.readFileSync(path.join(TOOLS, "../.githooks/commit-msg"), "utf8").replace(/^#.*$/gm, "")), true);

// The real hook, with real commits.
newRepo();
for (const f of ["tools/private-check.mjs", "tools/commit-title.mjs", ".githooks/commit-msg"]) write(f, fs.readFileSync(path.join(TOOLS, "..", f), "utf8").replaceAll("\r\n", "\n"));
fs.chmodSync(path.join(repo, ".githooks/commit-msg"), 0o755);
write(`gone-${ID}.txt`, "x\n");
commit();
git("config", "core.hooksPath", ".githooks");
const hooked = (...args) => {
    const r = spawnSync("git", ["commit", "-q", "--allow-empty", ...args], { cwd: repo, env: { ...env, GIT_EDITOR: "true" }, encoding: "utf8" });
    if (leaked(r.stdout + r.stderr)) { leaks++; console.log("a detail is in the output of the hook"); }
    return r.status;
};
const signed = `Signed-off${"-by"}: Alice <${AT}>`, title = ["-m", "test: a step"];
check("the hook lets a plain message through", hooked(...title, "-m", "# Why\n\nText", "-m", signed), 0);
check("git keeps a comment line of -m", git("log", "-1", "--format=%b").startsWith("# Why"), true);
check("so it is read", ["default", "strip", "whitespace", "verbatim", "scissors"].map(c => hooked(...title, "-m", `# ${WIN}`, `--cleanup=${c}`)), [1, 1, 1, 1, 1]);
fs.writeFileSync(file, `test: a step\n\n# ------------------------ >8 ------------------------\n${WIN}\n`);
check("also from a file, below a line like git's own", hooked("-F", file), 1);
check("text after the address of a trailer", [hooked(...title, "-m", `${signed} ${WIN}`), hooked(...title, "-m", signed)], [1, 0]);
git("rm", "-q", `gone-${ID}.txt`);
check("a comment in the editor", hooked("-e", ...title, "-m", `# ${WIN}`), 1);
git("config", "commit.cleanup", "whitespace");
check("git's own block, when it is kept", hooked("-e", ...title), 1);
git("config", "commit.cleanup", "strip");
check("git's own block and diff, when they aren't", hooked("-e", "-v", ...title), 0);
check("nor in the other ways to clean up", ["default", "strip", "scissors"].map(c => hooked("-e", "-v", ...title, `--cleanup=${c}`)), [0, 0, 0]);
write("a.txt", `one\n${WIN}\n`); git("add", "-A"); git("commit", "-q", "--no-verify", ...title);
write("a.txt", "one\n"); git("add", "-A");
check("a change that takes a detail out, with -v", [hooked("-e", "-v", ...title), hooked("-e", "-v", "--amend", ...title)], [0, 0]);

// What git keeps is compared with what the hook says, for every way to clean up.
const CUT = "# ------------------------ >8 ------------------------\n", SAYS = "# Do not modify or remove the line above.\n# Everything below it will be ignored.\n";
const bodies = [`# ${WIN}`, `Text\n\n# Why\n# ${WIN}`, `${CUT}${WIN}`, `${CUT}${SAYS}${WIN}`, `${CUT}${SAYS}# ${WIN}`, `${CUT}${SAYS}diff --git a/x b/x\n-${WIN}`];
const missed = [];
let kept = 0;
for (const [b, body] of bodies.entries()) for (const how of [["-e"], ["-e", "--no-status"], ["-e", "-v"], []]) for (const c of ["default", "strip", "whitespace", "verbatim", "scissors"]) {
    fs.writeFileSync(file, `test: a step\n\n${body}\n`);
    const args = [...how, `--cleanup=${c}`, "-F", file], base = git("rev-parse", "HEAD"), code = hooked(...args);
    if (!code && git("log", "-1", "--format=%B").includes(WIN)) missed.push([b, ...how, c].join(" "));
    if (code && git("rev-parse", "HEAD") !== base) missed.push(`${b}: refused, but there is a commit`);
    if (code && spawnSync("git", ["commit", "-q", "--allow-empty", "--no-verify", ...args], { cwd: repo, env: { ...env, GIT_EDITOR: "true" } }).status === 0 && git("log", "-1", "--format=%B").includes(WIN)) kept++;
}
check("nothing that git keeps gets past the hook", missed, []);
check("and git does keep many of them", kept > 40, true);
const second = NAME + "@" + "second-mail.net";
check("a second address in a trailer, and a handle", [hooked(...title, "-m", `Signed-off${"-by"}: ${second} <${AT}>`), hooked(...title, "-m", `Signed-off${"-by"}: Alice (@alice) <${AT}>`)], [1, 0]);
git("commit", "-q", "--no-verify", "--allow-empty", ...title, "-m", `Signed-off${"-by"}: ${second} <${AT}>`);
check("the same in a range", run(["--range", "HEAD~1..HEAD"]).places.map(l => l.replace(/^commit \w+, /, "")), ["its message: a mail address"]);
git("commit", "-q", "--no-verify", "--allow-empty", ...title, "-m", `${signed} ${WIN}`);
check("such a trailer in a range", run(["--range", "HEAD~1..HEAD"]).places.map(l => l.replace(/^commit \w+, /, "")), ["its message: a user's folder"]);

const missing = path.join(dir, "gone", NAME), wrong = [["--range", `${NAME}..HEAD`], ["--range", `--${NAME}`], ["--message", missing], ["--staged", "--message", missing], [`--${NAME}`], ["--range"]];
check("errors have a sentence of their own", wrong.map(a => run(a)).map(e => [e.code, e.text.trim().split("\n").length]), wrong.map(() => [2, 1]));
check("also those of the title check", [run(["--range", `${NAME}..HEAD`], TITLE).code, run(["--file", missing], TITLE).code], [2, 2]);
check("outside a repository", run(["--staged"], CHECK, dir).code, 2);
// Both ends of the link are in the temporary folder. Another program makes it: Node lets a test that is kept in its folder make none.
const target = path.join(dir, "copy"), marker = path.join(target, "marker.txt"), holder = tempDir();
fs.mkdirSync(target);
fs.copyFileSync(CHECK, path.join(target, "private-check.mjs"));
fs.writeFileSync(marker, "here");
const makeLink = link => {
    const r = process.platform === "win32" ? start("cmd", ["/d", "/c", "mklink", "/J", link, target], dir) : start("ln", ["-s", target, link], dir);
    return [r.status, fs.lstatSync(link).isSymbolicLink(), fs.existsSync(path.join(link, "marker.txt"))];
};
const link = path.join(dir, "link"), inside = path.join(holder, "link");
check("two links to the copy", [makeLink(link), makeLink(inside)], [[0, true, true], [0, true, true]]);
check("started through a link", run(["--message", file], path.join(link, "private-check.mjs")).code, 1);
// Taking away a link, or a folder with one in it (as the clean-up of a test does), leaves alone what it leads to.
fs.unlinkSync(link);
check("the link is gone, its target isn't", [fs.existsSync(link), fs.readFileSync(marker, "utf8")], [false, "here"]);
fs.rmSync(holder, { recursive: true, maxRetries: 5 });
check("the same for a folder with a link in it", [fs.existsSync(holder), fs.readdirSync(target).sort(), fs.readFileSync(marker, "utf8")], [false, ["marker.txt", "private-check.mjs"], "here"]);
check("no part of a detail is in any output", [leaks, runs > 20], [0, true]);
done();
