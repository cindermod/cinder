// Phoenix's Rust code hands every API request to its Swift host, which gives it to URLSession with the
// whole JSON body in memory. That is the one place both a sent and an edited message pass, so nothing
// in Discord's own code has to change. Requests from anything but Phoenix are left alone.
#import "PhoenixMessages.h"
#import <CommonCrypto/CommonDigest.h>
#import <dlfcn.h>
#import <mach-o/dyld.h>
#import <stdatomic.h>
#import <objc/runtime.h>

static BOOL isAPI(NSURL *url) {
    NSString *host = url.host.lowercaseString;
    return [url.scheme isEqualToString:@"https"] && ([host isEqualToString:@"discord.com"] || [host hasSuffix:@".discord.com"])
        && [url.path hasPrefix:@"/api/"];
}

static const NSTimeInterval kSoon = 15, kAgain = 60, kPatience = 8, kBoxHeld = 10;
static NSString *const kHeld = @"CinderHeld", *const kUnreadable = @"CinderUnreadable";

@interface CinderChange ()
@property(nonatomic) NSData *typed, *changed, *request;
@property(nonatomic) NSArray<NSString *> *added;
@property(nonatomic) NSTimeInterval at;
@property(nonatomic, copy) NSString *edited;  // the message, when it turned out to be an edit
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

// The change this message has had already, if any. `edited`: the message's id, for an edit. Its text can
// be the same as that of something sent before, so only a change that was made just now can be its own.
static CinderChange *earlier(NSString *text, NSDictionary *message, NSString *edited) {
    NSData *print = fingerprint(text);
    NSTimeInterval at = sentAt(message);
    NSMutableArray<CinderChange *> *list = changes();
    @synchronized (list) {
        if (edited) {
            for (CinderChange *change in list.reverseObjectEnumerator) {
                BOOL again = [change.edited isEqual:edited] && at < change.at + kAgain && [change.request isEqual:print];
                BOOL first = !change.sent && at < change.at + kSoon && ([change.changed isEqual:print] || holds(text, change.added));
                if (!again && !first) continue;
                change.sent = YES;
                change.edited = edited;
                change.request = print;
                return change;
            }
            return nil;
        }
        for (CinderChange *change in list.reverseObjectEnumerator) {
            if ([change.changed isEqual:print] || [change.request isEqual:print]) { change.sent = YES; return change; }
            if ([change.typed isEqual:print]) return nil;  // Phoenix sent what was there before
        }
        for (CinderChange *change in list.reverseObjectEnumerator) {
            if (change.request || change.sent || at < change.at - 1 || at > change.at + kSoon || !holds(text, change.added)) continue;
            change.request = print;  // sent again after an error, it is the same one
            change.sent = YES;
            return change;
        }
    }
    return nil;
}

// The text before that change, in the form it is sent in. nil if that can't be told.
static NSString *without(CinderChange *change, NSString *text) {
    NSArray<NSString *> *added = change.added, *removed = change.removed;
    if (!added.count || added.count != removed.count) return nil;
    NSCharacterSet *space = NSCharacterSet.whitespaceAndNewlineCharacterSet;
    NSMutableString *out = [text mutableCopy];
    NSUInteger at = 0;
    for (NSUInteger i = 0; i < added.count; i++) {
        NSString *now = [added[i] stringByTrimmingCharactersInSet:space], *before = [removed[i] stringByTrimmingCharactersInSet:space];
        NSRange found = now.length ? [out rangeOfString:now options:NSLiteralSearch range:NSMakeRange(at, out.length - at)] : NSMakeRange(NSNotFound, 0);
        if (found.location == NSNotFound) return nil;
        [out replaceCharactersInRange:found withString:before];
        at = found.location + before.length;
    }
    return out;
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

// The request that sends or edits a message, or starts a post. Groups: channel, edited message, threads. nil: another one.
static NSTextCheckingResult *messageIn(NSURLRequest *request) {
    static NSRegularExpression *route;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        route = [NSRegularExpression regularExpressionWithPattern:@"^/api/(?:v[0-9]+/)?channels/([0-9]+)/(?:messages(?:/([0-9]+)|/announcement)?|(threads))$" options:0 error:nil];
    });
    NSString *path = request.URL.path;
    if (!path || !isAPI(request.URL)) return nil;
    NSTextCheckingResult *match = [route firstMatchInString:path options:0 range:NSMakeRange(0, path.length)];
    BOOL edit = match && [match rangeAtIndex:2].location != NSNotFound;
    return [request.HTTPMethod isEqualToString:edit ? @"PATCH" : @"POST"] ? match : nil;
}

static _Atomic(NSTimeInterval) holdUntil;
void CinderHoldNext(void) { atomic_store(&holdUntil, NSDate.date.timeIntervalSince1970 + kBoxHeld); }

NSData *CinderRewriteMessage(NSURLRequest *request, NSData *body, CinderTransform transform, BOOL *cancelled) {
    NSTextCheckingResult *match = messageIn(request);
    if (!match || (!body.length && !request.HTTPBodyStream)) return nil;
    NSString *path = request.URL.path;
    BOOL post = [match rangeAtIndex:3].location != NSNotFound;
    NSString *edited = [match rangeAtIndex:2].location != NSNotFound ? [path substringWithRange:[match rangeAtIndex:2]] : nil;
    // Phoenix's are plain JSON. If that changes, for example to compressed ones, the plugins see nothing of it.
    NSMutableDictionary *whole = body.length && ![request valueForHTTPHeaderField:@"Content-Encoding"]
        ? [NSJSONSerialization JSONObjectWithData:body options:NSJSONReadingMutableContainers error:nil] : nil;
    if (![whole isKindOfClass:NSMutableDictionary.class]) [NSException raise:kUnreadable format:@"no JSON"];
    // A thread that starts without a message has none; what is typed there is sent as usual afterwards.
    NSMutableDictionary *message = post ? whole[@"message"] : whole;
    if (![message isKindOfClass:NSMutableDictionary.class]) return nil;
    NSString *sent = message[@"content"], *text = sent;
    if (![text isKindOfClass:NSString.class] || !text.length || CinderIsPickedLink(text)) return nil;
    CinderChange *change = earlier(text, message, edited);
    if (change) {
        text = edited ? without(change, text) : nil;
        if (!text) return nil;
    }
    if (!edited && NSDate.date.timeIntervalSince1970 < atomic_exchange(&holdUntil, 0)) [NSException raise:kHeld format:@"in the box"];
    __block CinderOutcome outcome = CinderOutcomeNone;
    __block NSString *changed;
    dispatch_semaphore_t answered = dispatch_semaphore_create(0);
    transform(text, [path substringWithRange:[match rangeAtIndex:1]], edited, ^(CinderOutcome what, NSString *with) {
        outcome = what;
        changed = with;
        dispatch_semaphore_signal(answered);
    });
    // CinderInTime has always answered by then.
    if (dispatch_semaphore_wait(answered, dispatch_time(DISPATCH_TIME_NOW, kPatience * NSEC_PER_SEC))) [NSException raise:@"CinderNoAnswer" format:@"late"];
    if (outcome == CinderOutcomeNone) [NSException raise:kHeld format:@"no answer"];
    if (outcome == CinderOutcomeStopped) {
        if (cancelled) *cancelled = YES;
        return nil;
    }
    if (outcome == CinderOutcomeSame) changed = text;
    else if (outcome != CinderOutcomeChanged || !changed) [NSException raise:@"CinderNoAnswer" format:@"no text"];
    if ([changed isEqualToString:sent]) return nil;
    message[@"content"] = changed;
    NSData *data = [NSJSONSerialization dataWithJSONObject:whole options:NSJSONWritingWithoutEscapingSlashes error:nil];
    if (!data) [NSException raise:@"CinderNoAnswer" format:@"no body"];
    return data;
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

// The classes of URLSession that have their own version of a method: it is a class cluster.
static NSArray<Class> *sessionsWith(SEL selector) {
    NSURLSession *made = [NSURLSession sessionWithConfiguration:NSURLSessionConfiguration.ephemeralSessionConfiguration];
    NSMutableOrderedSet<Class> *classes = [NSMutableOrderedSet new];
    for (NSURLSession *session in @[made, NSURLSession.sharedSession])
        for (Class cls = object_getClass(session); cls && cls != NSObject.class; cls = class_getSuperclass(cls)) {
            unsigned count = 0;
            Method *methods = class_copyMethodList(cls, &count);
            for (unsigned i = 0; i < count; i++) if (method_getName(methods[i]) == selector) [classes addObject:cls];
            free(methods);
        }
    [made invalidateAndCancel];
    return classes.array;
}

BOOL CinderHookHistory(BOOL (^ours)(const void *), void (^history)(NSData *), dispatch_block_t signOut) {
    NSRegularExpression *route = [NSRegularExpression regularExpressionWithPattern:@"^/api/(?:v[0-9]+/)?channels/[0-9]+/messages$" options:0 error:nil];
    SEL selector = @selector(dataTaskWithRequest:completionHandler:);
    NSArray<Class> *classes = sessionsWith(selector);
    for (Class cls in classes)
        CinderReplaceMethod(cls, selector, ^id(IMP original) {
            return ^id(id session, NSURLRequest *request, void (^done)(NSData *, NSURLResponse *, NSError *)) {
                const void *caller = __builtin_return_address(0);
                void (^then)(NSData *, NSURLResponse *, NSError *) = done;
                @try {
                    NSString *path = request.URL.path;
                    BOOL asks = [request.HTTPMethod isEqualToString:@"GET"] && [route numberOfMatchesInString:path ?: @"" options:0 range:NSMakeRange(0, path.length)];
                    BOOL leaves = [path hasSuffix:@"/auth/logout"];
                    if ((asks || leaves) && isAPI(request.URL) && ours(caller)) {
                        if (leaves) signOut();
                        else if (done) then = ^(NSData *data, NSURLResponse *response, NSError *error) {
                            BOOL good = [response isKindOfClass:NSHTTPURLResponse.class] && ((NSHTTPURLResponse *)response).statusCode == 200;
                            done(data, response, error);  // first, and never held up by us
                            if (good && data.length) dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{ history(data); });
                        };
                    }
                } @catch (NSException *) { then = done; }
                return ((id (*)(id, SEL, id, id))original)(session, selector, request, then);
            };
        });
    return classes.count > 0;
}

@implementation CinderHold
@end

// FateLet: goes, because the user has said so for this very request.
typedef NS_ENUM(NSInteger, Fate) { FateGo, FateStop, FateHold, FateLet };

// The channel of a request that names files for a message, before the message itself. nil: another request.
static NSString *uploadIn(NSURLRequest *request) {
    static NSRegularExpression *route;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ route = [NSRegularExpression regularExpressionWithPattern:@"^/api/(?:v[0-9]+/)?channels/([0-9]+)/attachments$" options:0 error:nil]; });
    NSString *path = request.URL.path;
    if (!path || !isAPI(request.URL) || ![request.HTTPMethod isEqualToString:@"POST"]) return nil;
    NSTextCheckingResult *match = [route firstMatchInString:path options:0 range:NSMakeRange(0, path.length)];
    return match ? [path substringWithRange:[match rangeAtIndex:1]] : nil;
}

// Whether a message comes with files of its own. One that can't be read may have some.
static BOOL hasFiles(NSData *body) {
    NSDictionary *message = body.length ? [NSJSONSerialization JSONObjectWithData:body options:0 error:nil] : nil;
    if (![message isKindOfClass:NSDictionary.class]) return YES;
    if ([message[@"message"] isKindOfClass:NSDictionary.class]) message = message[@"message"];   // a new post
    NSArray *files = message[@"attachments"];
    return [files isKindOfClass:NSArray.class] && files.count > 0;
}

// What the user has let through without a protection. That belongs to the files of one message: Discord gives each upload
// a place with a name of its own, and only a message whose files are all in such places goes without another question.
// So a cancelled upload leaves nothing open for the next file. Kept in memory only.
static NSMutableOrderedSet<NSString *> *letPlaces(void) {
    static NSMutableOrderedSet *places;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ places = [NSMutableOrderedSet new]; });
    return places;
}
static void remember(NSData *answer) {
    @try {
        NSDictionary *said = answer.length ? [NSJSONSerialization JSONObjectWithData:answer options:0 error:nil] : nil;
        NSArray *files = [said isKindOfClass:NSDictionary.class] ? said[@"attachments"] : nil;
        NSMutableOrderedSet *places = letPlaces();
        @synchronized (places) {
            for (NSDictionary *file in [files isKindOfClass:NSArray.class] ? files : @[])
                if ([file isKindOfClass:NSDictionary.class] && [file[@"upload_filename"] isKindOfClass:NSString.class]) [places addObject:file[@"upload_filename"]];
            while (places.count > 200) [places removeObjectAtIndex:0];
        }
    } @catch (NSException *) {}   // then the message is asked about, too
}
// Whether every file of this message was let through as an upload.
static BOOL filesWereLet(NSData *body) {
    NSDictionary *message = body.length ? [NSJSONSerialization JSONObjectWithData:body options:0 error:nil] : nil;
    if ([message isKindOfClass:NSDictionary.class] && [message[@"message"] isKindOfClass:NSDictionary.class]) message = message[@"message"];
    NSArray *files = [message isKindOfClass:NSDictionary.class] ? message[@"attachments"] : nil;
    if (![files isKindOfClass:NSArray.class] || !files.count) return NO;
    NSMutableOrderedSet *places = letPlaces();
    @synchronized (places) {
        for (NSDictionary *file in files) if (![file isKindOfClass:NSDictionary.class] || !file[@"uploaded_filename"] || ![places containsObject:file[@"uploaded_filename"]]) return NO;
    }
    return YES;
}

// The same request, also when Discord makes it anew: its number (nonce) is another one then.
static NSString *keyOf(NSURLRequest *request, NSData *body) {
    NSMutableDictionary *message = body.length ? [NSJSONSerialization JSONObjectWithData:body options:NSJSONReadingMutableContainers error:nil] : nil;
    if ([message isKindOfClass:NSMutableDictionary.class]) {
        [message removeObjectForKey:@"nonce"];
        body = [NSJSONSerialization dataWithJSONObject:message options:NSJSONWritingSortedKeys error:nil] ?: body;
    }
    NSString *text = [NSString stringWithFormat:@"%@ %@ %@", request.HTTPMethod, request.URL.path, [body base64EncodedStringWithOptions:0] ?: @""];
    return [fingerprint(text) base64EncodedStringWithOptions:0];
}

// The user answered when Discord had given up waiting. The same request may go once, when Discord makes it again.
NSTimeInterval CinderListens = 45;
static const NSTimeInterval kLater = 600;
static BOOL later(NSString *key, BOOL set, BOOL uses) {
    static NSMutableDictionary<NSString *, NSDate *> *until;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ until = [NSMutableDictionary new]; });
    @synchronized (until) {
        if (set) until[key] = [NSDate dateWithTimeIntervalSinceNow:kLater];
        BOOL yes = until[key].timeIntervalSinceNow > 0;
        if (uses || !yes) [until removeObjectForKey:key];
        return yes;
    }
}

static BOOL isAboutFiles(NSURLRequest *request, NSData *body) {
    return uploadIn(request) || ([request.HTTPMethod isEqualToString:@"POST"] && hasFiles(body));   // an edit keeps the files it has
}

// Why the request can't go out just like that. nil: nothing is wrong.
static NSString *whyNot(NSURLRequest *request, NSData *body, CinderHold *rules) {
    return uploadIn(request) || messageIn(request) ? rules.unprotected(isAboutFiles(request, body)) : nil;
}

// The message as the user typed it, for "Send anyway": what the plugins changed in the box right before the send is
// taken back. nil: the request has it already, or that can't be told.
static NSData *asTyped(NSURLRequest *request, NSData *body) {
    @try {
        if (!messageIn(request) || !body.length || ![request.HTTPMethod isEqualToString:@"POST"]) return nil;
        NSMutableDictionary *whole = [NSJSONSerialization JSONObjectWithData:body options:NSJSONReadingMutableContainers error:nil];
        if (![whole isKindOfClass:NSMutableDictionary.class]) return nil;
        NSMutableDictionary *message = [whole[@"message"] isKindOfClass:NSMutableDictionary.class] ? whole[@"message"] : whole;
        NSString *text = message[@"content"];
        CinderChange *change = [text isKindOfClass:NSString.class] && text.length ? earlier(text, message, nil) : nil;
        NSString *typed = change ? without(change, text) : nil;
        if (!typed) return nil;
        message[@"content"] = typed;
        return [NSJSONSerialization dataWithJSONObject:whole options:NSJSONWritingWithoutEscapingSlashes error:nil];
    } @catch (NSException *) { return nil; }
}

// `body` becomes the changed one, or nil when it goes out as it is. `why`: for the user, when a protection isn't running.
static Fate fateOf(NSURLRequest *request, NSData *__strong *body, CinderTransform transform, CinderHold *rules, NSString *__strong *why) {
    NSData *original = *body;
    BOOL cancelled = NO;
    *body = nil;
    if (!uploadIn(request) && !messageIn(request)) return FateGo;
    // Its files were let through without the protection, so the message goes as it was written, too.
    if (later(keyOf(request, original), NO, YES) || (messageIn(request) && filesWereLet(original))) {
        *body = asTyped(request, original);
        return FateLet;
    }
    *why = whyNot(request, original, rules);
    if (*why) return FateHold;
    @try {
        *body = CinderRewriteMessage(request, original, transform, &cancelled);
        return cancelled ? FateStop : FateGo;
    } @catch (NSException *problem) {
        *body = nil;
        if ([problem.name isEqualToString:kHeld]) return FateHold;   // `fault` was asked already
        return messageIn(request) && rules.fault() ? FateHold : FateGo;
    }
}

typedef void (^Done)(NSData *, NSURLResponse *, NSError *);

// What Discord's code hears of a message that isn't sent. A connection that fails would be tried again by itself, and
// the user asked again; a refusal is final, and the message stays there with Discord's own way to send it later. The
// same as stopped() in runtime/host/routes.mjs.
static void refuse(NSURLRequest *request, Done done) {
    NSHTTPURLResponse *response = [[NSHTTPURLResponse alloc] initWithURL:request.URL statusCode:403 HTTPVersion:@"HTTP/1.1" headerFields:@{@"Content-Type": @"application/json"}];
    done([@"{\"code\": 0, \"message\": \"Stopped by a plugin\"}" dataUsingEncoding:NSUTF8StringEncoding], response, nil);
}

// Discord hears of its upload's place, and so do we.
static Done remembering(NSURLRequest *request, Done done) {
    if (!done || !uploadIn(request)) return done;
    return ^(NSData *data, NSURLResponse *response, NSError *error) {
        remember(data);
        done(data, response, error);
    };
}

typedef NSURLSessionTask *(^Start)(NSData *changed, Done then);
// A request that waits for the user.
@interface CinderHeld : NSObject
@property(nonatomic, copy) NSString *key;
@property(nonatomic) NSURLRequest *request;
@property(nonatomic) NSData *body;
@property(nonatomic, copy) Start start;
@property(nonatomic, copy) Done done;
@property(nonatomic) NSDate *at;
@end
@implementation CinderHeld
@end
// What one question is about.
@interface CinderAsked : NSObject
@property(nonatomic) NSMutableArray<CinderHeld *> *held;
@property(nonatomic) NSDate *at;
@property(nonatomic, copy) NSString *upload;   // the channel, when these are uploads
@end
@implementation CinderAsked
@end

static const NSTimeInterval kTogether = 1;
static BOOL decided(CinderHeld *held, CinderChoice choice, CinderTransform transform, CinderHold *rules);

// Until the user has decided, Discord's code waits as for a slow connection: `done` hasn't been called. After about half
// a minute it makes the same request again. That one takes the place of the first, and there is still one question. The
// files of a message come in requests of their own at the same moment, and they are one question as well.
static void hold(NSURLRequest *request, NSData *body, NSString *why, CinderTransform transform, CinderHold *rules, Start start, Done done) {
    static NSMutableArray<CinderAsked *> *open;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ open = [NSMutableArray new]; });
    CinderHeld *held = [CinderHeld new], *before = nil;
    held.key = keyOf(request, body);
    held.request = request;
    held.body = body;
    held.start = start;
    held.done = done;
    held.at = NSDate.date;
    CinderAsked *asked = nil;
    NSString *upload = uploadIn(request);
    @synchronized (open) {
        for (CinderAsked *one in open) for (CinderHeld *other in one.held) if ([other.key isEqualToString:held.key]) { asked = one; before = other; }
        if (before) [asked.held replaceObjectAtIndex:[asked.held indexOfObjectIdenticalTo:before] withObject:held];
        else for (CinderAsked *one in open) if (!asked && upload && [one.upload isEqualToString:upload] && -one.at.timeIntervalSinceNow < kTogether) {
            asked = one;
            [one.held addObject:held];
        }
        if (!asked) {
            CinderAsked *mine = [CinderAsked new];
            mine.held = [NSMutableArray arrayWithObject:held];
            mine.at = held.at;
            mine.upload = upload;
            [open addObject:mine];
            rules.ask(why, isAboutFiles(request, body), ^BOOL { return !why || whyNot(request, body, rules) != nil; }, ^(CinderChoice choice) {
                dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
                    NSArray<CinderHeld *> *all;
                    @synchronized (open) {
                        all = [mine.held copy];
                        [open removeObjectIdenticalTo:mine];
                    }
                    BOOL late = NO;
                    for (CinderHeld *one in all) late |= decided(one, choice, transform, rules);
                    if (late && rules.late) rules.late();
                });
            });
        }
    }
    if (before) refuse(before.request, before.done);   // nobody listens to it any more
}

// YES when nobody waits for it any more, so that Discord has to make the request again.
static BOOL decided(CinderHeld *held, CinderChoice choice, CinderTransform transform, CinderHold *rules) {
    NSData *changed = nil;
    NSString *next;
    Fate fate = FateStop;
    if (choice == CinderChoiceAnyway) {
        if (-held.at.timeIntervalSinceNow > CinderListens) {
            later(held.key, YES, NO);
            refuse(held.request, held.done);
            return YES;
        }
        changed = asTyped(held.request, held.body);
        fate = FateLet;
    } else if (choice == CinderChoiceAgain) {
        changed = held.body;
        fate = fateOf(held.request, &changed, transform, rules, &next);
    }
    if (fate == FateHold) hold(held.request, held.body, next, transform, rules, held.start, held.done);
    else if (fate == FateStop) refuse(held.request, held.done);
    else [held.start(changed, fate == FateLet ? remembering(held.request, held.done) : held.done) resume];
    return NO;
}

BOOL CinderHookRequests(BOOL (^ours)(const void *caller), CinderTransform transform, CinderHold *rules, dispatch_block_t seen) {
    Fate (^rewrite)(const void *, NSURLRequest *, NSData *__strong *, NSString *__strong *) = ^Fate(const void *caller, NSURLRequest *request, NSData *__strong *body, NSString *__strong *why) {
        if (!ours(caller) || !isAPI(request.URL)) {
            *body = nil;
            return FateGo;
        }
        seen();
        return fateOf(request, body, transform, rules, why);
    };
    // Before it starts, so nothing goes out. Whoever waits for an answer gets one (refuse).
    id (^stopped)(Fate, id) = ^id(Fate fate, NSURLSessionTask *task) {
        if (fate == FateStop || fate == FateHold) [task cancel];
        return task;
    };
    Done nobody = ^(NSData *data, NSURLResponse *response, NSError *error) {};
    // The caller is the code that sent the message to the session: blocks behind an IMP are jumped to.
    id (^send)(IMP) = ^id(IMP original) {
        SEL selector = @selector(dataTaskWithRequest:);
        return ^id(id session, NSURLRequest *request) {
            NSData *body = request.HTTPBody;
            NSString *why;
            // There is nobody to answer later, so one that is held is stopped.
            Fate fate = rewrite(__builtin_return_address(0), request, &body, &why);
            return stopped(fate, ((id (*)(id, SEL, id))original)(session, selector, body ? withBody(request, body) : request));
        };
    };
    id (^sendThen)(IMP) = ^id(IMP original) {
        SEL selector = @selector(dataTaskWithRequest:completionHandler:);
        return ^id(id session, NSURLRequest *request, Done done) {
            NSData *body = request.HTTPBody;
            NSString *why;
            Fate fate = rewrite(__builtin_return_address(0), request, &body, &why);
            NSURLSessionTask *(^start)(NSData *, Done) = ^NSURLSessionTask *(NSData *changed, Done then) {
                return ((id (*)(id, SEL, id, id))original)(session, selector, changed ? withBody(request, changed) : request, then);
            };
            if (fate == FateLet) return start(body, remembering(request, done));
            if (fate == FateGo || !done) return stopped(fate, start(body, done));
            if (fate == FateStop) {
                dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{ refuse(request, done); });
                return stopped(fate, start(nil, nobody));
            }
            hold(request, request.HTTPBody, why, transform, rules, start, done);
            return stopped(fate, start(nil, nobody));
        };
    };
    id (^uploadThen)(IMP) = ^id(IMP original) {
        SEL selector = @selector(uploadTaskWithRequest:fromData:completionHandler:);
        return ^id(id session, NSURLRequest *request, NSData *data, Done done) {
            NSData *body = data;
            NSString *why;
            Fate fate = rewrite(__builtin_return_address(0), request, &body, &why);
            NSURLSessionTask *(^start)(NSData *, Done) = ^NSURLSessionTask *(NSData *changed, Done then) {
                return ((id (*)(id, SEL, id, id, id))original)(session, selector, changed ? withLength(request, changed) : request, changed ?: data, then);
            };
            if (fate == FateLet) return start(body, remembering(request, done));
            if (fate == FateGo || !done) return stopped(fate, start(body, done));
            if (fate == FateStop) {
                dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{ refuse(request, done); });
                return stopped(fate, start(nil, nobody));
            }
            hold(request, data, why, transform, rules, start, done);
            return stopped(fate, start(nil, nobody));
        };
    };
    for (Class cls in sessionsWith(@selector(dataTaskWithRequest:))) CinderReplaceMethod(cls, @selector(dataTaskWithRequest:), send);
    for (Class cls in sessionsWith(@selector(uploadTaskWithRequest:fromData:completionHandler:))) CinderReplaceMethod(cls, @selector(uploadTaskWithRequest:fromData:completionHandler:), uploadThen);
    BOOL hooked = NO;
    for (Class cls in sessionsWith(@selector(dataTaskWithRequest:completionHandler:))) hooked |= CinderReplaceMethod(cls, @selector(dataTaskWithRequest:completionHandler:), sendThen);
    return hooked;
}

BOOL CinderIsPhoenix(const void *code) {
    Dl_info info, own;
    if (!code || !dladdr(code, &info) || !info.dli_fname) return NO;
    // One of our hooks can sit around another; the outer one has looked at the real caller or passes on all.
    if (dladdr((const void *)CinderIsPhoenix, &own) && info.dli_fbase == own.dli_fbase) return CinderPhoenixImage() != NULL;
    return strstr(info.dli_fname, "/PhoenixFatClient.framework/") != NULL;
}

const void *CinderPhoenixImage(void) {
    for (uint32_t i = 0; i < _dyld_image_count(); i++) {
        const char *name = _dyld_get_image_name(i);
        if (name && strstr(name, "/PhoenixFatClient.framework/")) return _dyld_get_image_header(i);
    }
    return NULL;
}
