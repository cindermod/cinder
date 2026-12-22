#import "Host.h"

CinderOutcome CinderReadAnswer(id answer, NSString **text) {
    *text = nil;
    if (![answer isKindOfClass:NSDictionary.class]) return CinderOutcomeNone;
    if ([answer[@"cancel"] isEqual:@YES]) return CinderOutcomeStopped;
    if (![answer count]) return CinderOutcomeSame;
    NSDictionary *body = answer[@"body"];
    NSString *content = [body isKindOfClass:NSDictionary.class] ? body[@"content"] : nil;
    if (answer[@"cancel"] || ![content isKindOfClass:NSString.class]) return CinderOutcomeNone;
    *text = content;
    return CinderOutcomeChanged;
}

CinderTransform CinderInTime(CinderTransform transform, NSTimeInterval seconds, BOOL (^fault)(void)) {
    // A queue of its own, so that the end comes also when Cinder has filled the shared ones.
    dispatch_queue_t clock = dispatch_queue_create("dev.inimi.cinder.clock", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INITIATED, 0));
    return ^(NSString *text, NSString *channel, NSString *edited, void (^done)(CinderOutcome, NSString *)) {
        NSObject *lock = [NSObject new];
        __block BOOL answered = NO;
        void (^once)(CinderOutcome, NSString *) = ^(CinderOutcome outcome, NSString *changed) {
            @synchronized (lock) {
                if (answered) return;
                answered = YES;
            }
            // Half of a character has no UTF-8, so no request could hold it. Only making the JSON tells for sure.
            BOOL good = outcome == CinderOutcomeSame || outcome == CinderOutcomeStopped
                || (outcome == CinderOutcomeChanged && [changed isKindOfClass:NSString.class] && [NSJSONSerialization dataWithJSONObject:@[changed] options:0 error:nil]);
            if (!good) outcome = fault() ? CinderOutcomeNone : CinderOutcomeSame;
            done(outcome, outcome == CinderOutcomeChanged ? changed : nil);
        };
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(seconds * NSEC_PER_SEC)), clock, ^{ once(CinderOutcomeNone, nil); });
        @try {
            transform(text, channel, edited, once);
        } @catch (NSException *) {
            once(CinderOutcomeNone, nil);
        }
    };
}
