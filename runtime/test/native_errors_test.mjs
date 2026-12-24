// Node test: an error that one of Cinder's functions throws must reach a plugin's (and DataStore's) catch. QuickJS marks
// what JS_ThrowInternalError and JS_NewInternalError make as uncatchable, so Cinder uses the other kinds.
// Run: node runtime/test/native_errors_test.mjs
import fs from "node:fs";
import path from "node:path";
import { check, done, R } from "./harness.mjs";

const files = fs.readdirSync(R, { recursive: true }).map(f => f.replace(/\\/g, "/"))
    .filter(f => /\.(cpp|h|mm)$/.test(f) && !/(^|\/)(node_modules|third_party|test|out)\//.test(f));
check("no error that JavaScript can't catch", files.filter(f => /\bJS_(Throw|New)InternalError\(/.test(fs.readFileSync(path.join(R, f), "utf8"))), []);
done();
