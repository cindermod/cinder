//! BetterGifPicker: the expression picker's GIF tab (discord_desktop_expression_picker_view::gif::GifTab).
//!
//!   - gif_tab_new: new(&mut out, _, _, cx) -> &mut out, which builds a tab with its view byte at 0xff, the
//!     front page, and loads the favourites without a query.
//!   - gif_tab_load_favorites: load_favorites(self, &Option<(String, track: bool)>, cx).
//!   - gif_tab_view_store: the instruction with which the Favorites tile sets the view to 1, before it loads
//!     the favourites with an empty, tracked query. The plugin reads the view's offset from it.
//!
//! The first two are the callers of the functions that spawn those tasks, which the tasks' type names lead
//! to. 2.0.101686 has the tab but no Favorites tile, and no view for it: absent there.
use super::plugins::kept;
use super::util::{one, parse_int, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

struct Tab { new: u64, load: u64, store: u64 }

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    let t = find(s)?;
    Ok(match name { "gif_tab_new" => t.new, "gif_tab_load_favorites" => t.load, _ => t.store })
}

fn find(s: &Scan) -> R<Arc<Tab>> {
    s.memo("plugins: gif tab", || {
        let method = |task: &str| -> R<u64> {
            let names = s.string_funcs(&format!("discord_desktop_expression_picker_view::gif::GifTab::{task}::{{{{closure}}}}"));
            if names.is_empty() { return Err(Miss::Absent("gif tab: this build has none".into())); }
            let callers = |f: u64| one(s.lx_callers(f).into_iter().filter_map(|at| s.lx_fn(at)).map(|f| f.0), &format!("gif tab: the caller of {task}'s spawn"));
            callers(callers(one(names, &format!("gif tab: {task}"))?)?)
        };
        let (load, new) = (method("load_favorites")?, method("load_front_page")?);
        if !takes_query(&s.lx_body(load, None)?) { miss!("gif_tab_load_favorites: {load:#x} takes another query"); }
        let mut tiles = Vec::new();
        for (b, e) in s.lx_callers(load).into_iter().filter_map(|at| s.lx_fn(at)).collect::<BTreeSet<_>>() {
            if b != new { tiles.extend(tile_stores(&s.disasm(b, e)?, load)); }
        }
        if tiles.is_empty() { return Err(Miss::Absent("gif tab: this build has no Favorites tile".into())); }
        let (store, view) = one(tiles, "gif_tab_view_store")?;
        if !(0x100..=0x2000).contains(&view) { miss!("gif_tab_view_store: the view is at {view:#x}"); }
        if !builds(&s.lx_body(new, None)?, load, view) { miss!("gif_tab_new: {new:#x} does not build a tab the way the plugin needs it"); }
        Ok(Tab { new, load, store })
    })
}

/// load_favorites tells None (-1) from a query by the String's capacity, and reads track at +0x18.
fn takes_query(ins: &[Ins]) -> bool {
    let (Some(query), Some(_), Some(_)) = (kept(ins, "rsi"), kept(ins, "rdi"), kept(ins, "rdx")) else { return false };
    let has = |o: String| ins.iter().any(|x| x.mnemonic == "cmp" && x.op_str == o);
    has(format!("qword ptr [{query}], -1")) && has(format!("byte ptr [{query} + 0x18], 0"))
}

/// The tile's `mov al, 1; mov byte ptr [tab + V], al` before it loads Some(("", track = al)) on that tab.
fn tile_stores(ins: &[Ins], load: u64) -> Vec<(u64, i64)> {
    let mut out = Vec::new();
    for c in (0..ins.len()).filter(|&c| ins[c].mnemonic == "call" && parse_int(&ins[c].op_str) == Some(load as i64)) {
        let from = ins[..c].iter().rposition(|x| x.mnemonic == "call" || x.mnemonic.starts_with('j')).map_or(0, |i| i + 1);
        let run = &ins[from..c];
        let Some((k, m)) = run.iter().enumerate().find_map(|(i, x)| rmatch(r"byte ptr \[(r\w+) \+ (0x[0-9a-f]+)\], al$", &x.op_str).filter(|_| x.mnemonic == "mov").map(|m| (i, m))) else { continue };
        if k == 0 || run[k - 1].mnemonic != "mov" || run[k - 1].op_str != "al, 1" { continue; }
        let after = &run[k + 1..];
        let has = |o: &str| after.iter().any(|x| x.mnemonic == "mov" && x.op_str == o);
        let zero: Vec<String> = after.iter().filter(|x| x.mnemonic == "xor").filter_map(|x| x.op_str.split_once(", ").filter(|(a, b)| a == b))
            .filter_map(|(a, _)| ["rcx", "rdx", "r8", "r9"].into_iter().find(|r| super::plugins::names(r)[1] == a)).map(String::from).chain(["0".into()]).collect();
        let empty = |o: &str| zero.iter().any(|z| has(&format!("qword ptr [rsi{o}], {z}")));
        if has("byte ptr [rsi + 0x18], al") && has("qword ptr [rsi + 8], 1") && empty("") && empty(" + 0x10") && has(&format!("rdi, {}", &m[1])) {
            out.extend(parse_int(&m[2]).map(|v| (run[k].address, v)));
        }
    }
    out
}

/// Whether `new` starts the view at 0xff, gives the whole tab back through its first argument, and loads the
/// favourites with None and its own fourth argument.
fn builds(ins: &[Ins], load: u64, view: i64) -> bool {
    let start = |x: &Ins| rmatch(&format!(r"word ptr \[(r\w+) \+ {:#x}\], 0xff[0-9a-f]{{2}}$", view - 1), &x.op_str).filter(|_| x.mnemonic == "mov").map(|m| m[1].to_string());
    let Some((k, tab)) = ins.iter().enumerate().find_map(|(i, x)| start(x).map(|r| (i, r))) else { return false };
    let Some(on_stack) = ins[..k].iter().rev().find_map(|x| x.op_str.strip_prefix(&format!("{tab}, ")).map(String::from)).filter(|o| o.starts_with("[rsp + ")) else { return false };
    let size = |x: &Ins| x.op_str.strip_prefix("edx, ").filter(|_| x.mnemonic == "mov").and_then(parse_int);
    let copied = ins.windows(5).any(|w| w[0].mnemonic == "lea" && w[0].op_str == format!("rsi, {on_stack}") && size(&w[1]).is_some_and(|n| n > view)
        && w[4].mnemonic == "call" && w[3].op_str.strip_prefix("rdi, ").is_some_and(|r| is_argument(ins, "rdi", r, w[3].address)));
    let ends: Vec<usize> = (0..ins.len()).filter(|&i| ins[i].mnemonic == "ret").collect();
    let given_back = !ends.is_empty() && ends.iter().all(|&e| ins[e.saturating_sub(10)..e].iter().any(|x| x.mnemonic == "mov" && x.op_str.strip_prefix("rax, ").is_some_and(|r| is_argument(ins, "rdi", r, x.address))));
    let loads: Vec<usize> = (0..ins.len()).filter(|&i| ins[i].mnemonic == "call" && parse_int(&ins[i].op_str) == Some(load as i64)).collect();
    copied && given_back && loads.len() == 1 && {
        let before = &ins[loads[0].saturating_sub(4)..loads[0]];
        before.iter().any(|x| matches!(x.op_str.as_str(), "qword ptr [rsi], -1" | "qword ptr [rsi], 0xffffffffffffffff"))
            && before.iter().any(|x| x.op_str.strip_prefix("rdx, ").is_some_and(|r| is_argument(ins, "rcx", r, x.address)))
    }
}

/// Whether the register `r` holds the function's argument `arg` at `at`: kept there since the start, or
/// loaded last from the one stack slot it was put in while it was.
fn is_argument(ins: &[Ins], arg: &str, r: &str, at: u64) -> bool {
    let Some(home) = kept(ins, arg) else { return false };
    let writes = |reg: &str| -> Vec<usize> {
        let all = super::plugins::names(reg);
        (0..ins.len()).filter(|&i| !matches!(ins[i].mnemonic.as_str(), "cmp" | "test" | "push") && ins[i].op_str.split(", ").next().is_some_and(|d| all.iter().any(|n| n == d))).collect()
    };
    let first = writes(&home);
    let until = first.get(1).copied().unwrap_or(ins.len());
    let last = writes(r).into_iter().rfind(|&i| ins[i].address < at);
    if r == home && last == Some(first[0]) { return true; }
    let Some(slot) = last.filter(|&i| ins[i].mnemonic == "mov").and_then(|i| ins[i].op_str.strip_prefix(&format!("{r}, "))) else { return false };
    let puts: Vec<usize> = (0..ins.len()).filter(|&i| ins[i].op_str.split(", ").next() == Some(slot)).collect();
    slot.starts_with("qword ptr [rsp + ") && puts.len() == 1 && puts[0] < until && ins[puts[0]].op_str == format!("{slot}, {home}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::plugins::tests::{code, each_change_refused};

    #[test]
    fn the_query() {
        each_change_refused(&["mov r12, rdx", "mov r14, rsi", "mov rbx, rdi", "cmp qword ptr [r14], -1", "cmp byte ptr [r14 + 0x18], 0"], &[
            (0, "nop "), (3, "cmp qword ptr [r14 + 8], -1"), (4, "cmp byte ptr [r14 + 0x20], 0"),
        ], takes_query);
    }

    const TILE: [&str; 11] = [
        "jmp 0x40", "mov al, 1", "mov byte ptr [r15 + 0x480], al", "xor ecx, ecx", "mov qword ptr [rsi], rcx", "mov qword ptr [rsi + 8], 1",
        "mov qword ptr [rsi + 0x10], rcx", "mov byte ptr [rsi + 0x18], al", "mov rdi, r15", "mov rdx, rbp", "call 0x1000",
    ];

    #[test]
    fn the_favourites_tile() {
        assert_eq!(tile_stores(&code(&TILE), 0x1000), [(2, 0x480)]);
        each_change_refused(&TILE, &[
            (1, "mov al, 2"), (1, "mov al, byte ptr [rbx]"), (3, "nop "), (5, "mov qword ptr [rsi + 8], 4"), (6, "mov qword ptr [rsi + 0x10], rbx"),
            (7, "mov byte ptr [rsi + 0x18], 0"),               // the load that is not the tile's
            (8, "mov rdi, r14"), (10, "call 0x2000"),
        ], |c| !tile_stores(c, 0x1000).is_empty());
    }

    const NEW: [&str; 22] = [
        "mov r12, rcx", "mov r15, rdi", "mov qword ptr [rsp + 0x28], r15", "mov r15, rax", "mov qword ptr [rsp + 0x38], r12", "mov r12, rax",
        "lea rbx, [rsp + 0x6d8]", "mov word ptr [rbx + 0x47f], 0xff02", "mov r12, qword ptr [rsp + 0x38]", "lea rsi, [rsp + 0x350]",
        "mov qword ptr [rsi], 0xffffffffffffffff", "lea rdi, [rsp + 0x6d8]", "mov rdx, r12", "call 0x1000",
        "lea rsi, [rsp + 0x6d8]", "mov edx, 0x488", "mov r14, qword ptr [rsp + 0x28]", "mov rdi, r14", "call 0x500", "mov rax, r14", "pop rbx", "ret ",
    ];

    #[test]
    fn a_new_tab() {
        each_change_refused(&NEW, &[
            (0, "mov r12, r8"), (2, "mov qword ptr [rsp + 0x28], r14"), (4, "mov qword ptr [rsp + 0x38], r13"), (7, "mov word ptr [rbx + 0x47f], 0x102"),
            (8, "mov r12, qword ptr [rsp + 0x40]"), (10, "mov qword ptr [rsi], 0"), (12, "mov rdx, rbx"), (14, "lea rsi, [rsp + 0x600]"),
            (15, "mov edx, 0x480"), (16, "mov r14, qword ptr [rsp + 0x30]"), (19, "mov rax, r12"), (6, "lea rbx, [rsp + 0x6d0]"),
        ], |c| builds(c, 0x1000, 0x480));
    }
}
