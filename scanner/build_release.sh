#!/bin/sh
# Builds the release cinder-scan: one statically linked x86-64 binary (musl, in an Alpine
# container), so it runs on any x86-64 Linux whatever its glibc, with nothing to install.
# Needs docker (or DOCKER=podman). Writes scanner/out/cinder-scan.
#   sh scanner/build_release.sh
set -eu
cd "$(dirname "$0")"
DOCKER=${DOCKER:-docker}
# By its content too, so the Rust version is a decision and not the day's newest. For a newer one:
# docker buildx imagetools inspect rust:1-alpine
IMAGE=${CINDER_SCAN_IMAGE:-rust:1-alpine@sha256:1906bb6dd3d6de828a5b0707f06fb35c1f1de4e79c3bceb0193df54e7caa6d32}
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
