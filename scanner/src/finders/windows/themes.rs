//! Ports phxpatch.py's `_win_themes` (runtime/ui/themes.cpp): the theme functions, from what ManaTheme's
//! setters do, and where a theme definition has its id. themes.cpp calls these and writes into what
//! they return, so each also has to take what it is passed there.
use super::{callee, calls_in, is, modal, naming};
use crate::dis::Ins;
use crate::finders::util::{one, parse_int, rmatch, Miss, Scan, DESKTOP, R};
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

pub struct Themes { current: u64, resolve: u64, rebuild: u64, refresh: u64, builtin: u64, pub id: u64 }

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    let t = themes(s)?;
    Ok(match name {
        "theme_current" => t.current,
        "theme_resolve" => t.resolve,
        "theme_rebuild_derived" => t.rebuild,
        "app_refresh_windows" => t.refresh,
        "theme_builtin" => t.builtin,
        _ => return Err(Miss::Error(format!("the themes group has no {name}"))),
    })
}

/// `_check_theme`: only what the theme setters use counts as `name`, however it was found.
pub fn check(s: &Scan, name: &str, rva: u64) -> R<()> {
    let want = symbol(s, name)?;
    if rva != want { miss!("{name}: {rva:#x} is not the one the theme setters use ({want:#x})"); }
    Ok(())
}

/// `_win_themes`: ManaTheme's setters are the functions over 0x800 bytes with a panic Location in
/// mana-gpui's theme.rs. Each copies the theme, changes one field and runs resolve -> set_global ->
/// rebuild derived styles -> per-window themes -> app-wide redraw. All have to agree.
pub fn themes(s: &Scan) -> R<Arc<Themes>> {
    s.memo("_win_themes", || {
        let file = |name: &str| s.location_funcs_any(&format!("{DESKTOP}mana-gpui/src\\{name}"));
        let mut sizes = Vec::new();
        for f in file("theme.rs") { sizes.push((f, s.func_of(f)?.1 - f)); }
        let setters: Vec<u64> = sizes.iter().filter(|f| f.1 > 0x800).map(|f| f.0).collect();
        if setters.len() < 4 { miss!("themes: expected at least 4 theme setters, found {}", setters.len()); }
        let mut code = Vec::new();
        for &f in &setters { code.push(s.lx_body(f, None)?); }
        let calls: Vec<Vec<u64>> = code.iter().map(|c| calls_in(c).collect()).collect();
        let starts = |f: u64| s.lx_fn(f).is_some_and(|r| r.0 == f);
        let common: BTreeSet<u64> = calls[0].iter().copied().filter(|t| calls.iter().all(|c| c.contains(t)) && starts(*t)).collect();
        let redraw = one((&naming(s, "mana-gpui: app-wide redraw")? & &common).into_iter(), "themes: the app-wide redraw")?;
        let before: BTreeSet<&[u64]> = calls.iter().map(|c| { let k = c.iter().position(|&t| t == redraw).unwrap(); &c[k.saturating_sub(3)..k] }).collect();
        let (1, Some(&&[_, rebuild, _])) = (before.len(), before.first()) else { miss!("themes: the setters do not end alike ({} ways)", before.len()) };

        let takes = |f: u64, args: &[&str]| -> R<bool> { Ok(reads_args(&s.lx_body(f, None)?).iter().copied().eq(args.iter().copied())) };
        let current = one(sizes.iter().filter(|f| f.1 <= 0x300).map(|f| f.0), "theme_current: theme.rs' one small function")?;
        if !takes(current, &["rcx"])? { miss!("theme_current: {current:#x} does not take (app)"); }

        let ins = s.lx_body(rebuild, None)?;
        let call = ins.iter().position(|x| x.mnemonic == "call").unwrap_or(0);
        let passes_app = !ins[..call].iter().any(|x| matches!(x.op_str.split_once(',').map(|o| o.0), Some("rcx" | "ecx" | "cx" | "cl"))) && reads_args(&ins).iter().all(|a| *a == "rcx");
        if ins.get(call).and_then(callee) != Some(current) || !passes_app { miss!("theme_rebuild_derived: {rebuild:#x} does not begin with theme_current(app)"); }
        if !["0x10", "0x18"].iter().all(|at| ins.iter().any(|x| x.op_str.ends_with(&format!("qword ptr [rax + {at}]")))) {
            miss!("theme_rebuild_derived: {rebuild:#x} does not read the live colour table's handle");
        }

        let palette = file("palette.rs");
        let mut resolve = Vec::new();
        for &t in &common { if calls_in(&s.lx_body(t, None)?).any(|c| palette.contains(&c)) { resolve.push(t); } }
        let resolve = one(resolve, "theme_resolve")?;
        if !takes(resolve, &["rcx", "rdx"])? { miss!("theme_resolve: {resolve:#x} does not take (out, theme)"); }
        let refresh = one(calls_in(&s.lx_body(redraw, None)?).filter(|&t| starts(t) && s.call_sites(t).len() == 1), "app_refresh_windows")?;
        if !takes(refresh, &["rcx"])? { miss!("app_refresh_windows: {refresh:#x} does not take (app)"); }

        // what a setter starts from when there is no theme yet, in each of them the same
        let defaults: Vec<(u64, u64, u64)> = code.iter().flat_map(|c| default_themes(c)).collect();
        let same: BTreeSet<_> = defaults.iter().collect();
        let (true, 1) = (defaults.len() == setters.len() && code.iter().all(|c| !default_themes(c).is_empty()), same.len()) else {
            miss!("theme_builtin: expected one default theme in each of {} setters, found {}", setters.len(), defaults.len())
        };
        let (builtin, table, id) = defaults[0];
        let ins = if starts(builtin) { s.lx_body(builtin, None)? } else { Vec::new() };
        let sizes = ins.iter().filter(|x| x.mnemonic == "imul").map(|x| x.op_str.split(", ").collect::<Vec<_>>()).filter(|o| o.len() == 3).filter_map(|o| parse_int(o[2]));
        let size = one(sizes, "theme_builtin: the size of a ThemeDef")? as u64;
        if ins.len() > 24 || !ins.iter().any(|x| is(x, "mov", "ebx, ecx")) || !ins.iter().any(|x| is(x, "movzx", "eax, bl")) { miss!("theme_builtin: {builtin:#x} does not take a u8 id"); }
        let colours = colour_count(s)?;
        if table != 0x60 || table + 4 * colours > id || id >= size { miss!("theme_builtin: a ThemeDef of {size:#x} bytes with {colours} colours at {table:#x} and the id at {id:#x}"); }
        Ok(Themes { current, resolve, rebuild, refresh, builtin, id })
    })
}

/// `xor ecx, ecx; call builtin; [nop]; mov rdx, rax; add rax, TABLE; movzx ecx, byte ptr [rdx + ID]`, as
/// (builtin, TABLE, ID).
fn default_themes(ins: &[Ins]) -> Vec<(u64, u64, u64)> {
    let mut out = Vec::new();
    for k in 1..ins.len() {
        if ins[k].mnemonic != "call" || !is(&ins[k - 1], "xor", "ecx, ecx") { continue; }
        let next = &ins[k + 1..ins.len().min(k + 6)];
        let number = |op: &str, pat: &str| next.iter().filter(|x| x.mnemonic == op).find_map(|x| rmatch(pat, &x.op_str).and_then(|m| parse_int(&m[1]))).map(|n| n as u64);
        let (Some(f), Some(table), Some(id)) = (callee(&ins[k]), number("add", r"rax, (0x[0-9a-f]+)$"), number("movzx", r"ecx, byte ptr \[rdx \+ (0x[0-9a-f]+)\]$")) else { continue };
        if next.iter().any(|x| is(x, "mov", "rdx, rax")) { out.push((f, table, id)); }
    }
    out
}

/// `_reads_args`: the argument registers a function reads up to its first call or jump.
fn reads_args(ins: &[Ins]) -> BTreeSet<&'static str> {
    const ARGS: &[(&str, &[&str])] = &[("rcx", &["rcx", "ecx", "cx", "cl", "ch"]), ("rdx", &["rdx", "edx", "dx", "dl", "dh"]), ("r8", &["r8", "r8d", "r8w", "r8b"]), ("r9", &["r9", "r9d", "r9w", "r9b"])];
    let arg = |w: &str| ARGS.iter().find(|a| a.1.contains(&w)).map(|a| a.0);
    let (mut written, mut read) = (BTreeSet::new(), BTreeSet::new());
    for x in ins {
        let (dst, src) = x.op_str.split_once(", ").unwrap_or((&x.op_str, ""));
        let zeroes = x.mnemonic == "xor" && dst == src;
        let whole = zeroes || (matches!(x.mnemonic.as_str(), "mov" | "lea" | "movzx" | "movsxd") && !dst.contains('['));
        let used = if zeroes { "" } else if whole { src } else { &x.op_str };
        read.extend(used.split(|c: char| !c.is_ascii_alphanumeric()).filter_map(arg).filter(|a| !written.contains(a)));
        if whole { written.extend(arg(dst)); }
        if x.mnemonic == "call" || x.mnemonic.starts_with('j') { break; }
    }
    read
}

/// `_theme_colour_count`: how many colours the built-in theme file names, the entries of a colour table.
fn colour_count(s: &Scan) -> R<u64> {
    let text = s.img.read(modal::data_symbol(s, "theme_tokens_json")?, 0x20000);
    let names = colour_names(&text);
    if names.len() < 100 || !names.is_sorted() { miss!("the theme file's colours are not readable ({})", names.len()); }
    Ok(names.len() as u64)
}

/// The names in the file's first `"colors": {"name": "#rrggbbaa", ..}`.
fn colour_names(text: &[u8]) -> Vec<&[u8]> {
    let Some(colours) = crate::finders::util::bre(r#""colors"\s*:\s*\{(.*?)\}"#).captures(text) else { return Vec::new() };
    crate::finders::util::bre(r#""([^"]+)"\s*:\s*""#).captures_iter(colours.get(1).unwrap().as_bytes()).map(|m| m.get(1).unwrap().as_bytes()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(text: &str) -> Vec<Ins> {
        text.split("; ").map(|l| { let (m, o) = l.split_once(' ').unwrap_or((l, "")); Ins { address: 0, size: 0, mnemonic: m.into(), op_str: o.into() } }).collect()
    }

    #[test]
    fn the_default_theme_says_where_the_table_and_the_id_are() {
        let ok = "mov qword ptr [rbp - 0x60], 2; xor ecx, ecx; call 0xd3b1002; nop; mov rdx, rax; add rax, 0x60; movzx ecx, byte ptr [rdx + 0xc24]";
        assert_eq!(default_themes(&code(ok)), [(0xd3b1002, 0x60, 0xc24)]);
        for (old, new) in [("xor ecx, ecx", "mov ecx, 1"), ("mov rdx, rax", "mov rdx, rcx"), ("rdx + 0xc24", "rbx + 0xc24"), ("call 0xd3b1002", "call rax")] {
            assert!(default_themes(&code(&ok.replace(old, new))).is_empty(), "{new}");
        }
    }

    #[test]
    fn arguments_read_before_the_first_call() {
        let reads = |c: &str| reads_args(&code(c)).into_iter().collect::<Vec<_>>();
        assert_eq!(reads("mov rsi, rcx; mov edx, 5; mov rax, rdx; call 0x10; mov rax, r8"), ["rcx"]);
        assert_eq!(reads("movups xmm0, xmmword ptr [r8 + 0x10]; mov bl, r9b; ret"), ["r8", "r9"]);
        assert_eq!(reads("xor ecx, ecx; mov qword ptr [rsp + 0x20], rdx; jne 0x20; mov rax, r8"), ["rdx"]);
    }

    #[test]
    fn colours_are_counted_in_the_first_theme() {
        let file = br##"{"generated": "x", "themes": [{"colors": {"a-b": "#000000ff", "c": "#112233ff"}}, {"colors": {"d": "#0"}}]}"##;
        assert_eq!(colour_names(file), [&b"a-b"[..], b"c"]);
        assert!(colour_names(b"{}").is_empty());
    }
}
