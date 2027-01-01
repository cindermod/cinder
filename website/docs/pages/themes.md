# Make a theme

A theme gives Discord your own colours. It's one small text file, and you can try it out right here before you use it.

## What a theme can do

A theme changes Discord's colours: backgrounds, text, buttons, links and mentions.

**Coming from Vencord?** Discord's new app has no CSS. A theme can't move or hide things, and it can't change fonts or add pictures.

The colours from a Vencord theme can still work. See [A .css theme](#a-css-theme).

Cinder never runs a theme. It only reads the colours from it.

## Try it here

Start with an example, change a colour and see what happens. You can use the colour fields or edit the text.

This is our practice Discord, so the real one can look a little different.

[lab]

## Use your theme in Discord

1. Copy the theme above, or press **Download**.
2. In Discord, open **User Settings → Cinder Settings → Themes**.
3. Press **Open Themes Folder**.
4. Put the file in that folder. If you copied the text, paste it into a new file there, such as `my-theme.json`.
5. Press **Reload Themes**. Your theme is now in the list.
6. Turn it on. Some names in the channel list keep their old colour until you open another server and come back.

If you change the file, save it and press **Reload Themes** again.

Windows may hide file extensions. If your theme isn't in the list, the file may really be called `my-theme.json.txt`.

## Themes that come with Cinder {since: 1.3.0}

You don't have to make one. Under **Themes from Cinder** on the Themes page there are twelve that you can turn on right away. They all start turned off.

- **For the dark and the light theme:** Clear Contrast, Coffee Break, Ember Line, Plum Evening, Quiet Lavender and Rainy Window.
- **Only for Discord's dark themes:** Coal, Moss Path, Night Harbour, Old Terminal and Red Desert.
- **Only for Discord's light theme:** Paper Garden.

There's no file for them in your themes folder. To change one, copy its text [from GitHub](https://github.com/cindermod/cinder/tree/main/runtime/themes) into a file there. Four of them began as [our examples](#the-examples) here and colour a little more. If your file has the same name, such as `night-harbour.json`, Cinder uses yours instead of its own.

## The smallest theme

One colour is enough. This theme turns Discord's blue into a warm red.

```json my-theme.json
{
  "name": "My theme",
  "author": "Alice",
  "colors": {
    "brand": "#c4472b"
  }
}
```

`brand` changes everything that's blue in Discord's dark theme. Cinder adjusts the lighter and darker shades to match.

## A .json theme

Use this format for a new theme. This one has a dark and a light part:

```json my-theme.json
{
  "name": "My theme",
  "author": "Alice",
  "description": "Warm evenings, bright mornings",
  "themes": [
    {
      "base": "dark",
      "colors": {
        "background-base-lower": "#2b2430",
        "text-default": "#f0e6ea"
      }
    },
    {
      "base": "light",
      "colors": {
        "background-base-lower": "#fff8f2",
        "text-default": "#3b2c33"
      }
    }
  ]
}
```

- **name, author, description:** shown on the Themes page. If there's no name, you'll see the file name.
- **themes:** the parts of your theme, one for each base. If you only have one part, you can leave this out and put `base` and `colors` at the top.
- **colors:** colour names and their values. See [What each name colours](#what-each-name-colours).

You can add comments with `//`. Otherwise, the usual JSON rules apply: use double quotes, and don't put a comma after the last entry.

### Which base?

The base is the Discord theme your colours are for.

- **dark:** all dark themes, including midnight and darker. This is also what you get if you leave the base out.
- **light:** only the light theme.
- **midnight** or **darker:** only that theme. Put this part after the one for `dark`, because the later one wins.

If your theme has no `light` part, it won't change anything while Discord uses its light theme.

### Ways to write a colour

- **With #:** `#fa5` or `#ffaa55`. With transparency, `#fa58` or `#ffaa5580`.
- **rgb:** `rgb(255, 170, 85)`, `rgb(255 170 85 / 50%)` or `rgba(255, 170, 85, 0.5)`.
- **hsl:** `hsl(30, 100%, 67%)`. You can add transparency the same way as with rgb.
- **Words:** only `white`, `black` and `transparent`. Other names, such as `red`, don't work.

## A .css theme

Cinder can also read Vencord theme files. It uses the colour variables and ignores the rest.

```css my-theme.css
/**
 * @name My theme
 * @author Alice
 * @description Warm evenings
 */
:root {
  --accent: #c4472b;
  --brand-experiment: var(--accent);
}

.theme-dark {
  --background-base-lower: #2b2430;
  --text-default: #f0e6ea;
}
```

- **For every base:** `:root` and `.visual-refresh`. `html` and `body` work too, but not together in one selector.
- **For one base:** `.theme-dark`, `.theme-midnight`, `.theme-darker` and `.theme-light`. As in a .json theme, `.theme-dark` applies to all dark themes. Give darker its own block, because `.theme-dark, .theme-darker` only applies to darker.
- **var():** works with variables from the same file. You can add a fallback: `var(--accent, #c4472b)`.
- **@media:** Cinder ignores the condition, so the colours inside always apply.
- **@import:** does nothing. Copy the variables you need into your own file.

If your theme is just one `@import` line, open that address and look for the variables there.

### Older names

Many Vencord themes use names that Discord has since replaced. Cinder translates them to the new ones. These are our closest matches, so some parts can look different than in Vencord.

[aliases]

These names work in a .json theme too. `--brand-experiment` and `--brand-500` both mean `brand`.

## What each name colours

Discord has more than 700 colour names. These are the most useful ones.

**Checked** means that Cinder's own code uses this colour, so we know what it does.

We looked at the large backgrounds in Discord on Linux. We've described the others based on their names. If one does something else, please [open an issue on GitHub](https://github.com/cindermod/cinder/issues).

[names]

Names that aren't listed here can still work. After you press **Reload Themes**, the Themes page tells you if Discord doesn't know one.

## The examples

We made all of these ourselves, and you can use and change them however you like.

[examples]

## When it doesn't work

The Themes page shows how many colours each theme has and what Cinder couldn't use.

- **not valid JSON:** there's a small mistake, often a comma or a quote. Paste the text under [Try it here](#try-it-here) to see which line it's on.
- **unknown colour name:** Discord doesn't have this name. Check for a typo.
- **colour that could not be read:** see [Ways to write a colour](#ways-to-write-a-colour). The Themes page doesn't show this for .css themes, but you'll see it under [Try it here](#try-it-here).
- **variable Phoenix has no colour for:** the same as an unknown colour name, but in a .css theme. Variables you only use with `var()` are counted too, and that's fine.
- **CSS rule not supported on Phoenix:** Cinder skipped a rule that does more than set colours.
- **@import is not supported:** copy the variables you need into your own file.

### Files Cinder can't read {since: 1.0.1}

- **larger than 4 MB, not read:** a theme only needs a few kilobytes. Remove everything that isn't a colour.
- **not a file:** this name belongs to something else, such as a broken link to a file.
- **could not be read:** another program may be using the file. Close it and press **Reload Themes**.

### My theme isn't in the list

The file name has to end in `.json` or `.css`. Put the file directly in the themes folder, because Cinder doesn't look in subfolders.

### The large areas keep Discord's colours

You may have one of Nitro's colour themes on. Discord then draws its gradient over the server list, the channels and the chat. Choose a plain theme, such as Dark, in Discord's Appearance settings.

### Two themes at once

You can use several themes at once. If two of them set the same colour, the one you turned on last wins. To give a theme priority, turn it off and on again.

Themes also override plugins that change colours, such as ClientTheme.

### Two lines set the same colour

- In a .css theme, the later line wins.
- In a .json theme, the order of the lines doesn't matter. Cinder goes through the names alphabetically, and the last one wins. That's why you shouldn't use an older name together with the new one, or `brand` together with `background-brand`.

## Share your theme

Send people the file and tell them to put it in their themes folder. You can also show it on our Discord server. You'll find the link on the [Contributing page](/contributing#ways).

- Add your name as the `author`. People will see it with your theme.
- Tell people what they're allowed to do with it. You can add a line such as `"license": "MIT"`, or `@license MIT` in a .css theme. Cinder ignores it, but people who open the file will see it.
- If you started from someone else's theme, check its licence first and keep their name in your file.
