// Node test: @api/Commands' option parsing. Subcommands ("/tags delete greet") come as Discord
// sends them, and commands without subcommands parse as before. Run: node runtime/test/commands_test.mjs
// (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

bootCinder({ now: () => 1000, pluginEnabled: () => true });
const { parseArgs } = await bundle("@api/Commands");

const T = { SUB: 1, STRING: 3, BOOLEAN: 5 };
const cmd = { name: "x", options: [{ name: "a", type: T.SUB }, { name: "b", type: T.SUB, options: [{ name: "n", type: T.STRING, required: true }] }] };
check("subcommand without options", parseArgs(cmd, "a"), [{ name: "a", type: T.SUB, options: [], focused: undefined }]);
check("subcommand with a lone string option takes the rest", parseArgs(cmd, "b  two words"), [{ name: "b", type: T.SUB, options: [{ name: "n", type: T.STRING, value: "two words", focused: undefined }], focused: undefined }]);
const err = text => { try { parseArgs(cmd, text); return "no error"; } catch (e) { return String(e); } };
check("unknown subcommand", err("c"), 'unknown subcommand "c", use one of: a, b');
check("no subcommand", err(""), "use one of: a, b");
check("subcommand's required option", err("b"), "n is required");
check("commands without subcommands parse as before", parseArgs({ options: [{ name: "m", type: T.STRING }] }, " hi there "), [{ name: "m", type: T.STRING, value: "hi there", focused: undefined }]);

const plain = { options: [{ name: "user", type: 6, required: true }, { name: "count", type: 4 }, { name: "loud", type: T.BOOLEAN }] };
check("commands without subcommands: name:value options as before", parseArgs(plain, 'loud:yes user:<@123456789012345678> count:3'),
    [{ name: "user", type: 6, value: "123456789012345678", focused: undefined }, { name: "count", type: 4, value: 3, focused: undefined }, { name: "loud", type: T.BOOLEAN, value: true, focused: undefined }]);

done();
