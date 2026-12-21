// Phoenix's Rust code hands every API request to its Swift host, which gives it to URLSession with the
// whole JSON body in memory. That is the one place both a sent and an edited message pass, so nothing
// in Discord's own code has to change. Requests from anything but Phoenix are left alone.
#import "PhoenixMessages.h"
#import <CommonCrypto/CommonDigest.h>
#import <dlfcn.h>
#import <objc/runtime.h>

static BOOL isAPI(NSURL *url) {
    NSString *host = url.host.lowercaseString;
    return [url.scheme isEqualToString:@"https"] && ([host isEqualToString:@"discord.com"] || [host hasSuffix:@".discord.com"])
        && [url.path hasPrefix:@"/api/"];
}

static const NSTimeInterval kSoon = 15;

@interface CinderChange ()
@property(nonatomic) NSData *typed, *changed, *request;
@property(nonatomic) NSArray<NSString *> *added;
@property(nonatomic) NSTimeInterval at;
@end
@implementation CinderChange
@end

static NSMutableArray<CinderChange *> *changes(void) {
    static NSMutableArray *list;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ list = [NSMutableArray new]; });
    return list;
}

// Of the text as it is sent: Phoenix cuts the space around it off.
static NSData *fingerprint(NSString *text) {
    NSData *data = [[text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] dataUsingEncoding:NSUTF8StringEncoding];
    NSMutableData *digest = [NSMutableData dataWithLength:CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(data.bytes, (CC_LONG)data.length, digest.mutableBytes);
    return digest;
}

CinderChange *CinderMarkChanged(NSString *typed, NSString *changed, NSArray<NSString *> *added) {
    CinderChange *change = [CinderChange new];
    change.typed = fingerprint(typed);
    change.changed = fingerprint(changed);
    change.added = added;
    change.at = NSDate.date.timeIntervalSince1970;
    NSMutableArray *list = changes();
    @synchronized (list) {
        [list addObject:change];
        if (list.count > 200) [list removeObjectAtIndex:0];
    }
    return change;
}

BOOL CinderIsWaiting(NSString *text) {
    NSData *print = fingerprint(text);
    NSMutableArray<CinderChange *> *list = changes();
    @synchronized (list) {
        for (CinderChange *change in list) if (change.waiting && !change.sent && [change.changed isEqual:print]) return YES;
    }
    return NO;
}

// When the user sent it: Discord's nonce is an id made of the time. A message can wait for a connection.
static NSTimeInterval sentAt(NSDictionary *message) {
    NSString *nonce = message[@"nonce"];
    unsigned long long number = [nonce isKindOfClass:NSString.class] ? strtoull(nonce.UTF8String, NULL, 10) : 0;
    NSTimeInterval now = NSDate.date.timeIntervalSince1970, at = ((number >> 22) + 1420070400000ull) / 1000.0;
    return number && at > now - 86400 && at < now + 60 ? at : now;
}

static BOOL holds(NSString *text, NSArray<NSString *> *added) {
    NSUInteger at = 0;
    BOOL any = NO;
    for (NSString *part in added) {
        NSString *word = [part stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
        if (!word.length) continue;
        NSRange found = [text rangeOfString:word options:NSLiteralSearch range:NSMakeRange(at, text.length - at)];
        if (found.location == NSNotFound) return NO;
        at = NSMaxRange(found);
        any = YES;
    }
    return any;
}

// Whether the plugins have been here already.
static BOOL wasChanged(NSString *text, NSDictionary *message) {
    NSData *print = fingerprint(text);
    NSTimeInterval at = sentAt(message);
    NSMutableArray<CinderChange *> *list = changes();
    @synchronized (list) {
        for (CinderChange *change in list.reverseObjectEnumerator) {
            if ([change.changed isEqual:print] || [change.request isEqual:print]) return change.sent = YES;
            if ([change.typed isEqual:print]) return NO;  // Phoenix sent what was there before
        }
        for (CinderChange *change in list.reverseObjectEnumerator) {
            if (change.request || change.sent || at < change.at - 1 || at > change.at + kSoon || !holds(text, change.added)) continue;
            change.request = print;  // sent again after an error, it is the same one
            return change.sent = YES;
        }
    }
    return NO;
}

// A GIF from the picker, or a shared invite or gift: a message that is only that link. The user didn't
// type it, so a plugin must not break it.
BOOL CinderIsPickedLink(NSString *text) {
    text = [text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if ([text rangeOfCharacterFromSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].location != NSNotFound) return NO;
    NSURLComponents *link = [NSURLComponents componentsWithString:text];
    if (![@[@"http", @"https"] containsObject:link.scheme.lowercaseString ?: @""]) return NO;
    NSString *host = [@"." stringByAppendingString:link.host.lowercaseString ?: @""];
    for (NSString *site in @[@".tenor.com", @".tenor.co", @".giphy.com", @".klipy.com", @".discord.gg", @".discord.gift"])
        if ([host hasSuffix:site]) return YES;
    if ([host hasSuffix:@".discord.com"] || [host hasSuffix:@".discordapp.com"])
        if ([link.path hasPrefix:@"/invite/"] || [link.path hasPrefix:@"/gifts/"]) return YES;
    // A favourite GIF can be on any site.
    return [@[@"gif", @"gifv", @"webp", @"mp4", @"webm"] containsObject:link.path.pathExtension.lowercaseString];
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
    if (![text isKindOfClass:NSString.class] || !text.length || CinderIsPickedLink(text)) return nil;
    NSString *channel = [path substringWithRange:[match rangeAtIndex:1]];
    if (wasChanged(text, message)) return nil;
    NSString *changed = transform(text, channel);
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

BOOL CinderIsPhoenix(const void *code) {
    Dl_info info;
    return code && dladdr(code, &info) && info.dli_fname && strstr(info.dli_fname, "/PhoenixFatClient.framework/");
}
