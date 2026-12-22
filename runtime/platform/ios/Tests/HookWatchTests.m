#import <XCTest/XCTest.h>
#import "HookWatch.h"

/// Each launch reads the note the one before left on disk, as after a real crash.
@interface HookWatchTests : XCTestCase
@end

@implementation HookWatchTests {
    NSURL *_file;
    NSTimeInterval _now;
}

- (void)setUp {
    _file = [[NSURL fileURLWithPath:NSTemporaryDirectory()] URLByAppendingPathComponent:[NSString stringWithFormat:@"%@/note.plist", NSUUID.UUID.UUIDString]];
}

- (CinderHookWatch *)launch {
    CinderRecovery *notes = [[CinderRecovery alloc] initWithFile:_file build:@"1"];
    return [[CinderHookWatch alloc] initWithRecovery:notes clock:^{ return self->_now; }];
}

- (void)testCrashWhileTheHookGoesIn {
    CinderHookWatch *app = [self launch];
    XCTAssertTrue([app begin]);
    XCTAssertTrue([app engineStarts]);  // it dies here
    XCTAssertFalse([[self launch] begin], @"the note was on disk before the risky part");
    app = [self launch];
    XCTAssertTrue([app begin], @"and only one start goes without the hook");
    XCTAssertTrue([app engineStarts]);
    [app engineRuns];  // it dies before that has settled
    XCTAssertFalse([[self launch] begin]);
    XCTAssertFalse([[self launch] begin], @"the second crash in a row costs two starts");
    XCTAssertTrue([[self launch] begin]);
}

- (void)testAHealthyStartStaysOn {
    for (NSNumber *confirmed in @[@NO, @YES]) {
        CinderHookWatch *app = [self launch];
        XCTAssertTrue([app begin]);
        XCTAssertTrue([app engineStarts]);
        [app engineRuns];
        [app settle:confirmed.boolValue];
    }
    XCTAssertTrue([[self launch] begin]);
}

- (void)testWithoutAnEngineNothingIsBlamed {
    XCTAssertTrue([[self launch] begin]);  // Phoenix runs, and crashes or not
    XCTAssertTrue([[self launch] begin]);
}

- (void)testReload {
    CinderHookWatch *app = [self launch];
    XCTAssertTrue([app begin] && [app engineStarts]);
    [app engineRuns];
    [app settle:YES];
    XCTAssertTrue([app engineStarts]);  // Discord reloads itself
    [app settle:YES];                   // the first engine's timer: this one hasn't run anything
    XCTAssertFalse([[self launch] begin], @"the new engine is watched on its own");

    app = [self launch];
    XCTAssertTrue([app begin] && [app engineStarts]);
    [app engineRuns];
    [app engineStarts];
    [app engineRuns];
    [app settle:NO];
    XCTAssertTrue([[self launch] begin], @"a reload that went well leaves nothing behind");
}

- (void)testClosingTheApp {
    CinderHookWatch *app = [self launch];
    XCTAssertTrue([app begin] && [app engineStarts]);
    _now += CinderHangSeconds - 1;
    [app leaving];
    XCTAssertTrue([[self launch] begin], @"closed in the first seconds: that says nothing");

    app = [self launch];
    XCTAssertTrue([app begin] && [app engineStarts]);
    _now += CinderHangSeconds + 1;
    [app leaving];
    XCTAssertFalse([[self launch] begin], @"it hung until the user gave up");

    app = [self launch];
    XCTAssertTrue([app begin] && [app engineStarts]);
    [app engineRuns];
    _now += 100;
    [app leaving];
    XCTAssertTrue([[self launch] begin], @"used and closed");
}

- (void)testConfirmedForgetsCrashes {
    [[self launch] begin];
    CinderHookWatch *app = [self launch];
    [app begin];
    [app engineStarts];  // crash 1
    XCTAssertFalse([[self launch] begin]);
    app = [self launch];
    XCTAssertTrue([app begin] && [app engineStarts]);
    [app engineRuns];
    [app settle:YES];
    app = [self launch];
    XCTAssertTrue([app begin] && [app engineStarts]);  // a crash much later
    XCTAssertFalse([[self launch] begin]);
    XCTAssertTrue([[self launch] begin], @"counts as the first one again");
}

- (void)testCrashesNowAndThenCostOneStartEach {
    for (int crash = 0; crash < 5; crash++) {
        CinderHookWatch *app = [self launch];
        XCTAssertTrue([app begin] && [app engineStarts], @"crash %d", crash);
        app = [self launch];
        XCTAssertFalse([app begin]);
        XCTAssertEqual(app.skipsLeft, 0);
        app = [self launch];
        XCTAssertTrue([app begin] && [app engineStarts]);
        [app engineRuns];
        [app settle:NO];  // it started, but no chat was opened
    }
}

- (void)testAStartWithoutAnEngineForgetsNothing {
    CinderHookWatch *app = [self launch];
    XCTAssertTrue([app begin] && [app engineStarts]);  // crash 1
    XCTAssertFalse([[self launch] begin]);
    XCTAssertTrue([[self launch] begin]);  // Phoenix runs
    app = [self launch];
    XCTAssertTrue([app begin] && [app engineStarts]);  // crash 2
    XCTAssertFalse([[self launch] begin]);
    XCTAssertFalse([[self launch] begin], @"the first one still counts");
    XCTAssertTrue([[self launch] begin]);
}

- (void)testNoNoteNoRisk {
    _file = [NSURL fileURLWithPath:@"/dev/null/note.plist"];
    CinderHookWatch *app = [self launch];
    XCTAssertFalse([app begin]);
    XCTAssertFalse([app engineStarts]);
}

@end
