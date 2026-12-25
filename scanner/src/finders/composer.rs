//! The message box on Linux: no Python finder, cinder-scan only (patcher/cinder_symbols.py
//! LINUX_RUST_ONLY).
//!
//! Enter (runtime/ui/composer.cpp):
//!
//!   - submit_classify: `Outcome* f(Outcome* out, &Client, channel id, text ptr, text len)`, the small
//!     wrapper around the one function with a panic Location in crates/client/src/ops/submit.rs that has
//!     a single caller. Both its callers are looked at; one must be the chat pane's send (below).
//!   - submit_classify_ret: where the pane's send goes on after that call. The other caller (a GIF
//!     picked in the picker) sends whatever the outcome says, except tag 6, so the runtime must tell
//!     the two apart: a message can't be stopped there.
//!   - autocomplete_enter: `bool f(&Entity<RichTextState>, &mut Window, &mut App)`, which the pane's send
//!     asks first and then returns when it is true (a typed "@time:" became its pill).
//!   - autocomplete_enter_ret: where the pane's send goes on after it. The other callers are other text
//!     boxes (a message being edited, a new post), which have no Cinder commands.
//!
//! The pane's send, `f(&mut ChatPaneView, bool, &mut Window, &mut Context)`, is proven by what it does
//! with the outcome, as the runtime writes two of its tags itself: 3 must only drop its own things and
//! return (the box stays as it is), 4 must call the pane's reset, nothing else, and then do the same.
//! The outcome must be 0x48 bytes, and dropping one with either tag must do nothing.
//!
//!   - picker_enter, picker_move: `f(&mut ChatPaneView, &mut Window, &mut Context)`, Enter while a row of
//!     the command picker is marked, and `f(&mut ChatPaneView, i64, &mut Context)`, its arrow keys: entries
//!     6 and 5 of the static table of chat/autocomplete.rs. With the fields picker_state (the picker, u32 2:
//!     closed), picker_index (the marked row) and picker_kind (the character that opened it), which must be
//!     the same in both and in the pane's send. The runtime writes a row past the last one, and picker_enter
//!     must then take its own "no row" way: close the picker and call the pane's send (`picker_ends`).
//!   - picker_accept: `f(&mut ChatPaneView, row, query ptr, query len, &how, &mut Window, &mut Context)`, the last
//!     on the stack: what puts a chosen row into the box, for Enter, Tab and a click. The one call with these
//!     in the function that picker_enter gives a marked row to (`accepts`, `takes_row`).
//!
//! The text in the box (runtime/ui/ui_inject.cpp):
//!
//!   - pane_composer (a field): where ChatPaneView has the box's Entity<RichTextState>. The pane's send
//!     reads its text there (`read`), the pane's reset clears it there (`cleared_by`): both must agree.
//!   - rich_text_type_id: RichTextState's TypeId in .rodata, which the send checks before it reads the
//!     text's String at +0x30, and the reset's closure before it writes.
//!   - rich_text_set_text, entity_handle_clone, entity_weak_drop: what that closure calls with the
//!     arguments the runtime's own closure uses: `f(&mut RichTextState, text, len, &Context)`,
//!     `f(out, &handle)`, `f(&handle's weak pointer)`.
//!
//! The reset is reached through the pane's function table, whose first entry is the send and whose
//! RESET_SLOT is what tag 4 calls.
//!
//! Every step must give exactly one answer, or the finder misses.
use super::{native, Fields};
use super::util::{esc, one, parse_int, rip_target, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

const SUBMIT: &str = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/crates/client/src/ops/submit.rs";
const RICH: &str = "mana_gpui::components::rich_text::state::RichTextState";
/// kOutcomeSize of runtime/ui/composer.cpp, in words.
const OUTCOME_WORDS: i64 = 0x48 / 8;
/// The slot of the pane's function table that clears the message box.
const RESET_SLOT: i64 = 0x18;

/// pane: the chat pane's send; composer: the box's handle in the pane, as autocomplete_enter gets it.
struct Enter { classify: u64, classify_ret: u64, picker: u64, picker_ret: u64, pane: u64, composer: i64 }
/// The command picker; its offsets in the pane.
struct Pick { enter: u64, step: u64, accept: Option<u64>, state: i64 }
struct Text { type_id: u64, set_text: u64, clone: u64, drop: u64, composer: i64 }

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    Ok(match name {
        "submit_classify" => enter(s)?.classify,
        "submit_classify_ret" => enter(s)?.classify_ret,
        "autocomplete_enter" => enter(s)?.picker,
        "autocomplete_enter_ret" => enter(s)?.picker_ret,
        "picker_enter" => pick(s)?.enter,
        "picker_move" => pick(s)?.step,
        "picker_accept" => match pick(s)?.accept { Some(f) => f, None => miss!("the marked row's way into the box is not as expected") },
        "rich_text_type_id" => text(s)?.type_id,
        "rich_text_set_text" => text(s)?.set_text,
        "entity_handle_clone" => text(s)?.clone,
        "entity_weak_drop" => text(s)?.drop,
        _ => return Err(Miss::Error(format!("composer has no {name}"))),
    })
}

/// In the picker's state: its rows and their count, the marked row, what opened it, whether a row is marked.
const ROWS: i64 = 0x40;
const COUNT: i64 = 0x48;
const INDEX: i64 = 0xa8;
const KIND: i64 = 0xb0;
const MARKED: i64 = 0xb4;

/// The message box's field and the picker's are looked for apart: one without the other is of use.
pub fn fields(s: &Scan) -> R<Fields> {
    let mut out: Fields = Vec::new();
    let mut why = Vec::new();
    match text(s) { Ok(t) => out.push(("pane_composer".into(), t.composer)), Err(m) => why.push(m) }
    match pick(s) {
        Ok(p) => out.extend([("picker_state", p.state), ("picker_index", p.state + INDEX), ("picker_kind", p.state + KIND)].map(|(n, v)| (n.into(), v))),
        Err(m) => why.push(m),
    }
    match why.pop() { Some(m) if out.is_empty() => Err(m), _ => Ok(out) }
}

fn enter(s: &Scan) -> R<Arc<Enter>> {
    s.memo("_lx_composer_enter", || {
        let (mut hits, mut why) = (Vec::new(), Vec::new());
        for f in s.location_funcs_any(SUBMIT) {
            let [site] = s.lx_callers(f)[..] else { continue };
            let Some((b, e)) = s.lx_fn(site).filter(|&(b, e)| e - b <= 0x100) else { continue };
            if !is_wrapper(&s.disasm(b, e)?, f) { continue; }
            for at in s.lx_callers(b) {
                let Some((pane, end)) = s.lx_fn(at) else { continue };
                match send(s, &s.disasm(pane, end)?, at) {
                    Ok((picker, picker_ret, ret, composer)) => hits.push(Enter { classify: b, classify_ret: ret, picker, picker_ret, pane, composer }),
                    Err(m) => why.push(format!("{pane:#x}: {}", m.msg())),
                }
            }
        }
        if hits.len() != 1 { miss!("submit_classify: {} callers are the chat pane's send, not 1 ({})", hits.len(), why.join("; ")); }
        Ok(hits.pop().unwrap())
    })
}

/// The register that keeps the argument `reg` from the function's head on (`mov r, reg`).
fn kept(head: &[Ins], reg: &str) -> Option<String> {
    head.iter().filter(|x| x.mnemonic == "mov").find_map(|x| rmatch(&format!(r"(r\w+), {reg}$"), &x.op_str).map(|m| m[1].to_string()))
}

fn is(x: &Ins, mnemonic: &str, ops: &str) -> bool { x.mnemonic == mnemonic && x.op_str == ops }

fn first_call(ins: &[Ins]) -> usize { ins.iter().position(|x| x.mnemonic == "call").unwrap_or(ins.len()) }

/// The last `mov` or `lea` into `reg` before the call at `k` and after the one before that.
fn sets<'a>(ins: &'a [Ins], k: usize, reg: &str) -> Option<&'a Ins> {
    ins[..k].iter().rev().take_while(|x| x.mnemonic != "call")
        .find(|x| matches!(x.mnemonic.as_str(), "mov" | "lea") && x.op_str.strip_prefix(reg).is_some_and(|o| o.starts_with(", ")))
}

/// What `reg` holds at the call at `k`: the source of the last `mov` or `lea` into it since the call before.
fn arg<'a>(ins: &'a [Ins], k: usize, reg: &str) -> Option<&'a str> { sets(ins, k, reg).map(|x| &x.op_str[reg.len() + 2..]) }

const ARGS: [[&str; 4]; 6] = [["rdi", "edi", "di", "dil"], ["rsi", "esi", "si", "sil"], ["rdx", "edx", "dx", "dl"],
                              ["rcx", "ecx", "cx", "cl"], ["r8", "r8d", "r8w", "r8b"], ["r9", "r9d", "r9w", "r9b"]];

/// How many integer arguments a function takes in registers: up to the last one its code reads before it
/// writes it, before its first call or branch.
fn arguments(ins: &[Ins]) -> usize {
    let mut written = [false; 6];
    let mut n = 0;
    for x in ins {
        if x.mnemonic == "call" || x.mnemonic.starts_with('j') { break; }
        let (dst, src) = x.op_str.split_once(", ").unwrap_or(("", &x.op_str));
        let sets = matches!(x.mnemonic.as_str(), "mov" | "lea" | "movzx" | "movsxd") || (x.mnemonic == "xor" && dst == src);
        for (i, names) in ARGS.iter().enumerate() {
            let named = |s: &str| s.split(|c: char| !c.is_ascii_alphanumeric()).any(|w| names.contains(&w));
            let zeroed = x.mnemonic == "xor" && dst == src;
            if !written[i] && ((named(src) && !zeroed) || (named(dst) && !(sets && names.contains(&dst)))) { n = n.max(i + 1); }
            if sets && names.contains(&dst) { written[i] = true; }
        }
    }
    n
}

/// Whether a function reads above its frame: an argument on the stack.
fn stack_arguments(ins: &[Ins]) -> bool { !stack_places(ins).is_empty() }

/// Where a function reads above its frame: 8 is its first argument on the stack (0 the return address).
fn stack_places(ins: &[Ins]) -> BTreeSet<i64> {
    let frame: i64 = ins[..first_call(ins)].iter().take_while(|x| !x.mnemonic.starts_with('j')).map(|x| match x.mnemonic.as_str() {
        "push" => 8,
        "sub" => x.op_str.strip_prefix("rsp, ").and_then(parse_int).unwrap_or(0),
        _ => 0,
    }).sum();
    ins.iter().filter_map(|x| rmatch(r".*\[rsp \+ (0x[0-9a-f]+|\d)\]", &x.op_str)).filter_map(|m| parse_int(&m[1])).filter(|&o| o >= frame).map(|o| o - frame).collect()
}

/// Whether `ins` hands its five arguments on to `f` as they came, once, and returns the first.
fn is_wrapper(ins: &[Ins], f: u64) -> bool {
    let to_f = format!("{f:#x}");
    let calls: Vec<usize> = (0..ins.len()).filter(|&i| ins[i].mnemonic == "call" && ins[i].op_str == to_f).collect();
    let [k] = calls[..] else { return false };
    let head = &ins[..first_call(ins)];
    if arguments(head) != 5 { return false; }
    if stack_arguments(ins) { return false; }
    let out = kept(head, "rdi");
    ["rdi", "rsi", "rdx", "rcx", "r8"].iter().all(|r| kept(head, r).is_some_and(|k0| arg(ins, k, r) == Some(k0.as_str())))
        && out.is_some_and(|o| ins[k..].iter().any(|x| is(x, "mov", &format!("rax, {o}"))))
}

/// A jump table's switch on `tag - 3`: `cmp <tag>, 3` (or `sub <index>, 3`), a default for a smaller tag,
/// `lea t, [rip + T]; movsxd r, [t + r*4]; add r, t; jmp r`. T, with the number of cases.
fn tag_switch(ins: &[Ins]) -> Option<(u64, i64)> {
    let j = ins.iter().position(|x| x.mnemonic == "jmp" && rmatch(r"r\w+$", &x.op_str).is_some())?;
    let w = ins[..j].get(j.checked_sub(5)?..)?;
    let [most, above, table, load, add] = w else { return None };
    let index = &ins[j].op_str;
    let m = rmatch(r"(r\w+), \[rip", &table.op_str)?;
    let cases = parse_int(rmatch(&format!(r"{index}, (0x[0-9a-f]+|\d)$"), &most.op_str)?.get(1)?.as_str())? + 1;
    let ok = most.mnemonic == "cmp" && above.mnemonic == "ja" && table.mnemonic == "lea" && load.mnemonic == "movsxd"
        && load.op_str == format!("{index}, dword ptr [{} + {index}*4]", &m[1])
        && add.mnemonic == "add" && add.op_str == format!("{index}, {}", &m[1]);
    // index = tag >= 3 ? tag - 3 : a case of its own
    let before = &ins[..j - 5];
    let pick = before.iter().rposition(|x| x.mnemonic == "cmovge")?;
    let from = rmatch(&format!(r"{index}, (r\w+)$"), &before[pick].op_str)?[1].to_string();
    let less = parse_int(before[..pick].iter().rev().find_map(|x| rmatch(r"\w+, (\d+)$", &x.op_str).filter(|_| x.mnemonic == "mov"))?.get(1)?.as_str())?;
    let by3 = before[..pick].iter().any(|x| is(x, "sub", &format!("{from}, 3")))
        || (before[..pick].iter().any(|x| is(x, "cmp", "eax, 3"))
            && before[..pick].iter().any(|x| is(x, "lea", &format!("{from}, [rax - 3]"))));
    (ok && by3 && less >= 2).then_some((rip_target(table)?, cases))
}

/// Whether an outcome with this tag, just read, goes to the switch (the first `jmp reg`) with nothing
/// called and nothing written on the way: every branch on the tag is followed as it goes, any other both ways.
fn goes_to_switch(ins: &[Ins], tag: i64) -> bool {
    let name = |r: &str| match r { "eax" => "rax".to_string(), "ecx" => "rcx".into(), "edx" => "rdx".into(), r => r.to_string() };
    let mut seen = BTreeSet::new();
    let mut todo = vec![(0, BTreeMap::new())];
    let mut there = false;
    while let Some((mut i, mut regs)) = todo.pop() {
        let mut flags: Option<(i64, i64)> = None;
        loop {
            let Some(x) = ins.get(i) else { return false };
            let ops: Vec<&str> = x.op_str.split(", ").collect();
            if x.mnemonic == "jmp" && rmatch(r"r\w+$", &x.op_str).is_some() { there = true; break; }
            if x.mnemonic.starts_with('j') {
                let Some(to) = parse_int(&x.op_str).and_then(|t| ins.iter().position(|y| y.address == t as u64)) else { return false };
                let taken = match (x.mnemonic.as_str(), flags) {
                    ("jmp", _) => Some(true),
                    ("je", Some((a, b))) => Some(a == b),
                    ("jne", Some((a, b))) => Some(a != b),
                    ("jg", Some((a, b))) => Some(a > b),
                    ("jge", Some((a, b))) => Some(a >= b),
                    ("jl", Some((a, b))) => Some(a < b),
                    ("jle", Some((a, b))) => Some(a <= b),
                    ("ja", Some((a, b))) => Some(a as u64 > b as u64),
                    ("jae", Some((a, b))) => Some(a as u64 >= b as u64),
                    ("jb", Some((a, b))) => Some((a as u64) < b as u64),
                    ("jbe", Some((a, b))) => Some(a as u64 <= b as u64),
                    _ => None,
                };
                if to <= i { return false; }
                if !seen.insert((i, regs.clone(), flags)) { break; }
                match taken {
                    Some(true) => i = to,
                    Some(false) => i += 1,
                    None => { todo.push((to, regs.clone())); i += 1; }
                }
                continue;
            }
            match (x.mnemonic.as_str(), &ops[..]) {
                ("cmp", [a, b]) => flags = regs.get(&name(a)).copied().zip(parse_int(b)),
                ("test", _) => flags = None,
                ("mov", [a, b]) if !a.contains('[') => {
                    // the outcome's tag, as the first instruction reads it, a number, or another register
                    let v = if ins[0].op_str.ends_with(&format!(", {b}")) { Some(tag) } else { parse_int(b).or_else(|| regs.get(&name(b)).copied()) };
                    match v { Some(v) => { regs.insert(name(a), v); } None => { regs.remove(&name(a)); } }
                }
                ("cmovge", [a, b]) => match (flags, regs.get(&name(b)).copied()) {
                    (Some((x, y)), _) if x < y => {}
                    (Some(_), Some(v)) => { regs.insert(name(a), v); }
                    _ => { regs.remove(&name(a)); }
                },
                ("lea", [a, b]) => {
                    let v = rmatch(r"\[(r\w+) - (0x[0-9a-f]+|\d+)\]$", b).and_then(|m| Some(regs.get(&m[1])? - parse_int(&m[2])?));
                    match v { Some(v) => { regs.insert(name(a), v); } None => { regs.remove(&name(a)); } }
                }
                ("movsxd" | "add", [a, _]) if !a.contains('[') => { regs.remove(&name(a)); }
                _ => return false,
            }
            i += 1;
        }
    }
    there
}

/// Case `k` of the jump table at `table`.
fn case(s: &Scan, table: u64, k: u64) -> R<u64> {
    let Some(b) = s.img.bytes(table + 4 * k, 4) else { miss!("the jump table at {table:#x} is not in the file") };
    Ok((table as i64 + i32::from_le_bytes(b.try_into().unwrap()) as i64) as u64)
}

/// The chat pane's send around its submit_classify call at `site`: (autocomplete_enter, where the send
/// goes on after it, where it goes on after submit_classify, the message box's place in the pane), or why
/// it isn't the pane's send.
fn send(s: &Scan, ins: &[Ins], site: u64) -> R<(u64, u64, u64, i64)> {
    let Some(k) = ins.iter().position(|x| x.address == site) else { miss!("no instruction at {site:#x}") };
    let ret = site + ins[k].size as u64;
    let head = &ins[..first_call(ins)];
    let Some(pane) = kept(head, "rdi") else { miss!("doesn't keep its first argument") };
    let Some(window) = head.iter().find_map(|x| rmatch(r"(qword ptr \[rsp \+ (?:0x[0-9a-f]+|\d)\]), rdx$", &x.op_str).map(|m| m[1].to_string()))
        else { miss!("doesn't keep the window") };
    let Some(cx) = kept(head, "rcx") else { miss!("doesn't keep its context") };
    let Some(cx_slot) = ins[..k].iter().find_map(|x| rmatch(&format!(r"(qword ptr \[rsp \+ (?:0x[0-9a-f]+|\d)\]), {cx}$"), &x.op_str).map(|m| m[1].to_string()))
        else { miss!("doesn't keep its context on the stack") };

    // The outcome: a stack slot, read right after the call, copied as a whole (0x48 bytes) to be sent.
    let Some(out) = arg(ins, k, "rdi").and_then(|a| rmatch(r"\[rsp \+ (0x[0-9a-f]+)\]$", a)).and_then(|m| parse_int(&m[1]))
        else { miss!("the outcome isn't on its stack") };
    if !ins.get(k + 1).is_some_and(|x| is(x, "mov", &format!("rax, qword ptr [rsp + {out:#x}]"))) { miss!("doesn't read the outcome's tag"); }
    let mut words = BTreeSet::new();
    for (i, _) in ins.iter().enumerate().skip(k).filter(|(_, x)| x.mnemonic == "rep movsq") {
        if arg(ins, i, "rsi") == Some(&format!("[rsp + {out:#x}]")) { words.insert(arg(ins, i, "ecx").and_then(parse_int).unwrap_or(0)); }
    }
    if words != BTreeSet::from([OUTCOME_WORDS]) { miss!("the outcome is copied as {words:?} words, not {OUTCOME_WORDS}"); }

    // What it does with tags 3 and 4.
    let Some((table, cases)) = tag_switch(&ins[k..]) else { miss!("no jump table on the outcome's tag") };
    for tag in [3, 4] {
        if !goes_to_switch(&ins[k + 1..], tag) { miss!("does something with an outcome of tag {tag} before its switch"); }
    }
    if cases < 5 { miss!("only {cases} cases for the outcome's tag"); }
    let (keep, clear) = (case(s, table, 0)?, case(s, table, 1)?);
    let from = |at: u64| ins.iter().position(|x| x.address == at).map(|i| &ins[i..]);
    let (Some(keep_arm), Some(clear_arm)) = (from(keep), from(clear)) else { miss!("a case of the outcome's tag is not in the function") };
    let drop = drops_only(ins, keep_arm, out)?;
    let reset = reset_call(clear_arm, keep, &pane, &window, &cx_slot)?;
    for tag in [3u64, 4] {
        if !drops_nothing(s, drop, tag - 3)? { miss!("dropping an outcome with tag {tag} does something"); }
    }
    if table_slot(&s.lx_body(reset, None)?) != Some(RESET_SLOT) { miss!("tag 4 calls {reset:#x}, not the pane's reset"); }

    // Before that: the picker's turn at Enter.
    let (picker, picker_ret, composer) = picker(s, &ins[..k], site, &pane, &window, &cx)?;
    Ok((picker, picker_ret, ret, composer))
}

/// Tag 3's case: past the test for tag 9 it calls the outcome's drop, then only drops of what is on the
/// stack, up to the return. Its first call: the outcome's drop.
fn drops_only(ins: &[Ins], arm: &[Ins], out: i64) -> R<u64> {
    let [test, skip, ..] = arm else { miss!("tag 3's case is cut off") };
    if !is(test, "cmp", &format!("dword ptr [rsp + {out:#x}], 9")) || skip.mnemonic != "jne" { miss!("tag 3's case doesn't start with the outcome's tag"); }
    let Some(at) = parse_int(&skip.op_str).and_then(|t| ins.iter().position(|x| x.address == t as u64)) else { miss!("tag 3's case jumps out of the function") };
    let rest = &ins[at..];
    let end = rest.iter().position(|x| x.mnemonic == "ret").unwrap_or(0);
    let mut calls = Vec::new();
    for (i, x) in rest[..end].iter().enumerate() {
        match x.mnemonic.as_str() {
            "lea" if rmatch(r"rdi, \[rsp \+ 0x[0-9a-f]+\]$", &x.op_str).is_some() => {}
            "add" if x.op_str.starts_with("rsp, ") => {}
            "pop" => {}
            "call" if i > 0 && rest[i - 1].mnemonic == "lea" => calls.push((rest[i - 1].op_str.as_str(), &x.op_str)),
            _ => miss!("tag 3's case does more than clean up: {} {}", x.mnemonic, x.op_str),
        }
    }
    match calls.first() {
        Some((a, f)) if *a == format!("rdi, [rsp + {out:#x}]") => parse_int(f).map(|v| v as u64).ok_or_else(|| Miss::Error("the outcome's drop isn't called directly".into())),
        _ => miss!("tag 3's case doesn't drop the outcome first"),
    }
}

/// Tag 4's case: one call, f(pane, window, context), then tag 3's case. That f.
fn reset_call(arm: &[Ins], keep: u64, pane: &str, window: &str, cx: &str) -> R<u64> {
    let end = arm.iter().position(|x| x.mnemonic.starts_with('j')).unwrap_or(0);
    if !arm.get(end).is_some_and(|x| is(x, "jmp", &format!("{keep:#x}"))) { miss!("tag 4's case doesn't go on as tag 3's"); }
    let calls: Vec<usize> = (0..end).filter(|&i| arm[i].mnemonic == "call").collect();
    let [c] = calls[..] else { miss!("tag 4's case makes {} calls, not 1", calls.len()) };
    if arg(arm, c, "rdi") != Some(pane) || arg(arm, c, "rsi") != Some(window) || arg(arm, c, "rdx") != Some(cx) {
        miss!("tag 4's case doesn't call f(pane, window, context)");
    }
    parse_int(&arm[c].op_str).map(|v| v as u64).ok_or_else(|| Miss::Error("tag 4's case calls through a pointer".into()))
}

/// Whether the outcome's drop returns at once for case `k` of its own switch.
fn drops_nothing(s: &Scan, drop: u64, k: u64) -> R<bool> {
    let (b, e) = s.func_of(drop)?;
    let ins = s.disasm(b, e)?;
    let Some((table, cases)) = tag_switch(&ins) else { return Ok(false) };
    if k as i64 >= cases { return Ok(false); }
    let at = case(s, table, k)?;
    let Some(i) = ins.iter().position(|x| x.address == at) else { return Ok(false) };
    let end = ins[i..].iter().position(|x| x.mnemonic == "ret").unwrap_or(0);
    Ok(end > 0 && ins[i..i + end].iter().all(|x| x.mnemonic == "pop" || (x.mnemonic == "add" && x.op_str.starts_with("rsp, "))))
}

/// The function that calls through a table copied to its stack: `get(&table, app)`, a null check, then a
/// tail `jmp qword ptr [rsp - K]` with its frame gone. The offset in the table it jumps through.
fn table_slot(ins: &[Ins]) -> Option<i64> {
    let sub = ins.iter().find_map(|x| x.op_str.strip_prefix("rsp, ").filter(|_| x.mnemonic == "sub"))?;
    let frame = parse_int(sub)? + 8 * ins.iter().take_while(|x| x.mnemonic == "push").count() as i64;
    let at = arg(ins, first_call(ins), "rdi")?;
    let base = ins.iter().find_map(|x| match x.mnemonic.as_str() {
        "mov" if x.op_str == format!("{at}, rsp") => Some(0),
        "lea" => rmatch(&format!(r"{at}, \[rsp \+ (0x[0-9a-f]+|\d)\]$"), &x.op_str).and_then(|m| parse_int(&m[1])),
        _ => None,
    })?;
    let up = one(ins.iter().filter(|x| x.mnemonic == "jmp").filter_map(|x| rmatch(r"qword ptr \[rsp - (0x[0-9a-f]+)\]$", &x.op_str))
        .filter_map(|m| parse_int(&m[1])), "the jump through the table").ok()?;
    Some(frame - up - base)
}

/// autocomplete_enter in the pane's send: the call `f(pane + composer, window, app)` whose true makes the
/// send return, and which names RichTextState. With where the send goes on after it, and `composer`.
fn picker(s: &Scan, ins: &[Ins], site: u64, pane: &str, window: &str, cx: &str) -> R<(u64, u64, i64)> {
    let mut hits = BTreeSet::new();
    for (i, t) in returns_on_true(ins, site) {
        let Some(composer) = arg(ins, i, "rdi").and_then(|a| rmatch(&format!(r"\[{pane} \+ (0x[0-9a-f]+)\]$"), a)).and_then(|m| parse_int(&m[1])) else { continue };
        if arg(ins, i, "rsi") != Some(window) || arg(ins, i, "rdx") != Some(&format!("qword ptr [{cx}]")) { continue; }
        let Some((b, e)) = s.lx_fn(t).filter(|&(b, e)| b == t && e - b <= 0x200) else { continue };
        let body = s.disasm(b, e)?;
        if body.iter().any(|x| names_rich_text(s, x)) && arguments(&body) == 3 { hits.insert((t, ins[i].address + ins[i].size as u64, composer)); }
    }
    one(hits, "autocomplete_enter (the question the pane's send asks first)")
}

/// The calls `call f; test al, al; je <on>` after whose true the function leaves past `site`: up to the
/// next `jmp`, which goes there, no branch leaves that part. (place, f)
fn returns_on_true(ins: &[Ins], site: u64) -> Vec<(usize, u64)> {
    let mut out = Vec::new();
    for (i, w) in ins.windows(3).enumerate() {
        if w[0].mnemonic != "call" || !is(&w[1], "test", "al, al") || w[2].mnemonic != "je" { continue; }
        let (Some(f), Some(on)) = (parse_int(&w[0].op_str), parse_int(&w[2].op_str)) else { continue };
        let part = &ins[i + 3..];
        let Some(end) = part.iter().position(|x| x.mnemonic == "jmp") else { continue };
        let inside = part[0].address..=part[end].address;
        let stays = part[..end].iter().filter(|x| x.mnemonic.starts_with('j'))
            .all(|x| parse_int(&x.op_str).is_some_and(|t| inside.contains(&(t as u64))));
        let leaves = parse_int(&part[end].op_str).is_some_and(|t| t as u64 > site);
        if stays && leaves && (part[end].address..=site).contains(&(on as u64)) { out.push((i, f as u64)); }
    }
    out
}

/// The command picker of the pane's send. `state` is what the send looks at first: open, with rows, one of
/// them marked, and it calls entry 6 of the picker's table instead of sending.
fn pick(s: &Scan) -> R<Arc<Pick>> {
    s.memo("_lx_composer_pick", || {
        let e = enter(s)?;
        let Some(state) = asks_picker(&s.lx_body(e.pane, None)?) else { miss!("the pane's send doesn't ask for an open picker first") };
        // `mov qword ptr [pane + state], 2` closes the picker
        let sites = s.lx_scan(&esc_after(r"\x48\xc7[\x80-\x83\x86\x87]", state, 2), Some(0x400), None).into_iter()
            .chain(s.lx_scan(&esc_after(r"\x49\xc7[\x80-\x83\x85-\x87]", state, 2), Some(0x400), None));
        let (mut hits, mut why) = (BTreeSet::new(), Vec::new());
        for (f, _) in sites {
            let Some(usable) = picker_ends(&s.lx_body(f, None)?, state) else { continue };
            if !none_past_the_last(&s.lx_body(usable, None)?) { why.push(format!("{usable:#x} doesn't compare the row with the count")); continue; }
            hits.insert(f);
        }
        let enter = one(hits, &format!("picker_enter ({})", why.join("; ")))?;
        let accept = match chooses(&s.lx_body(enter, None)?, state) {
            Some(f) => match accepts(&s.lx_body(f, None)?, state) {
                Some(a) if takes_row(&s.lx_body(a, None)?, native::symbol(s, "ui_update_entity")?, e.composer) => Some(a),
                _ => None,
            },
            None => None,
        };
        let (mut hits, mut why) = (BTreeSet::new(), Vec::new());
        for thunk in entries(s, enter)? {
            for at in s.qword_hits(thunk) {
                let entry = |i: u64| -> R<Option<u64>> { leads_to(s, s.qword(at - 8 * 6 + 8 * i)) };
                let (Some(step), Some(mention)) = (entry(5)?, entry(8)?) else { why.push(format!("{at:#x}: not the picker's table")); continue };
                if !s.lx_body(mention, None)?.iter().take(40).any(|x| is(x, "cmp", &format!("dword ptr [rdi + {:#x}], 0x40", state + KIND))) {
                    why.push(format!("{mention:#x} doesn't look for '@'"));
                    continue;
                }
                if !moves_row(&s.lx_body(step, None)?, state) { why.push(format!("{step:#x} doesn't move the marked row")); continue; }
                hits.insert(step);
            }
        }
        Ok(Pick { enter, step: one(hits, &format!("picker_move ({})", why.join("; ")))?, accept, state })
    })
}

/// A byte pattern: `head`, then two little-endian u32.
fn esc_after(head: &str, a: i64, b: u32) -> String { format!("{head}{}{}", esc(&(a as u32).to_le_bytes()), esc(&b.to_le_bytes())) }

/// Where the send looks for the picker: `cmp dword ptr [pane + state], 2` first of all, then whether a row
/// is marked, and entry 6 of the table the picker's functions are in, called with (pane, window, context).
fn asks_picker(ins: &[Ins]) -> Option<i64> {
    let head = &ins[..first_call(ins)];
    let pane = kept(head, "rdi")?;
    let state = parse_int(&rmatch(r"dword ptr \[rdi \+ (0x[0-9a-f]+)\], 2$", &head.iter().find(|x| x.mnemonic == "cmp")?.op_str)?[1])?;
    let m = ins.iter().position(|x| is(x, "cmp", &format!("byte ptr [{pane} + {:#x}], 0", state + MARKED)))?;
    let rest = &ins[m..];
    let get = first_call(rest);
    let at = stack(arg(rest, get, "rdi").and_then(|to| if to.starts_with('r') { arg(rest, get, to) } else { Some(to) })?)?;
    let call = get + 1 + first_call(&rest[get + 1..]);
    (rest.get(call)?.op_str == format!("qword ptr [rsp + {:#x}]", at + 8 * 6) && arg(rest, call, "rdi") == Some(pane.as_str())).then_some(state)
}

/// `f(pane, window, context)` of an open picker: the marked row is copied only when its number is below the
/// count, and when no row is marked or `usable(&state)` says no, the picker is closed and what the last call
/// goes to (an entry of the pane's table: its send) gets the same three arguments. That `usable`.
fn picker_ends(ins: &[Ins], state: i64) -> Option<u64> {
    let head = &ins[..first_call(ins)];
    let (pane, window, cx) = (kept(head, "rdi")?, kept(head, "rsi")?, kept(head, "rdx")?);
    let first = head.iter().find(|x| x.mnemonic == "cmp")?;
    if !is(first, "cmp", &format!("dword ptr [rdi + {state:#x}], 2")) || stack_arguments(ins) || arguments(head) != 3 { return None; }
    let at = |f: &dyn Fn(&Ins) -> bool| ins.iter().position(f);
    let to = |x: &Ins| parse_int(&x.op_str).and_then(|t| ins.iter().position(|y| y.address == t as u64));
    // the row: past the count, on to `open`
    let k = at(&|x| is(x, "mov", &format!("rax, qword ptr [{pane} + {:#x}]", state + INDEX)))?;
    if !is(ins.get(k + 1)?, "cmp", &format!("rax, qword ptr [{pane} + {:#x}]", state + COUNT)) || ins.get(k + 2)?.mnemonic != "jae"
        || !head.iter().any(|x| x.mnemonic == "add" && x.op_str.ends_with(&format!(", qword ptr [{pane} + {:#x}]", state + ROWS))) { return None; }
    let open = to(&ins[k + 2])?;
    // still open: is a row marked, and is it one
    let [place, closed, on, ..] = &ins[open..] else { return None };
    let p = rmatch(&format!(r"(r\w+), \[{pane} \+ {state:#x}\]$"), &place.op_str)?[1].to_string();
    if place.mnemonic != "lea" || !is(closed, "cmp", &format!("dword ptr [{p}], 2")) || on.mnemonic != "jne" { return None; }
    let [marked, none, a, ask, test, choose, ..] = &ins[to(on)?..] else { return None };
    if !is(marked, "cmp", &format!("byte ptr [{pane} + {:#x}], 1", state + MARKED)) || none.mnemonic != "jne" || !is(a, "mov", &format!("rdi, {p}"))
        || ask.mnemonic != "call" || !is(test, "test", "al, al") || choose.mnemonic != "jne" { return None; }
    // neither: closed, then the send
    let end = &ins[to(none)?..];
    let end = &end[..end.iter().position(|x| x.mnemonic == "ret")?];
    let close = end.iter().position(|x| is(x, "mov", &format!("qword ptr [{pane} + {state:#x}], 2")))?;
    let last = end.iter().rposition(|x| x.mnemonic == "call").filter(|&l| l > close)?;
    let sends = rmatch(r"r\w+$", &end[last].op_str).is_some()
        && arg(end, last, "rdi") == Some(pane.as_str()) && arg(end, last, "rsi") == Some(window.as_str()) && arg(end, last, "rdx") == Some(cx.as_str());
    sends.then(|| parse_int(&ask.op_str).map(|v| v as u64)).flatten()
}

/// What picker_enter gives an open picker with a usable row to: `f(pane, window, context)`, the call its
/// test of the marked row jumps to (see `picker_ends`).
fn chooses(ins: &[Ins], state: i64) -> Option<u64> {
    let usable = picker_ends(ins, state)?;
    let head = &ins[..first_call(ins)];
    let (pane, window, cx) = (kept(head, "rdi")?, kept(head, "rsi")?, kept(head, "rdx")?);
    let ask = ins.iter().position(|x| is(x, "call", &format!("{usable:#x}")))?;
    let to = parse_int(&ins.get(ask + 2)?.op_str)?;
    let arm = &ins[ins.iter().position(|x| x.address == to as u64)?..];
    let k = first_call(arm);
    let ok = arg(arm, k, "rdi") == Some(pane.as_str()) && arg(arm, k, "rsi") == Some(window.as_str()) && arg(arm, k, "rdx") == Some(cx.as_str());
    ok.then(|| parse_int(&arm.get(k)?.op_str).map(|v| v as u64)).flatten()
}

/// In `f(pane, window, context)` of the marked row: the one call that gets the pane, a row on this
/// function's stack, the window in r9 and the context on the stack.
fn accepts(ins: &[Ins], state: i64) -> Option<u64> {
    let head = &ins[..first_call(ins)];
    let (pane, window, cx) = (kept(head, "rdi")?, kept(head, "rsi")?, kept(head, "rdx")?);
    if !is(head.iter().find(|x| x.mnemonic == "cmp")?, "cmp", &format!("dword ptr [rdi + {state:#x}], 2")) || arguments(&no_jumps(head)) != 3 { return None; }
    let hits: BTreeSet<u64> = (0..ins.len()).filter(|&k| ins[k].mnemonic == "call").filter(|&k| {
        let since = ins[..k].iter().rposition(|x| x.mnemonic == "call").map_or(0, |c| c + 1);
        let row = arg(ins, k, "rsi").and_then(|r| if r.starts_with('[') { Some(r) } else { ins[..k].iter().rev().find_map(|x| x.op_str.strip_prefix(&format!("{r}, ")).filter(|_| x.mnemonic == "lea")) });
        arg(ins, k, "rdi") == Some(pane.as_str()) && row.is_some_and(|r| stack(r).is_some()) && arg(ins, k, "r9") == Some(window.as_str())
            && ["rdx", "rcx", "r8"].iter().all(|r| arg(ins, k, r).is_some())
            && ins[since..k].iter().any(|x| is(x, "mov", &format!("qword ptr [rsp], {cx}")))
    }).filter_map(|k| parse_int(&ins[k].op_str).map(|v| v as u64)).collect();
    one(hits, "the marked row's way into the box").ok()
}

/// `f(pane, row, query ptr, query len, how, window, context)`: six arguments in registers, one and only
/// one on the stack, no floating point ones; it updates the pane's message box.
fn takes_row(ins: &[Ins], update: u64, composer: i64) -> bool {
    let head = &ins[..first_call(ins)];
    let Some(pane) = kept(head, "rdi") else { return false };
    let to_update = format!("{update:#x}");
    arguments(head) == 6 && stack_places(ins) == BTreeSet::from([8]) && !head.iter().any(|x| x.op_str.contains("xmm"))
        && (0..ins.len()).any(|k| is(&ins[k], "call", &to_update) && arg(ins, k, "rsi") == Some(&format!("[{pane} + {composer:#x}]")))
}

/// `bool f(&state)`, a leaf: false for a row that is not below the count.
fn none_past_the_last(ins: &[Ins]) -> bool {
    let [index, count, past, ..] = ins else { return false };
    let Some(i) = parse_int(&past.op_str).and_then(|t| ins.iter().position(|x| x.address == t as u64)) else { return false };
    is(index, "mov", &format!("rax, qword ptr [rdi + {INDEX:#x}]")) && is(count, "cmp", &format!("rax, qword ptr [rdi + {COUNT:#x}]")) && past.mnemonic == "jae"
        && matches!(&ins[i..], [zero, ret, ..] if is(zero, "xor", "eax, eax") && ret.mnemonic == "ret")
}

/// `f(pane, delta, context)`: nothing for a closed picker, else the first call gets (&state, delta); it reads
/// the marked row and what opened the picker.
fn moves_row(ins: &[Ins], state: i64) -> bool {
    let k = first_call(ins);
    let head = &ins[..k];
    let Some(pane) = kept(head, "rdi") else { return false };
    let state_at = arg(ins, k, "rdi").and_then(|r| if r.starts_with('[') { Some(r) } else { arg(ins, k, r) });
    head.iter().find(|x| x.mnemonic == "cmp").is_some_and(|x| is(x, "cmp", &format!("dword ptr [rdi + {state:#x}], 2")))
        && state_at == Some(&format!("[rdi + {state:#x}]")) && kept(head, "rdx").is_some() && !stack_arguments(ins)
        // delta goes on as it came, and there are no more arguments than these
        && !head.iter().any(|x| ARGS[1].iter().any(|r| x.op_str.starts_with(&format!("{r}, ")))) && arguments(&no_jumps(head)) == 3
        && ins.iter().any(|x| x.mnemonic == "cmp" && x.op_str.starts_with(&format!("dword ptr [{pane} + {:#x}], ", state + KIND)))
        && ins.iter().any(|x| x.mnemonic == "mov" && x.op_str.ends_with(&format!(", qword ptr [{pane} + {:#x}]", state + INDEX)))
}

/// `ins` without its jumps, for `arguments`, which stops at one.
fn no_jumps(ins: &[Ins]) -> Vec<Ins> { ins.iter().filter(|x| !x.mnemonic.starts_with('j')).cloned().collect() }

fn names_rich_text(s: &Scan, x: &Ins) -> bool {
    x.mnemonic == "lea" && rip_target(x).is_some_and(|v| *s.img.read(v, RICH.len() as u64) == *RICH.as_bytes())
}

fn text(s: &Scan) -> R<Arc<Text>> {
    s.memo("_lx_composer_text", || {
        let e = enter(s)?;
        let (get, update) = (native::symbol(s, "ui_entity_map_get")?, native::symbol(s, "ui_update_entity")?);
        let type_id = one(read(&s.lx_body(e.pane, None)?, get, e.composer), "the pane's send reading the message box")?;
        // The pane's function table: the send behind its first entry, the reset at RESET_SLOT.
        let (mut hits, mut why) = (Vec::new(), Vec::new());
        for entry in entries(s, e.pane)? {
            for at in s.qword_hits(entry) {
                let Some(reset) = leads_to(s, s.qword(at + RESET_SLOT as u64))? else { continue };
                match cleared_by(&s.lx_body(reset, None)?, update, e.composer) {
                    Ok(lea) if names_rich_text(s, lea.0) => hits.push(closure(s, lea.1, type_id)?),
                    Ok(_) => why.push(format!("{reset:#x}: updates another type")),
                    Err(m) => why.push(format!("{reset:#x}: {}", m.msg())),
                }
            }
        }
        let (set_text, clone, drop) = one(hits, &format!("the pane's reset clearing the message box ({})", why.join("; ")))?;
        Ok(Text { type_id, set_text, clone, drop, composer: e.composer })
    })
}

/// The small functions that end in a jump to `f`: how a function table holds one with other arguments.
fn entries(s: &Scan, f: u64) -> R<BTreeSet<u64>> {
    let mut out = BTreeSet::new();
    let got = s.img.got_index().sites(0x25, f).iter().map(|&x| x as u64);
    for site in s.rel32_sites(0xE9, f).into_iter().chain(got) {
        let Some((b, _)) = s.lx_fn(site) else { continue };
        if leads_to(s, b)? == Some(f) { out.insert(b); }
    }
    Ok(out)
}

/// Where a function table's small entry at `b` jumps: `mov`s of registers, then the jump.
fn leads_to(s: &Scan, b: u64) -> R<Option<u64>> {
    let Some((b, e)) = s.lx_fn(b).filter(|f| f.0 == b && f.1 - f.0 <= 0x20) else { return Ok(None) };
    let ins = s.disasm(b, e)?;
    let Some(j) = ins.iter().position(|x| x.mnemonic == "jmp") else { return Ok(None) };
    Ok(ins[..j].iter().all(|x| x.mnemonic == "mov" && !x.op_str.contains('[')).then(|| parse_int(&ins[j].op_str).map(|t| t as u64)).flatten())
}

/// The TypeIds of what the send reads the box's text from: `get(app + 0x28, [pane + composer], [.. + 4])`,
/// the type_id of what it answers compared with a constant, then the String's pointer and length at
/// +0x38 and +0x40.
fn read(ins: &[Ins], get: u64, composer: i64) -> Vec<u64> {
    let to_get = format!("{get:#x}");
    let mut out = Vec::new();
    for k in (0..ins.len()).filter(|&k| ins[k].mnemonic == "call" && ins[k].op_str == to_get) {
        let at = |reg: &str| arg(ins, k, reg).and_then(|a| rmatch(r"dword ptr \[(r\w+) \+ (0x[0-9a-f]+)\]$", a)).and_then(|m| Some((m[1].to_string(), parse_int(&m[2])?)));
        let (Some(index), Some(generation)) = (at("esi"), at("edx")) else { continue };
        if index.0 != generation.0 || index.1 != composer || generation.1 != composer + 4 { continue; }
        if !ins[..k].iter().rev().take_while(|x| x.mnemonic != "call").any(|x| is(x, "add", "rdi, 0x28")) { continue; }
        let rest = &ins[k + 1..];
        let Some(state) = kept(rest, "rax") else { continue };
        let Some(t) = rest.iter().position(|x| x.mnemonic == "call").filter(|&t| rest[t].op_str == "qword ptr [rdx + 0x18]" && arg(rest, t, "rsi") == Some("rax")) else { continue };
        let Some(end) = rest[t + 1..].iter().position(|x| x.mnemonic == "call").map(|e| t + 1 + e) else { continue };
        let part = &rest[t + 1..end];
        let ids: Vec<u64> = part.iter().filter(|x| x.mnemonic == "pcmpeqb").filter_map(rip_target).collect();
        let loads = |o: &str| part.iter().any(|x| x.mnemonic == "mov" && x.op_str.ends_with(&format!(", qword ptr [{state} + {o}]")));
        if let ([id], true) = (&ids[..], loads("0x38") && loads("0x40")) { out.push(*id); }
    }
    out
}

/// The pane's reset, `f(&mut pane, &mut Context)` for a pane with a channel: its one `update(app, pane +
/// composer, type name, 0x36, env, vtable)`, the closure's second word being the handle. The lea of the
/// type name, and the closure's vtable.
fn cleared_by(ins: &[Ins], update: u64, composer: i64) -> R<(&Ins, u64)> {
    let head = &ins[..first_call(ins)];
    if !head.iter().any(|x| is(x, "cmp", "dword ptr [rdi], 1")) { miss!("doesn't look at the pane's channel first"); }
    let Some(pane) = kept(head, "rdi") else { miss!("doesn't keep the pane") };
    let to_update = format!("{update:#x}");
    let calls: Vec<usize> = (0..ins.len()).filter(|&k| ins[k].mnemonic == "call" && ins[k].op_str == to_update).collect();
    let [k] = calls[..] else { miss!("calls App::update_entity {} times, not once", calls.len()) };
    if arg(ins, k, "rsi") != Some(&format!("[{pane} + {composer:#x}]")) || arg(ins, k, "ecx") != Some(&format!("{:#x}", RICH.len())) {
        miss!("doesn't update the message box");
    }
    let env = ins[..k].iter().rev().take_while(|x| x.mnemonic != "call").any(|x| is(x, "mov", "qword ptr [r8 + 8], rsi"));
    let (Some(name), Some(vtable), true) = (sets(ins, k, "rdx"), sets(ins, k, "r9").and_then(rip_target), env) else { miss!("its closure isn't built as expected") };
    Ok((name, vtable))
}

/// The closure behind `vtable` ({drop, size, align, call_once, call_mut}, three words, nothing to drop):
/// (set_text, clone, drop) of `call_mut`, which clears a RichTextState (`type_id`) as Phoenix does.
fn closure(s: &Scan, vtable: u64, type_id: u64) -> R<(u64, u64, u64)> {
    if (s.qword(vtable), s.qword(vtable + 8), s.qword(vtable + 16)) != (0, 0x18, 8) { miss!("the vtable at {vtable:#x} is not one of a closure of three words"); }
    let f = s.qword(vtable + 0x20);
    let Some(calls) = clears(&s.lx_body(f, None)?, type_id) else { miss!("the closure at {f:#x} doesn't clear a RichTextState as expected") };
    let (set_text, clone, drop) = calls;
    if !sets_text(&s.lx_body(set_text, None)?) { miss!("{set_text:#x} is not RichTextState::set_text"); }
    if !clones(&s.lx_body(clone, None)?) { miss!("{clone:#x} doesn't clone a handle"); }
    if !drops_weak(&s.lx_body(drop, None)?) { miss!("{drop:#x} doesn't drop a weak pointer"); }
    Ok(calls)
}

/// `call_mut(env, state, any's vtable, app)`: the TypeId checked, then clone(ctx + 8, env's handle), the app
/// at ctx, set_text(state, 1, 0, ctx), drop(ctx + 0x10), and done. ctx is on the stack.
fn clears(ins: &[Ins], type_id: u64) -> Option<(u64, u64, u64)> {
    let head = &ins[..first_call(ins)];
    let (env, state, app) = (kept(head, "rdi")?, kept(head, "rsi")?, kept(head, "rcx")?);
    let end = ins.iter().position(|x| x.mnemonic == "ret")?;
    let calls: Vec<usize> = (0..end).filter(|&i| ins[i].mnemonic == "call").collect();
    let [ask, clone, set, drop] = calls[..] else { return None };
    let ids: Vec<u64> = ins[ask..clone].iter().filter(|x| x.mnemonic == "pcmpeqb").filter_map(rip_target).collect();
    if ins[ask].op_str != "qword ptr [rdx + 0x18]" || ids != [type_id] { return None; }
    // the clone's place: a register with `lea reg, [rsp + N]`; ctx is 8 below
    let to = arg(ins, clone, "rdi")?;
    let ctx = stack(arg(ins, clone, to)?)? - 8;
    let ok = arg(ins, clone, "rsi")? == format!("qword ptr [{env} + 8]")
        && ins[clone..set].iter().any(|x| is(x, "mov", &format!("qword ptr [{to} - 8], {app}")))
        && arg(ins, set, "rdi")? == state && arg(ins, set, "esi")? == "1" && ins[clone..set].iter().any(|x| is(x, "xor", "edx, edx"))
        && stack(arg(ins, set, "rcx")?)? == ctx && stack(arg(ins, drop, "rdi")?)? == ctx + 0x10;
    let f = |k: usize| parse_int(&ins[k].op_str).map(|v| v as u64);
    ok.then_some((f(set)?, f(clone)?, f(drop)?))
}

/// "rsp" or "[rsp + n]": n.
fn stack(a: &str) -> Option<i64> {
    if a == "rsp" { return Some(0); }
    parse_int(&rmatch(r"\[rsp \+ (0x[0-9a-f]+|\d)\]$", a)?[1])
}

/// `f(state, text, len, context)`, which compares the text with the state's own (+0x38, +0x40).
fn sets_text(ins: &[Ins]) -> bool {
    let head = &ins[..first_call(ins)];
    let Some(state) = kept(head, "rdi") else { return false };
    let loads = |o: &str| ins.iter().any(|x| x.mnemonic == "mov" && x.op_str.ends_with(&format!(", qword ptr [{state} + {o}]")));
    arguments(head) == 4 && loads("0x38") && loads("0x40")
}

/// `f(out, &handle) -> out`: 0x20 bytes copied, the weak count at the pointer in +8 one up unless it is -1.
fn clones(ins: &[Ins]) -> bool {
    let has = |m: &str, o: &str| ins.iter().any(|x| is(x, m, o));
    has("mov", "rax, qword ptr [rsi + 8]") && has("cmp", "rax, -1") && has("lock inc", "qword ptr [rax + 8]") && has("mov", "qword ptr [rdi + 8], rax")
        && has("movups", "xmm0, xmmword ptr [rsi + 0x10]") && has("movups", "xmmword ptr [rdi + 0x10], xmm0") && has("mov", "rax, rdi")
        && arguments(ins) == 2 && !ins.iter().any(|x| x.mnemonic == "call")
}

/// `f(&pointer)`: the weak count one down unless the pointer is -1, freed at 0.
fn drops_weak(ins: &[Ins]) -> bool {
    matches!(ins, [load, none, _, dec, ..] if is(load, "mov", "rdi, qword ptr [rdi]") && is(none, "cmp", "rdi, -1") && is(dec, "lock dec", "qword ptr [rdi + 8]"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Instructions from text, one per `; `, at 0x1000, 0x1001, ... A leading `name:` gives a place that
    /// `@name` in an operand stands for.
    fn code(text: &str) -> Vec<Ins> {
        let mut places = Vec::new();
        let lines: Vec<&str> = text.split("; ").map(str::trim).enumerate().map(|(i, l)| match l.split_once(": ") {
            Some((name, rest)) => { places.push((format!("@{name}"), format!("{:#x}", 0x1000 + i))); rest }
            None => l,
        }).collect();
        lines.iter().enumerate().map(|(i, l)| {
            let (m, o) = match l.strip_prefix("rep ").or_else(|| l.strip_prefix("lock ")) {
                Some(rest) => { let n = l.len() - rest.len() + rest.find(' ').unwrap_or(rest.len()); (&l[..n], l[n..].trim()) }
                None => l.split_once(' ').unwrap_or((l, "")),
            };
            let mut o = o.to_string();
            for (name, at) in &places { o = o.replace(name.as_str(), at); }
            Ins { address: 0x1000 + i as u64, size: 1, mnemonic: m.into(), op_str: o }
        }).collect()
    }

    /// 2.0.101989's submit_classify, around its call of 0x17b095b0.
    const WRAPPER: &str = "push rbp; push r15; push r14; push r13; push r12; push rbx; sub rsp, 0x28; mov rbx, r8; mov r15, rcx; \
        mov r12, rdx; mov r13, rsi; mov r14, rdi; mov rbp, rsp; mov rdi, rbp; call 0x17386de7; mov rbp, qword ptr [rbp]; cmp rbp, -1; \
        je 0x17390423; mov rdi, rsp; call 0x173831c4; xor r9d, r9d; cmp rbp, -1; setne r9b; mov rdi, r14; mov rsi, r13; mov rdx, r12; \
        mov rcx, r15; mov r8, rbx; call 0x17b095b0; mov rax, r14; add rsp, 0x28; pop rbx; ret";

    #[test]
    fn the_wrapper_hands_its_five_arguments_on() {
        assert!(is_wrapper(&code(WRAPPER), 0x17b095b0));
        let not = |from: &str, to: &str| {
            assert!(WRAPPER.contains(from), "{from}");
            assert!(!is_wrapper(&code(&WRAPPER.replacen(from, to, 1)), 0x17b095b0), "{from} -> {to}");
        };
        not("mov rsi, r13; mov rdx, r12", "mov rsi, r12; mov rdx, r13");                    // two of them change places
        not("mov rax, r14", "mov rax, rbx");                                               // another result
        not("mov rbx, r8;", "mov rbx, r8; mov qword ptr [rsp + 8], r9;");                  // a sixth argument
        not("mov rbp, qword ptr [rbp]", "mov rbp, qword ptr [rsp + 0x60]");                // one on the stack
        not("call 0x173831c4", "call 0x17b095b0");                                         // called twice
        assert!(!is_wrapper(&code(WRAPPER), 0x17b095b1));
    }

    #[test]
    fn arguments_are_the_registers_read_before_they_are_written() {
        let n = |t: &str| arguments(&code(t));
        assert_eq!(n("push rbp; mov rbx, rdx; mov r12, rsi; mov r14, rdi; lea r15, [rsp + 0x40]; mov rdi, r15; call 0x1; mov rax, r9"), 3);
        assert_eq!(n("mov ecx, 1; mov rdi, rcx; ret"), 0);
        assert_eq!(n("xor esi, esi; mov rax, rdi; ret"), 1);
        assert_eq!(n("mov qword ptr [rcx], 1; ret"), 4);
        assert_eq!(n("movzx eax, r9b; ret"), 6);
    }

    const SWITCH: &str = "lea rcx, [rax - 3]; cmp eax, 3; mov edx, 5; cmovge rdx, rcx; cmp rdx, 9; ja 0x2000; lea rcx, [rip + 0x100]; \
        movsxd rdx, dword ptr [rcx + rdx*4]; add rdx, rcx; jmp rdx";
    /// The outcome's drop.
    const DROP: &str = "push rbx; mov rbx, rdi; mov rcx, qword ptr [rdi]; sub rcx, 3; mov eax, 5; cmovge rax, rcx; cmp rax, 8; ja 0x2000; \
        lea rcx, [rip + 0x100]; movsxd rax, dword ptr [rcx + rax*4]; add rax, rcx; jmp rax";

    #[test]
    fn the_switch_must_count_from_tag_3() {
        assert_eq!(tag_switch(&code(SWITCH)), Some((0x1000 + 6 + 1 + 0x100, 10)));
        assert_eq!(tag_switch(&code(DROP)), Some((0x1000 + 8 + 1 + 0x100, 9)));
        for (from, to) in [("[rax - 3]", "[rax - 2]"), ("cmp eax, 3", "cmp eax, 4"), ("mov edx, 5", "mov edx, 1"),
                           ("[rcx + rdx*4]", "[rcx + rdx*8]"), ("cmovge", "cmovg")] {
            assert!(SWITCH.contains(from));
            assert_eq!(tag_switch(&code(&SWITCH.replacen(from, to, 1))), None, "{from} -> {to}");
        }
        assert_eq!(tag_switch(&code(&DROP.replacen("sub rcx, 3", "sub rcx, 4", 1))), None);
    }

    const KEEP: &str = "keep: cmp dword ptr [rsp + 0xa8], 9; jne @rest; lea rdi, [rsp + 0xb0]; call 0xe669861; jmp @on; \
        rest: lea rdi, [rsp + 0xa8]; call 0xe69698b; on: lea rdi, [rsp + 0x28]; call 0xe669861; add rsp, 0x228; pop rbx; ret; ud2";

    #[test]
    fn tag_3_only_cleans_up() {
        let c = code(KEEP);
        assert_eq!(drops_only(&c, &c, 0xa8).unwrap(), 0xe69698b);
        for (from, to) in [
            ("on: lea rdi, [rsp + 0x28]", "on: mov rdi, r15"),                            // a call on the pane
            ("add rsp, 0x228", "mov byte ptr [r15 + 8], 0"),                              // a change of the pane
            ("rest: lea rdi, [rsp + 0xa8]", "rest: lea rdi, [rsp + 0xa0]"),               // not the outcome
            ("], 9; jne", "], 9; je"),
        ] {
            assert!(KEEP.contains(from), "{from}");
            let c = code(&KEEP.replacen(from, to, 1));
            assert!(drops_only(&c, &c, 0xa8).is_err(), "{from} -> {to}");
        }
    }

    #[test]
    fn tag_4_calls_the_reset_alone() {
        const ARM: &str = "mov bl, 1; mov rdi, r15; mov rsi, qword ptr [rsp + 0x20]; mov rdx, qword ptr [rsp + 0x10]; call 0xe90fc60; jmp 0x5000";
        let ask = |t: &str| reset_call(&code(t), 0x5000, "r15", "qword ptr [rsp + 0x20]", "qword ptr [rsp + 0x10]");
        assert_eq!(ask(ARM).unwrap(), 0xe90fc60);
        for (from, to) in [("jmp 0x5000", "jmp 0x5001"), ("mov rdi, r15", "mov rdi, r14"), ("mov bl, 1", "call 0x1"),
                           ("mov rdx, qword ptr [rsp + 0x10]", "lea rdx, [rsp + 0xb0]")] {
            assert!(ask(&ARM.replacen(from, to, 1)).is_err(), "{from} -> {to}");
        }
    }

    #[test]
    fn the_table_slot_is_counted_from_the_frame() {
        const RESET: &str = "push r15; push r14; push r12; push rbx; sub rsp, 0x68; mov rbx, rdx; mov r15, rdi; mov r12, rsp; mov rdi, r12; \
            call 0xe6f9991; cmp qword ptr [r12], 0; je 0x2000; add rsp, 0x68; pop rbx; jmp qword ptr [rsp - 0x70]; ret";
        assert_eq!(table_slot(&code(RESET)), Some(0x18));
        // the rate limit's notice: another slot, the table 8 bytes up its frame
        const NOTICE: &str = "push r15; push r14; push rbx; sub rsp, 0x70; lea r15, [rsp + 8]; mov rdi, r15; call 0xe6f9991; \
            add rsp, 0x70; pop rbx; jmp qword ptr [rsp - 0x78]; ret";
        assert_eq!(table_slot(&code(NOTICE)), Some(8));
    }

    #[test]
    fn the_picker_is_asked_before_the_send() {
        // true: the pane's own part (a jump inside it), then past the send
        const ASK: &str = "lea rdi, [r15 + 0x1a90]; call 0x140ae8f0; test al, al; je @send; test rax, rax; je @note; call rax; \
            note: call 0x166a2580; jmp @end; send: mov rax, rbx; call 0x173903e8; end: ret";
        let c = code(ASK);
        let site = c.iter().find(|x| x.op_str == "0x173903e8").unwrap().address;
        assert_eq!(returns_on_true(&c, site), vec![(1, 0x140ae8f0)]);
        for (from, to) in [("jmp @end", "jmp @send"), ("je @send", "jne @send"), ("je @note", "je @end")] {
            assert!(returns_on_true(&code(&ASK.replacen(from, to, 1)), site).is_empty(), "{from} -> {to}");
        }
    }

    /// 2.0.101989's pane_send around its read of the text.
    const READ: &str = "call 0xe6f9bd0; mov rdi, qword ptr [r14]; add rdi, 0x28; mov esi, dword ptr [r15 + 0x1a90]; mov edx, dword ptr [r15 + 0x1a94]; \
        call 0x16638d70; test rax, rax; je 0x2000; mov r12, rax; lea rbx, [rsp + 0x160]; mov rdi, rbx; mov rsi, rax; call qword ptr [rdx + 0x18]; \
        movdqa xmm0, xmmword ptr [rbx]; pcmpeqb xmm0, xmmword ptr [rip + 0x100]; pmovmskb eax, xmm0; cmp eax, 0xffff; jne 0x2000; \
        mov r14, qword ptr [r12 + 0x38]; mov r13, qword ptr [r12 + 0x40]; mov rsi, r13; call 0x1aaf73a0; ret";

    #[test]
    fn the_send_reads_the_box_behind_a_type_check() {
        assert_eq!(read(&code(READ), 0x16638d70, 0x1a90), vec![0x1000 + 14 + 1 + 0x100]);
        assert!(read(&code(READ), 0x16638d70, 0x1a58).is_empty());
        assert!(read(&code(READ), 0x16638d71, 0x1a90).is_empty());
        for (from, to) in [("[r15 + 0x1a94]", "[r15 + 0x1a98]"), ("[r15 + 0x1a94]", "[r13 + 0x1a94]"), ("add rdi, 0x28", "add rdi, 0x30"),
                           ("[rdx + 0x18]", "[rdx + 0x20]"), ("[r12 + 0x38]", "[r12 + 0x48]"), ("[r12 + 0x40]", "[r13 + 0x40]"), ("pcmpeqb", "pxor")] {
            assert!(READ.contains(from));
            assert!(read(&code(&READ.replacen(from, to, 1)), 0x16638d70, 0x1a90).is_empty(), "{from} -> {to}");
        }
    }

    /// 2.0.101989's reset_composer up to its update of the box.
    const RESET: &str = "push rbx; sub rsp, 0x180; mov rbx, rdx; mov r14, rdi; cmp dword ptr [rdi], 1; jne @on; mov rax, qword ptr [r14 + 8]; \
        call 0xe5a94eb; on: lea rsi, [r14 + 0x1a90]; mov r15, qword ptr [rbx]; lea r8, [rsp + 0x40]; mov qword ptr [r8], rax; mov qword ptr [r8 + 8], rsi; \
        lea rdx, [rip + 0x100]; lea r9, [rip + 0x200]; mov ecx, 0x36; mov rdi, r15; call 0x16698000; ret";

    #[test]
    fn the_reset_updates_the_same_box() {
        let c = code(RESET);
        let (name, vtable) = cleared_by(&c, 0x16698000, 0x1a90).unwrap();
        assert_eq!((rip_target(name), vtable), (Some(0x1000 + 13 + 1 + 0x100), 0x1000 + 14 + 1 + 0x200));
        assert!(cleared_by(&c, 0x16698000, 0x1a98).is_err());
        for (from, to) in [("cmp dword ptr [rdi], 1", "cmp dword ptr [rdi], 2"), ("lea rsi, [r14", "lea rsi, [r13"), ("ecx, 0x36", "ecx, 0x35"),
                           ("mov qword ptr [r8 + 8], rsi", "mov qword ptr [r8 + 0x10], rsi"), ("lea r9, [rip", "lea r9, [rsp"),
                           ("call 0xe5a94eb", "call 0x16698000")] {
            assert!(RESET.contains(from));
            assert!(cleared_by(&code(&RESET.replacen(from, to, 1)), 0x16698000, 0x1a90).is_err(), "{from} -> {to}");
        }
    }

    /// 2.0.101989's closure in reset_composer.
    const CLEAR: &str = "push rbx; sub rsp, 0x28; mov r15, rcx; mov rax, qword ptr [rdi]; mov r14, rsi; mov rbx, rdi; mov r12, rsp; mov rdi, r12; \
        call qword ptr [rdx + 0x18]; pcmpeqb xmm0, xmmword ptr [rip + 0x100]; jne 0x2000; mov rsi, qword ptr [rbx + 8]; lea r12, [rsp + 8]; mov rdi, r12; \
        call 0x1664fe10; mov qword ptr [r12 - 8], r15; mov rcx, rsp; mov esi, 1; mov rdi, r14; xor edx, edx; call 0xe5d0cbc; lea rdi, [rsp + 0x10]; \
        call 0xc310120; mov rax, qword ptr [rbx + 0x10]; mov byte ptr [rax], 1; ret; call 0x1ab0ac20";

    #[test]
    fn the_clear_closure_shows_how_to_set_the_text() {
        let id = 0x1000 + 9 + 1 + 0x100;
        assert_eq!(clears(&code(CLEAR), id), Some((0xe5d0cbc, 0x1664fe10, 0xc310120)));
        assert_eq!(clears(&code(CLEAR), id + 16), None);
        for (from, to) in [("mov rcx, rsp", "lea rcx, [rsp + 8]"), ("mov rdi, r14", "mov rdi, r15"), ("mov esi, 1", "mov esi, 2"), ("xor edx, edx", "nop"),
                           ("[rbx + 8]", "[rbx + 0x10]"), ("[r12 - 8], r15", "[r12 - 8], r14"), ("lea rdi, [rsp + 0x10]", "lea rdi, [rsp + 8]"),
                           ("call 0xc310120", "nop"), ("lea r12, [rsp + 8]", "lea r12, [rsp + 0x10]")] {
            assert!(CLEAR.contains(from));
            assert_eq!(clears(&code(&CLEAR.replacen(from, to, 1)), id), None, "{from} -> {to}");
        }
    }

    #[test]
    fn what_the_closure_calls_is_looked_at_too() {
        const SET: &str = "push rbx; mov rbx, rcx; mov r15, rdx; mov r12, rsi; mov r14, rdi; mov rsi, rdx; xor edx, edx; call 0x1aaf73a0; \
            mov rdx, qword ptr [r14 + 0x40]; mov rsi, qword ptr [r14 + 0x38]; ret";
        assert!(sets_text(&code(SET)));
        assert!(!sets_text(&code(&SET.replace("mov rbx, rcx; ", ""))));                   // three arguments
        assert!(!sets_text(&code(&SET.replace("[r14 + 0x38]", "[r14 + 0x50]"))));        // the text elsewhere
        const CLONE: &str = "movsd xmm0, qword ptr [rsi]; mov rax, qword ptr [rsi + 8]; cmp rax, -1; je @on; lock inc qword ptr [rax + 8]; jle @bad; \
            on: movlps qword ptr [rdi], xmm0; movups xmm0, xmmword ptr [rsi + 0x10]; movups xmmword ptr [rdi + 0x10], xmm0; mov qword ptr [rdi + 8], rax; \
            mov rax, rdi; ret; bad: ud2";
        assert!(clones(&code(CLONE)));
        assert!(!clones(&code(&CLONE.replace("lock inc qword ptr [rax + 8]", "lock inc qword ptr [rax]"))));   // the strong count
        assert!(!clones(&code(&CLONE.replace("[rsi + 0x10]", "[rsi + 0x18]"))));
        const WEAK: &str = "mov rdi, qword ptr [rdi]; cmp rdi, -1; je @end; lock dec qword ptr [rdi + 8]; jne @end; mov esi, 0x50; jmp 0xfde41a5; end: ret";
        assert!(drops_weak(&code(WEAK)));
        assert!(!drops_weak(&code(&WEAK.replace("[rdi + 8]", "[rdi]"))));
    }

    /// 2.0.101989's pane_send between submit_classify and its switch, shortened.
    const ON: &str = "mov rax, qword ptr [rsp + 0xa8]; test bpl, bpl; je @at; cmp eax, 2; jg @at; cmp eax, -1; jne @at; call 0x1; \
        at: lea rcx, [rax - 3]; cmp rcx, 4; jb @switch; call 0x2; mov rax, qword ptr [rsp + 0xa8]; lea rcx, [rax - 3]; \
        switch: cmp eax, 3; mov edx, 5; cmovge rdx, rcx; cmp rdx, 9; ja @end; lea rcx, [rip + 0x100]; movsxd rdx, dword ptr [rcx + rdx*4]; \
        add rdx, rcx; jmp rdx; end: ud2";

    #[test]
    fn tags_3_and_4_go_straight_to_the_switch() {
        for tag in 3..=6 { assert!(goes_to_switch(&code(ON), tag), "{tag}"); }
        for tag in [-1, 0, 7, 9] { assert!(!goes_to_switch(&code(ON), tag), "{tag}"); }   // (it does something for these)
        for (from, to) in [("cmp rcx, 4", "cmp rcx, 1"),                                 // 4 is handled like a message
                           ("at: lea rcx, [rax - 3]", "at: call 0x3"),                   // something for every tag
                           ("at: lea rcx, [rax - 3]", "at: mov byte ptr [r15 + 8], 1")] {   // a change of the pane
            assert!(ON.contains(from));
            assert!(!goes_to_switch(&code(&ON.replacen(from, to, 1)), 4), "{from} -> {to}");
        }
    }

    /// 2.0.101989's pane_send up to its question to the picker.
    const ASK_PICKER: &str = "mov r14, rcx; mov qword ptr [rsp + 0x20], rdx; mov r15, rdi; cmp dword ptr [rdi + 0x980], 2; jne @open; ret; \
        open: lea rdi, [r15 + 0x980]; call 0x14019993; test al, al; jne 0x2000; cmp byte ptr [r15 + 0xa34], 0; je 0x2000; mov rsi, qword ptr [r14]; \
        lea rbx, [rsp + 0x160]; mov rdi, rbx; call 0xe6f9bd0; cmp qword ptr [rbx], 0; je 0x2000; mov rdi, r15; mov rsi, qword ptr [rsp + 0x20]; \
        mov rdx, r14; call qword ptr [rsp + 0x190]; ret";

    #[test]
    fn the_send_asks_the_picker_first() {
        assert_eq!(asks_picker(&code(ASK_PICKER)), Some(0x980));
        for (from, to) in [("[r15 + 0xa34], 0", "[r15 + 0xa35], 0"), ("[rsp + 0x190]", "[rsp + 0x188]"), ("[rdi + 0x980], 2", "[rdi + 0x980], 1"),
                           ("mov rdi, r15", "mov rdi, r14")] {
            assert!(ASK_PICKER.contains(from));
            assert_eq!(asks_picker(&code(&ASK_PICKER.replacen(from, to, 1))), None, "{from} -> {to}");
        }
    }

    /// 2.0.101989's picker_enter, without what it does with a /gif or /sticker row.
    const ENTER: &str = "push r15; push r14; push rbx; sub rsp, 0x378; mov rbx, rdx; mov r14, rsi; mov r15, rdi; cmp dword ptr [rdi + 0x980], 2; je @on; \
        mov rax, qword ptr [r15 + 0xa28]; cmp rax, qword ptr [r15 + 0x9c8]; jae @on; imul rsi, rax, 0x130; add rsi, qword ptr [r15 + 0x9c0]; \
        lea rdi, [rsp + 8]; call 0xeaa0ce3; on: lea r12, [r15 + 0x980]; cmp dword ptr [r12], 2; jne @still; choose: mov rdi, r15; mov rsi, r14; mov rdx, rbx; \
        call 0xea2cf42; jmp @end; still: cmp byte ptr [r15 + 0xa34], 1; jne @none; mov rdi, r12; call 0x140190c8; test al, al; jne @choose; \
        none: mov rdi, r12; call 0xe6ae805; mov qword ptr [r15 + 0x980], 2; mov rsi, qword ptr [rbx]; lea rdi, [rsp + 0x1c0]; call 0xe6f9991; \
        mov rax, qword ptr [r12]; test rax, rax; je @end; mov rdi, r15; mov rsi, r14; mov rdx, rbx; call rax; end: add rsp, 0x378; ret";

    #[test]
    fn enter_past_the_last_row_closes_the_picker_and_sends() {
        assert_eq!(picker_ends(&code(ENTER), 0x980), Some(0x140190c8));
        assert_eq!(picker_ends(&code(ENTER), 0x910), None);
        for (from, to) in [("jae @on", "ja @on"), ("jae @on", "jae @choose"), ("[r15 + 0x9c8]", "[r15 + 0x9d0]"), ("[r15 + 0xa34], 1", "[r15 + 0xa34], 0"),
                           ("jne @still", "je @still"), ("jne @choose", "je @choose"), ("mov qword ptr [r15 + 0x980], 2", "nop"),
                           ("mov rsi, r14; mov rdx, rbx; call rax", "mov rsi, rbx; mov rdx, r14; call rax"), ("call rax", "call 0x5000"),
                           ("lea rdi, [rsp + 8]", "lea rdi, [rsp + 0x390]")] {
            assert!(ENTER.contains(from));
            assert_eq!(picker_ends(&code(&ENTER.replacen(from, to, 1)), 0x980), None, "{from} -> {to}");
        }
        const USABLE: &str = "mov rax, qword ptr [rdi + 0xa8]; cmp rax, qword ptr [rdi + 0x48]; jae @no; mov rcx, qword ptr [rdi + 0x40]; setne al; ret; no: xor eax, eax; ret";
        assert!(none_past_the_last(&code(USABLE)));
        for (from, to) in [("jae", "ja"), ("[rdi + 0x48]", "[rdi + 0x40]"), ("xor eax, eax", "mov al, 1")] {
            assert!(!none_past_the_last(&code(&USABLE.replacen(from, to, 1))), "{from} -> {to}");
        }
    }

    /// 2.0.101989's function for the marked row (picker_enter's `choose`), shortened.
    const MARKED_ROW: &str = "push rbx; sub rsp, 0x348; mov r14, rdx; mov r15, rdi; cmp dword ptr [rdi + 0x980], 2; je @end; mov rbx, rsi; lea r12, [r15 + 0x980]; \
        mov rdi, r12; call 0x14019957; lea rsi, [rsp + 0xe8]; mov rdi, r15; mov rdx, r14; call 0xea2c11a; lea rsi, [rsp + 0xe8]; mov rdi, r15; mov rdx, rbx; \
        mov rcx, r14; call 0xe999de7; lea r12, [rsp + 0x218]; mov rdi, r12; call 0x1000000; mov rdx, qword ptr [rsp + 0xc8]; mov rcx, qword ptr [rsp + 0xd0]; \
        mov qword ptr [rsp], r14; lea r8, [rsp + 0x10]; mov rdi, r15; mov rsi, r12; mov r9, rbx; call 0xea2a347; end: add rsp, 0x348; ret";
    /// 2.0.101989's picker_accept, its head and one of its updates of the box.
    const TAKES: &str = "push rbp; push r15; push r14; push r13; push r12; push rbx; sub rsp, 0x128; mov r13, r9; mov qword ptr [rsp + 0x30], r8; mov rbx, rsi; \
        mov r12, rdi; mov r15, qword ptr [rsp + 0x160]; mov qword ptr [rsp + 0x58], rdx; mov qword ptr [rsp + 0x60], rcx; mov rdx, r15; call 0xea2c11a; \
        lea rsi, [r12 + 0x1a90]; mov rdi, r15; call 0x16698000; ret";

    #[test]
    fn a_chosen_row_goes_into_the_box_in_one_place() {
        assert_eq!(chooses(&code(ENTER), 0x980), Some(0xea2cf42));
        assert_eq!(chooses(&code(&ENTER.replacen("choose: mov rdi, r15; mov rsi, r14", "choose: mov rdi, r15; mov rsi, rbx", 1)), 0x980), None);
        assert_eq!(accepts(&code(MARKED_ROW), 0x980), Some(0xea2a347));
        for (from, to) in [("mov qword ptr [rsp], r14", "mov qword ptr [rsp], r13"), ("mov r9, rbx", "mov r9, r14"), ("mov rdi, r15; mov rsi, r12", "mov rdi, r13; mov rsi, r12"),
                           ("lea r12, [rsp + 0x218]", "lea r12, [r15 + 0x218]"), ("lea r8, [rsp + 0x10]", "nop"), ("[rdi + 0x980], 2", "[rdi + 0x910], 2")] {
            assert!(MARKED_ROW.contains(from), "{from}");
            assert_eq!(accepts(&code(&MARKED_ROW.replacen(from, to, 1)), 0x980), None, "{from} -> {to}");
        }
        assert!(takes_row(&code(TAKES), 0x16698000, 0x1a90));
        for (from, to) in [("[rsp + 0x160]", "[rsp + 0x168]"), ("mov qword ptr [rsp + 0x58], rdx", "mov rax, qword ptr [rsp + 0x168]"), ("mov r13, r9", "nop"),
                           ("[r12 + 0x1a90]", "[r12 + 0x1a58]"), ("mov rbx, rsi", "movss dword ptr [rsp + 8], xmm0")] {
            assert!(TAKES.contains(from), "{from}");
            assert!(!takes_row(&code(&TAKES.replacen(from, to, 1)), 0x16698000, 0x1a90), "{from} -> {to}");
        }
    }

    #[test]
    fn the_arrow_keys_move_the_marked_row() {
        const MOVE: &str = "push r15; push r14; push rbx; sub rsp, 0x28; cmp dword ptr [rdi + 0x980], 2; jne @on; ret; on: mov r14, rdx; mov rbx, rdi; \
            lea r15, [rdi + 0x980]; mov rdi, r15; call 0x14019831; test al, al; mov rdi, qword ptr [rbx + 0xa28]; cmp dword ptr [rbx + 0xa30], 2; ret";
        assert!(moves_row(&code(MOVE), 0x980));
        for (from, to) in [("[rdi + 0x980], 2", "[rdi + 0x910], 2"), ("mov r14, rdx", "mov r14, rcx"), ("mov r14, rdx", "mov r14, rdx; mov esi, 1"),
                           ("[rbx + 0xa28]", "[rbx + 0xa20]"), ("[rbx + 0xa30]", "[rbx + 0xa34]"), ("lea r15, [rdi + 0x980]", "lea r15, [rdi + 0x988]")] {
            assert!(MOVE.contains(from));
            assert!(!moves_row(&code(&MOVE.replacen(from, to, 1)), 0x980), "{from} -> {to}");
        }
    }
}
