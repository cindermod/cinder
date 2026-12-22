// The gateway's decoder and filter without a phone. runtime/test/gateway_filter_test.mjs builds it.
//   gateway_tool filter             each line of the input through the filter; one line out: "<result> <json>"
//   gateway_tool fuzz <seed> <n>    n broken streams and messages made from the input's lines (needs zstd)
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "GatewayFilter.h"
#ifdef CINDER_ZSTD
#include "GatewayStream.h"
#include "zstd.h"
#endif

typedef struct { char mine[256], ids[4096][64], name[32]; int count; } Sessions;
static bool wanted(void *context, int event) { (void)context; (void)event; return true; }
static void ready(void *context, const char *id, size_t n) { snprintf(((Sessions *)context)->mine, 256, "%.*s", id ? (int)n : 1, id ? id : "\n"); }
static const char *session(void *context, const char *id, size_t n) {
    Sessions *s = context;
    char text[64];
    snprintf(text, sizeof text, "%.*s", (int)n, id);
    if (!strcmp(text, "all")) return "all";
    if (!strcmp(text, s->mine)) return "this-device";
    int i = 0;
    while (i < s->count && strcmp(s->ids[i], text)) i++;
    if (i == s->count && s->count < 4096) strcpy(s->ids[s->count++], text);
    snprintf(s->name, sizeof s->name, "other-device-%d", i + 1);
    return s->name;
}
static Sessions sessions;
static const CinderGatewayAsk ask = {&sessions, wanted, ready, session};

#ifdef CINDER_ZSTD
static uint64_t seed;
static uint32_t next(uint32_t below) {
    seed = seed * 6364136223846793005ull + 1442695040888963407ull;
    return (uint32_t)(seed >> 33) % below;
}
static void spoil(char *data, size_t *length) {
    if (!*length) return;
    switch (next(4)) {
        case 0: *length = next((uint32_t)*length); break;
        case 1: for (int i = next(8) + 1; i--;) data[next((uint32_t)*length)] ^= (char)(1 << next(8)); break;
        case 2: for (int i = next(8) + 1; i--;) data[next((uint32_t)*length)] = (char)next(256); break;
        default: { size_t at = next((uint32_t)*length), n = next((uint32_t)(*length - at)) + 1; memmove(data + at, data + at + n - 1, *length - at - n + 1); *length -= n - 1; }
    }
}
// The input goes to a heap block of exactly its size, so that ASan sees a read past the end.
static void *exact(const void *data, size_t n) { void *copy = malloc(n ? n : 1); memcpy(copy, data, n); return copy; }

static int fuzz(char **lines, int count, int rounds) {
    CinderBuffer text = {0}, out = {0};
    long broken = 0, passed = 0;
    const size_t largest = 1 << 20;
    for (int round = 0; round < rounds; round++) {
        ZSTD_CCtx *pack = ZSTD_createCCtx();
        ZSTD_CCtx_setParameter(pack, ZSTD_c_compressionLevel, 1 + (int)next(6));
        CinderGatewayStream *stream = CinderGatewayStreamNew(largest);
        for (int message = 0, n = 1 + (int)next(6); message < n; message++) {
            const char *line = lines[next((uint32_t)count)];
            char *json = strdup(line);
            size_t length = strlen(json);
            int where = (int)next(3);  // 0: the message, 1: the packed bytes, 2: neither
            if (where == 0) spoil(json, &length);
            size_t room = ZSTD_compressBound(length) + 1024;
            char *packed = malloc(room);
            ZSTD_inBuffer in = {json, length, 0};
            ZSTD_outBuffer to = {packed, room, 0};
            if (ZSTD_compressStream2(pack, &to, &in, ZSTD_e_flush)) abort();
            size_t size = to.pos;
            if (where == 1) spoil(packed, &size);
            char *input = exact(packed, size);
            bool good = CinderGatewayStreamRead(stream, input, size, &text);
            if (text.length > largest) abort();
            free(input);
            free(packed);
            free(json);
            if (!good) { broken++; break; }
            int event;
            char *exactly = exact(text.data ? text.data : "", text.length);
            CinderGatewayResult result = CinderFilterGateway(exactly, text.length, &ask, &out, &event);
            free(exactly);
            if (result == CinderGatewayPassed) passed++;
            if (result == CinderGatewayBroken) { broken++; break; }
        }
        CinderGatewayStreamFree(stream);
        ZSTD_freeCCtx(pack);
    }
    free(text.data);
    free(out.data);
    printf("%d rounds, %ld broken, %ld passed\n", rounds, broken, passed);
    return broken && passed ? 0 : 1;
}
#endif

int main(int argc, char **argv) {
    size_t used = 0, room = 1 << 20;
    char *input = malloc(room);
    for (size_t n; (n = fread(input + used, 1, room - used - 1, stdin)); ) if ((used += n) + 1 >= room) input = realloc(input, room *= 2);
    input[used] = 0;
    char **lines = malloc(sizeof *lines);
    int count = 0;
    for (char *line = strtok(input, "\n"); line; line = strtok(NULL, "\n")) { lines = realloc(lines, sizeof *lines * (size_t)(count + 1)); lines[count++] = line; }
    int code = 2;
    if (argc == 2 && !strcmp(argv[1], "filter")) {
        CinderBuffer out = {0};
        for (int i = 0; i < count; i++) {
            int event;
            CinderGatewayResult result = CinderFilterGateway(lines[i], strlen(lines[i]), &ask, &out, &event);
            printf("%d %.*s\n", result, result == CinderGatewayPassed ? (int)out.length : 0, out.data ? out.data : "");
        }
        free(out.data);
        code = 0;
    }
#ifdef CINDER_ZSTD
    if (argc == 4 && !strcmp(argv[1], "fuzz")) { seed = strtoull(argv[2], NULL, 10); code = fuzz(lines, count, atoi(argv[3])); }
#endif
    free(lines);
    free(input);
    return code;
}
