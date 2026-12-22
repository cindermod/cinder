// Whether the stores can know whole servers: names, channels, roles and what the user may do. The servers
// themselves come through gateway.events (complete and server). A client that can't answer complete() leaves
// this feature out; then a plugin that needs it stays off and its settings say why.
export default () => ({});
