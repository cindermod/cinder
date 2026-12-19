# Sourced by the C++ test scripts (test/*.sh), from runtime/. CINDER_SANITIZE=address, undefined or
# address,undefined compiles the test with GCC's sanitizers, as build.sh does the runtime, and any
# report fails the test (ASan stops at its first error; UBSan's are made fatal; LeakSanitizer, part
# of ASan, fails the test at exit on a leak). Empty: a plain build.
#   SAN_FLAGS    compile and link flags
#   SAN_PRELOAD  "libasan path:" when address is on, for a test that LD_PRELOADs a library into a
#                program: ASan's runtime must come first (patcher/linux.py's launcher does the same)
# qjs_smoke links the QuickJS objects of the last runtime build, so without CINDER_SANITIZE it
# takes that build's setting (out/sanitize, written by build.sh).
SAN_FLAGS=""
SAN_PRELOAD=""
if [ -n "${CINDER_SANITIZE:-}" ]; then
  SAN_FLAGS="-fsanitize=$CINDER_SANITIZE -fno-omit-frame-pointer -fno-sanitize-recover=all"
  export UBSAN_OPTIONS="${UBSAN_OPTIONS:-print_stacktrace=1}"
  case ",$CINDER_SANITIZE," in
    *,address,*) SAN_PRELOAD="$(${CXX:-g++} -print-file-name=libasan.so):" ;;
  esac
fi
