// Slash commands of plugins, in Discord's own list of commands.
//
// To the client:   list([{ name, description, options }], [names])   when it is ready, and when it changes. A
//                    command with subcommands comes as one for each ("tags create"). options: { name, description,
//                    type, required, choices: [{ name, value }] }, with Discord's numbers for the types.
//                    names: every command a typed "/name" can be, also those that aren't in the list.
// From the client: run(name, args, channelId) -> true: it runs   chosen from the list; args: [{ name, value }]
//                  typed(text, channelId) -> true: it runs       typed by hand; false: it is no command after all
//                  now() -> the same two lists                   for a client that isn't ready yet, or whose user looks at them
// The client must never send a command as a message. When it can't run one, the text stays in the box.
const SUB = new Set([1, 2]), STRING = 3, FILE = 11;

export default host => {
    let sent;
    const all = () => globalThis.__cinder?.commands ?? new Map();
    const option = o => ({ name: o.name, description: o.description ?? "", type: o.type, required: !!o.required,
        ...(o.choices?.length ? { choices: o.choices.map(c => ({ name: String(c.label ?? c.name ?? c.value), value: c.value })) } : {}) });
    // A file for a command can't be given on phones yet: a command that needs one isn't in the list.
    function flat(name, command, out) {
        const options = command.options ?? [];
        if (options.some(o => SUB.has(o.type))) { for (const o of options) if (SUB.has(o.type)) flat(`${name} ${o.name}`, o, out); return out; }
        if (!options.some(o => o.type === FILE && o.required))
            out.push({ name, description: command.description ?? "", options: options.filter(o => o.type !== FILE).map(option), alone: options.length === 1 && options[0].type === STRING });
        return out;
    }
    const flattened = () => [...all()].flatMap(([name, { command }]) => flat(name, command, []));
    const list = () => flattened().map(({ alone, ...c }) => c);
    const names = () => [...all().keys()];
    function update() {
        const now = [list(), names()], text = JSON.stringify(now);
        if (text !== sent && host.send("list", ...now)) sent = text;
    }
    // After the other things that happen when a plugin starts or stops: its commands are one of them.
    const soon = () => { Promise.resolve().then(update); };
    const hook = { start: soon, stop: soon };

    // As @api/Commands reads what is typed: a single text is the rest of the line, anything else name:"value".
    function typed(name, args) {
        if (flattened().find(c => c.name === name)?.alone) return args[0] ? String(args[0].value) : "";
        return args.map(a => `${a.name}:"${String(a.value).replace(/[\\"]/g, "\\$&")}"`).join(" ");
    }
    const run = (text, channelId) => {
        const done = host.cinder("runCommand", text, channelId) === true;
        soon();   // it may have made or removed one
        return done;
    };
    return {
        from: {
            run: (name, args, channelId) => run(`/${name} ${typed(name, args)}`.trim(), channelId),
            typed: (text, channelId) => run(text, channelId),
            now: () => [list(), names()],
        },
        connected() { globalThis.__cinder?.pluginHooks.add(hook); update(); },
        disconnected() { sent = undefined; },
    };
};
