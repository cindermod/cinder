#!/usr/bin/env node
// Finds what MSVC refuses with C2712 ("Cannot use __try in functions that require object
// unwinding"): a function with a SEH_TRY block that also has an object that must be destroyed: a
// local variable, a by-value parameter or a temporary whose type has a destructor. On Linux SEH_TRY
// is sigsetjmp, so the Linux build compiles such a function and only the Windows build fails.
//
//   node tools/seh_lint.mjs [files...]   check the given .cpp files (default: every runtime .cpp
//                                        that uses SEH_TRY); exits 1 and lists each function found
//
// How: clang parses each file for Linux with CINDER_SEH_LINT (core/seh.h then makes SEH_TRY a real
// __try) and dumps the syntax tree, where clang itself marks every variable it has to destroy
// ("destroyed") and every temporary it binds for destruction (CXXBindTemporaryExpr). A function
// body (each lambda is one of its own, as for MSVC) with a __try and any of those is reported;
// statics are not destroyed by the function, so they don't count.
// This is stricter than clang's own MSVC target, which refuses only objects still alive at the
// __try; MSVC's documented rule is any object the function must unwind, so the lint follows that.
// Not covered: a constructor's member destructors (whether MSVC counts those for C2712 isn't known).
// Needs clang++. Files that only build on Windows (build.sh's SKIP list) can't be parsed here and
// are listed as not checked; a file clang can't parse (a missing header) is a failure, not a pass.
// runtime/test/sehlint_test.mjs runs it with the other tests.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// A pinned target (the Linux headers the tree is parsed with) and no error limit: clang raises one
// error per __try on this target and would stop after 20.
const FLAGS = ["--target=x86_64-pc-linux-gnu", "-ferror-limit=0", "-fms-extensions", "-std=c++20", "-w", "-DCINDER_SEH_LINT",
    "-I.", "-Iplatform/linux/include", "-Ithird_party/minhook/include", "-Ithird_party/json", "-Ithird_party/quickjs"];
// build.sh's Win32-only sources (its SKIP list, read from there): they need the real Windows headers.
export const WINDOWS_ONLY = (/^SKIP="([^"]*)"/m.exec(fs.readFileSync(path.join(R, "build.sh"), "utf8"))?.[1] ?? "").split(/\s+/).filter(Boolean);
// Errors every checked file has and that don't cut the tree short: __try on a Linux target (the
// SEHTryStmt is still in the tree), and platform/linux/include/windows.h defining MSVC's
// _Interlocked* builtins under -fms-extensions. Any other error means a half-parsed file.
const EXPECTED_ERRORS = [/SEH '__try' is not supported on this target/, /definition of builtin function '_Interlocked\w+'/];
const CONTEXTS = new Set(["FunctionDecl", "CXXMethodDecl", "CXXConstructorDecl", "CXXDestructorDecl", "CXXConversionDecl", "LambdaExpr"]);

export function hasClang() {
    return spawnSync("clang++", ["--version"], { stdio: "ignore" }).status === 0;
}

export function defaultFiles(root = R) {
    const out = [];
    const walk = dir => {
        for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
            const rel = path.posix.join(dir, e.name);
            if (e.isDirectory()) { if (!["third_party", "platform", "out", "test", "node_modules", "tools"].includes(e.name)) walk(rel); }
            else if (e.name.endsWith(".cpp") && fs.readFileSync(path.join(root, rel), "utf8").includes("SEH_TRY")) out.push(rel);
        }
    };
    for (const d of ["core", "ui", "plugins"]) if (fs.existsSync(path.join(root, d))) walk(d);
    return out.sort();
}

// A dump line: "| |-Kind 0x... <range> ..."; its depth is the width of the tree prefix.
const LOC = /(?:([^\s<>:,']+\.(?:cpp|cc|c|h|hpp|inc)):(\d+):\d+|line:(\d+):\d+)/g;
const typeOf = line => { const m = /'([^']*)'(?::'([^']*)')?/.exec(line); return m ? (m[2] ?? m[1]) : "?"; };

// Runs clang on one file; returns { found: [{ name, line, objects }], err }.
function scan(file, root) {
    return new Promise((resolve, reject) => {
        const target = path.resolve(root, file);
        const p = spawn("clang++", [...FLAGS, "-fsyntax-only", "-Xclang", "-ast-dump", file], { cwd: root });
        const rl = readline.createInterface({ input: p.stdout });
        const stack = [], found = [];
        let curFile = "", curLine = 0;
        const inTarget = f => f && path.resolve(root, f) === target;
        const close = c => { if (c.seh && c.objects.length && c.inMain) found.push(c); };
        rl.on("line", raw => {
            const m = /^([| `-]*)([A-Za-z]+)/.exec(raw);
            if (!m) return;
            const depth = m[1].length, kind = m[2];
            // clang names a file only when it changes from the last location printed, so every
            // location on the line moves the position on; the node starts at the first one.
            let startFile = curFile, startLine = curLine, first = true;
            for (const loc of raw.matchAll(LOC)) {
                if (loc[1]) { curFile = loc[1]; curLine = +loc[2]; } else curLine = +loc[3];
                if (first) { startFile = curFile; startLine = curLine; first = false; }
            }
            while (stack.length && stack.at(-1).depth >= depth) close(stack.pop());
            if (CONTEXTS.has(kind)) {
                const lambda = kind === "LambdaExpr";
                // A lambda's call operator is dumped inside its LambdaExpr: that body is the lambda's.
                if (!lambda && stack.some(c => c.lambda && c.depth < depth) && / operator\(\) /.test(raw)) return;
                const name = lambda ? "(lambda)" : (/ (?:used |referenced |implicit |constexpr |inline )*([~\w:]+|operator\S+) '/.exec(raw)?.[1] ?? "?");
                stack.push({ depth, lambda, name, line: startLine, inMain: inTarget(startFile), seh: false, objects: [] });
                return;
            }
            const top = stack.at(-1);
            if (!top) return;
            // Where an object is: its line in the file, or the header a default argument comes from.
            const at = inTarget(startFile) ? `line ${startLine}` : `from ${path.basename(startFile)}`;
            if (kind === "SEHTryStmt") top.seh = true;
            // (statics and thread_locals are not destroyed by the function; a structured binding is
            // a DecompositionDecl holding the whole object)
            else if ((kind === "VarDecl" || kind === "ParmVarDecl" || kind === "DecompositionDecl") && / destroyed\b/.test(raw)
                && !/ static | tls\w*\b/.test(raw))
                top.objects.push({ what: kind === "ParmVarDecl" ? "parameter" : kind === "DecompositionDecl" ? "structured binding" : "local", type: typeOf(raw), at });
            else if (kind === "CXXBindTemporaryExpr")
                top.objects.push({ what: "temporary", type: typeOf(raw), at });
        });
        let err = "";
        p.stderr.on("data", d => { err += d; });
        p.on("error", reject);
        p.on("close", () => { while (stack.length) close(stack.pop()); resolve({ found, err }); });
    });
}

export async function lint(files, root = R) {
    const findings = [], skipped = [], failed = [];
    for (const file of files) {
        if (WINDOWS_ONLY.includes(file)) { skipped.push(file); continue; }
        const { found, err } = await scan(file, root);
        // A missing header or any unexpected error leaves a partial tree that would pass: count the
        // file as failed instead.
        const bad = /fatal error: .*/.exec(err)?.[0]
            ?? err.split("\n").find(l => /\berror: /.test(l) && !EXPECTED_ERRORS.some(e => e.test(l)));
        if (bad) { failed.push(`${file}: ${bad.trim()}`); continue; }
        for (const c of found) findings.push({ file, line: c.line, name: c.name, objects: c.objects });
    }
    return { findings, skipped, failed };
}

export function report({ findings, skipped = [], failed = [] }) {
    const out = [];
    for (const f of findings) {
        out.push(`${f.file}:${f.line}: ${f.name}: SEH_TRY in a function that must destroy objects (MSVC C2712)`);
        for (const o of f.objects.slice(0, 6)) out.push(`    ${o.at}: ${o.what} of type ${o.type}`);
        if (f.objects.length > 6) out.push(`    … ${f.objects.length - 6} more`);
    }
    if (findings.length) out.push("Fix: move the guarded code into a small helper with no objects of its own (see core/seh.h).");
    for (const f of failed) out.push(`could not parse ${f}`);
    if (skipped.length) out.push(`not checked (Windows-only, need the real Windows headers): ${skipped.join(", ")}`);
    return out.join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    if (!hasClang()) { console.error("seh_lint: needs clang++"); process.exit(2); }
    const files = process.argv.slice(2).length ? process.argv.slice(2) : defaultFiles();
    const res = await lint(files);
    const text = report(res);
    if (text) console.log(text);
    const checked = files.length - res.skipped.length - res.failed.length;
    console.log(res.findings.length ? `\n${res.findings.length} function(s) MSVC will refuse`
        : res.failed.length ? `seh_lint: ${res.failed.length} file(s) could not be parsed` : `seh_lint: ${checked} file(s) clean`);
    process.exit(res.findings.length || res.failed.length ? 1 : 0);
}
