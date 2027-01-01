// Get Help on the Cinder page (ui/native_page.cpp): its addresses are the project's own, and its report is only what
// "cinder --doctor --share" says.
import fs from "node:fs";
import path from "node:path";
import { R, check, done, ok } from "./harness.mjs";

const repo = path.join(R, "..");
const read = file => fs.readFileSync(path.join(repo, file), "utf8");
const page = read("runtime/ui/native_page.cpp"), os = read("runtime/platform/linux/os.cpp");
const url = name => page.match(new RegExp(`${name}\\[\\] = "([^"]+)"`))?.[1];

ok("the Discord server is the one the README and the issue page name", !!url("kServerUrl") && read("README.md").includes(url("kServerUrl")) && read(".github/ISSUE_TEMPLATE/config.yml").includes(url("kServerUrl")), url("kServerUrl"));
const issue = new URL(url("kIssueUrl"));
check("the form is this project's", issue.origin + issue.pathname, url("kSourceUrl") + "/issues/new");
ok("... and it is there", fs.existsSync(path.join(repo, ".github/ISSUE_TEMPLATE", issue.searchParams.get("template"))));

ok("the launcher makes the report", /argv\[\] = \{launcher, "--doctor", "--share", nullptr\};/.test(os));
const set = [...page.matchAll(/g_help_report = (.*?);/g)].map(m => m[1]);
check("nothing else is put into it", set, ["utf8_repair(text)"]);
ok("... and it is made off Discord's threads", /plat::start_thread\([^\n]*\n\s*std::string text = os_support_report\(/.test(page));
ok("it is copied as it is shown", /text = g_help_report;[\s\S]{0,120}clipboard_copy\(text \+ "\\n"/.test(page));
done();
