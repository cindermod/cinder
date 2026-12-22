#pragma once
#include <stdbool.h>
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif
/// Bytes that grow up to a limit. Start with {0}, and free `data` at the end.
typedef struct { char *data; size_t length, capacity; } CinderBuffer;
bool CinderBufferReserve(CinderBuffer *buffer, size_t capacity);

/// What an event in runtime/host/gateway.json is called, by its place in the list, or NULL.
const char *CinderGatewayEventName(int event);

/// How the filter asks about sessions. `context` is passed on.
typedef struct {
    void *context;
    /// Whether anyone wants this event now.
    bool (*wanted)(void *context, int event);
    /// READY names this device's session, or none (NULL). Called before anything else of that event,
    /// wanted or not.
    void (*ready)(void *context, const char *id, size_t length);
    /// What plugins get for a session id. Plain ASCII without quotes. Valid until the next call.
    const char *(*session)(void *context, const char *id, size_t length);
} CinderGatewayAsk;

typedef enum {
    CinderGatewayPassed,   ///< `out` has the event's `d`, with the fields gateway.json names and no others
    CinderGatewaySkipped,  ///< not an event, not one in the list, or not wanted
    CinderGatewayBroken,   ///< not JSON as Discord sends it
} CinderGatewayResult;

/// The same as makeFilter in runtime/host/gateway.mjs, for one gateway message as text. It makes no
/// objects of the message, which can be more than 10 MB. `out` is emptied first. `event` is its place in
/// the list, or CinderGatewayResumed when Discord continued an earlier connection, or -1.
enum { CinderGatewayResumed = -2 };
CinderGatewayResult CinderFilterGateway(const char *json, size_t length, const CinderGatewayAsk *ask, CinderBuffer *out, int *event);

/// The same for messages as Discord's API returns them: one, or a list. `out` has the same with the fields
/// a message has in gateway.json.
CinderGatewayResult CinderFilterMessages(const char *json, size_t length, CinderBuffer *out);
#ifdef __cplusplus
}
#endif
