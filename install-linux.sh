#!/bin/sh
# Cinder for Linux: checks what the build needs, builds the runtime and installs it for this user.
# Run it again (or `cinder --update`) to update. Options go to `patcher/linux.py --install`:
#   ./install-linux.sh                         install (self-contained, in ~/.local/share/cinder)
#   ./install-linux.sh --phoenix ~/Applications/discord-phoenix
#   ./install-linux.sh --dev                   load the checkout's build directly (for development)
# Uninstall: cinder --uninstall (keeps settings) or cinder --purge.
set -eu
cd "$(dirname "$0")"

say() { printf 'cinder: %s\n' "$*" >&2; }

# Package names per package manager for: compiler, node, npm, python, cargo (the scanner), git: the
# names of patcher/linux.py PKGS (patcher/tests/test_pkg_hints.py compares them; this script runs before
# any Python). No cargo on apt: Debian and Ubuntu LTS ship a Rust older than the scanner needs (rustup).
pkgs_for() {
    if command -v apt-get >/dev/null 2>&1; then echo "sudo apt install g++ nodejs npm python3 git"
    elif command -v pacman >/dev/null 2>&1; then echo "sudo pacman -S --needed gcc nodejs npm python rust git"
    elif command -v dnf >/dev/null 2>&1; then echo "sudo dnf install gcc-c++ nodejs npm python3 cargo git"
    elif command -v zypper >/dev/null 2>&1; then echo "sudo zypper install gcc-c++ nodejs npm python3 cargo git"
    else echo ""; fi
}

[ "$(uname -m)" = x86_64 ] || { say "Discord's Linux client is x86-64 only (this is $(uname -m))"; exit 1; }

missing=""
command -v g++ >/dev/null 2>&1 || command -v c++ >/dev/null 2>&1 || missing="$missing g++"
command -v gcc >/dev/null 2>&1 || missing="$missing gcc"
command -v node >/dev/null 2>&1 || missing="$missing node"
command -v npm >/dev/null 2>&1 || missing="$missing npm"
command -v python3 >/dev/null 2>&1 || missing="$missing python3"
command -v git >/dev/null 2>&1 || missing="$missing git"
command -v cargo >/dev/null 2>&1 || missing="$missing cargo"
if command -v python3 >/dev/null 2>&1; then
    python3 -c 'import sys; sys.exit(sys.version_info < (3, 9))' || missing="$missing python3>=3.9"
fi
if [ -n "$missing" ]; then
    say "missing:$missing"
    hint=$(pkgs_for)
    [ -n "$hint" ] && say "install them with: $hint" || say "install them with your distribution's package manager"
    case "$missing $hint" in
        *cargo*"apt install"*) say "and Rust 1.85 or newer (apt's is older): https://rustup.rs" ;;
    esac
    exit 1
fi
if command -v node >/dev/null 2>&1; then
    major=$(node -p 'process.versions.node.split(".")[0]')
    [ "$major" -ge 18 ] || { say "node $major is too old (18 or newer needed for the plugin bundler)"; exit 1; }
fi
# The scanner (scanner/Cargo.toml rust-version). Older distributions ship an older Rust: rustup has a current one.
rust=$(rustc --version 2>/dev/null | awk '{ split($2, v, "."); print v[1] "." v[2], (v[1] > 1 || (v[1] == 1 && v[2] >= 85)) }')
case $rust in
    *" 1") ;;
    *) say "Rust ${rust% *} is too old for the scanner (1.85 or newer): install a current one with https://rustup.rs"; exit 1 ;;
esac

# Third-party sources (MinHook, QuickJS, JSON) are git submodules.
if [ ! -f runtime/third_party/quickjs/quickjs.c ]; then
    if [ -e .git ]; then
        say "fetching third-party sources (git submodules)"
        git submodule update --init --recursive
    else
        say "runtime/third_party is empty and this is not a git checkout: clone with --recursive"
        exit 1
    fi
fi

say "building the runtime"
JOBS=${JOBS:-$(nproc 2>/dev/null || echo 2)} sh runtime/build.sh

say "building the scanner"
cargo build --release --locked --manifest-path scanner/Cargo.toml

say "installing"
python3 patcher/linux.py --install "$@"
