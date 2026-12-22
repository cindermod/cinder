# Porting three community plugins

Tested 22 December 2026 on desktop 70f9575c and the phone branch cc782e68 using fake hosts. The three entry files worked on both without import path changes. Across the three ports, 62 desktop checks passed, including a second run of the formatter without Intl, and 36 fake phone checks passed. No device or live client was involved.

## Where the original files behaved differently

* [UpsideDownText](https://github.com/egreidanus/vencord-upsidedowntext/blob/6918a07b226806f0dee52a277bc54848c1d52cd2/index.ts) by smokeygigabit passed in Node but stopped loading when Intl.Segmenter was unavailable. The trial added 11 lines and removed 2. Two additions record provenance and nine handle segmentation. The community plugin depends on a browser feature. Vencord does not ship a Segmenter implementation in the snapshot tested. Keep a fallback explicit and test accent marks, emoji modifiers, flags and joined emoji. Preserve unfamiliar sequences instead of claiming full Unicode support.
* [CopyUserMention](https://github.com/Equicord/Equicord/blob/4e5130f1115b5b33e135661d0795100fb3fe3418/src/equicordplugins/copyUserMention/index.tsx) by Cortex and castdrian is from Equicord, a Vencord fork. Copying worked but the menu icon was blank and author IDs became zero. The trial added 11 lines and removed 24. Switching to a supported icon accounts for +1/−16, original author metadata and clipboard gating +5/−2, type cleanup, a missing ID guard and provenance +5/−6. Vencord passes rendered menu children through in [ContextMenu.ts](https://github.com/Vendicated/Vencord/blob/a27255465f7c22389c6347a666dce4d70153e520/src/api/ContextMenu.ts#L133-L165). Cinder's native menu needs a supported icon or an explicit fallback. Vencord's [constants](https://github.com/Vendicated/Vencord/blob/a27255465f7c22389c6347a666dce4d70153e520/src/utils/constants.ts) contain real IDs. Keep the upstream namespace and use name-only attribution for unknowns.
* [showMyTime](https://github.com/Arthurdevon/showMyTime-vencord-plugin/blob/85d4546f86d4edf4b20f840f562ab6eaf925aafd/src/plugins/showMyTime/index.tsx) by Arthurdevon copied valid timestamps. Invalid typed choices could yield malformed codes, and returning content with flag 64 produced no local feedback. The trial added 64 lines and removed 56. Adding the optional format setting, imports and attribution accounts for +23/−1, a date preview independent of Intl +6/−1, feedback, validation and restructuring +35/−54. [Vencord's command wrapper](https://github.com/Vendicated/Vencord/blob/a27255465f7c22389c6347a666dce4d70153e520/src/api/Commands/index.ts#L63-L91) passes through command results. The [local message helper](https://github.com/Vendicated/Vencord/blob/a27255465f7c22389c6347a666dce4d70153e520/src/api/Commands/commandHelpers.ts#L37-L43) is explicit. Treat private result rendering as a Cinder extension. Exercise synchronous and async returns, and assert that neither leaves the device.

## What to address first

A text scan of [a272554](https://github.com/Vendicated/Vencord/tree/a27255465f7c22389c6347a666dce4d70153e520/src/plugins) found 168 public plugin directories. Comparing folder names case-insensitively and treating favEmojiFirst and favoriteEmojiFirst as aliases left 54 without a match. Counts overlap and include browser-only plugins. Source patterns indicate areas to investigate. They cannot establish port viability.

| Pattern among the 54 | Count | Next check |
| --- | ---: | --- |
| Webpack patch declarations | 43 | Group by visible effect and identify existing host equivalents |
| Direct Webpack lookups | 15 | Compare the requested stores with the available exports |
| Window or document access | 15 | Identify menu or local UI alternatives |
| CSS or related stylesheets | 9 | Check availability of native controls |
| Select settings | 7 | Test saved options and typed command validation |
| Custom controls | 2 | Determine whether a standard control preserves the behavior |

## Test the ports

Run `node runtime/test/run_all.mjs copyusermention upsideDownText` with the two included ports installed and the dependencies in runtime/tools. Run the formatter directly under Node too, because the test runner replaces Intl. The timestamp draft is held separately while the upstream license text is clarified. On the phone branch run each included port's `runtime/test/<folder>_phone_trial.mjs` separately. These files use the phone harness and stay out of automatic desktop discovery.

The desktop test harness exercises saved settings only when both get and set callbacks are present. Message menus use messageMenu with a plain action ID. A user menu uses navMenu followed by an action ID prefixed with `user-context|`. Keep the stock menu action, test a second user, then remove the clipboard and menu features separately. Check that the plugin reports each missing feature and the other items keep working.
