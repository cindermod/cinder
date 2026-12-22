// tools/private-check.mjs: private details are found, made-up ones aren't, and no value is printed whole.
import { findPrivate, findInDiff } from "../../tools/private-check.mjs";
let bad = 0, n = 0;
const check = (name, got, want) => { n++; const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) { bad++; console.log("FAIL", name, "\n    want", JSON.stringify(want), "\n    got ", JSON.stringify(got)); } };
const kinds = line => findPrivate(line).map(f => f.what);

// Put together here, so that this file holds nothing the check would find.
const user = "C:\\Us" + "ers\\Martha\\AppData", id = "48271905" + "3364817293", at = "martha" + "@" + "mail-provider.net";
check("a user's folder", kinds(user), ["a user's folder"]);
check("on Linux and macOS", [kinds("/ho" + "me/martha/x"), kinds("/Us" + "ers/martha/x")], [["a user's folder"], ["a user's folder"]]);
check("made-up users", ["C:\\Users\\you\\x", "/home/user/x", "/Users/<name>/x", "/home/$USER/x", "/home/runner/work"].flatMap(kinds), []);
check("a mail address", kinds(at), ["a mail address"]);
check("made-up and GitHub's own addresses", ["me@example.com", "1+a@users.noreply.github.com", "npm@11.2.0"].flatMap(kinds), []);
check("a Discord id", kinds(`channel ${id}`), ["a Discord id"]);
check("made-up ids", ["100000000000000001", "111111111111111111", "123456789012345678", "0.123456789012345678901"].flatMap(kinds), []);
check("a private address", kinds("ssh 192.168." + "1.20"), ["a private address"]);
check("no private address", ["127.0.0.1", "192.0.2.4", "version 10.0.26300", "8.8.8.8"].flatMap(kinds), []);
check("an AI session", kinds("https://claude" + ".ai/code/session_01abc"), ["a link to an AI session"]);
check("allowed on purpose", kinds(`${user} // private-check: ok, the test needs it`), []);
check("the value isn't printed whole", findPrivate(`${id}`)[0].shown, "4827...");
const diff = ["diff --git a/a.md b/a.md", "--- a/a.md", "+++ b/a.md", "@@ -1,2 +7,3 @@", " same", `-${user}`, "+fine", `+${user}`].join("\n");
check("only what a diff adds, with its line", findInDiff(diff).map(f => `${f.where} ${f.what}`), ["a.md:9 a user's folder"]);
console.log(`${n - bad}/${n} passed`);
process.exitCode = bad ? 1 : 0;
