// tools/private-check.mjs: private details are found, made-up ones and ordinary text aren't. private_check_cli_test.mjs starts the tool itself.
import { check, done } from "./harness.mjs";
import { findPrivate, findInDiff, findInText, isAttribution, withoutGitsPart } from "../../tools/private-check.mjs";

// All made up, and put together here, so that this file holds nothing the check would find.
const NAME = "marthavale", US = "Us" + "ers", ID = ["48271905", "3364817293"].join(""), AT = NAME + "@" + "mail-provider.net";
const IP = ["192", "168", "7", "20"].join("."), WIN = `C:\\${US}\\${NAME}\\AppData`;
const token = (start, n) => start + "aB3dE6gH9k".repeat(8).slice(0, n);
const key = kind => ["-----BEGIN", kind, "PRIVATE", "KEY"].join(" ");
const all = (what, lines) => check(`${what}: found`, lines.filter(l => !findPrivate(l).includes(what)), []);
const none = (name, lines) => check(name, lines.filter(l => findPrivate(l).length), []);

all("a user's folder", [WIN, WIN.toLowerCase(), WIN.replaceAll("\\", "\\\\"), `c:/${US}/${NAME}/x`, `\\${US}\\${NAME}\\x`, `%SystemDrive%\\${US.toLowerCase()}\\${NAME}`, `/c/${US.toLowerCase()}/${NAME}`,
    "/ho" + `me/${NAME}/x`, `/${US}/${NAME}/x`, `file:///${US}/${NAME}/x`, "\\\\wsl$\\Ubuntu\\ho" + `me\\${NAME}`]);
none("made-up users, and paths that name nobody", ["C:\\Users\\you\\x", `C:\\${US}\\u\\x`, "/home/user/x", "/Users/<name>/x", "/home/$USER/x", "/home/${name}/x", "%SystemDrive%\\Users\\%USERNAME%", "/home/runner/work",
    `/${US}/Shared/x`, "C:\\Users\\Public", "GET /users/12/profile", "https://example.com/ho" + "me/news/today", "https://discord.com/api/v9/users/@me"]);

all("a mail address", [AT, `<${AT}>.`, `mailto:${AT}?subject=x`, `${NAME}@` + "163.com", `${NAME}@` + "1a-mail.net", "git@" + "mail-provider.net"]);
none("no mail addresses", ["me@example.com", "1+a@users.noreply.github.com", "noreply@" + "mail-provider.net", "npm@11.2.0", "actions/checkout@" + "v4.1.0", "actions/checkout@" + "v4.1.0-beta.next", "pkg@1.2.x", "icon@2x.png",
    "git@" + "github.com:cindermod/cinder.git", "git clone ssh://git@" + "gitlab.com/a/b", "@types/node"]);

all("a Discord id", [`channel ${ID}`, `It was ${ID}.`, `${ID}.png`, `${ID}n`, `${ID}ULL`, `user_${ID}`, `<@${ID}>`, `"${ID}"`]);
none("no Discord ids", ["100000000000000001", "111111111111111111", "123456789012345678", "0.123456789012345678901", `0.${ID}`, `${ID}.5`, `c0ffee${ID}`, `${ID}ab12`,
    ["92233720", "36854775807"].join(""), ["17669", "31415926535897"].join(""), ["17592884", "7299117063"].join("")]);

all("a private address", [`ssh ${IP}`, `Try ${IP}.`, `http://${IP}:8080/x`, `host_${IP}`, ["100", "99", "3", "4"].join(".")]);
none("no private addresses", ["127.0.0.1", "192.0.2.4", "version 10.0.26300", "8.8.8.8", ["10", "0", "0", "0/8"].join("."), ["192", "168", "0", "0/16"].join("."), `v${IP}`, `${IP}.5`, ["10", "900", "1", "2"].join(".")]);

all("a GitHub token", [token("gh" + "p_", 36), `x=${token("gh" + "s_", 40)};`, token("github" + "_pat_", 60)]);
all("a Discord token", [token("mf" + "a.", 40), [token("M", 24), token("", 6), token("", 30)].join(".")]);
all("a private key", [`${key("RSA")}-----`, `${key("OPENSSH")}-----`, `${key("PGP")} BLOCK-----`]);
const webhook = version => `https://discord.com/api/${version}web` + `hooks/1/${token("", 40)}`;
all("a webhook", [webhook(""), webhook("v10/"), webhook("").replace("discord.com", "discordapp.com")]);

all("a link to an AI chat", ["claude" + ".ai/chat/", "claude" + ".ai/share/", "claude" + ".ai/code/session_", "chatgpt" + ".com/c/", "chatgpt" + ".com/share/", "chat.openai" + ".com/share/", "gemini.google" + ".com/app/",
    "g.co/gem" + "ini/share/", "copilot.microsoft" + ".com/shares/", "github.com/cop" + "ilot/share/", "app.devin" + ".ai/sessions/", "perplexity" + ".ai/search/", "jules.google" + ".com/task/"].map(c => `https://${c}01abc`));
none("pages that aren't chats", ["https://claude.ai/download", "https://github.com/copilot", "https://chatgpt.com/", "https://openai.com/research/x"]);
check("allowed on purpose", findPrivate(`${WIN} // private-check: ok, the test needs it`), []);
check("one line, two kinds, and only the kinds", findPrivate(`${WIN} ${ID} ${ID}`), ["a user's folder", "a Discord id"]);

// Lines AI tools add.
const by = "Co-authored" + "-by: ", gen = "Gene" + "rated ";
const ai = [by + "Claude <noreply@example.com>", by + "Claude Opus 4 <x@example.com>", by + "Claude Vale <noreply@anthropic" + ".com>", by + "Codex <codex@example.com>", by + "Windsurf <x@example.com>", by + "Jules <bot@example.com>",
    by + "devin-ai-integration[bot] <1+devin-ai-integration[bot]@users.noreply.github.com>", by + "Alice <1+Copilot@users.noreply.github.com>", "Assisted" + "-by: GPT-6", "- Reviewed" + "-by: Copilot", "Reviewed" + "-by: Claude",
    "Claude" + "-Session: https://example.com/x", "Codex" + " session: x", gen + "with [Claude Code](https://example.com)", "\u{1F916} " + gen + "with Claude", gen + "by GitHub Copilot", "Bu" + "ilt with Cursor", "Imple" + "mented by Devin.",
    "Made with the" + " help of ChatGPT", "With" + " some help from Gemini", "written" + " by ChatGPT", "written" + " by OpenAI's Codex", "Reviewed" + " by Claude"];
check("lines AI tools add", ai.filter(l => !isAttribution(l)), []);
check("people and ordinary text", [by + "Alice <alice@example.com>", by + "Claude Vale <claude@example.com>", by + "Claude <claude@example.com>", by + "Devin Vale <devin@example.com>", "Reviewed" + "-by: Claude Vale", "written" + " by Claude Vale",
    by + "Alice <alice@openai" + ".com>", "Signed-off-by: Bob <bob@example.com>", "The agents write most of the code", "gene" + "rated by tools/maps.py", "fix(ui): move the cursor by one", "made" + " with cursor pointers",
    "Requested" + "-by: Alice, move the cursor", "Session: closed with the window", "feat: open links to ChatGPT", "docs: how to write a plugin with an AI"].filter(isAttribution), []);

// Texts.
const kinds = found => found.map(f => f.what);
check("in a message", kinds(findInText(`fix: a thing\n\nWhy.\n\n${ai[0]}`, "the text")), ["a line an AI tool added about itself"]);
check("a heading of a description is read", kinds(findInText(`# On ${WIN}\n\nText`, "the text")), ["a user's folder"]);
check("an address in a co-author line is fine", findInText(`${by}Alice <${AT}>`, "the text"), []);
const signed = "Signed-off" + "-by: ";
check("but what else is in such a line is read", [`${signed}Alice <${AT}> ${WIN}`, `${by}Alice <${AT}> ${ID}`, `${signed}${WIN} <${AT}>`, `${signed}Alice <${WIN}>`, `${signed}Alice <${AT}> ${AT}`].map(l => kinds(findInText(l, "the text"))),
    [["a user's folder"], ["a Discord id"], ["a user's folder"], ["a user's folder"], ["a mail address"]]);
const other = NAME + "@" + "second-mail.net";
check("a second address in front is read", [`${signed}${other} <${AT}>`, `${by}${other} Alice <${AT}>`, `${signed}${other} ${AT}`].map(l => kinds(findInText(l, "the text")).includes("a mail address")), [true, true, true]);
check("a name with a handle", findInText(`${signed}Alice (@alice) <${AT}>\n${by}Alice @alice <${AT}>\n${signed}${AT} Alice <${AT}>`, "the text"), []);
check("a name that is the address itself", findInText(`${signed}${AT} <${AT}>\n${signed}${AT}`, "the text"), []);
const HINT = "# Please enter the commit message for your changes. Lines starting\n# with '#' will be ignored, and an empty message aborts the commit.\n#\n";
check("git's own block isn't read, other comments are", withoutGitsPart(`fix: a\n\n# ${WIN}\n\n${HINT}#\tnew file: ${WIN}\n`), `fix: a\n\n# ${WIN}\n\n`);
check("comments without git's word that it ignores them are read", [`fix: a\n\n# ${WIN}\n`, `fix: a\n\n${HINT.replace("ignored", "kept")}# ${WIN}\n`, `${HINT}\n${HINT.replace("ignored", "kept")}# ${WIN}\n`].map(t => withoutGitsPart(t) === t), [true, true, true]);
check("another comment sign", withoutGitsPart(`fix: a\n${HINT.replaceAll("#", ";")}; ${ID}\n`), "fix: a\n");
const CUT = "# ------------------------ >8 ------------------------\n# Do not modify or remove the line above.\n";
check("below the scissors only the staged change isn't read", withoutGitsPart(`fix: a\n${HINT}${CUT}-${ID}\n${WIN}\n`, new Set([`-${ID}`])), `fix: a\n${WIN}\n`);

// Diffs.
const diff = ["diff --git a/a.md b/a.md", "--- a/a.md", "+++ b/a.md", "@@ -1,2 +7,3 @@", " same", `-${WIN}`, "+fine", `+${WIN}`, "\\ No newline at end of file"].join("\n");
check("only what a diff adds, with its line", findInDiff(diff), [{ what: "a user's folder", where: "a.md, line 9" }]);
check("a merge: only what no parent has", findInDiff(["diff --combined a b.md", "--- a/a b.md", "+++ b/a b.md\t", "@@@ -1,2 -1,2 +1,4 @@@", `+ ${WIN}`, ` +${IP}`, "- gone", `++${ID}`, "  same"].join("\n")),
    [{ what: "a Discord id", where: "a b.md, line 3" }]);
const added = (file, line) => findInDiff(["diff --git a/x b/x", "--- a/x", `+++ b/${file}`, "@@ -0,0 +1 @@", `+${line}`].join("\n")).length, OWN = ["security@", "contact@"].map(n => n + "inimi.dev");
check("the project's addresses are fine on its website", OWN.map(a => added("website/app/page.tsx", a)), [0, 0]);
check("only there, and only those", [added("docs/x.md", OWN[0]), added("a/website/x.md", OWN[0]), added("website/x.md", "x-" + OWN[0]), added("website/x.md", AT)], [1, 1, 1, 1]);
check("the one for questions also in the README and the contribution guide", ["README.md", "CONTRIBUTING.md"].map(f => added(f, OWN[1])), [0, 0]);
check("no other address there, and in no other README", [added("README.md", OWN[0]), added("CONTRIBUTING.md", AT), added("README.md", "x-" + OWN[1]), added("docs/README.md", OWN[1])], [1, 1, 1, 1]);
check("a line that looks like a header", kinds(findInDiff(["diff --git a/a b/a", "--- a/a", "+++ b/a", "@@ -0,0 +1,2 @@", "+++ b/x", `+${ID}`].join("\n"))), ["a Discord id"]);
done();
