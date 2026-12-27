//! What the native plugins hook (runtime/plugins/<name>/native.cpp), a file per plugin:
//! plugin_<what>.rs. cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY). Every finder checks
//! the arguments the plugin relies on, and misses when anything about them is another: the plugin is
//! then off by itself.

use super::util::{Miss, Scan, R};
use crate::dis::Ins;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "hover_bar_render" => super::plugin_hover_bar::render(s),
        "relative_time_bucket" => super::plugin_timestamps::bucket(s),
        "gif_picker_chat_pick" => super::plugin_gif_pick::pick(s),
        "profile_roles_count" => super::plugin_roles::count(s),
        "profile_roles_section" => super::plugin_roles::section(s),
        "char_counter_props" | "char_counter_render" | "char_counter_number" => super::plugin_char_counter::symbol(s, name),
        "slider_new" | "volume_to_slider_position" | "volume_slider_call_ret" => super::plugin_volume::symbol(s, name),
        "idle_timer_poll" => super::plugin_idle::poll(s),
        "voice_call_idle_check" => super::plugin_call_idle::check(s),
        "spotify_auto_pause" => super::plugin_spotify::pause(s),
        "ringtone_secret_roll" => super::plugin_ringtone::roll(s),
        "sound_play" => super::plugin_sounds::play(s),
        "sound_send" => super::plugin_sounds::send(s),
        "gif_tab_new" | "gif_tab_view_store" | "gif_tab_load_favorites" => super::plugin_gif_tab::symbol(s, name),
        "rtc_panel_text" => super::plugin_call_timer::text(s),
        "rtc_status_label" => super::plugin_call_timer::label(s),
        _ => Err(Miss::Error(format!("plugins has no {name}"))),
    }
}

/// The register the function keeps an argument in: the first `mov <saved register>, <arg>` before its
/// first call ("rbx", also for `mov ebx, edi`).
pub fn kept(ins: &[Ins], arg: &str) -> Option<String> {
    let args = names(arg);
    ins.iter().take_while(|x| x.mnemonic != "call").filter(|x| x.mnemonic == "mov").find_map(|x| {
        let (to, from) = x.op_str.split_once(", ")?;
        let saved = ["rbx", "rbp", "r12", "r13", "r14", "r15"].into_iter().find(|r| names(r)[..2].iter().any(|n| n == to))?;
        args.iter().any(|a| a == from).then(|| saved.to_string())
    })
}

/// A register's names: 64, 32, 16 and 8 bits.
pub fn names(reg: &str) -> [String; 4] {
    let r = |a: &str, b: &str, c: &str, d: &str| [a.into(), b.into(), c.into(), d.into()];
    match reg {
        "rsi" => r("rsi", "esi", "si", "sil"),
        "rdi" => r("rdi", "edi", "di", "dil"),
        "rbp" => r("rbp", "ebp", "bp", "bpl"),
        "rsp" => r("rsp", "esp", "sp", "spl"),
        x if x.len() == 3 && x.ends_with('x') => { let l = &x[1..2]; r(x, &format!("e{l}x"), &format!("{l}x"), &format!("{l}l")) }
        x => r(x, &format!("{x}d"), &format!("{x}w"), &format!("{x}b")),
    }
}

/// Whether an operand text names the register, in any width.
pub fn uses(op_str: &str, reg: &str) -> bool {
    let all = names(reg);
    op_str.split(|c: char| !c.is_ascii_alphanumeric()).any(|w| all.iter().any(|n| n == w))
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// Instructions at 0, 1, 2, ...: jump targets are line numbers.
    pub fn code(lines: &[&str]) -> Vec<Ins> {
        lines.iter().enumerate().map(|(i, l)| {
            let (m, o) = l.split_once(' ').unwrap_or((l, ""));
            Ins { address: i as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    /// Each line replaced in turn must make `ok` false.
    pub fn each_change_refused(lines: &[&str], changes: &[(usize, &str)], ok: impl Fn(&[Ins]) -> bool) {
        assert!(ok(&code(lines)), "the code itself");
        for &(i, other) in changes {
            let mut c = lines.to_vec();
            c[i] = other;
            assert!(!ok(&code(&c)), "line {i} as {other:?}");
        }
    }

    #[test]
    fn register_names() {
        assert_eq!(names("rbx"), ["rbx", "ebx", "bx", "bl"]);
        assert_eq!(names("r15"), ["r15", "r15d", "r15w", "r15b"]);
        assert!(uses("byte ptr [rsp + 8], r15b", "r15"));
        assert!(!uses("r15b", "r1"));
        assert_eq!(kept(&code(&["push rbx", "mov ebx, r8d", "call 0x10"]), "r8").as_deref(), Some("rbx"));
        assert_eq!(kept(&code(&["call 0x10", "mov rbx, rdi"]), "rdi"), None);
    }
}
