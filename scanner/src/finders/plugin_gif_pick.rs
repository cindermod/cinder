//! GifPaste: the chat pane's handler for a GIF picked in the picker,
//! handler(self, url, _, _, insert: bool, window, cx on the stack).
//!
//! It is the one caller of PanePickers::chat_send_gif_link, which the name of a closure in there gives away.
//! With `insert` clear it sends the link; with it set it changes the message box (RichTextState) instead,
//! which is what the plugin asks for. The flag may go nowhere else but to the picker's own callback.
use super::plugins::{kept, names, uses};
use super::util::{one, parse_int, rip_target, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;

const SEND: &str = "<discord_desktop_chat::chat::pane::ChatPaneView as discord_desktop_chat::chat::pane_pickers::PanePickers>::chat_send_gif_link::";
const BOX: &str = "mana_gpui::components::rich_text::state::RichTextState";

pub fn pick(s: &Scan) -> R<u64> {
    let callers = |f: u64, what: &str| one(s.lx_callers(f).into_iter().filter_map(|at| s.lx_fn(at)).map(|f| f.0), what);
    // the closure's type name is used by the spawn of the send, called by a helper, called by chat_send_gif_link
    let spawn = one(s.string_funcs(SEND), "gif_picker_chat_pick: the function spawning the send")?;
    let send = callers(callers(spawn, "gif_picker_chat_pick: the spawn's caller")?, "gif_picker_chat_pick: chat_send_gif_link")?;
    let f = callers(send, "gif_picker_chat_pick: chat_send_gif_link's caller")?;
    let state: BTreeSet<u64> = s.strings(BOX).into_iter().collect();
    if !flag_decides(&s.lx_body(f, None)?, send, |x| rip_target(x).is_some_and(|t| state.contains(&t))) {
        miss!("gif_picker_chat_pick: {f:#x} does not choose between sending and the message box by its fifth argument alone");
    }
    Ok(f)
}

/// Whether the fifth argument, a bool, decides between the message box (set, straight on) and `send`
/// (clear), and is used for nothing else but one argument of an indirect call before that.
fn flag_decides(ins: &[Ins], send: u64, names_box: impl Fn(&Ins) -> bool) -> bool {
    let Some(flag) = kept(ins, "r8") else { return false };
    let low = &names(&flag)[3];
    let Some(k) = ins.iter().position(|x| x.mnemonic == "test" && x.op_str == format!("{low}, {low}")) else { return false };
    let Some(clear) = ins.get(k + 1).filter(|x| x.mnemonic == "je").and_then(|x| parse_int(&x.op_str)) else { return false };
    let taken = ins.iter().position(|x| x.mnemonic == "mov" && uses(&x.op_str, "r8") && uses(&x.op_str, &flag)).unwrap_or(k);
    for (i, x) in ins[taken + 1..k].iter().enumerate().filter(|(_, x)| uses(&x.op_str, &flag)) {
        let next = &ins[taken + 2 + i..(taken + 7 + i).min(k)];
        let passed = x.mnemonic == "movzx" && x.op_str == format!("ecx, {low}") && next.iter().find(|x| x.mnemonic == "call").is_some_and(|c| c.op_str.starts_with("qword ptr [r"));
        if !passed { return false; }
    }
    // after the test nobody may look at the flag again
    if ins[k + 1..].iter().any(|x| names(&flag)[1..].iter().any(|n| x.op_str.split(", ").any(|o| o == n))) { return false; }
    let to_send: Vec<&Ins> = ins.iter().filter(|x| x.mnemonic == "call" && parse_int(&x.op_str) == Some(send as i64)).collect();
    let boxed: Vec<&Ins> = ins.iter().filter(|x| names_box(x)).collect();
    // the box's code starts right after the jump, the send's at its target, each in a block of its own
    let end_of = |from: usize| ins[from..].iter().position(|x| matches!(x.mnemonic.as_str(), "ret" | "jmp" | "ud2")).map_or(ins.len(), |n| from + n);
    let (set_from, Some(clear_from)) = (k + 2, ins.iter().position(|x| x.address == clear as u64)) else { return false };
    let within = |x: &Ins, from: usize| ins[from..end_of(from)].iter().any(|y| y.address == x.address);
    to_send.len() == 1 && within(to_send[0], clear_from) && !boxed.is_empty() && within(boxed[0], set_from)
        && !boxed.iter().any(|x| within(x, clear_from))
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::plugins::tests::each_change_refused;

    const PICK: [&str; 17] = [
        "mov r13, r9", "mov r15d, r8d", "call 0x500", "movzx ecx, r15b", "mov r8, r13", "call qword ptr [r10 + 0x38]",
        "test r15b, r15b", "je 0xd", "mov r15, qword ptr [rbp]", "lea rdx, [rip + 0x40]", "mov rdi, r15", "call 0x600", "ret ",
        "mov rdi, r12", "mov r9, r13", "call 0x2000", "jmp 0xc",
    ];

    #[test]
    fn the_flag_chooses_between_sending_and_the_box() {
        each_change_refused(&PICK, &[
            (1, "mov r15d, ecx"),                              // another argument
            (3, "movzx edx, r15b"),                            // another use of the flag
            (4, "mov rax, r15"),
            (5, "call 0x700"),                                 // not the picker's callback
            (7, "jne 0xd"),                                    // the other way round
            (9, "lea rdx, [rsp + 0x40]"),                      // no message box
            (11, "call 0x2000"),                               // sent on both ways
            (14, "movzx r9d, r15b"),
            (14, "lea rdx, [rip + 0x40]"),                     // the box on the send's way
        ], |c| flag_decides(c, 0x2000, |x| x.op_str.contains("rip")));
    }
}
