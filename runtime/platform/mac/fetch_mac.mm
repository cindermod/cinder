// fetch() for plugins on macOS: NSURLSession, independent of Phoenix's HTTP stack (and its Discord
// auth). Same contract as core/fetch.cpp (WinHTTP): done() runs on a worker thread.
#include "core/fetch.h"
#include "core/log.h"
#import <Foundation/Foundation.h>
#include <Security/SecProtocolTypes.h>
#include <mutex>
#include <set>

// Follows a redirect to https. One to http only if it comes from http, where nothing was encrypted
// before (WinHTTP's rule too). A refused one comes back as it is, with its 3xx.
@interface CinderLimitRedirects : NSObject <NSURLSessionTaskDelegate>
@end

@implementation CinderLimitRedirects
- (void)URLSession:(NSURLSession*)session task:(NSURLSessionTask*)task
    willPerformHTTPRedirection:(NSHTTPURLResponse*)response
                    newRequest:(NSURLRequest*)request
             completionHandler:(void (^)(NSURLRequest*))completionHandler {
    NSString* to = request.URL.scheme.lowercaseString;
    BOOL ok = [to isEqualToString:@"https"] ||
              ([to isEqualToString:@"http"] && [response.URL.scheme.lowercaseString isEqualToString:@"http"]);
    completionHandler(ok ? request : nil);
}
@end

@interface CinderStopRedirect : NSObject <NSURLSessionTaskDelegate>
@end

@implementation CinderStopRedirect
- (void)URLSession:(NSURLSession*)session task:(NSURLSessionTask*)task
    willPerformHTTPRedirection:(NSHTTPURLResponse*)response
                    newRequest:(NSURLRequest*)request
             completionHandler:(void (^)(NSURLRequest*))completionHandler {
    completionHandler(nil);
}
@end

// What may fail every request alike: no TLS 1.2 or newer with the server, or http that the app's
// Info.plist forbids. Once per run each, by number: the error's text and userInfo have the address.
static void log_refusal(NSError* err) {
    if (![err.domain isEqualToString:NSURLErrorDomain]) return;
    bool tls = err.code == NSURLErrorSecureConnectionFailed;
    if (!tls && err.code != NSURLErrorAppTransportSecurityRequiresSecureConnection) return;
    static std::mutex lock;
    static std::set<long> said;
    std::lock_guard<std::mutex> l(lock);
    if (said.insert(err.code).second)
        vp_log(tls ? "fetch: no secure connection over TLS 1.2 or newer (%ld)" : "fetch: macOS allows no http here (%ld)", (long)err.code);
}

static NSURLSessionConfiguration* fetch_configuration() {
    NSURLSessionConfiguration* c = [NSURLSessionConfiguration ephemeralSessionConfiguration];
    c.timeoutIntervalForRequest = 15;
    c.timeoutIntervalForResource = 60;
    c.HTTPCookieStorage = nil;
    c.URLCache = nil;
    c.HTTPAdditionalHeaders = @{@"User-Agent": @"Cinder"};
    c.TLSMinimumSupportedProtocolVersion = tls_protocol_version_TLSv12;
    return c;
}

void cinder_fetch(std::string method, std::string url, std::vector<std::pair<std::string, std::string>> headers,
                  std::string body, std::function<void(FetchResult)> done) {
    auto* cb = new std::function<void(FetchResult)>(std::move(done));
    @autoreleasepool {
        NSString* us = [[NSString alloc] initWithBytes:url.data() length:url.size() encoding:NSUTF8StringEncoding];
        NSURL* u = us ? [NSURL URLWithString:us] : nil;
        if (!u || !([u.scheme isEqualToString:@"https"] || [u.scheme isEqualToString:@"http"])) {
            dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
                FetchResult r;
                r.error = "bad url";
                (*cb)(std::move(r));
                delete cb;
            });
            return;
        }
        static NSURLSession* automatic = [NSURLSession sessionWithConfiguration:fetch_configuration()
                                                                         delegate:[CinderLimitRedirects new]
                                                                    delegateQueue:nil];
        static NSURLSession* manual = [NSURLSession sessionWithConfiguration:fetch_configuration()
                                                                      delegate:[CinderStopRedirect new]
                                                                 delegateQueue:nil];
        NSURLSession* session = fetch_can_follow(method, url, headers, body) ? automatic : manual;
        NSMutableURLRequest* req = [NSMutableURLRequest requestWithURL:u];
        req.HTTPMethod = [NSString stringWithUTF8String:method.c_str()] ?: @"GET";
        for (auto& [k, v] : headers) {
            NSString* hk = [NSString stringWithUTF8String:k.c_str()];
            NSString* hv = [NSString stringWithUTF8String:v.c_str()];
            if (hk && hv) [req setValue:hv forHTTPHeaderField:hk];
        }
        if (!body.empty()) req.HTTPBody = [NSData dataWithBytes:body.data() length:body.size()];
        NSURLSessionDataTask* task = [session dataTaskWithRequest:req
                                                completionHandler:^(NSData* data, NSURLResponse* resp, NSError* err) {
            FetchResult r;
            if (err) {
                log_refusal(err);
                r.error = err.localizedDescription ? std::string(err.localizedDescription.UTF8String) : "network error";
            } else if ([resp isKindOfClass:[NSHTTPURLResponse class]]) {
                NSHTTPURLResponse* h = (NSHTTPURLResponse*)resp;
                r.status = (int)h.statusCode;
                // Raw "Name: value\r\n" lines after a status line, like WinHTTP's RAW_HEADERS_CRLF.
                r.headers = "HTTP/1.1 " + std::to_string(r.status) + "\r\n";
                for (id k in h.allHeaderFields)
                    r.headers += std::string([[k description] UTF8String]) + ": " + [[h.allHeaderFields[k] description] UTF8String] + "\r\n";
                if (data) r.body.assign((const char*)data.bytes, data.length);
            } else {
                r.error = "not an HTTP response";
            }
            (*cb)(std::move(r));
            delete cb;
        }];
        [task resume];
    }
}

// (NSURLSession gives the whole answer at once here, so it is measured when it is there)
void cinder_fetch_limited(std::string url, size_t most, std::function<void(FetchResult)> done) {
    cinder_fetch("GET", std::move(url), {}, "", [most, done = std::move(done)](FetchResult r) {
        if (r.body.size() > most) { r = {}; r.error = "response too large"; }
        done(std::move(r));
    });
}
