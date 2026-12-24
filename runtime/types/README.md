# Declarations for plugins

What an editor and `tsc` know about the modules a plugin can import. One file here for each module in
`runtime/js/`, under the same path. The files are written by hand, except `@vencord/discord-types/enums.d.ts`
(`node runtime/tools/enum_types.mjs`).
`gifenc.d.ts` and `ports.d.ts` are only for the plugins that come with Cinder (`runtime/tsconfig.json`).

Adding a module or an export to `runtime/js/`: declare it here too. `node runtime/test/types_test.mjs`
fails until both sides name the same exports, and prints the lines to start from.

- Declare what Cinder does, not what Vencord's module of that name can do. A prop or field that does
  nothing here is left out, so that whoever ports a plugin sees it.
- Discord's objects (`@vencord/discord-types`) declare the fields Cinder's stores set. Their raw
  snake_case fields are open: Discord sends more of them than anybody writes down.
