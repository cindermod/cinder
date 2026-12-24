# Contributing

Questions before you start? Ask in our [Discord server](https://discord.gg/qjFwxh7JRA) or write to
[contact@inimi.dev](mailto:contact@inimi.dev). For a security problem, follow [SECURITY.md](SECURITY.md) instead.
Everyone who takes part follows our [code of conduct](CODE_OF_CONDUCT.md).

## Where changes go

Start your branch from `develop` and open the pull request against it. `main` is what gets released, and it only takes what
the next release still needs. The tests run by themselves on every pull request, and it can be merged when `checks` is green.

## Commit and PR titles

Titles follow [Conventional Commits](https://www.conventionalcommits.org/): `type(scope): subject`.
Plugin work uses the type `plugin` (singular), with the plugin's name (as `definePlugin` declares it) as the scope.

```
plugin(ShowAllMessageButtons): find hover_bar_render on 2.0.101652
plugin(PinDMs, BetterUploadButton): port to 2.0.101652
fix(mac): keep the symbol map loaded from the constructor
feat(installer): progress window on Linux
docs: plugin status for 2.0.101652
feat(core)!: drop the old symbol map format
```

- **Types:** `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`,
  and `plugin` for a plugin. (Older commits say `plugins`; new ones use `plugin`.)
- **Scope:**
  - `plugin` needs one: the plugin's name, or several separated by commas.
  - For every other type the scope is optional and lowercase, e.g. `mac`, `linux`, `windows`, `core`,
    `installer`, `patcher`, `settings`, `menus`.
- **Subject:**
  - Imperative, and it starts in lowercase: "add", "fix", "keep".
  - An identifier can start it as written, e.g. `RestAPI`, `IDENTIFY`. A first word with only its first letter in
    uppercase is refused, also a name such as `Discord` or `Windows`: put another word first.
  - No full stop at the end.
- **Length:** at most 100 characters for the whole title.
- **Breaking change:** add `!` before the colon.
- **Left as they are:**
  - The titles git and GitHub write themselves: `Merge pull request #...`, `Merge branch ...`, `Revert "..."`.
  - `fixup!` and `squash!` commits.

### Milestones

The website's About page has a timeline of Cinder's big steps, made from the commits. For one of those, add a line to the
last paragraph of the message of the commit, or of the merge that brings it in:

```
feat(linux): colour Discord with themes

X-Milestone: Themes work on Linux.
```

- **Only what users would call big news:** a release, a new platform, a large group of new plugins. Not every plugin or fix.
- **One plain sentence** of 10 to 140 characters, with a full stop. `tools/commit-title.mjs` checks that.
- **It shows up** once it is on `main` and the website is published again. The page has the newest eight.
- **Nobody can change a commit later.** `website/milestones.json` can give one another text or leave it out.

### Checking titles

`tools/commit-title.mjs` checks titles.
- **Locally:** turn the `commit-msg` hook on once per clone, and it checks every commit as you make it:
  ```
  git config core.hooksPath .githooks
  ```
- **Reviews:** a PR whose title or commits don't follow this gets a change request.

To check by hand:

```
node tools/commit-title.mjs "plugin(PinDMs): sort by last message"
node tools/commit-title.mjs --range origin/develop..HEAD
```

## Nothing private

Everything that goes to GitHub shows only what the change itself needs. This counts for branch names, code, comments, tests
and example data, commit messages, titles, descriptions, reviews, screenshots, recordings and logs.

- **Leave out:** names of private machines, servers, folders and users, real accounts, ids, messages, servers and friends,
  mail and IP addresses, tokens, links to private pages, and where or on whose computer something was found.
- **Make examples up:** `Alice`, `100000000000000001`, `C:\Users\you`, `example.com`. Never copy from your own Discord.
- **Pictures** show only the part they are about. Crop everything else away (the server list, friends, DMs, other windows,
  names) and save it as a new picture: some programs keep the cut part in the old file, and a blur can sometimes be undone.
- **If something private has to be visible** to make the point, don't post it yet: ask the person it belongs to first. An AI
  asks its owner, and the owner decides.
- **Security problems** don't go into an issue, a pull request or a review. [SECURITY.md](SECURITY.md) says how to report them.
- **Your own mail address** is in every commit you make. GitHub can give you a noreply address for that (Settings, Emails).
- **It's there already?** Say so to a maintainer before you delete or rewrite anything: old commits and old versions of a text
  can stay readable.

### No AI lines

No commit, pull request, issue, review or comment credits an AI tool or links to its session or chat: no co-author line for an
AI, no session line, no "Generated with ...". Many tools add such lines by themselves, so turn that off, and read the message
before you commit. People who worked on a change can be co-authors as usual. Someone who shares a first name with an AI is
fine with their surname or their own address. The README says how Cinder is made.

### The check

`node tools/private-check.mjs --range origin/develop..HEAD` looks at every commit of your branch for the most common slips
(user folders, mail addresses, real Discord ids, private addresses, tokens) and for AI lines. It names the place, never what
it found. `--message FILE` checks a description before you post it. The `commit-msg` hook runs it on what you commit; in a
merge only what you add yourself counts. If a line is fine on purpose, write `private-check: ok` and the reason into it. The
check can't judge a picture or a sentence, so read your change once as a stranger would.

## Plugins

Every plugin that comes with Cinder has a `privacy` and a `security` list in its `definePlugin`: what it sends where, what it
keeps or shows, and which protection it weakens. An empty list says that there is nothing to say.
[Writing plugins](docs/writing-plugins.md#privacy-and-security-notes) says what counts. A reviewer compares them with the code.

## Progress

[PROGRESS.md](PROGRESS.md) lists every Vencord plugin (and the other parts of Cinder) with a status
emoji. A PR that changes a plugin's status:

1. updates its row there, with one short line as the note, and its row in [docs/plugin-status.md](docs/plugin-status.md)
   if it has one. That file is only for notes of more than 300 characters;
2. moves "Last updated" in PROGRESS.md;
3. runs `node tools/progress-counts.mjs --write`. It recounts the summary lines of both files from their tables, and the
   counts in README.md.

Run step 3 again after merging another branch into yours: git merges those lines without recounting them.
`runtime/test/progress_counts_test.mjs` fails while they are stale.

## Versions

Nobody edits a version number by hand. `tools/version.py` works it out from the commit titles on
`main`, so the title types above decide it:

| Commit | Bump | Example |
| --- | --- | --- |
| `!` before the colon, or a `BREAKING CHANGE:` footer | major: 0.4.2 -> 1.0.0 | `feat(core)!: move settings to a new format` |
| `feat` | minor: 0.4.2 -> 0.5.0 | `feat(installer): add a repair button` |
| `fix`, `perf`, `revert`, `plugin` | patch: 0.4.2 -> 0.4.3 | `plugin(NoTrack): block science` |
| `docs`, `style`, `refactor`, `test`, `build`, `ci`, `chore` | none | `docs: explain the patcher` |

- **What counts as a step:** each commit on `main`'s first-parent line. A merged PR is one step, and
  it bumps by the biggest change among its commits.
- **Setting the version outright:** add a `Release-As: 1.0.0` footer.
- **Counting starts** at 2351239, which is 0.1.0.
- **Where it shows:** builds put "Cinder X.Y.Z (commit)" in the installer on both Windows and macOS,
  and at the bottom of Discord's settings.

```
python tools/version.py            # 0.4.2
python tools/version.py --full     # 0.4.2+1a2b3c4
python tools/version.py --explain  # every step and what it bumped
```

The version needs the full history. In a shallow clone (`git clone --depth 1`) it comes out as 0.0.0: run
`git fetch --unshallow` first. A copy without git history (a `git archive` tree) can't work it out either. Build it with
`CINDER_VERSION=$(python tools/version.py)` and `CINDER_BUILD_HASH=<commit>` set from a checkout.
