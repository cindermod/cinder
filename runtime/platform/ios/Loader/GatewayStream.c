#include "GatewayStream.h"
#include <stdlib.h>
#include "zstd.h"

// The most a stream may ask to keep in memory: 16 MB. Compressing at level 19 needs 8 MB.
enum { kWindowLog = 24 };

struct CinderGatewayStream { ZSTD_DCtx *zstd; size_t largest; };

CinderGatewayStream *CinderGatewayStreamNew(size_t largest) {
    CinderGatewayStream *s = malloc(sizeof *s);
    if (!s) return NULL;
    s->largest = largest;
    s->zstd = ZSTD_createDCtx();
    if (s->zstd && !ZSTD_isError(ZSTD_DCtx_setParameter(s->zstd, ZSTD_d_windowLogMax, kWindowLog))) return s;
    CinderGatewayStreamFree(s);
    return NULL;
}

bool CinderGatewayStreamRead(CinderGatewayStream *s, const void *data, size_t length, CinderBuffer *out) {
    out->length = 0;
    ZSTD_inBuffer in = {data, length, 0};
    for (;;) {
        // One byte more than allowed, to see that there is more.
        size_t limit = s->largest + 1, room = out->capacity > limit ? limit : out->capacity;
        if (out->length == room) {
            size_t more = room < (64 << 10) ? 64 << 10 : room * 2;
            if (more > limit) more = limit;
            if (!CinderBufferReserve(out, more)) return false;
            room = more;
        }
        size_t read = in.pos, wrote = out->length;
        ZSTD_outBuffer to = {out->data, room, wrote};
        if (ZSTD_isError(ZSTD_decompressStream(s->zstd, &to, &in))) return false;
        out->length = to.pos;
        if (out->length > s->largest) return false;
        // With room left over, zstd has given everything it has.
        if (in.pos == in.size && (to.pos < to.size || to.pos == wrote)) return true;
        if (in.pos == read && to.pos == wrote) return false;
    }
}

void CinderGatewayStreamFree(CinderGatewayStream *s) {
    if (!s) return;
    ZSTD_freeDCtx(s->zstd);
    free(s);
}
