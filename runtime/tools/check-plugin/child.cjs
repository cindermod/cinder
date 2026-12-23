// The parent supplies this file with -e. No filesystem grant, environment secrets or Node
// objects are needed by the VM. These are guardrails for mistakes, not a hostile-code sandbox.
const vm = require("node:vm");
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => { input += chunk; });
process.stdin.on("end", () => {
    const { bootstrap, profile, names, core, bundle } = JSON.parse(input);
    const context = vm.createContext(Object.create(null), {
        codeGeneration: { strings: false, wasm: false },
        microtaskMode: "afterEvaluate",
    });
    const run = (text, filename) => new vm.Script(text, { filename }).runInContext(context);
    const failed = code => process.stdout.write(JSON.stringify({ failure: code }));
    try {
        run(bootstrap);
        run(`prepareProbe(${JSON.stringify(profile)}, ${JSON.stringify(names)})`);
        run(core);
        run("attachProbe()");
        try { run(bundle, "plugin.js"); }
        catch (e) {
            // What was thrown is the plugin's: only its context looks at it.
            context.__caught = e;
            const said = run("whatFailed(globalThis.__caught)");
            return process.stdout.write(JSON.stringify({ failure: "load", said: typeof said === "string" ? said : "" }));
        }
        // Keep thenables, getters and serialization in the child context. Only a primitive
        // string crosses out. There is no live event source once the microtasks have drained.
        run(`Promise.resolve(runProbe()).then(
            value => { globalThis.__report = JSON.stringify(value); },
            () => { globalThis.__report = '{"failure":"probe"}'; }
        )`);
        const result = run("globalThis.__report");
        if (typeof result === "string") process.stdout.write(result);
        else failed("unanswered");
    } catch {
        failed("load");
    }
});
