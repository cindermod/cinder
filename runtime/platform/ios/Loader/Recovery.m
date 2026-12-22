#import "Recovery.h"

static NSString *const kBuild = @"build", *const kArmed = @"armed", *const kSettled = @"settled";
static NSString *const kCrashes = @"crashes", *const kSkip = @"skip";

@implementation CinderRecovery {
    NSURL *_file;
    NSString *_build;
    BOOL _armed, _settled;
    NSInteger _crashes, _skip;
}

static BOOL explained;
+ (BOOL)explained { return explained; }
+ (void)setExplained:(BOOL)value { explained = value; }

+ (instancetype)notesFor:(NSString *)part {
    // The installed app and Cinder, so a new package starts without old crashes.
    NSString *version = [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleVersion"] ?: @"";
    NSString *binary = [NSBundle bundleForClass:self].executablePath;
    NSDate *built = [NSFileManager.defaultManager attributesOfItemAtPath:binary error:nil].fileModificationDate;
    NSURL *folder = [NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject;
    return [[self alloc] initWithFile:[folder URLByAppendingPathComponent:[NSString stringWithFormat:@"Cinder/%@.plist", part]]
                                build:[NSString stringWithFormat:@"%@ %.0f", version, built.timeIntervalSince1970]];
}

- (instancetype)initWithFile:(NSURL *)file build:(NSString *)build {
    if ((self = [super init])) {
        _file = file;
        _build = [build copy];
        // The user has deleted everything Cinder had stored. What is going on right now stays noted.
        __weak CinderRecovery *weak = self;
        [NSNotificationCenter.defaultCenter addObserverForName:@"CinderForgot" object:nil queue:nil usingBlock:^(NSNotification *note) { [weak forget]; }];
    }
    return self;
}

- (void)forget {
    @synchronized (self) {
        _crashes = _skip = 0;
        if (_armed) [self save];
        else [NSFileManager.defaultManager removeItemAtURL:_file error:nil];
    }
}

- (NSInteger)skipsLeft {
    @synchronized (self) { return _skip; }
}

- (BOOL)save {
    NSDictionary *state = @{kBuild: _build, kArmed: @(_armed), kSettled: @(_settled), kCrashes: @(_crashes), kSkip: @(_skip)};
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
            if ([last[kArmed] boolValue] && !explained) {
                _crashes++;
                _skip = 1 << MIN(_crashes - 1, 3);
            } else if ([last[kSettled] boolValue]) {
                _crashes = MAX(0, _crashes - 1);
            }
        }
        BOOL left = _skip > 0;
        if (left) _skip--;
        return [self save] && !left;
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
        _settled = YES;
        [self save];
    }
}

- (void)worked {
    @synchronized (self) {
        if (!_armed && !_crashes) return;
        _armed = NO;
        _settled = YES;
        _crashes = 0;
        [self save];
    }
}

@end
