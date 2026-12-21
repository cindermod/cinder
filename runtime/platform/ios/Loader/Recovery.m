#import "Recovery.h"

static NSString *const kBuild = @"build", *const kRan = @"ran", *const kArmed = @"armed", *const kCrashes = @"crashes", *const kSkip = @"skip";

@implementation CinderRecovery {
    NSURL *_file;
    NSString *_build;
    BOOL _ran, _armed;
    NSInteger _crashes, _skip;
}

- (instancetype)initWithFile:(NSURL *)file build:(NSString *)build {
    if ((self = [super init])) {
        _file = file;
        _build = [build copy];
    }
    return self;
}

- (NSInteger)skipsLeft {
    @synchronized (self) { return _skip; }
}

- (BOOL)save {
    NSDictionary *state = @{kBuild: _build, kRan: @(_ran), kArmed: @(_armed), kCrashes: @(_crashes), kSkip: @(_skip)};
    [NSFileManager.defaultManager createDirectoryAtURL:_file.URLByDeletingLastPathComponent
                           withIntermediateDirectories:YES attributes:nil error:nil];
    return [state writeToURL:_file error:nil];
}

- (BOOL)begin {
    @synchronized (self) {
        NSDictionary *last = [NSDictionary dictionaryWithContentsOfURL:_file error:nil];
        if ([last[kBuild] isEqual:_build]) {
            _crashes = MAX(0, [last[kCrashes] integerValue]);
            _skip = MAX(0, [last[kSkip] integerValue]);
            if ([last[kArmed] boolValue]) {
                _crashes++;
                _skip = 1 << MIN(_crashes - 1, 3);
            } else if ([last[kRan] boolValue]) {
                _crashes = MAX(0, _crashes - 1);
            }
        }
        _ran = _armed = _skip == 0;
        if (!_ran) _skip--;
        return [self save] && _ran;
    }
}

- (BOOL)arm {
    @synchronized (self) {
        _armed = YES;
        return [self save];
    }
}

- (void)settle {
    @synchronized (self) {
        if (!_armed) return;
        _armed = NO;
        [self save];
    }
}

@end
