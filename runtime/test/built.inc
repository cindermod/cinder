# Sourced by the test scripts that link the objects of the last Linux build, from that runtime/ folder.
#   BUILT_OBJS   the objects libcinder.so was linked from (out/obj may hold others)
[ -f out/obj/link ] && [ -f out/libcinder.so ] || { echo "run the runtime build first ($PWD/out/libcinder.so is missing)" >&2; exit 2; }
BUILT_OBJS=$(tr ' ' '\n' <out/obj/link | grep '\.o$')
