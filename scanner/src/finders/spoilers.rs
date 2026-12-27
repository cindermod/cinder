//! RevealAllSpoilers: whether a spoiler was opened (runtime/ui/spoilers.cpp). cinder-scan only
//! (patcher/cinder_symbols.py LINUX_RUST_ONLY). Checked on 2.0.101989, 2.0.102170 and 2.0.102204.
//!
//!   - spoiler_is_open(set, &{u64 message id, u16 index}) -> bool: the lookup of a hash set with entries of 0x10
//!     bytes, compared whole (every byte but the call to the hasher). Another set with such a key could share the
//!     lookup, so it has to have the five callers it was read with, each building that key right before, and the
//!     message text (chat-timeline-view's text.rs) has to ask it, through a small function that first looks at
//!     "all spoilers are open".
use super::util::{bre, one, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;

/// The whole lookup. `.{6}` is the call to the hasher (Phoenix's linker writes it as 6 bytes, whichever way it calls).
const LOOKUP: &str = concat!(
    r"\x48\x83\x7f\x18\x00\x0f\x84\xa6\x00\x00\x00\x41\x56\x53\x50\x48\x89\xf3\x49\x89\xfe\x48\x83\xc7\x20.{6}",
    r"\x48\x89\xc1\x48\xc1\xe9\x39\x49\x8b\x16\x49\x8b\x76\x08\x66\x0f\x6e\xc1\x66\x0f\x60\xc0\xf2\x0f\x70\xc0\x00",
    r"\x66\x0f\x70\xc0\x44\x48\x8b\x3b\x44\x0f\xb7\x43\x08\x45\x31\xc9\x66\x0f\x76\xc9\x48\x21\xf0\xf3\x0f\x6f\x14\x02",
    r"\x66\x0f\x6f\xda\x66\x0f\x74\xd8\x66\x44\x0f\xd7\xd3\x45\x85\xd2\x74\x30\x41\x0f\xbc\xca\x48\x01\xc1\x48\x21\xf1",
    r"\x48\xc1\xe1\x04\x49\x89\xd3\x49\x29\xcb\x49\x3b\x7b\xf0\x75\x09\xb1\x01\x66\x45\x3b\x43\xf8\x74\x2c",
    r"\x41\x8d\x4a\xff\x66\x44\x21\xd1\x41\x89\xca\x75\xd0\x66\x0f\x74\xd1\x66\x0f\xd7\xca\x85\xc9\x75\x11",
    r"\x4c\x01\xc8\x48\x83\xc0\x10\x49\x83\xc1\x10\xeb\x9d\x31\xc9\xeb\x09\x31\xc9\x48\x83\xc4\x08\x5b\x41\x5e\x89\xc8\xc3");

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "spoiler_is_open" => spoiler_is_open(s),
        _ => Err(Miss::Error(format!("spoilers has no {name}"))),
    }
}

fn spoiler_is_open(s: &Scan) -> R<u64> {
    let what = "spoiler_is_open";
    let mut hits = Vec::new();
    for (b, at) in s.lx_scan(LOOKUP, Some(0x100), Some(1)) {
        let (_, e) = s.func_of(b)?;
        if at == [b] && bre(&format!("^{LOOKUP}$")).is_match(&s.img.read(b, e - b)) { hits.push(b); }
    }
    let f = one(hits, &format!("{what}: the lookup"))?;
    let sites = s.lx_callers(f);
    if sites.len() != 5 || !s.rel32_sites(0xE9, f).is_empty() {
        miss!("{what}: {f:#x} has {} callers, not the 5 that ask for spoilers", sites.len());
    }
    let mut asks = Vec::new();
    for site in sites {
        let (b, e) = s.func_of(site)?;
        let before: Vec<Ins> = s.disasm(b, e)?.into_iter().take_while(|x| x.address < site).collect();
        if !builds_key(&before) { miss!("{what}: the call at {site:#x} builds another key"); }
        if e - b <= 0x60 && asks_all_open_first(&before) { asks.push(b); }
    }
    let text = s.crate_location_funcs("discord-desktop-chat-timeline-view", "text.rs");
    one(asks.into_iter().filter(|&a| s.lx_callers(a).iter().any(|&c| s.lx_fn(c).is_some_and(|g| text.contains(&g.0)))),
                  &format!("{what}: the message text's question"))?;
    Ok(f)
}

/// Whether the last instructions before a call store {u64, u16} and pass its address in rsi.
fn builds_key(before: &[Ins]) -> bool {
    let run: Vec<&Ins> = before.iter().rev().take_while(|x| x.mnemonic != "call" && !x.mnemonic.starts_with('j')).take(8).collect();
    let run: Vec<&Ins> = run.into_iter().rev().collect();
    (1..run.len()).any(|k| {
        if run[k - 1].mnemonic != "mov" || run[k].mnemonic != "mov" { return false; }
        let Some(m) = rmatch(r"qword ptr \[(r\w+)( \+ \w+)?\], r\w+$", &run[k - 1].op_str) else { return false };
        // {id} at [r + n] and {index} at [r + n + 8]
        let n = m.get(2).map_or(Some(0), |x| super::util::parse_int(&x.as_str()[3..]));
        let Some(n) = n else { return false };
        if !run[k].op_str.starts_with(&format!("word ptr [{} + {}], ", &m[1], num(n + 8))) { return false; }
        let at = if n == 0 { m[1].to_string() } else { format!("{} + {}", &m[1], num(n)) };
        at == "rsi" || run.iter().any(|x| x.mnemonic == "lea" && x.op_str == format!("rsi, [{at}]")
            || n == 0 && x.mnemonic == "mov" && x.op_str == format!("rsi, {at}"))
    })
}

/// capstone's number: 0 to 9 plain, else hex.
fn num(n: i64) -> String { if n < 10 { n.to_string() } else { format!("{n:#x}") } }

/// `mov al, 1; cmp byte ptr [rdi + ...], 0; jne`: "all spoilers are open" answers before the lookup.
fn asks_all_open_first(ins: &[Ins]) -> bool {
    ins.len() > 3 && ins[0].mnemonic == "mov" && ins[0].op_str == "al, 1"
        && ins[1].mnemonic == "cmp" && rmatch(r"byte ptr \[rdi \+ \w+\], 0$", &ins[1].op_str).is_some()
        && ins[2].mnemonic == "jne"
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

    #[test]
    fn a_key_is_an_id_and_an_index() {
        for ok in ["mov qword ptr [rax], rsi; mov word ptr [rax + 8], dx; mov rsi, rax",
                   "mov qword ptr [rsi], rax; mov word ptr [rsi + 8], cx",
                   "lea rsi, [rsp + 8]; mov qword ptr [rsp + 8], rax; mov word ptr [rsp + 0x10], cx"] {
            assert!(builds_key(&ins(ok)), "{ok}");
        }
        for bad in ["mov qword ptr [rax], rsi; mov dword ptr [rax + 8], edx; mov rsi, rax",
                    "mov qword ptr [rax], rsi; mov word ptr [rax + 0x10], dx; mov rsi, rax",
                    "mov qword ptr [rax], rsi; mov word ptr [rax + 8], dx; mov rsi, rbx",
                    "mov qword ptr [rax], rsi; mov word ptr [rax + 8], dx; mov rsi, rax; call 0x10"] {
            assert!(!builds_key(&ins(bad)), "{bad}");
        }
    }

    #[test]
    fn the_text_asks_for_all_open_first() {
        assert!(asks_all_open_first(&ins("mov al, 1; cmp byte ptr [rdi + 0xe2c], 0; jne 0x9; sub rsp, 0x18")));
        assert!(!asks_all_open_first(&ins("mov al, 1; cmp byte ptr [rsi + 0xe2c], 0; jne 0x9; sub rsp, 0x18")));
    }
}
