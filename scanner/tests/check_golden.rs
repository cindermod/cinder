//! `cinder-scan check` on real Phoenix builds, the ones with a map in tests/golden. The binaries are
//! not in the repo (each is ~450 MB): give them in $CINDER_GOLDEN_BINS (space-separated paths). A plain
//! `cargo test` lists the two tests that need them as ignored.
//!   CINDER_GOLDEN_BINS="/path/to/discord-phoenix ..." cargo test --release --test check_golden -- --include-ignored
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::Command;

fn bins() -> Vec<PathBuf> {
    match std::env::var("CINDER_GOLDEN_BINS") {
        Ok(v) if !v.trim().is_empty() => v.split_whitespace().map(PathBuf::from).collect(),
        _ => panic!("CINDER_GOLDEN_BINS is not set: no Phoenix binary to check"),
    }
}

fn sha12(p: &Path) -> String {
    let h = Sha256::digest(std::fs::read(p).unwrap());
    h.iter().take(6).map(|b| format!("{b:02x}")).collect()
}

fn golden(p: &Path) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden").join(format!("linux-{}.json", sha12(p)))
}

fn check(args: &[&str]) -> (i32, String, String) {
    let o = Command::new(env!("CARGO_BIN_EXE_cinder-scan")).arg("check").args(args).output().unwrap();
    (o.status.code().unwrap_or(-1), String::from_utf8(o.stdout).unwrap(), String::from_utf8(o.stderr).unwrap())
}

/// A clean build: exit 0, every required symbol found, nothing moved against its own golden map,
/// and the map --out writes is the golden map byte for byte (the one `scan` writes).
#[test]
#[ignore = "needs Phoenix binaries: CINDER_GOLDEN_BINS"]
fn a_clean_build_exits_0_and_matches_its_map() {
    for bin in bins() {
        let (b, map) = (bin.to_str().unwrap(), golden(&bin));
        let out = std::env::temp_dir().join(format!("cinder-check-{}.json", std::process::id()));
        let (code, stdout, stderr) = check(&[b, "--json", "--baseline", map.to_str().unwrap(), "--out", out.to_str().unwrap()]);
        assert_eq!(code, 0, "{b}: {stderr}");
        let written = std::fs::read(&out).unwrap();
        let _ = std::fs::remove_file(&out);
        assert!(written == std::fs::read(&map).unwrap(), "{b}: --out differs from {}", map.display());
        let j: Value = serde_json::from_str(&stdout).unwrap();
        assert_eq!(j["ok"], Value::Bool(true));
        assert_eq!(j["summary"]["required"], j["summary"]["required_found"]);
        let base = &j["baseline"];
        for k in ["moved", "appeared", "vanished"] { assert_eq!(base["symbols"][k], serde_json::json!([]), "{b}: {k}"); }
        for k in ["changed", "appeared", "vanished"] { assert_eq!(base["fields"][k], serde_json::json!([]), "{b}: fields {k}"); }
        let golden: Value = serde_json::from_slice(&std::fs::read(&map).unwrap()).unwrap();
        assert_eq!(base["symbols"]["unchanged"].as_u64().unwrap() as usize, golden["symbols"].as_object().unwrap().len());
        // the text report ends in the summary
        let (code, text, _) = check(&[b, "--threads", "2"]);
        assert_eq!(code, 0);
        let last = text.lines().last().unwrap();
        assert_eq!(last, j["summary"]["text"].as_str().unwrap());
        eprintln!("{b}: {last}");
    }
}

/// A copy with `"READY"` overwritten (as tests/mutate.py does): the gateway finders, required,
/// miss. Exit 1, and the report names them.
#[test]
#[ignore = "needs Phoenix binaries: CINDER_GOLDEN_BINS"]
fn a_build_missing_a_required_symbol_exits_1() {
    for bin in bins().into_iter().take(1) {
        let mut data = std::fs::read(&bin).unwrap();
        let needle = b"\"READY\"";
        let hits: Vec<usize> = memchr::memmem::find_iter(&data, needle).collect();
        assert!(!hits.is_empty());
        for h in hits { data[h..h + needle.len()].fill(b'#'); }
        let path = std::env::temp_dir().join(format!("cinder-check-mutant-{}", std::process::id()));
        std::fs::write(&path, &data).unwrap();
        drop(data);
        let (code, text, stderr) = check(&[path.to_str().unwrap()]);
        let _ = std::fs::remove_file(&path);
        assert_eq!(code, 1, "{stderr}");
        assert!(text.contains("  MISSING  -           required  gateway_peek: "), "{text}");
        let last = text.lines().last().unwrap();
        assert!(!last.starts_with("17 of 17"), "{last}");
        eprintln!("mutant of {}: {last}", bin.display());
        for l in text.lines().filter(|l| l.contains("MISSING")).take(3) { eprintln!("  {l}"); }
    }
}

/// cinder-scan's map is compared with them byte for byte, so a checkout on Windows must not give them CRLF
/// (.gitattributes).
#[test]
fn the_reference_maps_have_the_line_ends_that_a_scan_writes() {
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden");
    let maps: Vec<PathBuf> = std::fs::read_dir(folder).unwrap().map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|x| x == "json")).collect();
    assert!(maps.len() >= 4, "{maps:?}");
    for map in maps { assert!(!std::fs::read(&map).unwrap().contains(&b'\r'), "{} has CRLF", map.display()); }
}

/// Not checked: exit 2, not 1 (a missing symbol) nor 0.
#[test]
fn what_cannot_be_checked_exits_2() {
    let (code, _, err) = check(&["/nonexistent/discord-phoenix"]);
    assert_eq!(code, 2, "{err}");
    let (code, _, err) = check(&[env!("CARGO_MANIFEST_DIR"), "--baseline", "/nonexistent.json"]);
    assert_eq!(code, 2, "{err}");
    let (code, _, err) = check(&["a", "b"]);
    assert_eq!(code, 2, "{err}");
    let (code, _, err) = check(&["a", "--nope"]);
    assert_eq!(code, 2, "{err}");
    let readme = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/README.md");
    let (code, _, err) = check(&[readme.to_str().unwrap()]);
    assert_eq!(code, 2, "{err}");
    assert!(err.contains("not an x86-64 ELF64"), "{err}");
}
