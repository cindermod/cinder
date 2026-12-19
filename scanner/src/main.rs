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
    cinder_scan::image::SWEEP_THREADS.store(cinder_scan::finders::default_threads(), std::sync::atomic::Ordering::Relaxed);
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

fn sha256_file(path: &str) -> std::io::Result<String> {
    use std::io::Read;
    let (mut f, mut h, mut buf) = (std::fs::File::open(path)?, Sha256::new(), vec![0u8; 1 << 20]);
    loop { let n = f.read(&mut buf)?; if n == 0 { break; } h.update(&buf[..n]); }
    Ok(hex(h.finalize()))
}

/// `scan <binary> [--only a,b,...] [--out map.json] [--errors errors.json] [--progress] [--sha256 HEX]`: the
/// symbol map as patcher/linux.py writes vp-symbols.json ({"version", "symbols", "fields"},
/// indent 2). --progress (needs --out) prints one JSON line per event on stdout:
/// {"names": [...]} first, then {"look": [i, n, name]} before and {"hit": [name, rva]} after each
/// symbol found, for linux.py's progress_text.ScanReport.
/// --threads N: finder threads (default $CINDER_SCAN_THREADS, else every usable CPU; the output
/// is the same for any N, 1 uses least memory). --profile: index, finder and regex times on stderr.
fn scan(args: &[String]) -> Result<(), Box<dyn std::error::Error>> {
    let path = &args[0];
    let (mut only, mut out, mut errs, mut progress, mut given_sha) = (None, None, None, false, None::<String>);
    let (mut profile, mut threads) = (false, cinder_scan::finders::default_threads());
    let mut i = 1;
    while i < args.len() {
        if args[i] == "--progress" { progress = true; i += 1; continue; }
        if args[i] == "--profile" { profile = true; i += 1; continue; }
        let v = args.get(i + 1).cloned().ok_or("missing value")?;
        match args[i].as_str() {
            "--only" => only = Some(v.split(',').map(str::to_string).collect::<Vec<_>>()),
            "--out" => out = Some(v),
            "--errors" => errs = Some(v),
            // the binary's sha256 when the caller already has it (linux.py keeps it cached)
            "--sha256" => given_sha = Some(v.to_ascii_lowercase()),
            // how many threads run the finders (default: the CPUs this process may use; 1: one)
            "--threads" => threads = v.parse().map_err(|_| "--threads needs a number")?,
            a => return Err(format!("unknown option {a}").into()),
        }
        i += 2;
    }
    if progress && out.is_none() { return Err("--progress needs --out".into()); }
    let t = Instant::now();
    // The file's own hash (the mapping has the relocations applied), as linux.py names the build:
    // given, or read on a thread of its own while the finders run.
    let given_sha = given_sha.filter(|h| h.len() == 64 && h.bytes().all(|c| c.is_ascii_hexdigit()));
    let hasher = (given_sha.is_none() && threads > 1).then(|| { let p = path.clone(); std::thread::spawn(move || sha256_file(&p)) });
    let img = Elf::open(path)?;
    let t_open = t.elapsed().as_secs_f64();
    // --profile: build the shared indexes up front, each timed, so the finder times below are the
    // finders' own (without it the first finder that needs an index pays for it).
    let mut index_times = Vec::new();
    cinder_scan::image::SWEEP_THREADS.store(threads.max(1), std::sync::atomic::Ordering::Relaxed);
    if profile {
        let mut time = |n: &str, f: &dyn Fn()| { let t = Instant::now(); f(); index_times.push((n.to_string(), t.elapsed().as_secs_f64())); };
        time("index: funcs (.eh_frame_hdr)", &|| { let _ = img.funcs(); });
        time("index: rip-relative lea/mov", &|| { img.rip_index(); });
        time("index: GOT calls", &|| { img.got_calls(); });
    }
    let emit = |v: serde_json::Value| { if progress { println!("{v}"); } };
    let names: Vec<&str> = cinder_scan::finders::SYMBOLS.iter().map(|s| s.0)
        .filter(|n| only.as_ref().is_none_or(|o| o.iter().any(|x| x == n))).collect();
    emit(serde_json::json!({"names": names}));
    let found = cinder_scan::finders::scan(&img, only.as_deref(), threads, &mut |p| match p {
        cinder_scan::finders::Progress::Look(i, n, name) => emit(serde_json::json!({"look": [i, n, name]})),
        cinder_scan::finders::Progress::Hit(name, rva) => emit(serde_json::json!({"hit": [name, rva]})),
    });
    let t_scan = t.elapsed().as_secs_f64();
    let sha = match (given_sha, hasher) {
        (Some(h), _) => h,
        (None, Some(t)) => t.join().map_err(|_| "hashing the binary failed")??,
        (None, None) => sha256_file(path)?,
    };
    let mut syms = serde_json::Map::new();
    for (n, rva, head) in &found.symbols {
        syms.insert(n.clone(), serde_json::json!({"rva": rva, "head": head}));
    }
    let mut fields = serde_json::Map::new();
    for (n, v) in &found.fields { fields.insert(n.clone(), serde_json::json!(v)); }
    let map = serde_json::json!({"version": format!("linux-{}", &sha[..12]), "symbols": syms, "fields": fields});
    let text = serde_json::to_string_pretty(&map)?;
    match out { Some(p) => std::fs::write(p, text)?, None => println!("{text}") }
    let errors: Vec<_> = found.errors.iter().map(|(n, m)| serde_json::json!([n, m])).collect();
    if let Some(p) = errs { std::fs::write(p, serde_json::to_string_pretty(&errors)?)?; }
    if profile {
        // Each line: start and length in seconds from the start of the scan (indexes: before it).
        let mut all: Vec<(String, f64, f64)> = index_times.into_iter().map(|(n, d)| (n, -1.0, d))
            .chain(found.times.iter().cloned()).collect();
        let sum: f64 = all.iter().map(|x| x.2).sum();
        all.sort_by(|a, b| b.2.total_cmp(&a.2));
        eprintln!("cinder-scan profile: open {t_open:.3} s, scan {t_scan:.3} s wall, {sum:.3} s in finders and indexes");
        for (n, at, d) in all.iter().take(40) {
            let at = if *at < 0.0 { "   before".to_string() } else { format!("at {at:6.3}") };
            eprintln!("  {d:7.3} s  {at}  {:5.1}%  {n}", 100.0 * d / sum);
        }
        let st = cinder_scan::finders::util::SCAN_STATS.lock().unwrap().clone();
        let (re, tot): (f64, f64) = st.iter().fold((0.0, 0.0), |a, x| (a.0 + x.1, a.1 + x.2));
        eprintln!("  lx_scan: {} scans of .text, {re:.3} s in the regex, {tot:.3} s in all", st.len());
        for (p, r, t, n) in &st { eprintln!("    {r:6.3} s regex {t:6.3} s all {n:7} hits  {}", &p[..p.len().min(60)]); }
    }
    eprintln!("cinder-scan: {} symbols, {} fields, {} errors; scan {t_scan:.2} s, total {:.2} s, peak RSS {} MiB, {} MiB private at exit",
        found.symbols.len(), found.fields.len(), found.errors.len(), t.elapsed().as_secs_f64(),
        status_kib("VmHWM") / 1024, status_kib("RssAnon") / 1024);
    Ok(())
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let r = match args.get(1).map(String::as_str) {
        Some("dump-index") if args.len() >= 3 => dump_index(&args[2], &args[3..]),
        Some("scan") if args.len() >= 3 => scan(&args[2..]),
        _ => {
            eprintln!("usage: cinder-scan scan <phoenix binary> [--only a,b] [--out map.json] [--errors errors.json] [--progress] [--sha256 HEX] [--threads N] [--profile]\n       cinder-scan dump-index <phoenix binary> [strings...]");
            std::process::exit(2)
        }
    };
    if let Err(e) = r { eprintln!("cinder-scan: {e}"); std::process::exit(1) }
}
