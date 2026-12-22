# Maps that an AI checks: `--ai`

```
python tools/allmaps.py --ai
```

This is `tools/allmaps.py` ([all-maps.md](all-maps.md)) with one more step: an AI connects first, and no map counts before it said yes. It can also mend what the finders missed. Without `--ai` nothing changes.

## How it goes

1. The script prints how to connect, and waits. For Claude Code that is one line to paste. It starts it with the tools of this script only: no shell, no files, no web. Any other AI that speaks MCP over HTTP works too. Switch its other tools off.
2. For each build it makes the map as always, with the same static check, and hands the AI the result: what was found, lost and gained since the build before, the finders' reasons, and the plugins that touches.
3. The AI answers each one with **approve**, a **fix**, or **reject**, and a short reason. The reason is in the report and in the map.
4. After a fix the script scans and checks again itself. The AI gets the new map and has to approve that one.

An approval counts for exactly the map the AI looked at. If the map changes afterwards, it doesn't count any more. The static check always comes first: a map that fails it can't be approved. The script checks both again itself when the approval arrives.

| The AI's answer | What happens |
| --- | --- |
| approve | the map goes to `maps/`, unsigned as always |
| a fix that works | a new map, which needs its own approval |
| reject | the map goes to `rejected/`, or there is none |
| none | the map waits in `waiting/` |

Signing, publishing and the index refuse a map that waits, was rejected, or was changed after its approval, wherever the file is.

**An approval is not a signature.** A person signs, with the password. A key stored on the machine (`--key-store`) never signs a map that went through `--ai`. `sign --all` leaves out maps with an AI's own work in them (a finder patch or an address): look at that, then sign each one by itself with `sign MAP`.

## Fixes

- **A finder patch** changes the code that finds the symbols, so the next build works too. The script runs it on this build, and on up to two builds before it that have a map and whose package is still in `work/`. It is refused when anything is lost or moves that it isn't for, or when it changes what Cinder writes into Discord's files.
- **When an earlier map was wrong,** the right patch moves something there. The AI has to say which symbol and how it knows, and you are always asked, also with `--ai-patches run`. If nobody is there, the patch is refused. If you agree, the report warns about that map, and the next run makes it again.
- **An address** is for this one map only, for a symbol that is missing. The report and the map say so.

Accepted finder patches are in `finder-patches/`: a `.patch` file for `git apply`, and a `.json` with who, why and what it was tested on. **They still need a normal review and a pull request.** Until the finders in the repository change, later runs with `--ai` use them too. Maps made with one say so.

The AI can't mark a map as tested with a running Discord. Such a map stays `verified-static` until somebody has started Discord with it.

**Linux finders are written in Rust.** To try a change to one, this machine needs Rust, and building takes a while. Without Rust the script says so at the start, and for Linux the AI can only hand in addresses.

## Is it safe?

- **The connection** is on this computer only (127.0.0.1), with a password made for each run. It is in a file in the run's folder, not on the screen, and the file is emptied at the end.
- **The AI can't** sign, publish, use git, change a check, or change Discord's files. Each map is made and checked by the script.
- **A finder patch is code, and it runs on your computer.** Before one runs for the first time in a run, you see it and are asked. A yes needs the question's number (`yes 3`), because the AI can take a question back and ask another one while you type. When nobody is at the terminal, none runs. `--ai-patches run` skips the question: then code that nobody read runs here.
- Only finder files can change, and lines that open files, start programs, use the network or import anything unusual are refused. A patch runs in a copy of the finders, without passwords or keys from the environment, and Discord's files must be the same before and after.
- **Text in Discord's files** (strings, names) reaches the AI, and somebody could write one that looks like an order. Each answer with such text says that it is data. What counts is what the AI can do: with only this script's tools, the worst is a wrong answer, a wrong address, or a patch that you read first. All of that is in the report, and a person signs.
- **That stops mistakes. It is not a wall against an AI that wants to do harm.** Let only an AI connect that you trust to run code here.

## When the AI leaves

The script waits an hour for the AI to connect or to answer (`--ai-wait MINUTES`). In that time another AI can connect and take over. After that the run ends with exit code 5. What was open is in `waiting/`, and the next run with `--ai` goes on there without scanning again.

## Options

| | |
| --- | --- |
| `--ai` | wait for an AI, and let it approve every map |
| `--ai-wait 60` | minutes to wait for it |
| `--ai-patches ask`, `run`, `never` | what happens before a finder patch runs. `ask` when you are at the terminal, else `never` |

All options of `allmaps.py` work with it, such as `--channels canary --platforms linux`.

**A real run,** with what it found, where it was wrong and what a person had to decide: [ai-maps-example.md](ai-maps-example.md).

The AI gets its own guide when it connects: [ai-maps-guide.md](ai-maps-guide.md). Tests: `tools/test_mapai.py`, with a made-up AI over the real connection.
