#import "HookWatch.h"

const NSTimeInterval CinderHangSeconds = 8;

@implementation CinderHookWatch {
    CinderRecovery *_notes;
    NSTimeInterval (^_clock)(void);
    NSTimeInterval _started;
    BOOL _runs;
}

- (instancetype)initWithRecovery:(CinderRecovery *)notes clock:(NSTimeInterval (^)(void))clock {
    if ((self = [super init])) {
        _notes = notes;
        _clock = [clock copy];
    }
    return self;
}

- (BOOL)begin {
    if (![_notes begin]) return NO;
    [_notes settle];  // nothing risky yet: Discord may start its other client, or no engine at all
    return YES;
}

- (BOOL)engineStarts {
    @synchronized (self) {
        _runs = NO;
        _started = _clock();
        return [_notes arm];
    }
}

- (void)engineRuns {
    @synchronized (self) { _runs = YES; }
}

- (void)settle:(BOOL)confirmed {
    @synchronized (self) {
        if (!_runs) return;  // another engine has started since
        confirmed ? [_notes worked] : [_notes settle];
    }
}

- (void)leaving {
    @synchronized (self) {
        if (_runs || _clock() - _started < CinderHangSeconds) [_notes settle];
    }
}

@end
