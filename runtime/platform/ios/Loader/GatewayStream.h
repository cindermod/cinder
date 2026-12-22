#pragma once
#include "GatewayFilter.h"

#ifdef __cplusplus
extern "C" {
#endif
/// Unpacks one gateway connection (compress=zstd-stream): one continuous Zstandard stream, with one
/// message in each frame of the socket. It has to see every frame from the first one on.
typedef struct CinderGatewayStream CinderGatewayStream;

/// largest: the most bytes one message may unpack to. NULL when there is no memory.
CinderGatewayStream *CinderGatewayStreamNew(size_t largest);
/// Unpacks the message in `data` into `out`, which is emptied first. false: the data is broken or too
/// big, and the stream can't go on.
bool CinderGatewayStreamRead(CinderGatewayStream *stream, const void *data, size_t length, CinderBuffer *out);
/// How much memory the stream asked for, as a power of two. 0 before the first message.
int CinderGatewayStreamWindow(const CinderGatewayStream *stream);
void CinderGatewayStreamFree(CinderGatewayStream *stream);
#ifdef __cplusplus
}
#endif
