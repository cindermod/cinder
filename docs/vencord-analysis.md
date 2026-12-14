# Vencord upstream analysis (2026-12-14)

Reference clone: `_ref/Vencord` (v1.15.22, commit a272554, 2026-12-13). GPL-3.0-or-later (discord-types: LGPL-3.0).

## Layout / build
- `src/main` Electron main (patcher, IPC, CSP, updater, settings, themes protocol); `src/preload.ts` + `VencordNative.ts` bridge; `src/Vencord.ts` renderer entry.
- `src/webpack` Discord webpack hook + finders + common modules; `src/api` plugin APIs; `src/plugins` ~168 plugins + `_api` (14) + `_core` (6); `src/userplugins` gitignored.
- `packages/discord-types` (LGPL), `packages/vencord-types`; `browser/` MV3/MV2 extension + userscript; `scripts/build/*` esbuild.
- esbuild virtual modules: `~plugins` glob (folder suffixes `.web/.desktop/.discordDesktop/.vesktop/.dev`, name regex-parsed, must be first prop), `~pluginNatives`, `~git-hash`, `~git-remote` (VENCORD_REMOTE), `?managed` css.
- Outputs: `dist/patcher.js|renderer.js|preload.js` (desktop), `vencordDesktop*` (Vesktop), browser.js/extension zips/userscript.
- Commands: `pnpm build [--dev|--standalone|--watch]`, `pnpm dev`, `buildWeb`, `inject`/`uninject`, `test` (tsc + builds + oxlint + oxfmt), `buildReporter`.

## Injection
- External Go installer swaps `resources/app.asar` -> `_app.asar`, stub asar requires `dist/patcher.js`.
- `src/main/patcher.ts`: subclasses BrowserWindow, swaps preload, forces sandbox:false, enables devtools, then loads Discord's real entry. `persistAfterDiscordUpdates.ts` re-patches after host updates.
- Preload exposes `VencordNative`, fetches renderer.js over IPC sync, executes via webFrame, then loads Discord's original preload.
- Browser: MV3 content scripts (MAIN world), CSP stripped via DNR rules, `VencordNativeStub.ts` on IndexedDB.

## Webpack internals
- `patchWebpack.ts`: `Function.prototype` setter for `m` catches `wreq.m`; filters non-Discord instances; `wreq.m` proxied, factories patched lazily on first call; patched factory failure falls back to original.
- Patches: `find` string/regex tested against `String(factory)`, `replacement` regex replace, re-eval with sourceURL. No-op patches only warn. `group`, `all`, `fromBuild/toBuild`, `predicate`.
- Canonicalization: `\i` identifier, `#{intl::KEY}` hashed, `$self` -> plugin instance.
- Finders: byProps/byCode/byStoreName/componentByCode/byClassNames, find/findAll/findBulk, mapMangledModule, extractAndLoadChunks, waitFor; `*Lazy` variants via proxyLazy. `@webpack/common` has React, ~75 stores, FluxDispatcher, RestAPI, Menu, components.

## Plugin system
- `definePlugin({ name, description, authors, patches, start, stop, startAt, settings, commands, flux, contextMenus, dependencies, required, enabledByDefault, chatBarButton, messagePopoverButton, renderMessageAccessory, onBeforeMessageSend, ... })`.
- `definePluginSettings` with OptionType STRING/NUMBER/BIGINT/BOOLEAN/SELECT/SLIDER/COMPONENT/CUSTOM; `.store` reactive autosave, `.use()` hook.
- PluginManager: deps auto-enabled, API plugins pulled in, patches only for enabled plugins (patch plugins need restart).
- Templates: `silentTyping` (minimal full example), `_api/messageEvents.ts`, `_api/contextMenu.ts`, `_core/noTrack.ts`; heavy: messageLogger, fakeNitro.

## APIs
Commands, ContextMenu, MessageEvents, MessageAccessories/Decorations, MessagePopover, MessageUpdater, ChatButtons, MemberListDecorators, Badges, ServerList, Notices, Notifications, Settings, DataStore, Styles, Themes, UserSettings, SettingsSync (api.vencord.dev).

## Settings / updater / themes / CSP / natives
- settings.json + native-settings.json under userData/../Vencord/settings; SettingsStore proxy synced over IPC.
- Updater: git pull+rebuild or GitHub releases of `~git-remote` (forks update from own releases).
- QuickCSS + themes folder via fs.watch, `vencord://` protocol, Monaco from jsDelivr.
- CSP rewrite with allowlist + runtime domain requests.
- Plugin `native.ts` exports -> IPC `VencordPluginNative_<Plugin>_<method>`; 9 plugins use it.

## Testing / licensing
- No unit tests; reporter (headless Chrome vs Discord) finds broken patches/finders. CI: test, build, publish-extension, npm, reportBrokenPlugins (manual).
- oxlint + mandatory GPL header + path aliases; oxfmt.
- Fork must stay GPL-3.0+, keep notices, ship source. Rebrand must replace api.vencord.dev, badges, installer URL, `vencord://`, `Vencord` global (hardcoded in patch strings).

## Pain points
1. Regex patches on minified code break silently on Discord updates.
2. Finders keyed on code strings break the same way; lazy proxies hide failures.
3. `Vencord.*` global hardcoded throughout patches.
4. Relies on Function.prototype setter, stack heuristics, eval (needs unsafe-eval).
5. asar swap + external installer + re-patch after host updates; forces sandbox:false.
6. Patch plugins need restart.

## Relevance to Discord Phoenix
Discord Phoenix (Rust + GPUI desktop, native mobile; Nitro early access since 2026-12-10) has no Electron, no JS, no webpack, no DOM/CSS. None of the injection, webpack, patch, finder, React, CSS theme layers above apply. Reusable: plugin concept/shape, settings model, maybe network-level features (traffic proxy approach). Anything for Phoenix needs native binary hooking or a network proxy.

# Matei02355/Vencord-Phoenix analysis (2026-12-14)

Clone: `_ref/untrusted/Vencord-Phoenix` (2 commits, 2026-12-11, 14 min apart; nothing executed).
- What it is: fork of Vencord/Installer (Go) with Phoenix detection + `--phoenix` flow, stock Vencord v1.15.22 builds as release assets, and Vendicated/DiscordPhoenixPatcher sources embedded via go:embed (run with Node >= 22 type-stripping).
- No Vencord plugins run on Phoenix (README admits it).
- Embedded patcher (`Installer/phoenixpatcher`) diffed: byte-identical to upstream Vendicated/DiscordPhoenixPatcher commit 839a0ad (2026-12-09). Upstream has 5 newer commits (to 7c23b6f, 2026-12-13, incl. experiment list fixes).
- Strengths: honest README; Phoenix detection (macOS launcher.conf/version 0.x|2.x + no app.asar; Windows bare DiscordDevelopment.exe without resources/app.asar; Linux bare exe); refuses patch/unpatch/OpenAsar on Phoenix; `--phoenix`: manifest https://updates.discord.com/distributions/phoenix/manifests/latest?platform=&arch=&channel=development -> sha256 -> patch; unit tests; ecosystem pointers (Sunbird, Ashcord proxy, RustCord, Workshop WASM).
- Weaknesses: pinned stale patcher; releases ship unverifiable prebuilt patched Discord zips (250-420 MB, win/arm64 hand-patched) and unsigned installer exes; AI-agent leftovers (PUBLISHING.md "You are not logged into GitHub yet", "You picked B"); README layout lists dirs not in repo; git author phoenix@vencord.dev + vencord.dev links despite not being Vencord; not tested on live Windows/Linux; development channel only.

# Vendicated/DiscordPhoenixPatcher (official, reference clone `_ref/DiscordPhoenixPatcher`)
- 785 stars, created 2026-11-28, web instance discord-phoenix-patcher.vendicated.workers.dev.
- Downloads Phoenix full.distro from Discord, verifies sha256, parses PE/Mach-O/ELF (src/native/*), finds the phoenix-app-access experiment evaluators and rewrites them to return Some(true); optional Experiments unlock (src/desktop/experiments/{x64,arm64,settings}.ts). Android: APK rebuild + sign + RPC cache provider.
- This is the real prior art for native Phoenix patching.
