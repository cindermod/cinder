# Make a theme

A theme gives Discord your own colours. It is one small text file, and you can try yours right here before you use it.

## What a theme can do

It recolours Discord: backgrounds, text, buttons, links and mentions.

**Coming from Vencord?** Discord's new app has no CSS. A theme can't move or hide things, and it can't change fonts or add pictures.

The colours of a Vencord theme can still work, and [this part](#a-css-theme) shows how.

A theme is only read, never run. Cinder takes the colours out of it and nothing else.

## Try it here

Start with an example, change a colour and watch. You can use the colour fields or write in the text.

This is our practice Discord, not the real one. The real one can look different in places.

[lab]

## Use your theme in Discord

1. Copy the theme above, or press **Download**.
2. In Discord, open **User Settings → Cinder Settings → Themes**.
3. Press **Open Themes Folder**.
4. Put the file into that folder. If you copied the text, make a new file there, such as `my-theme.json`.
5. Press **Reload Themes**. Your theme is in the list now.
6. Switch it on.

Changed something in the file? Save it and press **Reload Themes** again.

Windows may hide the end of a file's name. If your theme isn't in the list, it may be called `my-theme.json.txt`.

## The smallest theme

One colour is enough. This one turns Discord's blue into a warm red.

```json my-theme.json
{
  "name": "My theme",
  "author": "Alice",
  "colors": {
    "brand": "#c4472b"
  }
}
```

`brand` changes everything that is blue in Discord's dark theme. Lighter and darker shades stay lighter and darker.

## A .json theme

This is the way to go for a new theme. Here is one with a dark and a light part:

```json my-theme.json
{
  "name": "My theme",
  "author": "Alice",
  "description": "Warm evenings, bright mornings",
  "themes": [
    {
      "base": "dark",
      "colors": {
        "chat-background": "#2b2430",
        "text-default": "#f0e6ea"
      }
    },
    {
      "base": "light",
      "colors": {
        "chat-background": "#fff8f2",
        "text-default": "#3b2c33"
      }
    }
  ]
}
```

- **name, author, description:** what the Themes page shows. Without a name it shows the name of the file.
- **themes:** the parts, one for each base. With only one part you can leave this out and write `base` and `colors` at the top.
- **colors:** names and their colours. [This list](#which-name-colours-what) says what they are.

Lines that start with `//` are comments. Everything else is as strict as JSON always is: double quotes, and no comma after the last line.

### Which base?

The base says which of Discord's own themes your colours are for.

- **dark:** all dark ones, so also midnight and darker. It's the same if you leave the base out.
- **light:** only the light one.
- **midnight** or **darker:** only that one. Put this part behind the one for `dark`, because the later one wins.

A theme without a part for `light` changes nothing while Discord is light.

### Ways to write a colour

- **With #:** `#fa5`, `#ffaa55`, and with transparency `#fa58` or `#ffaa5580`.
- **rgb:** `rgb(255, 170, 85)`, `rgb(255 170 85 / 50%)` or `rgba(255, 170, 85, 0.5)`.
- **hsl:** `hsl(30, 100%, 67%)`, and the same with transparency.
- **Words:** only `white`, `black` and `transparent`. Others, such as `red`, don't work.

## A .css theme

Cinder also reads theme files for Vencord. It takes the colour variables and leaves the rest.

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
  --chat-background: #2b2430;
  --text-default: #f0e6ea;
}
```

- **For every base:** `:root` and `.visual-refresh`. `html` and `body` work too, but not both in one line.
- **For one base:** `.theme-dark`, `.theme-midnight`, `.theme-darker` and `.theme-light`. As in a .json theme, `.theme-dark` counts for all dark ones. Give darker a block of its own: `.theme-dark, .theme-darker` counts only for darker.
- **var():** works with the variables of the same file, also with a second value: `var(--accent, #c4472b)`.
- **@media:** Cinder doesn't look at the condition. The colours in it always count.
- **@import:** does nothing. Copy the variables you need into your own file.

Does your theme only have one line with `@import`? Then open that address and look for the variables there.

### Older names

Many Vencord themes use names that Discord has replaced. Cinder uses the new ones for them. This is our best match, so a part can look different from what you know.

[aliases]

These names work in a .json theme too. `--brand-experiment` and `--brand-500` are the same as `brand`.

## Which name colours what

Discord has more than 700 names. These are the most useful ones.

Where it says **checked**, Cinder's own code works with this colour, so we know it. The others go by their name. Please try them, and [tell us](https://github.com/cindermod/cinder/issues) if one does something else.

[names]

A name that isn't here can still work. After **Reload Themes**, the Themes page says if Discord doesn't know one.

## The examples

All of them are ours, and you may use and change them as you like.

[examples]

## When it doesn't work

Under each theme, the Themes page says how many colours it has, and what it couldn't use.

- **not valid JSON:** something small is wrong, often a comma or a quote. Put the text into the [field above](#try-it-here): it names the line.
- **unknown colour name:** Discord has no such name. Look for a typing mistake.
- **colour that could not be read:** see [ways to write a colour](#ways-to-write-a-colour). For a .css theme, the Themes page doesn't say this, but the field above does.
- **variable Phoenix has no colour for:** the same as an unknown name, in a .css theme. Your own variables for `var()` count too, and that's fine.
- **CSS rule not supported on Phoenix:** Cinder left out a rule that does more than set colours.
- **@import is not supported:** copy the variables into your file.

### Files that Cinder doesn't read {since: 1.0.1}

- **larger than 4 MB, not read:** a theme needs only a few kilobytes. Take out what isn't a colour.
- **not a file:** there is something else under this name, such as a broken link to a file.
- **could not be read:** another program may be using the file. Close it and press **Reload Themes**.

### My theme isn't in the list

It has to end in `.json` or `.css` and lie directly in the themes folder. Cinder doesn't look into folders inside it.

### Two themes at once

You can have several themes on. Where two set the same colour, the one you switched on last wins. To put one on top, switch it off and on again.

A theme also wins over a plugin that changes colours, such as ClientTheme.

### The wrong one of two lines wins

- In a .css theme, the later line wins.
- In a .json theme, the order of the lines doesn't count. Cinder goes through the names from a to z, and the later name wins. So don't mix an older name with the new one, or `brand` with `background-brand`.

## Share your theme

Give people the file, and tell them to put it into their themes folder. You can show it to others [on Discord](/contributing#ways), too.

- Write yourself in as the `author`. It's shown under your theme.
- Say what others may do with it. Cinder has no field for a licence, but you can add a line such as `"license": "MIT"`, or `@license MIT` in a .css theme. Cinder skips it.
- Did you start from somebody else's theme? Look at its licence first, and keep their name in your file.
