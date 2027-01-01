//! A forum's default layout and sort order on Linux (runtime/plugins/overrideForumDefaults): no Python
//! finder there, cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY). Both are
//! `getter(store, channel id) -> al`:
//!
//!   - forum_default_layout: 2 (gallery) for a media channel (type 0x10) or one with the flag 0x400000,
//!     else the channel's own 1 or 2, else 1 (list);
//!   - forum_default_sort: 1 (date posted) for that flag (bit 0x40 of its third byte), else the channel's
//!     own order, else 0 (recently active).
//!
//! Each is found by that code, and the two must belong together: one function makes exactly three calls
//! before it returns (what follows only cleans up after a panic), two of them these, and the forum's view
//! (it uses the element id "forum-grid") reaches it with one call or two.
use super::util::*;
use crate::dis::Ins;
use std::collections::BTreeSet;
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    let g = getters(s)?;
    Ok(match name {
        "forum_default_layout" => g.0,
        "forum_default_sort" => g.1,
        _ => return Err(Miss::Error(format!("forum has no {name}"))),
    })
}

/// Whether one of the instructions matches.
fn has(ins: &[Ins], mnemonic: &str, op: &str) -> bool {
    ins.iter().any(|x| x.mnemonic == mnemonic && rmatch(op, &x.op_str).is_some())
}

fn is_layout(ins: &[Ins]) -> bool {
    has(ins, "cmp", r"word ptr \[r\w+ \+ 0x[0-9a-f]+\], 0x10$")
        && has(ins, "test", r"dword ptr \[r\w+ \+ 0x[0-9a-f]+\], 0x400000$")
        && has(ins, "mov", r"al, 2$") && has(ins, "mov", r"al, 1$")
        && ins.windows(2).any(|w| w[0].mnemonic == "cmp" && w[0].op_str == "al, 2" && w[1].mnemonic == "mov" && w[1].op_str == "eax, 1")
        && has(ins, "cmovb", r"eax, e\w+$")
}

fn is_sort(ins: &[Ins]) -> bool {
    has(ins, "mov", r"al, 1$")
        && has(ins, "test", r"byte ptr \[r\w+ \+ 0x[0-9a-f]+\], 0x40$")
        && ins.windows(3).any(|w| w[0].mnemonic == "cmp" && rmatch(r"byte ptr \[r\w+ \+ 0x[0-9a-f]+\], 1$", &w[0].op_str).is_some()
            && w[1].mnemonic == "sete" && w[1].op_str == "al"
            && w[2].mnemonic == "and" && rmatch(r"al, byte ptr \[r\w+ \+ 0x[0-9a-f]+\]$", &w[2].op_str).is_some())
}

/// The small functions with a match of `pattern` whose code is `shape`.
fn shaped(s: &Scan, pattern: &str, shape: fn(&[Ins]) -> bool) -> R<BTreeSet<u64>> {
    let mut out = BTreeSet::new();
    for f in s.lx_scan(pattern, Some(0x180), None).into_keys() {
        if shape(&s.lx_body(f, None)?) { out.insert(f); }
    }
    Ok(out)
}

/// The functions that call `f`.
fn callers(s: &Scan, f: u64) -> BTreeSet<u64> { s.lx_callers(f).into_iter().filter_map(|c| s.lx_fn(c)).map(|f| f.0).collect() }

/// A function up to its return: what follows only cleans up after a panic.
fn until_return(ins: &[Ins]) -> &[Ins] { &ins[..ins.iter().position(|x| x.mnemonic == "ret").unwrap_or(ins.len())] }

fn getters(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("_lx_forum_defaults", || {
        // cmp word ptr [r + disp32], 0x10; test byte ptr [r + disp32], 0x40
        let layouts = shaped(s, r"\x83[\xb8-\xbf]..\x00\x00\x10", is_layout)?;
        let sorts = shaped(s, r"\xf6[\x80-\x87]..\x00\x00\x40", is_sort)?;
        let grid = s.string_funcs("forum-grid");
        let mut hits = BTreeSet::new();
        for &layout in &layouts {
            for f in callers(s, layout) {
                let calls = s.lx_direct(until_return(&s.lx_body(f, None)?));
                let Some(&sort) = calls.iter().find(|c| sorts.contains(c)) else { continue };
                if calls.len() != 3 { continue; }
                let above = callers(s, f);
                if above.iter().any(|a| grid.contains(a) || callers(s, *a).iter().any(|b| grid.contains(b))) { hits.insert((layout, sort)); }
            }
        }
        one(hits, "the forum's default layout and sort order")
    })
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

    const LAYOUT: [&str; 10] = ["cmp word ptr [rax + 0xbc], 0x10", "mov al, 2", "test dword ptr [rax + 0x88], 0x400000", "mov al, 1",
                                "cmp byte ptr [rcx + 0x6a], 1", "movzx ecx, byte ptr [rcx + 0x6b]", "lea eax, [rcx - 1]", "cmp al, 2",
                                "mov eax, 1", "cmovb eax, ecx"];
    const SORT: [&str; 6] = ["xor eax, eax", "mov al, 1", "test byte ptr [rcx + 0x8a], 0x40", "cmp byte ptr [rcx + 0x69], 1", "sete al",
                             "and al, byte ptr [rcx + 0x68]"];

    #[test]
    fn each_getter_is_its_own() {
        assert!(is_layout(&code(&LAYOUT)) && !is_sort(&code(&LAYOUT)));
        assert!(is_sort(&code(&SORT)) && !is_layout(&code(&SORT)));
    }

    #[test]
    fn the_calls_after_the_return_do_not_count() {
        let f = code(&["call 0x100", "call 0x200", "ret", "mov rdi, rax", "call 0x300"]);
        assert_eq!(until_return(&f).iter().filter(|x| x.mnemonic == "call").count(), 2);
        assert_eq!(until_return(&f[..2]).len(), 2);
    }

    #[test]
    fn a_getter_that_answers_something_else_is_refused() {
        for (i, other) in [(0, "cmp word ptr [rax + 0xbc], 0xf"), (2, "test dword ptr [rax + 0x88], 0x200000"), (7, "cmp al, 3"), (8, "mov eax, 0")] {
            let mut f = LAYOUT;
            f[i] = other;
            assert!(!is_layout(&code(&f)), "{other}");
        }
        for (i, other) in [(2, "test byte ptr [rcx + 0x8a], 0x20"), (4, "setne al"), (5, "or al, byte ptr [rcx + 0x68]")] {
            let mut f = SORT;
            f[i] = other;
            assert!(!is_sort(&code(&f)), "{other}");
        }
    }
}
