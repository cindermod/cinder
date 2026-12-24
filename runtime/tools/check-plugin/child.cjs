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
    const run = text => new vm.Script(text).runInContext(context);
    const failed = code => process.stdout.write(JSON.stringify({ failure: code }));
    try {
        run(bootstrap);
        run(`prepareProbe(${JSON.stringify(profile)}, ${JSON.stringify(names)})`);
        run(core);
        run("attachProbe()");
        run(bundle);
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
