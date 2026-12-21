// Phoenix's Rust code hands every API request to its Swift host, which gives it to URLSession with the
// whole JSON body in memory. That is the one place both a sent and an edited message pass, so nothing
// in Discord's own code has to change. Requests from anything but Phoenix are left alone.
#import "PhoenixMessages.h"
#import <CommonCrypto/CommonDigest.h>
#import <objc/runtime.h>

static BOOL isAPI(NSURL *url) {
    NSString *host = url.host.lowercaseString;
    return [url.scheme isEqualToString:@"https"] && ([host isEqualToString:@"discord.com"] || [host hasSuffix:@".discord.com"])
        && [url.path hasPrefix:@"/api/"];
}

static NSMutableOrderedSet<NSData *> *changedElsewhere(void) {
    static NSMutableOrderedSet *set;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ set = [NSMutableOrderedSet new]; });
    return set;
}

static NSData *fingerprint(NSString *text, NSString *channel) {
    NSData *data = [[NSString stringWithFormat:@"%@\n%@", channel, text] dataUsingEncoding:NSUTF8StringEncoding];
    NSMutableData *digest = [NSMutableData dataWithLength:CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(data.bytes, (CC_LONG)data.length, digest.mutableBytes);
    return digest;
}

void CinderMarkChanged(NSString *text, NSString *channel) {
    NSMutableOrderedSet *set = changedElsewhere();
    @synchronized (set) {
        [set addObject:fingerprint(text, channel)];
        if (set.count > 500) [set removeObjectAtIndex:0];
    }
}

static BOOL wasChanged(NSString *text, NSString *channel) {
    NSMutableOrderedSet *set = changedElsewhere();
    @synchronized (set) { return set.count && [set containsObject:fingerprint(text, channel)]; }
}

// A GIF from the picker or a shared invite: a message that is only that link. The user chose the link,
// so a plugin must not break it.
static BOOL isPickedLink(NSString *text) {
    text = [text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if ([text rangeOfCharacterFromSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].location != NSNotFound) return NO;
    NSURLComponents *link = [NSURLComponents componentsWithString:text];
    if (![@[@"http", @"https"] containsObject:link.scheme.lowercaseString ?: @""]) return NO;
    NSString *host = [@"." stringByAppendingString:link.host.lowercaseString ?: @""];
    for (NSString *site in @[@".tenor.com", @".tenor.co", @".giphy.com", @".klipy.com", @".discord.gg"])
        if ([host hasSuffix:site]) return YES;
    if ([host hasSuffix:@".discord.com"] || [host hasSuffix:@".discordapp.com"])
        if ([link.path hasPrefix:@"/invite/"]) return YES;
    // A favourite GIF can be on any site.
    return [@[@"gif", @"gifv", @"webp", @"mp4", @"webm"] containsObject:link.path.pathExtension.lowercaseString];
}

// Discord refuses more than 2,000 characters, or 4,000 with Nitro. Whoever types more than 2,000 has it.
static BOOL canSend(NSString *changed, NSString *text) {
    NSString *visible = [changed stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    return visible.length && changed.length <= (text.length > 2000 ? 4000 : 2000);
}

NSData *CinderRewriteMessage(NSURLRequest *request, NSData *body, CinderTransform transform) {
    static NSRegularExpression *route;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        route = [NSRegularExpression regularExpressionWithPattern:@"^/api/(?:v[0-9]+/)?channels/([0-9]+)/messages(?:(/[0-9]+)|/announcement)?$" options:0 error:nil];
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
    if (![text isKindOfClass:NSString.class] || !text.length || isPickedLink(text)) return nil;
    NSString *channel = [path substringWithRange:[match rangeAtIndex:1]];
    if (wasChanged(text, channel)) return nil;
    NSString *changed = transform(text, channel);
    if (!changed || [changed isEqualToString:text] || !canSend(changed, text)) return nil;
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

static NSMutableURLRequest *withLength(NSURLRequest *request, NSData *body) {
    NSMutableURLRequest *changed = [request mutableCopy];
    if ([request valueForHTTPHeaderField:@"Content-Length"])
        [changed setValue:@(body.length).stringValue forHTTPHeaderField:@"Content-Length"];
    return changed;
}

static NSURLRequest *withBody(NSURLRequest *request, NSData *body) {
    NSMutableURLRequest *changed = withLength(request, body);
    changed.HTTPBody = body;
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
            return ((id (*)(id, SEL, id, id, id))original)(session, selector, body ? withLength(request, body) : request, body ?: data, done);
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
