//! SpotifyCrack: where Discord pauses your Spotify, 30 seconds after you started to share its window
//! with sound.
//!
//!   - spotify_auto_pause: fn(&spotify), the one function that logs "spotify: playback auto paused". It
//!     puts up the bar that says so and starts the task that sends /me/player/pause. The plugin leaves
//!     the whole call out.
use super::util::{one, rip_target, Scan, R};
use crate::dis::Ins;
use crate::miss;

/// Where a task's poll is in its vtable: after drop, size and align.
const POLL: u64 = 0x18;

pub fn pause(s: &Scan) -> R<u64> {
    let f = one(s.string_funcs("spotify: playback auto paused"), "spotify_auto_pause")?;
    let task = one(s.string_funcs("spotify: auto pause").intersection(&s.string_funcs("/me/player/pause")).copied(), "spotify_auto_pause: the task")?;
    let vtables: Vec<u64> = s.qword_hits(task).into_iter().map(|at| at - POLL).collect();
    let mut starts = false;
    for g in s.lx_direct(&s.lx_body(f, None)?) {
        if s.lx_fn(g).is_some_and(|r| r.0 == g) { starts |= names(&s.lx_body(g, Some(0x100))?, &vtables); }
    }
    if !starts { miss!("spotify_auto_pause: {f:#x} doesn't start the pause"); }
    Ok(f)
}

/// Takes the address of one of the vtables.
fn names(ins: &[Ins], vtables: &[u64]) -> bool {
    ins.iter().any(|x| x.mnemonic == "lea" && rip_target(x).is_some_and(|t| vtables.contains(&t)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::plugins::tests::each_change_refused;

    #[test]
    fn the_tasks_vtable() {
        let lines = ["mov rbx, rdi", "lea rcx, [rip + 0xfe]", "call 0x500"];
        each_change_refused(&lines, &[(1, "lea rcx, [rip + 0xf6]"), (1, "mov rcx, qword ptr [rip + 0xfe]")], |c| names(c, &[0x100]));
    }
}
