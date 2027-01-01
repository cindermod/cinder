// Node test: no code that is built for Linux makes a std::filesystem::path from wide text or turns one into it. The compiler
// of a release (g++ 11, tools/build_linux_release.sh) throws there for every letter outside ASCII, and that ends Discord for
// somebody whose home folder has one in its name; the newer compiler of a developer doesn't. cinder_wide(path.native()) and wpath(text)
// (core/wpath.h) do it. This finds what the text of the source shows; test/linux_start_test.sh asks the finished library.
// Also: what is built for macOS doesn't use Cinder's folder as wide text, which isn't there. Few people build that one.
// Run: node runtime/test/wide_paths_test.mjs
import fs from "node:fs";
import path from "node:path";
import { check, done, ok, R } from "./harness.mjs";
import { WINDOWS_ONLY } from "../tools/seh_lint.mjs";

// What of a condition is known when a library is built: true, false, or undefined (both sides are looked at).
const LINUX = { __linux__: true, _WIN32: false, __APPLE__: false, _M_ARM64: false, _MSC_VER: false, _M_X64: false }, MAC = { ...LINUX, __linux__: false, __APPLE__: true };
function holds(line, KNOWN) {
    const [, word, rest] = /^\s*#\s*(ifdef|ifndef|if|elif)\s+(.*)$/.exec(line);
    if (word === "ifdef") return KNOWN[rest.trim()];
    if (word === "ifndef") return KNOWN[rest.trim()] === undefined ? undefined : !KNOWN[rest.trim()];
    const expr = rest.replace(/defined\s*\(?\s*(\w+)\s*\)?/g, (_, name) => String(KNOWN[name])).trim();
    // (only what is made of known names: "!false && !false")
    return /^(?:true|false|[!&|()\s])+$/.test(expr) ? Boolean(new Function(`return ${expr}`)()) : undefined;
}

// The lines of a source that this system's compiler sees, without comments, and with nothing but the quotes left of a text. The
// others stay as empty lines.
function linesFor(source, known) {
    const text = source.replaceAll("\r\n", "\n").replace(/\/\/[^\n]*|\/\*[^]*?\*\/|R"(\w*)\([^]*?\)\1"|"(?:\\[^]|[^"\\\n])*"|(?<!\w)'(?:\\[^]|[^'\\\n])+'/g,
        m => (m[0] === "/" ? " " : m[0] === "'" ? "' '" : '""') + m.replace(/[^\n]/g, ""));
    const open = [];    // of each #if: whether this part counts, and whether an earlier one surely did
    return text.split("\n").map(line => {
        if (/^\s*#\s*if/.test(line)) { const v = holds(line, known); open.push({ on: v !== false, was: v === true }); }
        else if (/^\s*#\s*elif/.test(line)) { const o = open.at(-1), v = holds(line, known); o.on = !o.was && v !== false; o.was ||= v === true; }
        else if (/^\s*#\s*else/.test(line)) { const o = open.at(-1); o.on = !o.was; }
        else if (/^\s*#\s*endif/.test(line)) open.pop();
        else if (open.every(o => o.on)) return line;
        return "";
    });
}

const forLinux = source => linesFor(source, LINUX);

const PATH = String.raw`(?:(?:std::)?filesystem|(?:\w+::)*fs)::path`, WIDE = String.raw`std::wstring`;
const all = (lines, pattern) => lines.flatMap(l => [...l.matchAll(new RegExp(pattern, "g"))].map(m => m[1]));
const oneOf = names => `(?:${[...names].join("|") || "(?!)"})`;

// The functions that give wide text, and those that take a path first, by their name in any of the sources.
function functions(files) {
    const lines = [...files.values()].flat(), taking = type => all(lines, String.raw`\b(\w+)\s*\(\s*(?:const\s+)?${type}\s*&?\s*\w*\s*[,)]`);
    const both = new Set(taking(WIDE));   // (two functions with one name)
    return {
        wide: new Set(all(lines, String.raw`\b${WIDE}&?\s+(?:\w+::)*(\w+)\s*\(\s*(?:\)|const\b|std::|HMODULE|bool\b)`)),
        takes: new Set(taking(PATH).filter(n => !both.has(n))),
    };
}

// The places in a source, "line: text", where a path meets wide text. A name is what it was last declared as above.
function meetings(lines, { wide, takes }) {
    const kind = new Map();
    const names = k => oneOf([...kind].filter(([, v]) => v === k).map(([n]) => n));
    return lines.flatMap((l, i) => {
        for (const [, type, name] of l.matchAll(new RegExp(String.raw`\b(${WIDE}|${PATH}|std::string|auto)\s*&?\s+(\w+)\s*(?=[;=,){(:])`, "g")))
            kind.set(name, type === WIDE ? "wide" : type === "std::string" || type === "auto" ? "" : "path");
        const text = String.raw`(?:L""|${oneOf([...wide, WIDE, "std::to_wstring", "cinder_wide"])}\s*\(|${names("wide")}\b(?!\s*(?:\.empty\(|\.size\(|\()))`;
        const rules = [
            String.raw`\.(?:generic_)?wstring\s*\(`,
            String.raw`\/=?\s*\(?\s*L""`,
            String.raw`\b${PATH}\s*(?:&?\s+\w+\s*)?[({=]\s*${text}`,                     // path(text), path p(text), path p = text
            String.raw`(?<![\w.>:]|${WIDE}&?\s+)${names("path")}\s*(?:\+=|\/=|\/|=)\s*${text}`,   // p += text, p / text, p = text
            String.raw`(?<![\w.>])${oneOf(takes)}\s*\(\s*${text}`,                       // read_file(text)
            String.raw`\b(?:(?:std::)?filesystem|fs)::\w+\s*\(\s*${text}`,                // std::filesystem::exists(text)
        ];
        return rules.some(r => new RegExp(r).test(l)) ? [`${i + 1}: ${l.trim()}`] : [];
    });
}

// ---- made-up sources: what counts, and what doesn't
const look = (...sources) => {
    const files = new Map(sources.map((s, i) => [String(i), forLinux(s)]));
    return [...files.values()].flatMap(l => meetings(l, functions(files)).map(m => m.split(": ")[0])).map(Number);
};
const bad = [
    "std::wstring g_dir;", "std::wstring folder();", "void open_it(const std::filesystem::path& p);", "namespace fs = std::filesystem;",
    "g_dir = linux_dir().wstring();", "auto w = p.generic_wstring();", "const std::filesystem::path dir(g_dir);", "fs::path a = folder();",
    "auto b = std::filesystem::path(g_dir) / \"x\";", "open_it(g_dir);", "fs::path old = path;", "old += L\".old\";", "return dir / L\"x\";",
    "std::ifstream f(plat::fs::path(folder()));", "old = g_dir;", "const std::wstring& s = x; fs::path q{s};",
    "std::wstring old = folder();", "old += L\"x\";", "open_it(s);", "fs::path r = q / (L\"x\" + s);", "if (fs::exists(g_dir, ec)) {}", "fs::rename(r, q);",
].join("\n");
check("every way from a path to wide text and back is found", look(bad), [5, 6, 7, 8, 9, 10, 12, 13, 14, 15, 16, 19, 20, 21]);
check("what goes through Cinder's own, or isn't built for Linux, is fine", look([
    "std::wstring g_dir, native(); // p.wstring()", "/* path(g_dir)\n   p.wstring() */ const char* s = \"p.wstring()\";", "fs::path a = wpath(g_dir), b(cinder_utf8(g_dir));",
    "g_dir = cinder_wide(p.native());", "std::string utf8(const std::wstring& w); std::string utf8(const fs::path& p);", "utf8(g_dir);", "g_dir += L\"/x\"; std::wstring w = g_dir + L\"x\";", "#ifdef _WIN32", "g_dir = p.wstring();", "#elif defined(__APPLE__)", "g_dir = p.wstring();", "#endif",
    "#if defined(_WIN32) || defined(__APPLE__)", "fs::path c(g_dir);", "#endif", "#ifndef __linux__", "fs::path c(g_dir);", "#endif",
].join("\n")), []);
check("a part for Linux and one that depends on something else are looked at", look([
    "#ifdef _WIN32", "#else", "x = p.wstring();", "#endif", "#if defined(_WIN32) || defined(__linux__)", "x = p.wstring();", "#endif", "#ifdef CINDER_PROBES", "x = p.wstring();", "#endif",
].join("\n")), [3, 6, 9]);

check("Windows line endings keep the same Linux branches", look("#ifdef _WIN32\r\n#else\r\nx = p.wstring();\r\n#endif\r\n"), [3]);

// ---- Cinder's own
const files = new Map(fs.readdirSync(R, { recursive: true }).map(f => f.replace(/\\/g, "/"))
    .filter(f => /^(core|ui|plugins|platform\/linux)\/.*\.(cpp|h)$/.test(f) && !/(^|\/)test\//.test(f) && !WINDOWS_ONLY.includes(f)).sort()
    .map(f => [f, forLinux(fs.readFileSync(path.join(R, f), "utf8"))]));
const known = functions(files);
ok("the sources and what they call are there", files.has("core/vpcore.cpp") && files.has("platform/linux/os.cpp") && !files.has("core/platform_win.cpp") &&
    known.wide.has("native_page_cinder_dir") && known.takes.has("cinder_import_vencord_file"), JSON.stringify([...known.wide]));
check("no path meets wide text in what is built for Linux", [...files].flatMap(([f, l]) => meetings(l, known).map(m => `${f}:${m}`)), []);

// ---- macOS: core/wpath.h and native_page_cinder_dir() (core/vpcore.cpp) aren't part of its library, plat::data_dir() is
const onMac = source => linesFor(source, MAC).flatMap((l, i) => /\b(?:wpath|native_page_cinder_dir)\s*\(/.test(l) && !/^\s*extern\b/.test(l) ? [i + 1] : []);
check("a use that macOS sees is found, others aren't", onMac([
    "extern std::wstring native_page_cinder_dir();", "a = wpath(b);", "#ifdef __APPLE__", "#else", "a = wpath(b);", "#endif", "#ifndef __APPLE__", "c = native_page_cinder_dir();", "#endif", "c = native_page_cinder_dir();",
].join("\n")), [2, 10]);
const built = [.../^SRCS=\(([^)]*)\)/m.exec(fs.readFileSync(path.join(R, "platform/mac/build.sh"), "utf8"))[1].matchAll(/\S+\.cpp/g)].map(m => m[0]).filter(f => !f.startsWith("out/"));
ok("what macOS builds is known", built.includes("ui/native_page.cpp") && built.length > 10, built.join(" "));
check("nothing that macOS builds needs them", built.flatMap(f => onMac(fs.readFileSync(path.join(R, f), "utf8")).map(n => `${f}:${n}`)), []);
done();
