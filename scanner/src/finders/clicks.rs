//! Message clicks on Linux (runtime/ui/click_actions.cpp, MessageClickActions): no Python finder,
//! cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY).
//!
//!   - click_msg_edit_handler, click_msg_reply_handler: what the message menu's Edit and Reply entries
//!     run, `handler(&WeakEntity<ChatPaneView>, &mut &mut App, &message id, &mut Window) -> usize`.
//!     From the entry's case in message_menu_entry_item (menus.rs): the item it makes holds a click
//!     closure of 0x48 bytes (the pane handle twice, then the message id), whose call function takes the
//!     id at closure + 0x40 to the handler, which updates the entity named
//!     "discord_desktop_chat::chat::pane::ChatPaneView" with a boxed closure of 0x18 bytes.
//!   - chat_pane_type_id: ChatPaneView's TypeId, which that inner closure compares the entity's with
//!     (`pcmpeqb xmm0, [rip + T]`); field window_modifiers: the Window's modifier bytes, whose third
//!     (Shift) it passes on (`mov ecx, [window + M]; shr ecx, 0x10; and ecx, 1`). It then runs message
//!     command 1 (edit) or 0 (reply), which tells the two apart once more.
//!   - click_row_render: the message row's render, the one function using the element key
//!     "chat-visit-". Its row is the second argument. Cinder's hook passes on six integer arguments, one
//!     float and four words on the stack, so it must take exactly those.
//!   - field row_message_id: the row is kept in one stack slot; the message id is the one field at
//!     0x700..0x900 read from it straight into a call's second argument (as on macOS). The runtime
//!     checks that the value looks like an id.
//!
//! Every step must give exactly one answer, or the finder misses.
use super::menus;
use super::util::{one, parse_int, rip_target, rmatch, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

const PANE: &str = "discord_desktop_chat::chat::pane::ChatPaneView";

struct Command {
    handler: u64,
    type_id: u64,
    modifiers: i64,
}

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    Ok(match name {
        "click_row_render" => row(s)?.0,
        "click_msg_edit_handler" => commands(s)?.0.handler,
        "click_msg_reply_handler" => commands(s)?.1.handler,
        "chat_pane_type_id" => commands(s)?.0.type_id,
        _ => return Err(Miss::Error(format!("clicks has no {name}"))),
    })
}

pub fn row_fields(s: &Scan) -> R<Fields> { Ok(vec![("row_message_id".into(), row(s)?.1)]) }

pub fn window_fields(s: &Scan) -> R<Fields> { Ok(vec![("window_modifiers".into(), commands(s)?.0.modifiers)]) }

/// The Edit and Reply commands, which must agree on the pane's type and the window's modifiers.
fn commands(s: &Scan) -> R<Arc<(Command, Command)>> {
    s.memo("_lx_message_commands", || {
        let (edit, reply) = (command(s, "edit", 1)?, command(s, "reply", 0)?);
        if edit.handler == reply.handler { miss!("message commands: edit and reply are both {:#x}", edit.handler); }
        if s.img.read(edit.type_id, 16) != s.img.read(reply.type_id, 16) || edit.modifiers != reply.modifiers {
            miss!("message commands: edit has TypeId {:#x} and modifiers {:#x}, reply {:#x} and {:#x}",
                  edit.type_id, edit.modifiers, reply.type_id, reply.modifiers);
        }
        Ok((edit, reply))
    })
}

/// The tables of a boxed closure of `size` bytes that `ins` loads: their first five or six words
/// {drop, size, align, call_once, call_mut, (call)}, 8-aligned data with functions in the calls.
fn closures(s: &Scan, ins: &[Ins], size: u64) -> BTreeSet<u64> {
    ins.iter().filter(|x| x.mnemonic == "lea").filter_map(rip_target)
        .filter(|&v| v % 8 == 0 && s.qword(v + 8) == size && s.qword(v + 16) == 8 && s.lx_fn(s.qword(v + 32)).is_some())
        .collect()
}

/// Whether the function names the chat pane's type (`lea r, [rip + PANE]` and its length).
fn names_pane(s: &Scan, ins: &[Ins]) -> bool {
    ins.iter().any(|x| x.mnemonic == "lea" && rip_target(x).is_some_and(|v| *s.img.read(v, PANE.len() as u64) == *PANE.as_bytes()))
        && ins.iter().any(|x| x.mnemonic == "mov" && rmatch(r"e\w+, 0x2e$", &x.op_str).is_some())
}

fn command(s: &Scan, id: &str, number: i64) -> R<Command> {
    // The entry's case: up to where it joins the others.
    let (at, builder) = menus::entry_case(s, id)?;
    let ins = s.disasm(at, (at + 0x80).min(builder.1))?;
    let cut = ins.iter().position(|x| x.mnemonic == "jmp").unwrap_or(ins.len());
    // The item's constructors, two calls deep, for the click closure.
    let mut handlers = BTreeSet::new();
    let mut todo: Vec<(u64, u32)> = s.lx_direct(&ins[..cut]).into_iter().map(|f| (f, 0)).collect();
    let mut seen = BTreeSet::new();
    while let Some((f, depth)) = todo.pop() {
        let Some((b, e)) = s.lx_fn(f).filter(|&(b, e)| b == f && e - b <= 0x400) else { continue };
        if !seen.insert(b) { continue; }
        let body = s.disasm(b, e)?;
        for v in closures(s, &body, 0x48) {
            // call(&closure, &event, &mut Window, &mut App): the id is the closure's last word.
            let Some((b, e)) = s.lx_fn(s.qword(v + 40)).filter(|&(b, e)| e - b <= 0x80) else { continue };
            let call = s.disasm(b, e)?;
            if !call.iter().any(|x| x.mnemonic == "lea" && x.op_str == "rdx, [rdi + 0x40]") { continue; }
            for h in s.lx_direct(&call) {
                if s.lx_fn(h).is_some_and(|(b, e)| b == h && e - b <= 0x200) && names_pane(s, &s.lx_body(h, None)?) { handlers.insert(h); }
            }
        }
        if depth < 1 { todo.extend(s.lx_direct(&body).into_iter().map(|f| (f, depth + 1))); }
    }
    let handler = one(handlers, &format!("the message menu's {id} handler"))?;

    // What it runs on the pane.
    let inner = one(closures(s, &s.lx_body(handler, None)?, 0x18), &format!("message command {id}: its closure"))?;
    let body = s.lx_body(s.qword(inner + 32), None)?;
    let type_id = one(body.iter().filter(|x| x.mnemonic == "pcmpeqb").filter_map(rip_target), &format!("message command {id}: ChatPaneView's TypeId"))?;
    let mut found = BTreeSet::new();
    for (k, w) in body.windows(3).enumerate() {
        let Some(m) = rmatch(r"(e\w+), dword ptr \[r\w+ \+ (0x[0-9a-f]+)\]$", &w[0].op_str) else { continue };
        if w[0].mnemonic == "mov" && w[1].mnemonic == "shr" && w[1].op_str == format!("{}, 0x10", &m[1])
            && w[2].mnemonic == "and" && w[2].op_str == format!("{}, 1", &m[1]) {
            found.insert((parse_int(&m[2]).unwrap(), k));
        }
    }
    let (modifiers, k) = one(found, &format!("message command {id}: the window's Shift byte"))?;
    // The command's number, the second argument of the call that follows.
    let after = &body[k + 3..];
    let call = after.iter().position(|x| x.mnemonic == "call").unwrap_or(after.len());
    let got = after[..call].iter().rev().find_map(|x| match x.mnemonic.as_str() {
        "mov" => rmatch(r"esi, (\w+)$", &x.op_str).and_then(|m| parse_int(&m[1])),
        "xor" if x.op_str == "esi, esi" => Some(0),
        _ => None,
    });
    if got != Some(number) { miss!("message command {id}: runs command {got:?}, not {number}"); }
    Ok(Command { handler, type_id, modifiers })
}

/// The row render and row_message_id.
fn row(s: &Scan) -> R<Arc<(u64, i64)>> {
    s.memo("_lx_row_render", || {
        let f = one(s.funcs_referencing("chat-visit-")?.into_iter().map(|f| f.0), "click_row_render (uses \"chat-visit-\")")?;
        let ins = s.lx_body(f, None)?;
        let args = arguments(&ins)?;
        if args.floats != 1 || args.stack != 4 {
            miss!("click_row_render {f:#x}: takes {} floats and {} words on the stack, not 1 and 4", args.floats, args.stack);
        }
        let id = row_id(&ins, &args.row)?;
        Ok((f, id))
    })
}

struct Args { floats: usize, stack: usize, row: String }

/// How a large function with a fixed frame takes its arguments: the float ones it saves (xmm0..)
/// before its first call, the words it reads above its return address, and the stack slot it keeps
/// its second argument in.
fn arguments(ins: &[Ins]) -> R<Args> {
    let head = &ins[..ins.iter().position(|x| x.mnemonic == "call").unwrap_or(ins.len())];
    let mut frame = 8;   // the return address
    for x in head {
        match x.mnemonic.as_str() {
            "push" => frame += 8,
            "sub" if x.op_str.starts_with("rsp, ") => frame += parse_int(&x.op_str[5..]).unwrap_or(0),
            _ => {}
        }
    }
    let floats: BTreeSet<&str> = head.iter().filter(|x| x.mnemonic.starts_with("mov"))
        .filter_map(|x| x.op_str.rsplit_once("], ").map(|v| v.1)).filter(|r| r.starts_with("xmm")).collect();
    let row = one(head.iter().filter(|x| x.mnemonic == "mov")
        .filter_map(|x| rmatch(r"qword ptr \[(rsp \+ 0x[0-9a-f]+)\], rsi$", &x.op_str).map(|m| m[1].to_string())), "the row render's second argument")?;
    // A `push` before a call moves rsp: its operand and what follows up to the call are then 8 higher
    // each, so only reads outside such a run count.
    let mut words = BTreeSet::new();
    let mut pushed = false;
    for x in &ins[head.len()..] {
        match x.mnemonic.as_str() {
            "push" => pushed = true,
            "add" if x.op_str.starts_with("rsp, ") => pushed = false,
            _ if pushed => {}
            _ => {
                let Some(at) = rmatch(r".*\[rsp \+ (0x[0-9a-f]+)\]", &x.op_str).and_then(|m| parse_int(&m[1])) else { continue };
                if at >= frame && at < frame + 0x80 { words.insert((at - frame) / 8); }
            }
        }
    }
    let stack = words.len();
    if words.iter().copied().ne(0..stack as i64) { miss!("the row render's stack arguments: words {words:?}"); }
    Ok(Args { floats: floats.len(), stack, row })
}

/// The field of the row (kept at `slot`) that goes straight into a call's second argument.
fn row_id(ins: &[Ins], slot: &str) -> R<i64> {
    let load = format!(r"(r\w+), qword ptr \[{}\]$", regex::escape(slot));
    let mut offs = BTreeSet::new();
    for w in ins.windows(2) {
        let Some(m) = rmatch(&load, &w[0].op_str) else { continue };
        let Some(f) = rmatch(&format!(r"rsi, qword ptr \[{} \+ (0x[0-9a-f]+)\]$", &m[1]), &w[1].op_str) else { continue };
        let off = parse_int(&f[1]).unwrap();
        if w[0].mnemonic == "mov" && w[1].mnemonic == "mov" && (0x700..0x900).contains(&off) { offs.insert(off); }
    }
    one(offs, "row_message_id")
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

    const HEAD: [&str; 6] = ["push rbp", "sub rsp, 0x100", "movss dword ptr [rsp + 0x5c], xmm0",
                             "mov qword ptr [rsp + 0x40], rsi", "mov qword ptr [rsp + 0x48], rdi", "call 0x1000"];

    #[test]
    fn the_row_renders_arguments_are_counted() {
        // frame: 0x100 + rbp + the return address
        let mut f = HEAD.to_vec();
        f.extend(["mov rdi, qword ptr [rsp + 0x110]", "mov rax, qword ptr [rsp + 0x118]", "mov rax, qword ptr [rsp + 0x120]",
                  "push qword ptr [rsp + 0x130]", "mov rcx, qword ptr [rsp + 0x130]", "call 0x1000", "add rsp, 0x10",
                  "mov rdx, qword ptr [rsp + 0x128]"]);
        let a = arguments(&code(&f)).unwrap();
        assert_eq!((a.floats, a.stack, a.row.as_str()), (1, 4, "rsp + 0x40"));
        // a fifth word is not missed, and a gap is not guessed over
        f.push("mov rdx, qword ptr [rsp + 0x130]");
        assert_eq!(arguments(&code(&f)).unwrap().stack, 5);
        f.push("mov rdx, qword ptr [rsp + 0x148]");
        assert!(arguments(&code(&f)).is_err());
    }

    #[test]
    fn the_row_id_is_the_one_field_passed_on() {
        let one_id = ["mov rax, qword ptr [rsp + 0x40]", "mov rsi, qword ptr [rax + 0x7f8]",
                      "mov rcx, qword ptr [rsp + 0x40]", "mov rsi, qword ptr [rcx + 0xd8]",      // not in the id's range
                      "mov rcx, qword ptr [rsp + 0x48]", "mov rsi, qword ptr [rcx + 0x7e0]"];    // not the row
        assert_eq!(row_id(&code(&one_id), "rsp + 0x40").unwrap(), 0x7f8);
        let two = [&one_id[..], &["mov rcx, qword ptr [rsp + 0x40]", "mov rsi, qword ptr [rcx + 0x7e0]"]].concat();
        assert!(row_id(&code(&two), "rsp + 0x40").is_err());
    }
}
