//! RoleColorEverywhere: the names in a voice channel's list (runtime/ui/role_colors.cpp). cinder-scan only
//! (patcher/cinder_symbols.py LINUX_RUST_ONLY). Checked on 2.0.101989, 2.0.102170 and 2.0.102204.
//!
//!   - voice_name_key(out, name, window, app) -> out: what a name in the list is drawn from, asked at each frame: with
//!     another answer than before Phoenix draws the name anew. It takes the colour at out + 0x118 out of the name's
//!     own at +0x90 (the user speaks: byte +0x9c), +0x94 (the mouse is over the row) and +0x98. The server's id is at
//!     name + 0x80, the user's at + 0x88. Found by the name's element: the two functions of its closure ask for this first.
//!
//! The next three are Discord's older row for the same name, which it still uses in other places than the list:
//!   - voice_name_leaf(out: Div*, in: Div*, env) colours the name: with *(*env) set, the user speaks, in the colour
//!     env holds, else in the theme's "channels-default".
//!   - role_text_color(out, in, rgba) is what it calls for both.
//!   - voice_user_row(..) is the voice user's row, the leaf's one caller. role_colors.cpp takes the server's id from
//!     its 3rd and 4th argument and the user's from *(5th + 0x48).
//!
//! They are found by the leaf: the one small function that loads that colour and has this shape. Discord's builders
//! text_color, bg and border_color are the same code but for the field they set: here the colour says which it is.
use super::util::{hex, le32, one, parse_int, rip_target, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;

#[derive(Clone)]
struct Voice { row: u64, leaf: u64, text_color: u64 }

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    if name == "voice_name_key" { return voice_name_key(s); }
    let v = s.memo("_lx_voice", || find(s))?;
    match name {
        "voice_user_row" => Ok(v.row),
        "voice_name_leaf" => Ok(v.leaf),
        "role_text_color" => Ok(v.text_color),
        _ => Err(Miss::Error(format!("voice has no {name}"))),
    }
}

fn voice_name_key(s: &Scan) -> R<u64> {
    let hover = s.string_funcs("voice-row-name-hover");
    let name = one(s.string_funcs("voice-user-name-leaf").into_iter().filter(|f| hover.contains(f)), "voice_name_key: the name's element")?;
    let small = |f: u64, max: u64| s.lx_fn(f).is_some_and(|(b, e)| b == f && e - b <= max);
    let first_call = |f: u64| s.lx_body(f, None).ok().and_then(|ins| s.lx_direct(&ins).first().copied());
    let mut hits = Vec::new();
    for f in s.lx_direct(&s.lx_body(name, None)?) {
        if !small(f, 0x300) { continue; }
        // It puts the closure in a box and takes its table along: drop, size, align, then the two that ask.
        for table in s.lx_body(f, None)?.iter().filter(|x| x.mnemonic == "lea").filter_map(rip_target) {
            let (key, draw) = (s.qword(table + 0x18), s.qword(table + 0x20));
            if !small(key, 0x100) || !small(draw, 0x800) { continue; }
            let Some(k) = first_call(key).filter(|_| first_call(key) == first_call(draw)) else { continue };
            if small(k, 0x300) && picks_colour(&s.lx_body(k, None)?) { hits.push(k); }
        }
    }
    hits.dedup();
    let k = one(hits, "voice_name_key")?;
    match s.lx_ncallers(k) {
        2 => Ok(k),
        n => miss!("voice_name_key: {k:#x} has {n} callers, not the name's two"),
    }
}

/// Whether the function takes the colour from where role_colors.cpp looks: (rdi out, rsi the name). See the top.
fn picks_colour(ins: &[Ins]) -> bool {
    let ops: Vec<String> = ins.iter().map(|x| format!("{} {}", x.mnemonic, x.op_str)).collect();
    let kept = |arg: &str| ops.iter().take(14).find_map(|o| rmatch(&format!(r"mov (rbx|rbp|r1[2-5]), {arg}$"), o).map(|m| m[1].to_string()));
    let (Some(out), Some(name)) = (kept("rdi"), kept("rsi")) else { return false };
    let at = |want: &str| ops.iter().position(|o| rmatch(want, o).is_some());
    let steps = [r"mov e\w+, 0x90$".to_string(), format!(r"cmp byte ptr \[(rsi|{name}) \+ 0x9c\], 0$"), r"mov e\w+, 0x98$".into(),
                 format!(r"cmp byte ptr \[{name} \+ 0x9d\], 1$"), r"lea r\w+, \[r\w+\*4 \+ 0x94\]$".into(),
                 format!(r"mov eax, dword ptr \[{name} \+ r\w+\]$"), format!(r"mov rcx, qword ptr \[{name} \+ 0x80\]$"),
                 format!(r"mov r8, qword ptr \[{name} \+ 0x88\]$"), format!(r"mov dword ptr \[{out} \+ 0x118\], eax$")];
    let places: Option<Vec<usize>> = steps.iter().map(|w| at(w)).collect();
    // the server's id goes in as Some(id), with the user's behind it
    places.is_some_and(|p| p.is_sorted() && ops[p[6]..].iter().take_while(|o| !o.starts_with("call")).any(|o| o == "mov edx, 1"))
}

fn find(s: &Scan) -> R<Voice> {
    let at = 4 * colour_index(s, "channels-default")?;
    let mut found = Vec::new();
    for f in s.lx_scan(&format!(r"\x8b[\x90-\x93\x95-\x97]{}", super::util::esc(&le32(at, "channels-default")?)), Some(0x100), None).into_keys() {
        if let Some(text_color) = colours_a_speaker(&s.lx_body(f, None)?, at) { found.push((f, text_color)); }
    }
    let (leaf, text_color) = one(found, "voice_name_leaf: the function colouring a voice user's name")?;
    let row = one(s.lx_callers(leaf).iter().filter_map(|&c| s.lx_fn(c)).map(|f| f.0), "voice_user_row: the caller of voice_name_leaf")?;
    if !styles_a_div(&s.lx_body(text_color, None)?) { miss!("role_text_color: {text_color:#x} does not take (Div, Div, colour)"); }
    let ins = s.lx_body(row, None)?;
    if !reads_user_of_arg5(&ins) { miss!("voice_user_row: {row:#x} does not read a user's id where role_colors.cpp does"); }
    // role_colors.cpp passes on 12 arguments. A row with more would read the rest from Cinder's stack.
    match stack_args(&ins) {
        Some(n) if n <= 12 => Ok(Voice { row, leaf, text_color }),
        n => miss!("voice_user_row: {row:#x} takes {} arguments, not up to 12", n.map_or("an unknown number of".into(), |n| n.to_string())),
    }
}

/// The place of a colour's name among the theme's, which are in the order of a live colour table: entry i is at 4 * i.
fn colour_index(s: &Scan, name: &str) -> R<i64> {
    let at = super::themes::symbol(s, "theme_tokens_json")?;
    let text = String::from_utf8_lossy(s.img.read(at, 0x20000).as_ref()).into_owned();
    let names = colour_names(&text);
    if names.len() < 100 || !names.windows(2).all(|w| w[0] < w[1]) { miss!("the theme file's colours are not readable ({})", names.len()); }
    match names.iter().position(|n| n == name) {
        Some(i) => Ok(i as i64),
        None => miss!("the theme has no {name}"),
    }
}

/// The names in the theme file's `"colors": {...}`.
fn colour_names(text: &str) -> Vec<String> {
    let Some(m) = super::util::rsearch(r#"(?s)"colors"\s*:\s*\{(.*?)\}"#, text) else { return Vec::new() };
    super::util::tre(r#""([^"]+)"\s*:\s*""#).captures_iter(m.get(1).unwrap().as_str()).map(|c| c[1].to_string()).collect()
}

/// The function a name's leaf colours with: it looks at *(*env) first (env is rdx) and calls the same function with
/// either colour in edx, `at` bytes into the theme's table when nobody speaks. rdi, its result, is the leaf's own.
fn colours_a_speaker(ins: &[Ins], at: i64) -> Option<u64> {
    let ops: Vec<(&str, &str)> = ins.iter().map(|x| (x.mnemonic.as_str(), x.op_str.as_str())).collect();
    let k = ops.iter().position(|o| *o == ("mov", "rax, qword ptr [rdx]")).filter(|k| *k < 14)?;
    if ops.get(k + 1) != Some(&("cmp", "byte ptr [rax], 0")) || ops.get(k + 2)?.0 != "je" { return None; }
    if ops[..k].iter().any(|(m, o)| *m == "call" || *m != "push" && rmatch(r"(rdx|edx|rsi|esi),", o).is_some()) { return None; }
    let load = ops.iter().position(|(m, o)| *m == "mov" && rmatch(r"edx, dword ptr \[\w+ \+ (\w+)\]$", o).is_some_and(|c| parse_int(&c[1]) == Some(at)))?;
    let calls: Vec<usize> = (0..ops.len()).filter(|&i| ops[i].0 == "call").collect();
    let after = *calls.iter().find(|&&c| c > load)?;
    let first = *calls.first()?;
    if first > load || !ops[first].1.starts_with("0x") || ops[after] != ops[first] { return None; }
    // the Div comes in rsi and goes straight on to either call
    if ops[k..first].iter().chain(&ops[first + 1..after]).any(|(m, o)| *m != "cmp" && *m != "test" && rmatch(r"(rsi|esi),", o).is_some()) { return None; }
    if ops[load + 1..after].iter().any(|(_, o)| rmatch(r"(rdx|edx|dx|dl),", o).is_some()) { return None; }
    parse_int(ops[first].1).map(|x| x as u64)
}

/// text_color(out, in, rgba): moves a whole Div (0x88 bytes) in and out again, with the colour set in between.
fn styles_a_div(ins: &[Ins]) -> bool {
    ins.iter().map(|x| x.size as u64).sum::<u64>() <= 0x100
        && ins.iter().filter(|x| x.mnemonic == "mov" && x.op_str == format!("edx, {}", hex(0x88))).count() == 2
        && ins.iter().take(8).any(|x| x.mnemonic == "mov" && rmatch(r"(ebx|ebp|r1[2-5]d), edx$", &x.op_str).is_some())
}

/// Whether the row loads the qword at +0x48 of its 5th argument (r8, or the register that kept it).
fn reads_user_of_arg5(ins: &[Ins]) -> bool {
    let mut held = vec!["r8".to_string()];
    for x in ins {
        let (dst, src) = x.op_str.split_once(", ").unwrap_or((&x.op_str, ""));
        if x.mnemonic == "mov" && held.iter().any(|r| src == format!("qword ptr [{r} + 0x48]")) { return true; }
        if x.mnemonic == "mov" && held.iter().any(|r| r == src) {
            if !dst.contains('[') && !held.iter().any(|r| r == dst) { held.push(dst.to_string()); }
        } else if x.mnemonic == "call" {
            held.retain(|r| r != "r8");
        } else if !matches!(x.mnemonic.as_str(), "cmp" | "test" | "push") {
            held.retain(|r| r != dst);
        }
        if held.is_empty() { break; }
    }
    false
}

/// How many arguments the function takes: 6 and those it reads on its caller's stack. None when its frame is not
/// one of pushes and one `sub rsp`.
fn stack_args(ins: &[Ins]) -> Option<i64> {
    let pushes = ins.iter().take_while(|x| x.mnemonic == "push").count() as i64;
    let sub = ins.get(pushes as usize).filter(|x| x.mnemonic == "sub")?;
    let frame = 8 * pushes + parse_int(sub.op_str.strip_prefix("rsp, ")?)?;
    let mut n = 6;
    for x in ins {
        if let Some(c) = super::util::rsearch(r"\[rsp \+ (0x\w+|\d+)\]", &x.op_str) {
            let at = parse_int(&c[1])?;
            if at >= frame + 8 && at < frame + 0x200 { n = n.max(7 + (at - frame - 8) / 8); }
        }
    }
    Some(n)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ins(text: &str) -> Vec<Ins> {
        text.split("; ").enumerate().map(|(k, t)| {
            let (m, o) = t.split_once(' ').unwrap_or((t, ""));
            Ins { address: k as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    const LEAF: &str = "push rbx; sub rsp, 0xa8; mov r14, rdx; mov rbx, rdi; mov rax, qword ptr [rdx]; cmp byte ptr [rax], 0; je 0x10; \
        mov rax, qword ptr [r14 + 8]; mov edx, dword ptr [rax]; mov rdi, rbx; call 0x500; jmp 0x20; mov edx, dword ptr [rax + 0x1fc]; \
        lea r15, [rsp + 0x20]; mov rdi, r15; call 0x500";

    const KEY: &str = "push rbp; mov r14, rcx; mov r15, rsi; mov rbx, rdi; mov ebp, 0x90; cmp byte ptr [rsi + 0x9c], 0; jne 0x9; \
        mov ebp, 0x98; cmp byte ptr [r15 + 0x9d], 1; jne 0x9; lea rbp, [rax*4 + 0x94]; mov eax, dword ptr [r15 + rbp]; call 0x1; \
        mov rcx, qword ptr [r15 + 0x80]; mov r8, qword ptr [r15 + 0x88]; lea rdi, [rsp + 0x30]; mov edx, 1; call 0x2; \
        mov eax, dword ptr [rsp + 0xc]; mov dword ptr [rbx + 0x118], eax";

    #[test]
    fn a_names_colour_is_one_of_three() {
        assert!(picks_colour(&ins(KEY)));
        for (from, to) in [("[rsi + 0x9c]", "[rsi + 0x9e]"), ("ebp, 0x98", "ebp, 0x9c"), ("[r15 + 0x88]", "[r15 + 0x90]"),
                           ("[rbx + 0x118]", "[r15 + 0x118]"), ("mov edx, 1", "xor edx, edx"), ("mov r15, rsi", "mov r15, rdx")] {
            assert!(!picks_colour(&ins(&KEY.replacen(from, to, 1))), "{to}");
        }
    }

    #[test]
    fn the_leaf_takes_one_of_two_colours() {
        assert_eq!(colours_a_speaker(&ins(LEAF), 0x1fc), Some(0x500));
        assert_eq!(colours_a_speaker(&ins(LEAF), 0x200), None);
        for (from, to) in [("byte ptr [rax], 0", "byte ptr [rax], 1"), ("mov rdi, r15; call 0x500", "mov rdi, r15; call 0x600"),
                           ("mov rdi, r15; call", "xor edx, edx; call"), ("mov rdi, rbx; call", "mov rsi, rax; call"),
                           ("mov r14, rdx", "call 0x7")] {
            assert_eq!(colours_a_speaker(&ins(&LEAF.replacen(from, to, 1)), 0x1fc), None, "{to}");
        }
    }

    #[test]
    fn the_row_reads_the_user_of_its_fifth_argument() {
        assert!(reads_user_of_arg5(&ins("mov r12, r8; call 0x1; mov rax, qword ptr [r12 + 0x48]")));
        for bad in ["mov r12, r9; mov rax, qword ptr [r12 + 0x48]", "call 0x1; mov rax, qword ptr [r8 + 0x48]",
                    "mov r12, r8; mov r12, rax; mov rax, qword ptr [r12 + 0x48]", "mov r12, r8; mov rax, qword ptr [r12 + 0x40]"] {
            assert!(!reads_user_of_arg5(&ins(bad)), "{bad}");
        }
    }

    #[test]
    fn arguments_on_the_stack_are_counted() {
        let f = "push rbp; push rbx; sub rsp, 0x100; mov rax, qword ptr [rsp + 0x118]; mov rax, qword ptr [rsp + 0x128]; mov rcx, qword ptr [rsp + 8]";
        assert_eq!(stack_args(&ins(f)), Some(9));
        assert_eq!(stack_args(&ins("push rbp; mov rbp, rsp; sub rsp, 0x100")), None);
    }

    #[test]
    fn the_theme_file_names_its_colours() {
        assert_eq!(colour_names(r##"{"generated": "x", "colors": { "a-b": "#fff", "c": "#000" }, "other": {"d": "1"}}"##), ["a-b", "c"]);
        assert!(colour_names("{}").is_empty());
    }
}
