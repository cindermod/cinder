#include "GatewayFilter.h"
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

// kShapes, kEvents and kEventCount, made by bundle.mjs from runtime/host/gateway.json.
enum { kNoShape = -1, kSessionId = -2 };
typedef struct { const char *name; uint8_t length; bool plain; int16_t shape; } Field;
typedef struct { const Field *fields; int count; } Shape;
typedef struct { const char *name; int16_t shape; } Event;
#include "GatewayFields.h"

enum { kDepth = 40, kSkipDepth = 200 };   // kDepth is DEPTH in gateway.mjs
static const size_t kMostOutput = 96 << 20;

typedef struct {
    const char *at, *end;
    const CinderGatewayAsk *ask;
    CinderBuffer *out;
    bool broken;
} Scan;

bool CinderBufferReserve(CinderBuffer *b, size_t capacity) {
    if (capacity <= b->capacity) return true;
    char *data = realloc(b->data, capacity);
    if (!data) return false;
    b->data = data;
    b->capacity = capacity;
    return true;
}

const char *CinderGatewayEventName(int event) { return event >= 0 && event < kEventCount ? kEvents[event].name : NULL; }

static bool fail(Scan *s) {
    s->broken = true;
    s->at = s->end;
    return false;
}

static void put(Scan *s, const char *text, size_t length) {
    CinderBuffer *b = s->out;
    if (length > kMostOutput - b->length) { fail(s); return; }
    size_t need = b->length + length;
    if (need > b->capacity) {
        size_t more = b->capacity < 4096 ? 4096 : b->capacity * 2;
        if (!CinderBufferReserve(b, more > need ? more : need)) { fail(s); return; }
    }
    memcpy(b->data + b->length, text, length);
    b->length = need;
}

static void space(Scan *s) {
    while (s->at < s->end && (*s->at == ' ' || *s->at == '\n' || *s->at == '\r' || *s->at == '\t')) s->at++;
}

// The next character that isn't space. 0 at the end.
static char peek(Scan *s) {
    space(s);
    return s->at < s->end ? *s->at : 0;
}

static bool take(Scan *s, char c) {
    if (peek(s) != c) return false;
    s->at++;
    return true;
}

static bool isHex(char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'); }
static bool isDigit(char c) { return c >= '0' && c <= '9'; }

// A string, without its quotes and as it is written. A name with an escape in it matches nothing.
static bool string(Scan *s, const char **text, size_t *length) {
    if (!take(s, '"')) return fail(s);
    const char *start = s->at;
    while (s->at < s->end) {
        unsigned char c = (unsigned char)*s->at++;
        if (c == '"') {
            *text = start;
            *length = (size_t)(s->at - 1 - start);
            return true;
        }
        if (c < 0x20) return fail(s);
        if (c != '\\') continue;
        if (s->at >= s->end) break;
        char e = *s->at++;
        if (e == 'u') {
            if (s->end - s->at < 4) break;
            for (int i = 0; i < 4; i++) if (!isHex(*s->at++)) return fail(s);
        } else if (!e || !strchr("\"\\/bfnrt", e)) return fail(s);
    }
    return fail(s);
}

static bool digits(Scan *s) {
    const char *start = s->at;
    while (s->at < s->end && isDigit(*s->at)) s->at++;
    return s->at > start;
}

// A number, true, false or null.
static bool word(Scan *s) {
    static const char *const words[] = {"true", "false", "null"};
    for (int i = 0; i < 3; i++) {
        size_t n = strlen(words[i]);
        if ((size_t)(s->end - s->at) >= n && !memcmp(s->at, words[i], n)) { s->at += n; return true; }
    }
    if (s->at < s->end && *s->at == '-') s->at++;
    if (s->at < s->end && *s->at == '0') s->at++;
    else if (!digits(s)) return fail(s);
    if (s->at < s->end && *s->at == '.') { s->at++; if (!digits(s)) return fail(s); }
    if (s->at < s->end && (*s->at == 'e' || *s->at == 'E')) {
        s->at++;
        if (s->at < s->end && (*s->at == '+' || *s->at == '-')) s->at++;
        if (!digits(s)) return fail(s);
    }
    return true;
}

static bool plain(Scan *s) {
    const char *text;
    size_t length;
    return peek(s) == '"' ? string(s, &text, &length) : word(s);
}

static bool skip(Scan *s, int depth) {
    char open = peek(s);
    if (open != '{' && open != '[') return plain(s);
    if (depth >= kSkipDepth) return fail(s);
    char close = open == '{' ? '}' : ']';
    s->at++;
    if (take(s, close)) return true;
    do {
        const char *text;
        size_t length;
        if (open == '{' && (!string(s, &text, &length) || !take(s, ':'))) return fail(s);
        if (!skip(s, depth + 1)) return false;
    } while (take(s, ','));
    return take(s, close) || fail(s);
}

static const Field *find(const Shape *shape, const char *name, size_t length) {
    for (int i = 0; i < shape->count; i++)
        if (shape->fields[i].length == length && !memcmp(shape->fields[i].name, name, length)) return &shape->fields[i];
    return NULL;
}

// Copies the value to `out`, or reads past it and returns false when nothing of it may be seen.
// allowPlain: it may be a value. shape: the fields when it is an object.
static bool copy(Scan *s, bool allowPlain, int shape, int depth) {
    char c = peek(s);
    if (depth > kDepth) { skip(s, depth); return false; }
    if (c == '[') {
        s->at++;
        put(s, "[", 1);
        if (!take(s, ']')) {
            bool more = false;
            do {
                if (more) put(s, ",", 1);
                more = true;
                if (!copy(s, allowPlain, shape, depth + 1)) put(s, "null", 4);
            } while (!s->broken && take(s, ','));
            if (!take(s, ']')) return fail(s);
        }
        put(s, "]", 1);
        return !s->broken;
    }
    if (c == '{') {
        if (shape < 0) { skip(s, depth); return false; }
        s->at++;
        put(s, "{", 1);
        bool more = false;
        if (!take(s, '}')) {
            do {
                const char *name, *id;
                size_t length, idLength, before = s->out->length;
                if (!string(s, &name, &length) || !take(s, ':')) return fail(s);
                const Field *f = find(&kShapes[shape], name, length);
                if (!f) { if (!skip(s, depth + 1)) return false; continue; }
                if (more) put(s, ",", 1);
                put(s, "\"", 1);
                put(s, f->name, f->length);
                put(s, "\":", 2);
                bool copied;
                if (f->shape == kSessionId) {
                    if ((copied = peek(s) == '"')) {
                        if (!string(s, &id, &idLength)) return false;
                        const char *alias = s->ask->session(s->ask->context, id, idLength);
                        put(s, "\"", 1);
                        put(s, alias, strlen(alias));
                        put(s, "\"", 1);
                    } else skip(s, depth + 1);
                } else copied = copy(s, f->plain, f->shape, depth + 1);
                if (s->broken) return false;
                if (copied) more = true; else s->out->length = before;
            } while (take(s, ','));
            if (!take(s, '}')) return fail(s);
        }
        put(s, "}", 1);
        return !s->broken;
    }
    const char *start = s->at;
    if (!plain(s)) return false;
    if (!allowPlain && c != 'n') return false;
    put(s, start, (size_t)(s->at - start));
    return !s->broken;
}

CinderGatewayResult CinderFilterGateway(const char *json, size_t length, const CinderGatewayAsk *ask, CinderBuffer *out, int *event) {
    out->length = 0;
    *event = -1;
    Scan s = {json, json + length, ask, out, false};
    const char *type = NULL, *op = NULL, *d = NULL, *dEnd = NULL;
    size_t typeLength = 0, opLength = 0;
    if (!take(&s, '{')) return CinderGatewayBroken;
    if (!take(&s, '}')) {
        do {
            const char *name;
            size_t n;
            if (!string(&s, &name, &n) || !take(&s, ':')) return CinderGatewayBroken;
            char c = peek(&s);
            const char *start = s.at;
            if (n == 1 && *name == 't' && c == '"') { if (!string(&s, &type, &typeLength)) return CinderGatewayBroken; continue; }
            if (!skip(&s, 1)) return CinderGatewayBroken;
            if (n == 1 && *name == 'd') { d = start; dEnd = s.at; }
            if (n == 2 && !memcmp(name, "op", 2)) { op = start; opLength = (size_t)(s.at - start); }
        } while (take(&s, ','));
        if (!take(&s, '}')) return CinderGatewayBroken;
    }
    if (peek(&s) || s.at != s.end) return CinderGatewayBroken;
    if (!type || !d || !op || opLength != 1 || *op != '0') return CinderGatewaySkipped;
    if (typeLength == 7 && !memcmp(type, "RESUMED", 7)) *event = CinderGatewayResumed;

    int found = -1;
    for (int i = 0; i < kEventCount && found < 0; i++)
        if (strlen(kEvents[i].name) == typeLength && !memcmp(kEvents[i].name, type, typeLength)) found = i;
    if (found < 0) return CinderGatewaySkipped;
    *event = found;
    if (!strcmp(kEvents[found].name, "READY")) {
        const char *mine = NULL;
        size_t mineLength = 0;
        Scan r = {d + 1, dEnd, ask, out, false};
        if (*d == '{' && !take(&r, '}')) do {
            const char *name;
            size_t n;
            if (!string(&r, &name, &n) || !take(&r, ':')) return CinderGatewayBroken;
            if (n != 10 || memcmp(name, "session_id", 10)) { skip(&r, 2); continue; }
            mine = NULL;
            mineLength = 0;
            if (peek(&r) == '"') string(&r, &mine, &mineLength); else skip(&r, 2);
        } while (take(&r, ','));
        if (r.broken) return CinderGatewayBroken;
        ask->ready(ask->context, mine, mineLength);
    }
    if (!ask->wanted(ask->context, found)) return CinderGatewaySkipped;
    Scan c = {d, dEnd, ask, out, false};
    bool copied = copy(&c, false, kEvents[found].shape, 0);
    if (c.broken) return CinderGatewayBroken;
    return copied ? CinderGatewayPassed : CinderGatewaySkipped;
}

// A message has no sessions in it.
static const char *noSession(void *context, const char *id, size_t length) {
    (void)context; (void)id; (void)length;
    return "other-device";
}

CinderGatewayResult CinderFilterMessages(const char *json, size_t length, CinderBuffer *out) {
    static const CinderGatewayAsk ask = {.session = noSession};
    out->length = 0;
    Scan s = {json, json + length, &ask, out, false};
    bool copied = copy(&s, false, kMessageShape, 0);
    if (s.broken || peek(&s) || s.at != s.end) return CinderGatewayBroken;
    return copied ? CinderGatewayPassed : CinderGatewaySkipped;
}
