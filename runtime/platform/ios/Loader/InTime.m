#import "Host.h"

CinderTransform CinderInTime(CinderTransform transform, NSTimeInterval seconds, BOOL (^guarded)(void), void (^unanswered)(BOOL)) {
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
            if (outcome == CinderOutcomeNone) {
                BOOL stop = guarded();
                unanswered(stop);
                outcome = stop ? CinderOutcomeStopped : CinderOutcomeSame;
                changed = nil;
            }
            done(outcome, changed);
        };
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(seconds * NSEC_PER_SEC)), clock, ^{ once(CinderOutcomeNone, nil); });
        @try {
            transform(text, channel, edited, once);
        } @catch (NSException *) {
            once(CinderOutcomeNone, nil);
        }
    };
}
