// Phoenix's Rust code hands every API request to its Swift host, which gives it to URLSession with the
// whole JSON body in memory. That is the one place both a sent and an edited message pass, so nothing
// in Discord's own code has to change. Requests from anything but Phoenix are left alone.
#import "PhoenixMessages.h"
#import <objc/runtime.h>

static BOOL isAPI(NSURL *url) {
    NSString *host = url.host.lowercaseString;
    return [url.scheme isEqualToString:@"https"] && ([host isEqualToString:@"discord.com"] || [host hasSuffix:@".discord.com"])
        && [url.path hasPrefix:@"/api/"];
}

NSData *CinderRewriteMessage(NSURLRequest *request, NSData *body, CinderTransform transform) {
    static NSRegularExpression *route;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        route = [NSRegularExpression regularExpressionWithPattern:@"^/api/(?:v[0-9]+/)?channels/([0-9]+)/messages(/[0-9]+)?$" options:0 error:nil];
    });
    if (!body.length || !isAPI(request.URL) || [request valueForHTTPHeaderField:@"Content-Encoding"]) return nil;
    NSString *path = request.URL.path;
    NSTextCheckingResult *match = [route firstMatchInString:path options:0 range:NSMakeRange(0, path.length)];
    if (!match) return nil;
    BOOL edit = [match rangeAtIndex:2].location != NSNotFound;
    if (![request.HTTPMethod isEqualToString:edit ? @"PATCH" : @"POST"]) return nil;
    NSMutableDictionary *message = [NSJSONSerialization JSONObjectWithData:body options:NSJSONReadingMutableContainers error:nil];
    if (![message isKindOfClass:NSMutableDictionary.class]) return nil;
    NSString *text = message[@"content"];
    if (![text isKindOfClass:NSString.class] || !text.length) return nil;
    NSString *changed = transform(text, [path substringWithRange:[match rangeAtIndex:1]]);
    if (!changed || [changed isEqualToString:text]) return nil;
    message[@"content"] = changed;
    return [NSJSONSerialization dataWithJSONObject:message options:NSJSONWritingWithoutEscapingSlashes error:nil];
}

BOOL CinderReplaceMethod(Class cls, SEL selector, id (^make)(IMP original)) {
    Method method = class_getInstanceMethod(cls, selector);
    if (!method) return NO;
    IMP replacement = imp_implementationWithBlock(make(method_getImplementation(method)));
    if (!class_addMethod(cls, selector, replacement, method_getTypeEncoding(method)))
        method_setImplementation(method, replacement);
    return YES;
}

static NSURLRequest *withBody(NSURLRequest *request, NSData *body) {
    NSMutableURLRequest *changed = [request mutableCopy];
    changed.HTTPBody = body;
    if ([request valueForHTTPHeaderField:@"Content-Length"])
        [changed setValue:@(body.length).stringValue forHTTPHeaderField:@"Content-Length"];
    return changed;
}

BOOL CinderHookRequests(BOOL (^ours)(const void *caller), CinderTransform transform, dispatch_block_t seen) {
    NSData *(^rewrite)(const void *, NSURLRequest *, NSData *) = ^NSData *(const void *caller, NSURLRequest *request, NSData *body) {
        if (!ours(caller) || !isAPI(request.URL)) return nil;
        seen();
        @try {
            return CinderRewriteMessage(request, body, transform);
        } @catch (NSException *) {
            return nil;
        }
    };
    // The caller is the code that sent the message to the session: blocks behind an IMP are jumped to.
    id (^send)(IMP) = ^id(IMP original) {
        SEL selector = @selector(dataTaskWithRequest:);
        return ^id(id session, NSURLRequest *request) {
            NSData *body = rewrite(__builtin_return_address(0), request, request.HTTPBody);
            return ((id (*)(id, SEL, id))original)(session, selector, body ? withBody(request, body) : request);
        };
    };
    id (^sendThen)(IMP) = ^id(IMP original) {
        SEL selector = @selector(dataTaskWithRequest:completionHandler:);
        return ^id(id session, NSURLRequest *request, id done) {
            NSData *body = rewrite(__builtin_return_address(0), request, request.HTTPBody);
            return ((id (*)(id, SEL, id, id))original)(session, selector, body ? withBody(request, body) : request, done);
        };
    };
    id (^uploadThen)(IMP) = ^id(IMP original) {
        SEL selector = @selector(uploadTaskWithRequest:fromData:completionHandler:);
        return ^id(id session, NSURLRequest *request, NSData *data, id done) {
            NSData *body = rewrite(__builtin_return_address(0), request, data);
            return ((id (*)(id, SEL, id, id, id))original)(session, selector, request, body ?: data, done);
        };
    };
    // URLSession is a class cluster. Hook each class that has its own version of a method.
    NSURLSession *made = [NSURLSession sessionWithConfiguration:NSURLSessionConfiguration.ephemeralSessionConfiguration];
    NSMutableOrderedSet<Class> *classes = [NSMutableOrderedSet new];
    for (NSURLSession *session in @[made, NSURLSession.sharedSession])
        for (Class cls = object_getClass(session); cls && cls != NSObject.class; cls = class_getSuperclass(cls)) [classes addObject:cls];
    [made invalidateAndCancel];
    BOOL hooked = NO;
    for (Class cls in classes) {
        unsigned count = 0;
        Method *methods = class_copyMethodList(cls, &count);
        for (unsigned i = 0; i < count; i++) {
            SEL selector = method_getName(methods[i]);
            if (selector == @selector(dataTaskWithRequest:)) CinderReplaceMethod(cls, selector, send);
            else if (selector == @selector(dataTaskWithRequest:completionHandler:)) hooked |= CinderReplaceMethod(cls, selector, sendThen);
            else if (selector == @selector(uploadTaskWithRequest:fromData:completionHandler:)) CinderReplaceMethod(cls, selector, uploadThen);
        }
        free(methods);
    }
    return hooked;
}
