//! Puts a checksum of this source into the program (`cinder-scan --version`), so that the tools that make patch
//! maps can tell a cinder-scan that was built from other finders. tools/mapplatforms.py scanner_source() works
//! out the same checksum: Cargo.lock and every .rs file in src/, by name, with LF line endings.
use sha2::{Digest, Sha256};
use std::path::Path;

fn sources(folder: &Path, name: &str, out: &mut Vec<(String, Vec<u8>)>) -> std::io::Result<()> {
    for entry in std::fs::read_dir(folder)? {
        let entry = entry?;
        let (path, name) = (entry.path(), format!("{name}/{}", entry.file_name().to_string_lossy()));
        if path.is_dir() {
            sources(&path, &name, out)?;
        } else if name.ends_with(".rs") {
            out.push((name, std::fs::read(&path)?));
        }
    }
    Ok(())
}

fn main() -> std::io::Result<()> {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=Cargo.lock");
    println!("cargo:rerun-if-changed=src");
    let mut files = vec![("Cargo.lock".to_string(), std::fs::read("Cargo.lock")?)];
    sources(Path::new("src"), "src", &mut files)?;
    files.sort();
    let mut h = Sha256::new();
    for (name, data) in files {
        let mut text = Vec::with_capacity(data.len());
        for (i, b) in data.iter().enumerate() {
            if !(*b == b'\r' && data.get(i + 1) == Some(&b'\n')) { text.push(*b); }
        }
        h.update(format!("{name}\0{}\0", text.len()));
        h.update(&text);
    }
    let hex: String = h.finalize().iter().map(|b| format!("{b:02x}")).collect();
    println!("cargo:rustc-env=CINDER_SCAN_SOURCE={hex}");
    Ok(())
}
