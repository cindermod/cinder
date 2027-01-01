// Node test: an error that one of Cinder's functions throws must reach a plugin's (and DataStore's) catch. QuickJS marks
// what JS_ThrowInternalError and JS_NewInternalError make as uncatchable, so Cinder uses the other kinds.
// And Cinder's start, which reads what people write, stands behind core/no_throw.h: an exception nobody catches ends Discord.
// Run: node runtime/test/native_errors_test.mjs
import fs from "node:fs";
import path from "node:path";
import { check, done, R } from "./harness.mjs";

const files = fs.readdirSync(R, { recursive: true }).map(f => f.replace(/\\/g, "/"))
    .filter(f => /\.(cpp|h|mm)$/.test(f) && !/(^|\/)(node_modules|third_party|test|out)\//.test(f));
check("no error that JavaScript can't catch", files.filter(f => /\bJS_(Throw|New)InternalError\(/.test(fs.readFileSync(path.join(R, f), "utf8"))), []);
const core = fs.readFileSync(path.join(R, "core/vpcore.cpp"), "utf8");
check("vp_main runs only inside vp_start, which catches its exceptions and then lets a waiting sign-in go",
    [...core.matchAll(/^.*\bvp_main\b(?=[,(]).*$/gm)].map(m => m[0].trim()).filter(l => !l.startsWith("//")),
    ["static DWORD WINAPI vp_main(LPVOID self) {", 'if (!cinder_no_throw("vpcore: the start", [&] { vp_main(self); })) cinder_js_not_started();']);
done();
