#!/bin/sh
# Builds the release cinder-scan: one statically linked x86-64 binary (musl, in an Alpine
# container), so it runs on any x86-64 Linux whatever its glibc, with nothing to install.
# Needs docker (or DOCKER=podman). Writes scanner/out/cinder-scan.
#   sh scanner/build_release.sh
set -eu
cd "$(dirname "$0")"
DOCKER=${DOCKER:-docker}
IMAGE=${CINDER_SCAN_IMAGE:-rust:1-alpine}
mkdir -p out
# Built in the container's own copy, so the host's target/ is neither reused nor overwritten.
"$DOCKER" run --rm -v "$PWD:/src:ro" -v "$PWD/out:/dst" "$IMAGE" sh -euc '
  apk add --no-cache -q musl-dev gcc g++ make >/dev/null
  mkdir -p /work && cd /src && tar --exclude=./target --exclude=./out -cf - . | tar -C /work -xf -
  cd /work
  cargo build --release --locked --target x86_64-unknown-linux-musl -q
  target/x86_64-unknown-linux-musl/release/cinder-scan --version   # it runs
  cp target/x86_64-unknown-linux-musl/release/cinder-scan /dst/cinder-scan
  chown "'"$(id -u):$(id -g)"'" /dst/cinder-scan'
# Static: no interpreter, no shared libraries.
if file out/cinder-scan | grep -q "dynamically linked"; then
  echo "out/cinder-scan is dynamically linked" >&2
  exit 1
fi
file out/cinder-scan
