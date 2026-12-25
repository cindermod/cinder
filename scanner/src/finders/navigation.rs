//! Which channel is open. For platform/linux/open_channel.cpp. cinder-scan only (patcher/cinder_symbols.py
//! LINUX_RUST_ONLY).
//!
//! Phoenix keeps where you are in its database's key-value store, to open there again: "selected_channel" is written each
//! time another channel, forum, thread or page is opened. kv_store_set is that store's
//! `set(store: rdi, key: rsi, key_len: rdx, value: rcx, value_len: r8) -> bool changed`, value null for None. The
//! functions that record an opened channel or page name "selected_channel", "selected_location" and "channel_opened": in
//! each, the calls that write the first two go to it.
use super::util::{one, rip_target, Scan, R};
use crate::dis::Ins;
use crate::miss;

const KEYS: [&str; 2] = ["selected_channel", "selected_location"];

pub fn symbol(s: &Scan, _name: &str) -> R<u64> {
    let mut funcs = s.string_funcs("channel_opened");
    for key in KEYS {
        let named = s.string_funcs(key);
        funcs.retain(|f| named.contains(f));
    }
    if funcs.is_empty() { miss!("the open channel's store: no function records one"); }
    let mut hits = Vec::new();
    for f in funcs {
        let (b, e) = s.func_of(f)?;
        let ins = s.disasm(b, e)?;
        for key in KEYS {
            let at = s.strings(key);
            let calls: Vec<u64> = ins.iter().enumerate()
                .filter(|(_, x)| x.mnemonic == "lea" && x.op_str.starts_with("rsi, [rip") && rip_target(x).is_some_and(|t| at.contains(&t)))
                .filter_map(|(k, _)| set_call(&ins[k + 1..], key.len())).collect();
            if calls.is_empty() { miss!("the open channel's store: {key} is not written in fn {b:#x}"); }
            hits.extend(calls);
        }
    }
    let set = one(hits, "the open channel's store")?;
    // It takes a null value (None): the value's register is copied and tested before anything is looked up.
    let (b, e) = s.func_of(set)?;
    let head = s.disasm(b, e.min(b + 0x80))?;
    let value = head.iter().find_map(|x| (x.mnemonic == "mov").then(|| x.op_str.strip_suffix(", rcx")).flatten().map(str::to_string));
    if b != set || value.is_none_or(|r| !head.iter().any(|x| x.mnemonic == "test" && x.op_str == format!("{r}, {r}"))) {
        miss!("the open channel's store: fn {set:#x} doesn't look like its set");
    }
    Ok(set)
}

/// The function called with the key just loaded into rsi: its length goes into edx, then the call, with nothing between
/// that leaves the straight line.
fn set_call(ins: &[Ins], len: usize) -> Option<u64> {
    let len = format!("edx, {len:#x}");
    let mut sized = false;
    for x in ins.iter().take(10) {
        match x.mnemonic.as_str() {
            "mov" if x.op_str == len => sized = true,
            "call" => return if sized { crate::finders::util::parse_int(&x.op_str).map(|a| a as u64) } else { None },
            m if m.starts_with('j') || m == "ret" => return None,
            _ => {}
        }
    }
    None
}
