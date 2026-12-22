# First solo round in Windows Sandbox

Allow 30 minutes. Use a fresh disposable guest, a test account and **a test server’s #general** only. Confirm you can remove your test posts and that routine notifications are muted for the fixture channel. If anyone else could be disturbed, skip every action that could send. Never test in a DM, mention anyone, or use real personal data.

## Five minutes to prepare

1. Note the Discord build and Cinder revision. Open **Ctrl+Shift+F10 → Plugins**. Start with all six plugins below off. Disable other optional text transforms, including automatic translation. Close settings and wait for saves to finish. Use an empty composer.
2. Use a guest without host log or screen mirroring. Keep the helper and all test data inside it. If needed, copy just [solo-check.ps1](../sandbox/solo-check.ps1) and [test-solo-check.ps1](../sandbox/test-solo-check.ps1) into a guest folder. In that folder run the fixture test once, then start case 1 with Discord already open.

```powershell
powershell.exe -NoProfile -File .\test-solo-check.ps1
powershell.exe -NoProfile -File .\solo-check.ps1 -Case 1 -DisposableGuest
```

3. Run the second command again for each case, changing the number. For case 5, do the off baseline before running the command. Wait for **START observed**. Do the action, clean up, return to PowerShell and press Enter. Require **settings restored** and **STOP observed** before continuing. Record the screen result separately. Do not edit settings during the run.

The [helper](../sandbox/solo-check.ps1) runs under the default Windows Sandbox guest account. It temporarily replaces one plugin’s options in the guest’s Cinder settings. It checks new lines in `vpcore.log` and restores the original file bytes on normal completion. It never clicks, sends, reads chat history or exports logs. Each transition has a 12-second timeout. An unexpected save, log error, timeout, interruption or **INCOMPLETE** means stop, remove any test posts, discard the guest and record the case as blocked. Never use a personal profile. If scripts are unavailable, use the same settings manually and restore them after each case.

## Twenty minutes at the screen

The helper applies the settings in each row. For manual checks, first record the original values and enable only the named plugin. Keep the other five off.

| Case and settings | Action in #general | What to record and how to reset |
| --- | --- | --- |
| 1 · ClearURLs · no options | Allow the remote rules to load. Send `<https://example.com/?utm_source=trial&keep=1>` once. Open **Edit** on that post. | The raw URL keeps `keep=1` and loses `utm_source`. A draft or shortened display cannot prove this. Cancel Edit and delete only your post. If rules could not load, record blocked. |
| 2 · NoReplyMention · **Only ping the listed users / roles**, both lists empty, inverse Shift off | Check those values in the plugin page without changing them. Close it. Do not send a reply. | Record settings and lifecycle only. The decision occurs on send. Leave actual ping suppression for two consenting accounts in a mentions-only channel. A self-reply cannot prove it. |
| 3 · MessageClickActions · double-click edit on, double-click reply, modifier and Backspace delete off | Use your own ordinary test post or send `forge edit`. Right-click once, dismiss the menu and double-click the message body without modifiers. | Expect the editor with the original text. Press Esc and remove your fixture. If the build reports message clicks off, record blocked. Leave reply and delete untested. |
| 4 · TextReplace · one simple rule with Find `forgeblue`, Replace `forgegreen`, condition empty, no regex rules | Type `a forgeblue` in **Rule Tester**, then send the same text once in the channel. | Both show `a forgegreen`. Record tester and send separately. Delete the post. Remove the temporary rule if set manually. |
| 5 · NoMaskedUrlPaste · no options | Before enabling, select `abc` in a fresh draft and paste `https://example.com/`. Clear it. Repeat with the plugin on. | Off normally produces `[abc](https://example.com/)`. On should leave only the plain URL. If the baseline was already plain, record inconclusive. Clear the draft without sending. |
| 6 · GifPaste · no options | Only where an accidental GIF send is approved. Verify the current launch recorded a successful GIF pick hook locally. Type `test`, then click one harmless GIF without Shift. Never try the off click. | Expect one draft with the word, a space and the GIF link, and no new post. Note whether the picker closed. Clear the draft. If sent, remove it immediately and record failure. Skip if the hook or permission is uncertain. |

## Five minutes to close

Confirm all six switches are off again. Remove leftover posts and drafts. Report only the build, revision, case number, start and stop status, **pass / fail / partial / blocked**, a short synthetic observation and cleanup status. Never include accounts, IDs, raw lines, screenshots or settings files. A clean lifecycle alone counts as partial. For a reproducible failure, file the numbered steps with expected and observed behavior, then link the issue from the draft release notes.
