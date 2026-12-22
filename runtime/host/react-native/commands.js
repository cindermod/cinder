// Plugins' slash commands among Discord's built-in ones. See features/commands.js.
//
// getBuiltInCommands(types, all, onlyText) gives Discord's own commands to its list, its search and its
// launcher. One with inputType BUILT_IN is run by calling its execute(args, { channel }), and nothing is sent.
import { beforeSend, DONE, placeSend } from "./lib/composer.js";

const BUILT_INS = "modules/application_commands/ApplicationCommandBuiltIns.tsx";
const TOASTS = "../discord_common/js/packages/design/components/Toast/toastUtils.shared.tsx";
const CHAT = 1, BUILT_IN = 0;   // ApplicationCommandType, ApplicationCommandInputType

// The same number for a name each time: Discord remembers which commands are used most.
const idOf = name => { let n = 7; for (let i = 0; i < name.length; i++) n = (n * 31 + name.charCodeAt(i)) % 1000000007; return `-${1000 + n}`; };
const words = (name, description) => ({ name, displayName: name, untranslatedName: name, description, displayDescription: description, untranslatedDescription: description });

export default cinder => {
    let names, items = [], listed = false, refreshing = false;
    const say = text => { const show = cinder.value(cinder.find(TOASTS), "showToast"); if (typeof show === "function") show({ text }); };

    const item = command => Object.assign(words(command.name, command.description), {
        id: idOf(command.name), applicationId: section, type: CHAT, inputType: BUILT_IN,
        options: command.options.map(o => Object.assign(words(o.name, o.description), { type: o.type, required: o.required },
            o.choices ? { choices: o.choices.map(c => ({ name: c.name, displayName: c.name, value: c.value })) } : null)),
        execute(args, context) {
            // Discord also asks a command for suggestions this way.
            if (!context || !context.channel || context.autocomplete) return undefined;
            const given = (args || []).filter(a => a && a.value !== undefined).map(a => ({ name: a.name, value: a.value }));
            cinder.ask(5000, "run", command.name, given, context.channel.id).then(ok => {
                if (ok !== true) { cinder.report("command-failed"); say(`/${command.name} didn't run`); }
            });
            return undefined;
        },
    });
    let section;   // Discord's own "Built-In"
    function hook(exports) {
        const original = cinder.value(exports, "getBuiltInCommands"), own = cinder.value(exports, "BUILT_IN_COMMANDS");
        const like = Array.isArray(own) && own.find(c => c && c.inputType === BUILT_IN && c.type === CHAT && typeof c.execute === "function");
        if (typeof original !== "function" || !like) return false;
        section = like.applicationId;
        cinder.replace(exports, "getBuiltInCommands", function (types, all, onlyText) {
            const theirs = original.apply(this, arguments);
            if (!all || onlyText || !Array.isArray(theirs) || !Array.isArray(types) || !types.includes(CHAT)) return theirs;
            if (!refreshing) { refreshing = true; load(); setTimeout(() => { refreshing = false; }, 1000); }
            return items.length ? theirs.concat(items) : theirs;
        });
        return true;
    }

    const isOurs = text => names.some(name => text.startsWith(`/${name}`) && (text.length === name.length + 1 || /\s/.test(text[name.length + 1])));
    beforeSend("commands", ({ text }) => text.trim()[0] === "/" && (!names || isOurs(text.trim())), async message => {
        const known = !!names, ran = await cinder.ask(known ? 5000 : 1000, "typed", message.text, message.params.channel.id);
        if (ran === true) return DONE;
        // It is no command (any more), or nobody has said yet that there are any: a message.
        if (ran === false || !known) return false;
        cinder.report("command-failed");
        say("That command didn't run. Your text is still there.");
        return true;
    });
    // Discord loads its list with the first "/" and shows what is there at that moment, but the part that sends
    // comes only with the first message. Before that this isn't ready and gets nothing by itself, so it asks.
    function load() { cinder.ask(5000, "now").then(lists => { if (Array.isArray(lists)) set(...lists); }); }
    function set(commands, all) { names = all; items = commands.map(item); }
    Promise.resolve().then(load);
    return {
        late: true,   // with the first chat that opens
        module(exports, { path }) {
            const sending = placeSend(cinder, exports, path);
            if (path === BUILT_INS && !listed && !(listed = hook(exports))) return cinder.missing();
            if (sending && listed) cinder.ready();
        },
        on: {
            list: set,
        },
    };
};
