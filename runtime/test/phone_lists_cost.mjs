// What a hooked row costs, in the fake phone: node [--jitless] runtime/test/phone_lists_cost.mjs
// Discord's engine has no JIT, so --jitless is closer to a phone. The numbers are for comparing; a phone's
// processor is slower. Not a test: nothing here can fail.
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { startPhone } from "./phone.mjs";
import { makeLists } from "./phone_lists.mjs";

const PEOPLE = 3000, VISIBLE = 14;
const users = Object.fromEntries(Array.from({ length: PEOPLE }, (_, i) => [String(i + 1), { id: String(i + 1), username: `user${i + 1}` }]));
const members = Object.keys(users).map(id => ({ id }));
const channels = Array.from({ length: 300 }, (_, i) => ({ id: `c${i}`, type: i % 4 ? "text" : "voice", name: `channel ${i}`, users: i % 4 ? [] : ["1", "2"] }));

async function measure(name, options, plugin) {
    const posts = [];
    const lists = makeLists({ users, visible: VISIBLE, groups: [{ title: "Online", members }], channels });
    const p = await startPhone({ discord: lists.files, ...options });
    const { from } = p.host;
    p.host.from = (session, id, what, args) => { if (what === "rows") posts.push(args.length); return from(session, id, what, args); };
    if (plugin) plugin(p);
    globalThis.__native.requestRedraw(); p.tick(60); await p.settle();
    const out = {};
    for (const [list, component, rows] of [["members", ["UserRow"], PEOPLE], ["channels", ["TextChannel", "ChannelItem"], channels.length]]) {
        const root = lists.show(p, list);
        const pass = async () => {
            let ms = 0;
            for (let at = 0; at + VISIBLE < rows; at += VISIBLE) {
                lists.scroll(list, at);
                const t = performance.now();
                root.render();
                ms += performance.now() - t;
                await p.settle();
                const u = performance.now();
                root.render();   // what the answers draw again
                ms += performance.now() - u;
            }
            return ms;
        };
        await pass();   // warm
        const drawn = () => component.reduce((n, c) => n + (lists.drawn[c] ?? 0), 0);
        const before = drawn(), times = [];
        for (let i = 0; i < 5; i++) times.push(await pass());
        out[list] = times.sort((a, b) => a - b)[2] * 1000 / ((drawn() - before) / 5);
        root.unmount();
    }
    process.stdout.write(`${name.padEnd(34)} member row ${out.members.toFixed(1).padStart(6)} µs   channel row ${out.channels.toFixed(1).padStart(6)} µs   messages to plugins: ${posts.length}, ${posts.length ? Math.round(posts.reduce((a, b) => a + b, 0) / posts.length) : 0} characters each\n`);   // console is Cinder's by now
    return out;
}
const row = { renderMemberListDecorator: ({ user }) => `#${user.id}`, channelListName: (c, name) => `${name}!` };
const CASES = [
    ["Discord alone", { without: ["text.memberRow", "text.channelRow", "text.dmRow", "color.user", "text.typing"] }],
    ["hooked, no plugin wants it", {}],
    ["hooked, a plugin with no answer", {}, { renderMemberListDecorator: () => null, channelListName: () => undefined }],
    ["hooked, text on every row", {}, row],
];
// Each in a process of its own: what one leaves behind would slow the next.
if (process.argv[2] === undefined) for (const i of CASES.keys()) spawnSync(process.execPath, [...process.execArgv, process.argv[1], i], { stdio: "inherit" });
else {
    const [name, options, plugin] = CASES[process.argv[2]];
    await measure(name, options, plugin && (p => p.C.plugins.push({ name: "T", started: true, ...plugin })));
    process.exit(0);
}
