use cinder_scan::{dis::Dis, image::Elf};
use sha2::{Digest, Sha256};
use std::fmt::Write;
use std::time::Instant;

fn status_kib(key: &str) -> u64 {
    std::fs::read_to_string("/proc/self/status").unwrap_or_default().lines()
        .find(|l| l.starts_with(key)).and_then(|l| l.split_whitespace().nth(1)).and_then(|v| v.parse().ok()).unwrap_or(0)
}

fn hex(h: impl AsRef<[u8]>) -> String { h.as_ref().iter().map(|b| format!("{b:02x}")).collect() }

/// `dump-index <binary> <needles...>`: digests of every index, to diff against
/// patcher/tests/dump_index.py's output for the same binary.
fn dump_index(path: &str, needles: &[String]) -> Result<(), Box<dyn std::error::Error>> {
    let t = Instant::now();
    let img = Elf::open(path)?;
    let t_open = t.elapsed().as_secs_f64();
    let mut out = serde_json::Map::new();
    let (b, e) = img.funcs()?;
    let mut h = Sha256::new();
    for (s, x) in b.iter().zip(e) { h.update(format!("{s},{x}\n")); }
    out.insert("funcs".into(), serde_json::json!([b.len(), hex(h.finalize())]));
    let (rt, rs) = img.rip_index();
    let mut h = Sha256::new();
    for (t, s) in rt.iter().zip(rs) { h.update(format!("{t},{s}\n")); }
    out.insert("rip".into(), serde_json::json!([rt.len(), hex(h.finalize())]));
    let g = img.got_calls();
    let mut h = Sha256::new();
    for i in 0..g.sites.len() { h.update(format!("{},{},{}\n", g.sites[i], g.targets[i], g.ops[i])); }
    out.insert("got".into(), serde_json::json!([g.sites.len(), hex(h.finalize())]));
    let mut strings = serde_json::Map::new();
    for n in needles { strings.insert(n.clone(), serde_json::json!(img.strings(n))); }
    out.insert("strings".into(), strings.into());
    // Every 500th function, disassembled whole.
    let dis = Dis::new();
    let (mut h, mut n, mut text) = (Sha256::new(), 0usize, String::new());
    for i in (0..b.len()).step_by(500) {
        for x in dis.disasm(&img, b[i] as u64, e[i] as u64)? {
            text.clear();
            writeln!(text, "{:x} {} {} {}", x.address, x.size, x.mnemonic, x.op_str).unwrap();
            h.update(&text);
            n += 1;
        }
    }
    out.insert("disasm".into(), serde_json::json!([n, hex(h.finalize())]));
    out.insert("seconds".into(), serde_json::json!({"open": t_open, "total": t.elapsed().as_secs_f64()}));
    out.insert("rss_mib".into(), serde_json::json!({
        "peak": status_kib("VmHWM") / 1024, "anon": status_kib("RssAnon") / 1024, "file": status_kib("RssFile") / 1024}));
    println!("{}", serde_json::to_string_pretty(&out)?);
    Ok(())
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let r = match args.get(1).map(String::as_str) {
        Some("dump-index") if args.len() >= 3 => dump_index(&args[2], &args[3..]),
        _ => { eprintln!("usage: cinder-scan dump-index <phoenix binary> [strings...]"); std::process::exit(2) }
    };
    if let Err(e) = r { eprintln!("cinder-scan: {e}"); std::process::exit(1) }
}
