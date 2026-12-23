// Only in a test build of our own (CINDER_RECORDER=1, see README.md): what kind of requests Discord sends, to check
// that what a plugin protects really stays inside. Both of Discord's clients end in URLSession, so one place sees all.
//
// One line per request, to the file that CINDER_RECORD names, given at launch:
//   <seconds> <client> <method> <route> name:<address|body|both|no|unseen> [events:<yes|no|unseen>]
// client: phoenix or react-native, the one that is loaded. route: the path with every id as :id, and of a host that
// isn't Discord's only what kind it is. name: where the text of CINDER_RECORD_NAME appears, in any spelling a file
// name can get. events: for /science, whether its list has any. unseen: a body that can't be looked at here.
// Never a body, a header, an address or an id.
#if CINDER_RECORDER
#import <UIKit/UIKit.h>
#import <mach-o/dyld.h>
#import <objc/runtime.h>
#import "PhoenixMessages.h"

static FILE *file;
static dispatch_queue_t queue;
static NSRegularExpression *unique;

static NSString *routeOf(NSURL *url) {
    NSString *host = url.host.lowercaseString ?: @"";
    BOOL discord = [host isEqualToString:@"discord.com"] || [host hasSuffix:@".discord.com"];
    if (!discord || ![url.path hasPrefix:@"/api/"]) {
        for (NSString *kind in @[@"discord.com", @"discordapp.com", @"discordapp.net", @"discord.gg", @"discord.media"])
            if ([host isEqualToString:kind] || [host hasSuffix:[@"." stringByAppendingString:kind]]) return [@"cdn:" stringByAppendingString:kind];
        // Files go to a storage of Google's or Cloudflare's, at an address that Discord gives.
        return [host hasSuffix:@"googleapis.com"] || [host hasSuffix:@"r2.cloudflarestorage.com"] ? @"storage" : @"elsewhere";
    }
    NSMutableArray<NSString *> *parts = [NSMutableArray new];
    // What comes after these is a code, which can look like a word.
    NSSet *before = [NSSet setWithArray:@[@"invites", @"gift-codes", @"templates", @"webhooks", @"interactions", @"reactions", @"vanity"]];
    NSString *last = @"";
    for (NSString *part in [url.path componentsSeparatedByString:@"/"]) {
        // Only words of the route itself stay: small letters, "-" and "@me". Ids, codes, tokens and emoji don't.
        BOOL word = [part rangeOfString:@"^(?:[a-z][a-z-]{1,30}|v[0-9]{1,2}|@me|)$" options:NSRegularExpressionSearch].location != NSNotFound;
        [parts addObject:word && ![before containsObject:last] ? part : @":id"];
        last = part;
    }
    return [parts componentsJoinedByString:@"/"];
}

// Discord opens this framework only when it starts that client.
static NSString *client(void) {
    for (uint32_t i = 0; i < _dyld_image_count(); i++) {
        const char *name = _dyld_get_image_name(i);
        if (name && strstr(name, "/PhoenixFatClient.framework/")) return @"phoenix";
    }
    return @"react-native";
}

static BOOL has(NSString *text) { return unique && text.length && [unique firstMatchInString:text options:0 range:NSMakeRange(0, text.length)]; }

static void record(NSURLRequest *request, NSData *body, BOOL unseen) {
    if (!file || !request.URL) return;
    unseen = unseen || request.HTTPBodyStream || [request valueForHTTPHeaderField:@"Content-Encoding"];
    NSString *text = !unseen && body.length ? [[NSString alloc] initWithData:body encoding:NSUTF8StringEncoding] ?: [[NSString alloc] initWithData:body encoding:NSISOLatin1StringEncoding] : nil;
    BOOL address = has(request.URL.absoluteString), inside = has(text);
    NSString *route = routeOf(request.URL);
    NSString *line = [NSString stringWithFormat:@"%.2f %@ %@ %@ name:%@", NSDate.date.timeIntervalSince1970, client(),
                      request.HTTPMethod ?: @"GET", route, address && inside ? @"both" : address ? @"address" : inside ? @"body" : unseen ? @"unseen" : @"no"];
    if ([route hasSuffix:@"/science"]) {
        id whole = text ? [NSJSONSerialization JSONObjectWithData:body options:0 error:nil] : nil;
        NSArray *events = [whole isKindOfClass:NSDictionary.class] ? whole[@"events"] : nil;
        line = [line stringByAppendingFormat:@" events:%@", ![events isKindOfClass:NSArray.class] ? @"unseen" : events.count ? @"yes" : @"no"];
    }
    dispatch_async(queue, ^{ fprintf(file, "%s\n", line.UTF8String); fflush(file); });
}

// Every class of the cluster has its own version, and one can call the other. A task is recorded when it starts, once.
static void hook(void) {
    static char recorded;
    NSURLSession *made = [NSURLSession sessionWithConfiguration:NSURLSessionConfiguration.ephemeralSessionConfiguration];
    NSURLSessionTask *task = [made dataTaskWithRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:@"https://localhost"]]];
    for (Class cls = object_getClass(task); cls && cls != NSObject.class; cls = class_getSuperclass(cls)) {
        unsigned count = 0;
        Method *methods = class_copyMethodList(cls, &count);
        BOOL own = NO;
        for (unsigned i = 0; i < count; i++) own |= method_getName(methods[i]) == @selector(resume);
        free(methods);
        if (!own) continue;
        CinderReplaceMethod(cls, @selector(resume), ^id(IMP original) {
            return ^(NSURLSessionTask *me) {
                @try {
                    BOOL first;
                    @synchronized (me) {
                        first = !objc_getAssociatedObject(me, &recorded);
                        objc_setAssociatedObject(me, &recorded, @YES, OBJC_ASSOCIATION_RETAIN);
                    }
                    // One that was stopped before it started never leaves.
                    if (first && me.state != NSURLSessionTaskStateCanceling && me.state != NSURLSessionTaskStateCompleted) {
                        NSURLRequest *request = me.currentRequest ?: me.originalRequest;
                        record(request, request.HTTPBody, [me isKindOfClass:NSURLSessionUploadTask.class]);
                    }
                } @catch (NSException *) {}
                ((void (*)(id, SEL))original)(me, @selector(resume));
            };
        });
    }
    [task cancel];
    [made invalidateAndCancel];
}

@interface CinderRecorder : NSObject
@end
@implementation CinderRecorder
+ (void)load {
    const char *path = getenv("CINDER_RECORD"), *name = getenv("CINDER_RECORD_NAME");
    if (!path || !(file = fopen(path, "a"))) return;
    queue = dispatch_queue_create("dev.inimi.cinder.recorder", 0);
    if (name && strlen(name) >= 6) {
        // "my file" is also "my_file", "my%20file", "my+file" and "my-file" on its way.
        NSMutableArray<NSString *> *words = [NSMutableArray new];
        for (NSString *word in [@(name) componentsSeparatedByCharactersInSet:[NSCharacterSet characterSetWithCharactersInString:@" _+-"]])
            if (word.length) [words addObject:[NSRegularExpression escapedPatternForString:word]];
        NSString *pattern = [words componentsJoinedByString:@"(?:[ _+-]|%20|%2520)+"];
        unique = [NSRegularExpression regularExpressionWithPattern:pattern options:NSRegularExpressionCaseInsensitive error:nil];
    }
    fprintf(file, "---- start\n");
    fflush(file);
    hook();
}
@end
#endif
