// TypeScript and JSX into JavaScript as Cinder does it with the user's own plugins (tools/build_translator.mjs), also for
// check-plugin, so that its report reads the same code as Cinder's.
import { transform } from "sucrase";

const options = { jsxRuntime: "classic", jsxPragma: "__cinder.h", jsxFragmentPragma: "__cinder.Fragment", production: true, disableESTransforms: true };
const transforms = { ".ts": ["typescript"], ".tsx": ["typescript", "jsx"], ".jsx": ["jsx"] };

// "=" and the JavaScript, every line where it was, or "<line>:<what is wrong>".
export function translate(code, ending) {
    try { return "=" + transform(code, { ...options, transforms: transforms[ending] }).code; } catch (e) {
        if (e.name === "RangeError" || e.name === "InternalError") return "0:it is nested too deeply";
        return (e.loc?.line ?? 0) + ":" + String(e.message).replace(/ \(\d+:\d+\)$/, "");
    }
}
