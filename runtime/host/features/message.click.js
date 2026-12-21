// A double tap on a message.
// From the client: click(message) -> { cmds, prevented }, or nothing. message as in text.messageHeader.js.
//   cmds       what Discord should do now: its own Reply and Edit, as cinder.js gives them to desktop
//   prevented  Discord's own double tap (a reaction) must not happen
// It counts as a double click with Ctrl held (docs/host-contract.md, "Desktop actions on phones").
export default host => ({
    native: { messageClicksOn: () => host.state() === "yes" },
    from: {
        click(message) {
            const out = host.cinder("messageClick", JSON.stringify(message), "2", JSON.stringify({ ctrl: true }));
            return out ? { cmds: [], prevented: false, ...JSON.parse(out) } : undefined;
        },
    },
});
