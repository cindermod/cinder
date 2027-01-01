//! Theme pages (runtime/ui/theme_pages.cpp): where Discord draws the large areas that a theme can give a background of
//! their own, and the lookup of Discord's own pictures.
//!
//!   - settings_body(&views.., &cx) -> node: draws User Settings. The one function that names both "us-sidebar-native" and
//!     "dom-user-settings"; and it has to draw with the colour background-base-low, through a background setter.
//!   - settings_body_background(node: rdi, rgba: esi) -> node: that setter. It takes the node over and gives it back.
//!   - chat_column(out: rdi, self: rsi, &props: rdx, &mut cx: rcx) -> out: draws the large area beside the channel list.
//!     The one function of the workspace's ui/chat_column.rs that draws with background-base-lowest and
//!     background-base-lower, both through the same background setter, and with app-frame-border.
//!   - chat_column_background(out: rdi, div: rsi, rgba: edx) -> out: that setter. It moves the Div (0x88 bytes) from rsi to
//!     out, so afterwards only out is a Div. Newer Canaries change the Div in its place: another function, not this one.
//!   - friends_page(out: rdi, ..) -> out: draws the Friends page. The one function that names its element "friends-page" and
//!     draws with background-base-lower through chat_column's background setter.
//!   - asset_embedded_get(out: rdi, bundle: rsi, path: rdx, len: rcx) -> out: a picture or other file by its path, out of
//!     the bundle with mana/status-online.svg. out is a Vec<u8> {capacity, pointer, length}, or -2 in the first for none.
//!
//! What a background setter is, is read from what it does, not from who calls it: it turns the colour into an Hsla and
//! writes all 0x48 bytes of the style's Background at + 0x150. The setters of the text's and the border's colour are
//! the same code with another place.
//!
//! Every step must give exactly one answer, or the finder misses.
use super::themes;
use super::util::{one, parse_int, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    Ok(match name {
        "settings_body" => settings(s)?.0,
        "settings_body_background" => settings(s)?.1,
        "chat_column" => chat(s)?.0,
        "chat_column_background" => {
            let set = chat(s)?.1;
            if !takes_over_a_div(&s.lx_body(set, None)?) {
                return Err(Miss::Absent("chat_column_background: this build changes the Div in its place".into()));
            }
            set
        }
        "friends_page" => friends(s)?,
        "asset_embedded_get" => asset_get(s)?,
        _ => return Err(Miss::Error(format!("pages has no {name}"))),
    })
}

/// (settings_body, settings_body_background).
fn settings(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("_lx_settings_body", || {
        let body = one(&s.string_funcs("us-sidebar-native") & &s.string_funcs("dom-user-settings"), "settings_body: functions that draw User Settings")?;
        let set = one(passed_to(&s.lx_body(body, None)?, colour(s, "background-base-low")?), "settings_body: what draws background-base-low")?;
        if !is_background_setter(s, set)? { miss!("settings_body: {set:#x} sets no background"); }
        Ok((body, set))
    })
}

/// (chat_column, its background setter).
fn chat(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("_lx_chat_column", || {
        let (outer, inner, border) = (colour(s, "background-base-lowest")?, colour(s, "background-base-lower")?, colour(s, "app-frame-border")?);
        let mut hits = BTreeSet::new();
        // Canary 2.0.102318 has the file in another crate.
        let here = ["discord-desktop-workspace", "discord-desktop-shell-view"].map(|k| s.crate_location_funcs(k, "ui/chat_column.rs"));
        for f in &here[0] | &here[1] {
            let ins = s.lx_body(f, None)?;
            if passed_to(&ins, border).is_empty() { continue; }
            let (a, b) = (passed_to(&ins, outer), passed_to(&ins, inner));
            let (Some(&set), true) = (a.first(), a.len() == 1 && a == b) else { continue };
            if is_background_setter(s, set)? { hits.insert((f, set)); }
        }
        one(hits, "chat_column")
    })
}

/// Canary draws the page in one larger function that gives it no colour: not found there.
fn friends(s: &Scan) -> R<u64> {
    let (inner, set) = (colour(s, "background-base-lower")?, chat(s)?.1);
    let mut hits = BTreeSet::new();
    for f in s.string_funcs("friends-page") {
        if draws_with(&s.lx_body(f, None)?, inner, set) { hits.insert(f); }
    }
    one(hits, "friends_page")
}

/// Whether one of the functions that get the colour at `at` is `set`. Others may get it too, as for what is under the mouse.
fn draws_with(ins: &[Ins], at: i64, set: u64) -> bool { passed_to(ins, at).contains(&set) }

/// Where a live colour table has the colour `name`.
fn colour(s: &Scan, name: &str) -> R<i64> {
    let text = s.img.read(themes::symbol(s, "theme_tokens_json")?, 0x20000);
    let Some(i) = colours(&String::from_utf8_lossy(&text)).and_then(|n| n.iter().position(|x| x == name)) else {
        miss!("the theme file's colours are not readable, or have no {name}")
    };
    Ok(4 * i as i64)
}

/// The colours of the built-in theme file in the order of a live table, which is the alphabet's.
fn colours(text: &str) -> Option<Vec<String>> {
    let list = regex::Regex::new(r#"(?s)"colors"\s*:\s*\{(.*?)\}"#).unwrap().captures(text)?;
    let names: Vec<String> = regex::Regex::new(r#""([^"]+)"\s*:\s*""#).unwrap().captures_iter(&list[1]).map(|m| m[1].to_string()).collect();
    (names.len() >= 100 && names.windows(2).all(|w| w[0] < w[1])).then_some(names)
}

/// The functions that get the colour at `at` of a table: `mov esi|edx, dword ptr [table + at]` and the next call, when
/// that register isn't written in between.
fn passed_to(ins: &[Ins], at: i64) -> BTreeSet<u64> {
    let mut out = BTreeSet::new();
    for (k, x) in ins.iter().enumerate() {
        if x.mnemonic != "mov" { continue; }
        let Some(m) = rmatch(r"(e|r)(si|dx), dword ptr \[r(\w+) \+ (0x[0-9a-f]+)\]$", &x.op_str) else { continue };
        if &m[3] == "sp" || parse_int(&m[4]) != Some(at) { continue; }
        let kept = |y: &&Ins| y.mnemonic != "call" && !writes(y, &m[2]) && !y.mnemonic.starts_with('j');
        let Some(next) = ins[k + 1..].iter().take(24).find(|y| !kept(y)) else { continue };
        if next.mnemonic == "call" && next.op_str.starts_with("0x") { out.insert(parse_int(&next.op_str).unwrap() as u64); }
    }
    out
}

/// Whether `x` writes the register that ends in `r` (si, dx), whole or in part.
fn writes(x: &Ins, r: &str) -> bool {
    let to = x.op_str.split(',').next().unwrap_or("");
    let part = if r == "si" { "sil" } else { "dl" };
    !matches!(x.mnemonic.as_str(), "cmp" | "test" | "push") && (to == part || to == r || to == format!("e{r}") || to == format!("r{r}"))
}

/// Whether `f` turns its colour into an Hsla and gives that to a function that writes a style's whole Background.
fn is_background_setter(s: &Scan, f: u64) -> R<bool> {
    let Some((b, e)) = s.lx_fn(f) else { return Ok(false) };
    if b != f || e - b > 0x80 { return Ok(false); }
    let calls = s.lx_direct(&until_ret(&s.lx_body(f, None)?));
    let [.., hsla, write] = calls[..] else { return Ok(false) };
    let Some((w, we)) = s.lx_fn(write) else { return Ok(false) };
    Ok(hsla != write && w == write && we - w <= 0x100 && writes_background(&s.lx_body(write, None)?))
}

fn until_ret(ins: &[Ins]) -> Vec<Ins> { ins.iter().take_while(|x| x.mnemonic != "ret").cloned().collect() }

/// A solid Background at + 0x150 of a style: kind and colour space 0, the Hsla it was given, and 0 in the rest of the 0x48
/// bytes (a gradient's angle and two stops).
fn writes_background(ins: &[Ins]) -> bool {
    let Some((k, style)) = ins.iter().enumerate().find_map(|(k, x)| {
        let m = rmatch(r"qword ptr \[(r\w+) \+ 0x150\], 0$", &x.op_str)?;
        (x.mnemonic == "mov").then(|| (k, m[1].to_string()))
    }) else { return false };
    let Some(hsla) = ins.get(k + 1).filter(|x| x.mnemonic == "movups").and_then(|x| rmatch(r"(xmm\d+), xmmword ptr \[r\w+\]$", &x.op_str)).map(|m| m[1].to_string())
        else { return false };
    let Some(zero) = ins.get(k + 3).filter(|x| x.mnemonic == "xorps").and_then(|x| rmatch(r"(xmm\d+), (xmm\d+)$", &x.op_str)).filter(|m| m[1] == m[2]).map(|m| m[1].to_string())
        else { return false };
    [(2, 0x158, &hsla), (4, 0x168, &zero), (5, 0x178, &zero), (6, 0x188, &zero)].iter().all(|(i, at, from)|
        ins.get(k + i).is_some_and(|x| x.mnemonic == "movups" && x.op_str == format!("xmmword ptr [{style} + {at:#x}], {from}")))
}

/// Whether a Div's setter begins with a copy of its 0x88 bytes: it gets out, the Div and the colour.
fn takes_over_a_div(ins: &[Ins]) -> bool {
    let Some(k) = ins.iter().position(|x| x.mnemonic == "call") else { return false };
    ins[..k].iter().any(|x| x.mnemonic == "mov" && x.op_str == "edx, 0x88") && ins[..k].iter().any(|x| x.mnemonic == "mov" && rmatch(r"e\w+, edx$", &x.op_str).is_some())
}

fn asset_get(s: &Scan) -> R<u64> {
    let bundles = bundles(s, "mana/status-online.svg");
    let bundle = one(bundles, "asset_embedded_get: bundles with mana/status-online.svg")?;
    let mut hits = BTreeSet::new();
    // the bundle's address is in the code, or in a slot of its own
    let sites: Vec<(u64, &str)> = s.refs(bundle).into_iter().map(|r| (r, "lea"))
        .chain(s.qword_hits(bundle).into_iter().flat_map(|q| s.refs(q)).map(|r| (r, "mov"))).collect();
    for (at, how) in sites {
        let Some((_, end)) = s.lx_fn(at) else { continue };
        let ins = s.disasm(at, end.min(at + 0x40))?;
        if !ins.first().is_some_and(|x| x.mnemonic == how && x.op_str.starts_with("rsi, ")) { continue; }
        let Some(call) = ins[1..].iter().take(8).find(|x| x.mnemonic == "call" || writes(x, "si")) else { continue };
        if call.mnemonic != "call" || !call.op_str.starts_with("0x") { continue; }
        let f = parse_int(&call.op_str).unwrap() as u64;
        if s.lx_fn(f).is_some_and(|(b, _)| b == f) && is_lookup(&s.lx_body(f, Some(0x800))?) { hits.insert(f); }
    }
    one(hits, "asset_embedded_get")
}

/// The bundles of files that hold `name`: {names, count, files, count, ..}, the names as {text, length, file} in the
/// alphabet's order. There are fewer files than names: two names can have the same one. There is more than one bundle in
/// Discord, and on Linux the one with the icons is small (72 names on 2.0.102204).
fn bundles(s: &Scan, name: &str) -> BTreeSet<u64> {
    let entry = |at: u64| -> Option<(Vec<u8>, u64)> {
        let (p, n, i) = (s.qword(at), s.qword(at + 8), s.qword(at + 16));
        if p == 0 || n == 0 || n >= 512 || i > 1 << 20 { return None; }
        s.img.bytes(p, n).map(|b| (b.to_vec(), i))
    };
    let mut out = BTreeSet::new();
    for text in s.strings(name) {
        for at in s.qword_hits(text) {
            if s.qword(at + 8) != name.len() as u64 { continue; }
            let (mut first, mut end) = (at, at);
            while entry(first - 24).is_some() { first -= 24; }
            while entry(end).is_some() { end += 24; }
            let names: Vec<_> = (first..end).step_by(24).filter_map(entry).collect();
            out.extend(s.qword_hits(first).into_iter().filter(|&q| s.qword(q + 8) == names.len() as u64 && is_bundle(&names, s.qword(q + 24))));
        }
    }
    out
}

/// Whether these names, each with the number of its file, are a bundle's with so many files: in order, and every file is there.
fn is_bundle(names: &[(Vec<u8>, u64)], files: u64) -> bool {
    names.len() >= 50 && names.windows(2).all(|w| w[0].0 < w[1].0) && files > 0 && names.iter().map(|n| n.1).max() == Some(files - 1)
}

/// A lookup in a bundle: keeps out (rdi) and the bundle (rsi), reads the bundle's files at + 0x10 and + 0x18, answers a
/// Vec's three words or -2, and returns out.
fn is_lookup(ins: &[Ins]) -> bool {
    let head = &ins[..ins.len().min(24)];
    let kept = |from: &str| head.iter().filter(|x| x.mnemonic == "mov").find_map(|x| rmatch(&format!(r"(r\w+), {from}$"), &x.op_str).map(|m| m[1].to_string()));
    let (Some(out), Some(_)) = (kept("rdi"), kept("rsi")) else { return false };
    let has = |ops: &str| ins.iter().any(|x| x.mnemonic == "mov" && x.op_str.starts_with(ops));
    let files = ["0x10", "0x18"].iter().all(|at| head.iter().any(|x| x.mnemonic == "mov" && x.op_str.ends_with(&format!("qword ptr [rsi + {at}]"))));
    files && has(&format!("qword ptr [{out}], 0xfffffffffffffffe")) && has(&format!("qword ptr [{out}], r")) && has(&format!("qword ptr [{out} + 8], r"))
        && has(&format!("qword ptr [{out} + 0x10], r")) && has(&format!("rax, {out}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(lines: &[&str]) -> Vec<Ins> {
        lines.iter().enumerate().map(|(i, l)| {
            let (m, o) = l.split_once(' ').unwrap_or((l, ""));
            Ins { address: i as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }
    fn with(lines: &[&str], at: usize, line: &str) -> Vec<Ins> {
        let mut l = lines.to_vec();
        l[at] = line;
        code(&l)
    }

    const WRITE: [&str; 9] = ["mov rax, qword ptr [rax + 0x448]", "mov qword ptr [rax + 0x150], 0", "movups xmm0, xmmword ptr [rdx]",
                              "movups xmmword ptr [rax + 0x158], xmm0", "xorps xmm0, xmm0", "movups xmmword ptr [rax + 0x168], xmm0",
                              "movups xmmword ptr [rax + 0x178], xmm0", "movups xmmword ptr [rax + 0x188], xmm0", "ret"];

    #[test]
    fn a_background_is_all_of_its_bytes_in_its_place() {
        assert!(writes_background(&code(&WRITE)));
        // the border's colour: the same code for another place
        let border: Vec<String> = WRITE.iter().map(|l| l.replace("0x15", "0x19").replace("0x16", "0x1a")).collect();
        assert!(!writes_background(&code(&border.iter().map(String::as_str).collect::<Vec<_>>())));
        assert!(!writes_background(&with(&WRITE, 7, "ret")));                                       // a shorter field
        assert!(!writes_background(&with(&WRITE, 4, "movaps xmm0, xmm1")));                         // a gradient's stops
        assert!(!writes_background(&with(&WRITE, 5, "movups xmmword ptr [rcx + 0x168], xmm0")));    // of another object
        assert!(!writes_background(&code(&WRITE[..6])));
    }

    #[test]
    fn a_colour_goes_to_the_next_call() {
        const DRAW: [&str; 4] = ["mov esi, dword ptr [rcx + 0x64]", "mov rdi, rax", "call 0x1000", "call 0x2000"];
        assert_eq!(passed_to(&code(&DRAW), 0x64), BTreeSet::from([0x1000]));
        assert!(passed_to(&code(&DRAW), 0x68).is_empty());
        assert!(passed_to(&with(&DRAW, 0, "mov esi, dword ptr [rsp + 0x64]"), 0x64).is_empty());    // a local, no colour table
        assert!(passed_to(&with(&DRAW, 1, "mov esi, eax"), 0x64).is_empty());                       // the call gets something else
        assert!(passed_to(&with(&DRAW, 1, "je 0x40"), 0x64).is_empty());
        assert!(passed_to(&with(&DRAW, 2, "call rax"), 0x64).is_empty());
    }

    #[test]
    fn a_page_draws_through_the_given_setter() {
        const PAGE: [&str; 5] = ["mov edx, dword ptr [rax + 0x68]", "call 0x2000", "mov edx, dword ptr [rax + 0x68]", "lea rdi, [rsp + 0x1c0]", "call 0x1000"];
        assert!(draws_with(&code(&PAGE), 0x68, 0x1000));
        assert!(!draws_with(&code(&PAGE[..2]), 0x68, 0x1000));                                      // only what is under the mouse
        assert!(!draws_with(&with(&PAGE, 2, "mov edx, dword ptr [rax + 0x6c]"), 0x68, 0x1000));     // another colour
    }

    #[test]
    fn a_div_is_taken_over_or_changed_in_its_place() {
        const MOVED: [&str; 4] = ["mov ebp, edx", "lea rdi, [rsp + 0x10]", "mov edx, 0x88", "call 0x1000"];
        assert!(takes_over_a_div(&code(&MOVED)));
        assert!(!takes_over_a_div(&with(&MOVED, 2, "mov edx, 0x110")));
        assert!(!takes_over_a_div(&code(&["push rbx", "mov rbx, rdi", "lea rdi, [rsp + 0x10]", "call 0x1000"])));
    }

    const LOOKUP: [&str; 12] = ["mov r12, rsi", "mov rbx, rdi", "mov r14, qword ptr [rsi + 0x10]", "mov r15, qword ptr [rsi + 0x18]", "call 0x1000",
                                "mov qword ptr [rbx + 0x10], rax", "mov qword ptr [rbx], rax", "mov qword ptr [rbx + 8], rax", "jmp 0x10",
                                "mov qword ptr [rbx], 0xfffffffffffffffe", "mov rax, rbx", "ret"];

    #[test]
    fn a_lookup_answers_a_file_or_none() {
        assert!(is_lookup(&code(&LOOKUP)));
        assert!(!is_lookup(&with(&LOOKUP, 9, "mov qword ptr [rbx], 0")));                   // no way to say none
        assert!(!is_lookup(&with(&LOOKUP, 2, "mov r14, qword ptr [rsi]")));                 // the bundle's names, not its files
        assert!(!is_lookup(&with(&LOOKUP, 7, "mov qword ptr [rbp + 8], rax")));             // no Vec
        assert!(!is_lookup(&with(&LOOKUP, 0, "mov r12, rdx")));
    }

    #[test]
    fn a_bundle_has_every_file_of_its_names() {
        let names: Vec<(Vec<u8>, u64)> = (0..120).map(|i| (format!("mana/{i:03}.svg").into_bytes(), i.min(110))).collect();     // ten share one
        assert!(is_bundle(&names, 111));
        assert!(!is_bundle(&names, 120) && !is_bundle(&names, 110) && !is_bundle(&names, 0));       // another table's count
        assert!(is_bundle(&names[..72], 72));                                                       // the small one with the icons
        assert!(!is_bundle(&names[..40], 40));
        let mut mixed = names.clone();
        mixed.swap(3, 4);
        assert!(!is_bundle(&mixed, 111));
    }

    #[test]
    fn colours_come_in_the_alphabets_order() {
        let names: Vec<String> = (0..120).map(|i| format!("c{i:03}")).collect();
        let file = |n: &[String]| format!("{{\"generated\": \"x\", \"themes\": [{{\"colors\": {{{}}}}}]}}", n.iter().map(|x| format!("\"{x}\": \"#fff\"")).collect::<Vec<_>>().join(", "));
        assert_eq!(colours(&file(&names)), Some(names.clone()));
        let mut mixed = names.clone();
        mixed.swap(3, 4);
        assert_eq!(colours(&file(&mixed)), None);
        assert_eq!(colours(&file(&names[..20])), None);
    }
}
