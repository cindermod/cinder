#!/bin/sh
# Builds the release runtime/out/libcinder.so so that it loads wherever Phoenix runs: JS is
# bundled here (node), the C/C++ is compiled in Ubuntu 22.04 (glibc 2.35, g++ 11.4), Phoenix's own
# floor, and the result is checked with check_linux_abi.py. A plain ./build.sh on a newer distro
# binds symbols to that distro's glibc, and older systems then refuse to load the lib.
# The debug data, nine tenths of a build, goes into runtime/out/libcinder.so.debug: it is kept with the
# release to read the addresses in crash reports (docs/building.md), and users don't download it.
# Needs docker (or DOCKER=podman), node + npm and python3 (in a git checkout: the version).
#   sh runtime/tools/build_linux_release.sh
#   CINDER_SKIP_JS=1 sh ...   take the JS bundle already in out/gen (bundled on another machine)
set -eu
cd "$(dirname "$0")/.."
DOCKER=${DOCKER:-docker}
# The image by its content, not only its name: a build next month starts from the same one. A newer one is a change of
# this line: docker buildx imagetools inspect ubuntu:22.04
IMAGE=${CINDER_BUILD_IMAGE:-ubuntu:22.04@sha256:f8094bc50f643efc04935a4bc01e4050c7e117cfaefc6653c8215aa876f7762f}

[ -f third_party/quickjs/quickjs.c ] || { echo "run: git submodule update --init" >&2; exit 1; }
if [ "${CINDER_SKIP_JS:-}" = 1 ]; then
  [ -f out/gen/js_bundle.cpp ] || { echo "CINDER_SKIP_JS=1 but out/gen/js_bundle.cpp is missing" >&2; exit 1; }
else
  [ -d tools/node_modules/esbuild ] && [ -d tools/node_modules/sucrase ] && [ -d tools/node_modules/fflate ] || (cd tools && npm install --silent)
  node tools/build_plugins.mjs
  python3 tools/embed_js.py
fi
# The QuickJS commit, written here: the container's copy has no git to read it from.
python3 tools/qjs_stamp.py header out/gen/qjs_commit.h

# The container builds in its own copy (/work), so the host's out/obj and out/qjs (host compiler)
# are neither reused nor overwritten; only libcinder.so and its debug data come back.
"$DOCKER" run --rm -v "$PWD:/src:ro" -v "$PWD/out:/dst" "$IMAGE" sh -euc '
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq >/dev/null
  apt-get install -y -qq --no-install-recommends g++ gcc make python3 >/dev/null
  mkdir -p /work/out
  cd /src
  tar --exclude=./out --exclude=./tools/node_modules -cf - . | tar -C /work -xf -
  cp -r out/gen /work/out/gen
  cd /work
  CINDER_SKIP_JS=1 JOBS=$(nproc) sh build.sh
  cd out
  objcopy --only-keep-debug --compress-debug-sections=zlib libcinder.so libcinder.so.debug
  objcopy --strip-debug --add-gnu-debuglink=libcinder.so.debug libcinder.so
  # The debug file knows where a function of the finished library is from
  at=$(nm -D libcinder.so | sed -n "s/ T vp_init$//p")
  addr2line -e libcinder.so.debug "0x$at" | grep "core/vpcore\.cpp:[0-9]"
  # It starts in a stand-in for Phoenix, with every plugin and with an "ö" in its folders: this compiler is older than
  # that of the other checks, and can do less with such paths
  sh ../test/linux_start_test.sh >start.log 2>&1 || { cat start.log; exit 1; }
  tail -1 start.log
  for f in libcinder.so libcinder.so.debug; do
    cp $f /dst/$f.release
    chown "'"$(id -u):$(id -g)"'" /dst/$f.release
  done'
for f in libcinder.so libcinder.so.debug; do mv out/$f.release out/$f; done
python3 tools/check_linux_abi.py out/libcinder.so
