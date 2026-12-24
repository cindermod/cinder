// Node test: tools/seh_lint.mjs, the Linux check for MSVC's C2712 (no __try in a function that must
// destroy objects). First the repository: every runtime .cpp using SEH_TRY that Linux can parse is
// clean. Then a fixture without the standard library is compiled by clang for MSVC
// (x86_64-pc-windows-msvc): the lint must find every function that compiler refuses and none of the
// safe ones. clang's MSVC target only refuses objects alive at the __try; MSVC's rule is any object
// the function must unwind, so the lint also flags by-value parameters and earlier temporaries.
// A second fixture checks the std types Cinder's code uses.
// Only on Linux: the lint parses the sources with Linux's headers. tools/checks.py (SYSTEM) names it as not run elsewhere.
// Skipped on another system or when clang++ is missing, except in CI (CI set), where that fails: CI's Linux job installs it.
// Run: node runtime/test/sehlint_test.mjs
import "./keep_in_folder.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const L = await import(pathToFileURL(path.join(R, "tools", "seh_lint.mjs")).href);

if (process.platform !== "linux") {
    if (process.env.CI) { console.log("FAIL sehlint: only for Linux (tools/checks.py must not pick it here)\n\n0/1 passed"); process.exit(1); }
    console.log("SKIP sehlint: it needs Linux's headers\n\n0/0 passed");
    process.exit(0);
}
if (!L.hasClang()) {
    if (process.env.CI) { console.log("FAIL sehlint: clang++ not found (CI's tests job must install it)\n\n0/1 passed"); process.exit(1); }
    console.log("SKIP sehlint: clang++ not found\n\n0/0 passed");
    process.exit(0);
}

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};

// ---- the repository
const files = L.defaultFiles(R);
const repo = await L.lint(files, R);
check("every runtime .cpp with SEH_TRY is clean for MSVC (see tools/seh_lint.mjs)", L.report({ ...repo, skipped: [] }), "");
check("and all of them parsed", repo.failed, []);
check("the Windows-only list is build.sh's SKIP list, and every file in it exists",
    [L.WINDOWS_ONLY.length > 0, L.WINDOWS_ONLY.filter(f => !fs.existsSync(path.join(R, f)))], [true, []]);
check("exactly the Windows-only files using SEH_TRY were not checked", repo.skipped, files.filter(f => L.WINDOWS_ONLY.includes(f)));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sehlint-"));
const names = r => r.findings.map(f => f.name).sort();

// ---- against clang's MSVC target: no standard library, so it compiles there.
const plain = `
struct D { D(); D(const D&); ~D(); int x; };
struct P { int a, b; };
D make();
void take(D);
int bad_local(const int* p) { D d; int r = 0; __try { r = *p; } __except (1) { r = -1; } return r; }
int bad_param(D d, const int* p) { int r = 0; __try { r = *p; } __except (1) { r = -1; } return r; }
int bad_temp(const int* p) { take(make()); int r = 0; __try { r = *p; } __except (1) { r = -1; } return r; }
int ok_pod(const int* p) { P q{1, 2}; int r = q.a; __try { r = *p; } __except (1) { r = -1; } return r; }
int ok_static(const int* p) { static D d; int r = 0; __try { r = *p; } __except (1) { r = -1; } return r; }
int ok_refs(const D& d, D* q, const int* p) { int r = 0; __try { r = *p; } __except (1) { r = -1; } return r; }
int ok_helper(const int* p) { int r = 0; __try { r = *p; } __except (1) { r = -1; } return r; }
int ok_outer(const int* p) { D d; return ok_helper(p); }
int ok_lambda(const int* p) { D d; auto f = [p]() { int r = 0; __try { r = *p; } __except (1) { r = -1; } return r; }; return f(); }
int bad_in_lambda(const int* p) { auto f = [p]() { D d; int r = 0; __try { r = *p; } __except (1) { r = -1; } return r; }; return f(); }
`;
fs.writeFileSync(path.join(tmp, "plain.cpp"), plain);
const lines = plain.split("\n");
// clang stops at the first such error in a file, so each function is compiled on its own.
const head = lines.filter(l => l && !/^int \w+\(/.test(l)).join("\n");
const refused = [];
for (const l of lines.filter(l => /^int \w+\(/.test(l))) {
    const name = /^int (\w+)\(/.exec(l)[1];
    const deps = name === "ok_outer" ? lines.find(x => x.startsWith("int ok_helper(")) + "\n" : "";
    fs.writeFileSync(path.join(tmp, "one.cpp"), `${head}\n${deps}${l}\n`);
    const cl = spawnSync("clang++", ["--target=x86_64-pc-windows-msvc", "-fms-extensions", "-std=c++20", "-c", "-o", path.join(tmp, "one.obj"), "one.cpp"], { cwd: tmp, encoding: "utf8" });
    if (/'__try' is not permitted in functions that require object unwinding/.test(cl.stderr)) refused.push(name);
    else if (cl.status !== 0) refused.push(`${name} (did not compile: ${cl.stderr.split("\n")[0]})`);
}
refused.sort();
// Some clang versions don't raise this for the MSVC target (22 doesn't): then the comparison would
// pass without testing anything, so it is skipped, and the fixed list below is what checks the lint.
const msvcRefuses = refused.includes("bad_local");
const got = await L.lint([path.join(tmp, "plain.cpp")], R);
// A lambda is reported as "(lambda)" in the function around it: map it back by line.
const plainNames = [...new Set(got.findings.map(f => f.name === "(lambda)" ? /^int (\w+)\(/.exec(lines[f.line - 1])?.[1] : f.name))].sort();
if (msvcRefuses) {
    check("clang's MSVC target refuses the locals alive at the __try (fixture sanity)", refused, ["bad_in_lambda", "bad_local"]);
    check("the lint finds everything the MSVC target refuses", refused.filter(x => !plainNames.includes(x)), []);
} else console.log("SKIP clang's MSVC target raises no C2712 here: comparison with it not run");
check("and nothing that is safe", plainNames.filter(x => !x.startsWith("bad_")), []);
check("by-value parameters and earlier temporaries too (MSVC's rule)", plainNames, ["bad_in_lambda", "bad_local", "bad_param", "bad_temp"]);
check("a lambda is its own function: the outer one with the object is not flagged", plainNames.includes("ok_lambda"), false);

// ---- the std types Cinder's code uses (Linux headers, so the lint only)
const stdcpp = `
#include <mutex>
#include <string>
#include <vector>
#include <functional>
#include <cstring>
#include <utility>
std::mutex m;
void use(const std::string&);
int bad_string(const int* p) { std::string s = "x"; int r = 0; __try { r = *p; } __except (1) { r = -1; } return r; }
int bad_vector(const int* p, size_t n) { std::vector<unsigned> v(n); int r = 0; __try { r = *p; } __except (1) { r = -1; } return r; }
int bad_lock(const int* p) { std::lock_guard<std::mutex> lk(m); int r = 0; __try { r = *p; } __except (1) { r = -1; } return r; }
int bad_string_temp(const int* p) { use(std::string("x")); int r = 0; __try { r = *p; } __except (1) { r = -1; } return r; }
int bad_function_param(std::function<void()> f, const int* p) { int r = 0; __try { r = *p; } __except (1) { r = -1; } return r; }
int bad_binding(const int* p) { auto [s, k] = std::pair<std::string, int>{"x", 1}; int r = k; __try { r = *p; } __except (1) { r = -1; } return r; }
int ok_tls(const int* p) { thread_local std::string t; int r = 0; __try { r = *p; } __except (1) { r = -1; } return r; }
bool ok_copy(void* d, const void* s, size_t n) { bool ok = true; __try { memcpy(d, s, n); } __except (1) { ok = false; } return ok; }
int ok_caller(const int* p, size_t n) { std::vector<unsigned> v(n); return ok_copy(v.data(), p, 4) ? 0 : -1; }
`;
fs.writeFileSync(path.join(tmp, "std.cpp"), stdcpp);
check("std types: strings, vectors, lock guards, temporaries and std::function params",
    names(await L.lint([path.join(tmp, "std.cpp")], R)), ["bad_binding", "bad_function_param", "bad_lock", "bad_string", "bad_string_temp", "bad_vector"]);

// ---- many guards in one file: clang raises one error per __try on Linux; past 20 it used to stop
const many = Array.from({ length: 25 }, (_, i) => `int ok_g${i}(const int* p) { int r = 0; __try { r = *p; } __except (1) { r = -1; } return r; }`);
fs.writeFileSync(path.join(tmp, "many.cpp"), `${many.join("\n")}\nstruct D { ~D(); };\nint bad_last(const int* p) { D d; int r = 0; __try { r = *p; } __except (1) { r = -1; } return r; }\n`);
const manyRes = await L.lint([path.join(tmp, "many.cpp")], R);
check("26 guards in one file: parsed whole, the last function still checked", [manyRes.failed, names(manyRes)], [[], ["bad_last"]]);

// ---- any error besides the expected ones is a half-parsed file: a failure
fs.writeFileSync(path.join(tmp, "typo.cpp"), `int f(const int* p) { int r = 0; __try { r = *p; } __except (1) { r = -1; } return r; }\nint g() { return undeclared_thing; }\n`);
check("an unexpected error fails instead of passing", (await L.lint([path.join(tmp, "typo.cpp")], R)).failed.length, 1);

// ---- a file that can't be parsed is a failure, not a pass
fs.writeFileSync(path.join(tmp, "broken.cpp"), `#include "no_such_header.h"\nint f(const int* p) { int r = 0; __try { r = *p; } __except (1) { r = -1; } return r; }\n`);
check("a missing header fails instead of passing", (await L.lint([path.join(tmp, "broken.cpp")], R)).failed.length, 1);

fs.rmSync(tmp, { recursive: true, force: true });
process.stdout.write(`\n${n - bad}/${n} passed\n`);
process.exit(bad ? 1 : 0);
