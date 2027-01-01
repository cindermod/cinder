// Node test: the text of a plugin's web request (js/cinder.js Response, TextDecoder) comes from the core (__native.utf8Text,
// core/js_bytes.h), so that a large one is there before a plugin that holds up Discord's request is cut off
// (GifProviderSwitcher's search, 250 KB). A host without that function decodes in JavaScript.
// Run: node runtime/test/large_answer_test.mjs
import { bootCinder, check, done } from "./harness.mjs";

const real = globalThis.TextDecoder;
const answer = { title: "caf\u00e9 \u{1f389}", results: Array.from({ length: 50 }, (_, id) => ({ id })) };
const raw = new globalThis.TextEncoder().encode(JSON.stringify(answer));

void globalThis.Headers;   // Node loads its own now, while its TextDecoder is there

async function read(impl, opts) {
    const asked = [];
    delete globalThis.TextEncoder;   // QuickJS has neither, so Cinder's are used
    delete globalThis.TextDecoder;
    bootCinder({ now: () => 1000, fetch: id => { asked.push(id); return true; }, ...impl }, opts);
    const answered = globalThis.fetch("https://example.com/search");
    globalThis.__cinderFetchDone(asked[0], "200", "", "HTTP/1.1 200\r\ncontent-type: application/json\r\n", raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
    const res = await answered;
    return [res.status, await res.json()];
}

const sizes = [];
check("the core decodes the answer", await read({ utf8Text: b => { sizes.push(b.byteLength); return new real().decode(b); } }), [200, answer]);
check("... all of it, in one call", sizes, [raw.byteLength]);
check("a host without utf8Text: the same", await read({}, { without: ["utf8Text"] }), [200, answer]);
check("a core that gives no text: the same", await read({ utf8Text: () => undefined }), [200, answer]);
done();
