# `--ai` in practice: one real run

This is the first run of [`allmaps.py --ai`](ai-maps.md) on a build nobody had a map for: Discord canary 2.0.102113 for Linux, on 22 December 2026. The finders in the repository failed on it, so there was no map at all. The AI had only the tools of `--ai`. A person read each patch before it ran.

**Result:** a map with 87 symbols and 35 fields. Nothing was lost against 2.0.102033, the last build before it with a map. It passed the static check. It was **not** signed or used, because three things in it needed a person ([below](#what-a-person-had-to-do)).

## What the AI was told at the start

The scan had stopped with a handful of reasons, which between them hid about 40 symbols:

```
settings page icons: expected 1, found 0
ui_select_new: not found
theme_builtin: expected 1, found 0
paint_svg (9 arguments): expected 1, found 0
ui_scroll_handle (div prepaint): expected 1, found 0
```

## How it went

It read the finders behind these reasons, looked for their clues in the new build, and then tried changes. Each try built the scanner and ran only the finders it asked for, which took 51 to 178 seconds.

| Try | What it was for | What came of it |
| --- | --- | --- |
| 1 | A first idea for the settings icons, and extra output from four finders | **The idea was wrong.** The output showed where the others went wrong |
| 2 | Themes, footer, `paint_svg` | All three found. The settings output showed the real place |
| 3 | Settings again | All six found |
| 4 | The dropdown | 30 of 31 interface symbols found: they had all hung on this one |
| 5 to 8 | `ui_app_notify`, the scroll handle, and which dropdown function is the right one | Found, step by step |
| 9 | Everything together, without the extra output | 29 of 29 found |
| Handed in | The same patch | Scanned and checked again by the script, and accepted |
| 10 | Only to see one field's value | The person said no, because it wasn't needed any more |

Two of its remarks on the way:

> My settings guess was wrong though: real sidebar is `0xb25a5f7`, a different function from the row helper I spotted. Reading it now.

> Select cause: its base-div constructor got inlined, so `Select::new` now shares only `Switch::new`'s second call (the `.id()` one).

## What Discord had changed

| Finder | Before | On 2.0.102113 |
| --- | --- | --- |
| Settings icons | the sidebar calls a small function for the icon | the compiler put that function into the sidebar |
| Dropdown | makes its inner part with the same first call as a switch | only the second call is the same |
| Footer | the text's address is set after the id | before it, and through a copy |
| `ui_app_notify` | keeps the id in `ecx` | in `ebp` |
| Scroll handle | the state is in one of the usual registers | in `r12`, whose instruction is one byte longer |
| `paint_svg` | the window's scale factor at `0x43d4` | at `0x57d4` |
| Themes | a theme has `0xc28` bytes | `0xc58` |

## A mistake nobody had noticed

The dropdown needs a function that makes one choice of it. Two functions look alike: one takes the label as text, which is what Cinder passes, and one takes a pointer to a string object. The finder took the one that is called more often. That was the wrong one, on this build and on earlier ones that already had signed maps.

The AI found it by reading which registers the function uses. It is mended in [#370](https://github.com/cindermod/cinder/pull/370). Since then, how often something is called never decides between two different functions.

## What a person had to do

**1. Read the patches.** Each was shown before it ran. They touched only finder files.

**2. Look at the code that uses the result.** The new size of a theme was right, and with it the theme functions were found again. But Cinder's own code read a theme's id at a fixed place, `0xc24`. Discord had added 12 colours in front of it, so the id is at `0xc54` now. With this map alone, Cinder would have read a colour as the id and taken every theme for the dark one.

The AI couldn't read that code then. It saw the risk, and its approval begins with it:

> PLEASE CHECK THE RUNTIME FOR THEMES BEFORE RELEASE: the entry size that theme_builtin multiplies by (ThemeDef) changed from 0xc28 to 0xc58 (+0x30). [...] I can't see runtime/ui/themes.cpp, so I don't know whether it uses the old size or offsets in ThemeDef. If it does, themes should stay off for this build.

The id's place comes from the map now, and themes stay off where it isn't known ([#384](https://github.com/cindermod/cinder/pull/384)).

**3. Review the patch.** Several patterns got wider than needed, only the Rust finders had changed and not the Python ones, and it had been tested on this build only. The finders for the repository are written again, with tests, and have to give the right result on five builds before they go in.

So an approval by the AI is a good first reading. It isn't the last one.

## What it said it hadn't checked

This was in its approval, too:

- It had no older code to compare with, so it judged by reading this build only.
- It never saw the value of `ui_scroll_handle` that the finder wrote, only the one it had worked out by hand, `0x458`.
- Nothing had been tried in a running Discord.

## What it cost

2 hours and 23 minutes, 344 steps, and about 14 US dollars at list prices. The larger part of the time was waiting: for builds, for its turn on a shared computer, and for a person's yes. It asked every 50 seconds whether there was something new.

## What this run changed in the tool

- The AI can read Cinder's own code that uses what the finders find, and `symbol` says where that is.
- It can answer while a person hasn't said yes or no yet. That takes the question back.
- Waiting is one long call instead of one every 50 seconds, if its program can take that.
- Code is shown from the beginning of an instruction, a finder's own output may be longer, and values of fields are in the result.
- A patch may move a symbol on earlier builds, if the AI says why it was wrong there and a person agrees.
- Its whole reason is in the report. Before, it was cut off after 500 characters.
