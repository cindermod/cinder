// Fields of Vencord's that the plugins that come with Cinder read, for a port keeps the text it had. Nothing sets
// them here, so types/ itself leaves them out. Only in runtime/tsconfig.json.
export { };
declare module "@api/MessageAccessories" { interface MessageAccessoryProps { isMessageSnapshot?: boolean } }
declare module "@vencord/discord-types" {
    interface Channel { permissionOverwrites?: Record<string, any> }
    interface Message { messageSnapshots?: { message: Message }[] }
    interface User { avatarDecoration?: any }
}
