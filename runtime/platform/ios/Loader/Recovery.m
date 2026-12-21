#import "Recovery.h"

static NSString *const kBuild = @"build", *const kArmed = @"armed", *const kCrashes = @"crashes", *const kSkip = @"skip";

@implementation CinderRecovery {
    NSURL *_file;
    NSString *_build;
    BOOL _armed;
    NSInteger _crashes, _skip;
}

- (instancetype)initWithFile:(NSURL *)file build:(NSString *)build {
    if ((self = [super init])) {
        _file = file;
        _build = [build copy];
    }
    return self;
}

- (BOOL)save {
    NSDictionary *state = @{kBuild: _build, kArmed: @(_armed), kCrashes: @(_crashes), kSkip: @(_skip)};
    [NSFileManager.defaultManager createDirectoryAtURL:_file.URLByDeletingLastPathComponent
                           withIntermediateDirectories:YES attributes:nil error:nil];
    return [state writeToURL:_file error:nil];
}

- (BOOL)begin {
    @synchronized (self) { return [self start]; }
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

- (void)worked {
    @synchronized (self) {
        if (!_armed && !_crashes) return;
        _armed = NO;
        _crashes = 0;
        [self save];
    }
}

- (BOOL)start {
    NSDictionary *state = [NSDictionary dictionaryWithContentsOfURL:_file error:nil];
    if ([state[kBuild] isEqual:_build]) {
        _crashes = MAX(0, [state[kCrashes] integerValue]);
        _skip = MAX(0, [state[kSkip] integerValue]);
        if ([state[kArmed] boolValue]) {
            _crashes++;
            _skip = 1 << MIN(_crashes - 1, 3);
        }
    }
    if (_skip > 0) {
        _skip--;
        [self save];
        return NO;
    }
    return [self arm];
}

@end
