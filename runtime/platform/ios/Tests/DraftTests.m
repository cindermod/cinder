#import <XCTest/XCTest.h>
#import "PhoenixDraft.h"
#import "PhoenixMessages.h"

// Phoenix's classes, reduced to what the hook uses, under their real names. The box tells `Guest` about
// each change at once, and the button about a press, as the real ones do with the Rust side.
@interface Guest : NSObject
+ (Guest *)shared;
@property(nonatomic, copy) NSString *text;
@property(nonatomic) NSMutableArray<NSString *> *events, *sent;
@property(nonatomic) BOOL refuses;  // slow mode
@property(nonatomic, weak) UITextView *view;
- (void)send;
@end

@interface _TtC14LibdiscordHost8InputBox : UIView <UITextViewDelegate> {
@public
    bool chatInput, hardwareEnterSubmits, returnSubmits, suppress;
}
@end
@implementation _TtC14LibdiscordHost8InputBox
- (void)textViewDidChange:(UITextView *)view {
    if (suppress) return;
    [Guest.shared.events addObject:[@"text " stringByAppendingString:view.text]];
    Guest.shared.text = view.text;
}
- (BOOL)textView:(UITextView *)view shouldChangeTextInRange:(NSRange)range replacementText:(NSString *)text {
    if (![text isEqualToString:@"\n"] || !returnSubmits) return YES;
    XCTAssertLessThanOrEqual(NSMaxRange(range), view.text.length);
    [Guest.shared send];
    return NO;
}
@end

@interface _TtC14LibdiscordHost11KeyTextView : UITextView
- (void)hardwareEnterPressed;
@end
@implementation _TtC14LibdiscordHost11KeyTextView
- (void)hardwareEnterPressed { [Guest.shared send]; }
@end

@interface _TtC14LibdiscordHost7BoxView : UIView
@end
@implementation _TtC14LibdiscordHost7BoxView
- (BOOL)accessibilityActivate {
    if (![self.accessibilityIdentifier isEqual:@"send"]) return NO;
    [Guest.shared send];
    return YES;
}
@end

@interface _TtC14LibdiscordHostP33_00000000000000000000000000000000P8Handlers : NSObject {
@public
    UITapGestureRecognizer *tap;
}
- (void)pressed;
@end
@implementation _TtC14LibdiscordHostP33_00000000000000000000000000000000P8Handlers
- (void)pressed { [Guest.shared send]; }
@end
typedef _TtC14LibdiscordHost8InputBox Box;
typedef _TtC14LibdiscordHostP33_00000000000000000000000000000000P8Handlers Handlers;

static NSString *(^g_plugins)(NSString *text, NSString *channel, NSString *edited);
static NSString *const kStop = @"stop!";
static NSString *plugins(NSString *text) { return g_plugins(text, @"", nil) ?: text; }
static NSTimeInterval g_slow;  // how long the plugins take in the box
static CinderTransform const run = ^(NSString *text, NSString *channel, NSString *edited, void (^done)(CinderOutcome, NSString *)) {
    NSString *out = g_plugins(text, channel, edited);
    CinderOutcome what = out == kStop ? CinderOutcomeStopped : out ? CinderOutcomeChanged : CinderOutcomeSame;
    if (!g_slow || channel.length) return done(what, out);
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(g_slow * NSEC_PER_SEC)), dispatch_get_global_queue(0, 0), ^{ done(what, out); });
};

@implementation Guest
+ (Guest *)shared {
    static Guest *guest;
    if (!guest) guest = [Guest new];
    return guest;
}
- (void)send {
    [self.events addObject:@"send"];
    if (self.refuses || !self.text.length) return;
    // What it shows at once is what it sends.
    NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:@"https://discord.com/api/v9/channels/1/messages"]];
    request.HTTPMethod = @"POST";
    NSString *shown = [self.text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    shown = [shown stringByReplacingOccurrencesOfString:@"@Bob Smith" withString:@"<@9>"];
    NSData *body = [NSJSONSerialization dataWithJSONObject:@{@"content": shown} options:0 error:nil];
    NSData *changed = CinderRewriteMessage(request, body, run, NULL);
    NSString *arrives = [NSJSONSerialization JSONObjectWithData:changed ?: body options:0 error:nil][@"content"];
    [self.sent addObject:[NSString stringWithFormat:@"%@ -> %@", shown, arrives]];
    self.view.text = self.text = @"";
}
@end

@interface DraftTests : XCTestCase
@end

@implementation DraftTests {
    UIWindow *_window;
    Box *_box;
    _TtC14LibdiscordHost11KeyTextView *_input;
    Handlers *_button;
    UIView *_send;
}

static int g_changed;

+ (void)setUp {
    // Like Text Replace. "again" has the shortcut in its result, so a second run would show.
    g_plugins = ^NSString *(NSString *text, NSString *channel, NSString *edited) {
        text = [text stringByReplacingOccurrencesOfString:@"/hi" withString:@"hello there"];
        text = [text stringByReplacingOccurrencesOfString:@"again" withString:@"again and again"];
        return [text stringByReplacingOccurrencesOfString:@"gone" withString:@""];
    };
    BOOL hooked = CinderHookDrafts(@"send", ^BOOL(UIView *box) { return CinderIsMessageBox(box); }, run, ^{ g_changed++; });
    NSAssert(hooked, @"the classes are there");
}

- (void)setUp {
    _window = [[UIWindow alloc] initWithFrame:CGRectMake(0, 0, 390, 844)];
    UIView *composer = [[UIView alloc] initWithFrame:CGRectMake(0, 700, 390, 60)];
    [_window addSubview:composer];
    _box = [[Box alloc] initWithFrame:CGRectMake(0, 0, 300, 60)];
    _box->chatInput = _box->hardwareEnterSubmits = true;
    _input = [[_TtC14LibdiscordHost11KeyTextView alloc] initWithFrame:_box.bounds];
    _input.delegate = _box;
    [_box addSubview:_input];
    [composer addSubview:_box];
    UIView *right = [[UIView alloc] initWithFrame:CGRectMake(300, 0, 90, 60)];
    _send = [[_TtC14LibdiscordHost7BoxView alloc] initWithFrame:CGRectMake(0, 0, 60, 60)];
    _send.accessibilityIdentifier = @"send";
    [right addSubview:_send];
    [composer addSubview:right];
    _button = [Handlers new];
    _button->tap = [[UITapGestureRecognizer alloc] initWithTarget:_button action:@selector(pressed)];
    [_send addGestureRecognizer:_button->tap];
    [_window makeKeyAndVisible];
    Guest.shared.events = [NSMutableArray new];
    Guest.shared.sent = [NSMutableArray new];
    Guest.shared.refuses = NO;
    Guest.shared.view = _input;
    g_changed = 0;
}

- (void)tearDown {
    [_input resignFirstResponder];
    _window.hidden = YES;
}

- (void)type:(NSString *)text {
    _input.text = @"";
    [_input insertText:text];
    XCTAssertEqualObjects(Guest.shared.text, text, @"nothing is changed while typing");
    [Guest.shared.events removeAllObjects];
}

// Shown at once -> what arrives. They have to be the same.
- (void)expect:(NSString *)text {
    XCTAssertEqualObjects(Guest.shared.sent, @[([NSString stringWithFormat:@"%@ -> %@", text, text])]);
    [Guest.shared.sent removeAllObjects];
}

- (void)testEveryWayToSend {
    NSDictionary<NSString *, dispatch_block_t> *ways = @{
        @"button": ^{ [self->_button pressed]; },
        @"VoiceOver": ^{ XCTAssertTrue([self->_send accessibilityActivate]); },
        @"hardware Return": ^{ [self->_input hardwareEnterPressed]; },
        @"Return": ^{
            self->_box->returnSubmits = true;
            XCTAssertFalse([self->_box textView:self->_input shouldChangeTextInRange:self->_input.selectedRange replacementText:@"\n"]);
        }};
    for (NSString *way in ways) {
        [self type:@"/hi you"];
        ways[way]();
        XCTAssertEqualObjects(Guest.shared.events, (@[@"text hello there you", @"send"]), @"%@: the text first, then the send, each once", way);
        [self expect:@"hello there you"];
        XCTAssertEqualObjects(_input.text, @"");
        _box->returnSubmits = false;
    }
    XCTAssertEqual(g_changed, 4);
    [self type:@"/hi"];
    XCTAssertTrue([_box textView:_input shouldChangeTextInRange:_input.selectedRange replacementText:@"\n"]);
    XCTAssertEqualObjects(_input.text, @"/hi", @"Return that makes a new line changes nothing");
}

- (void)testTexts {
    NSDictionary *texts = @{
        @"nothing to do": @"nothing to do",
        @"  /hi  ": @"hello there",
        @"one\n/hi\n\ntwo /hi": @"one\nhello there\n\ntwo hello there",
        @"👩‍👩‍👧 é /hi 日本 🔥": @"👩‍👩‍👧 é hello there 日本 🔥",
        @"again": @"again and again",
        @"a gone b": @"a  b",
        @"/hi": @"hello there"};
    for (NSString *text in texts) {
        [self type:text];
        [_button pressed];
        [self expect:texts[text]];
    }
}

- (void)testAMentionStaysAndNothingIsChangedTwice {
    [self type:@"@Bob Smith again"];
    [_button pressed];
    XCTAssertEqualObjects(Guest.shared.events.firstObject, @"text @Bob Smith again and again");
    [self expect:@"<@9> again and again"];
}

// These are left to the request, which changes them as before.
- (void)testUnclearTextsAreLeftToTheRequest {
    NSDictionary *texts = @{@"/hi /me": @"hello there /me", @"/me /hi": @"/me hello there", @"@/hi you": @"@hello there you",
                            @"https://discord.gg/hi/again": @"https://discord.gg/hi/again"};
    for (NSString *text in texts) {
        [self type:text];
        [_button pressed];
        NSString *shown = [text isEqual:@"/hi /me"] ? texts[text] : text;
        XCTAssertEqualObjects(Guest.shared.sent, @[([NSString stringWithFormat:@"%@ -> %@", shown, texts[text]])]);
        [Guest.shared.sent removeAllObjects];
    }
}

- (void)testMarkedText {
    [_input becomeFirstResponder];
    [self type:@"/hi "];
    [_input setMarkedText:@"に" selectedRange:NSMakeRange(1, 0)];
    XCTAssertNotNil(_input.markedTextRange);
    XCTAssertEqual(CinderChangeDraft(_box, run, nil, ^{}), CinderDraftGo);
    XCTAssertEqualObjects(_input.text, @"/hi に");
    XCTAssertNotNil(_input.markedTextRange, @"still being written");
    [_input unmarkText];
    [_button pressed];
    [self expect:@"hello there に"];
}

- (void)testARefusedSendGivesTheTextBack {
    Guest.shared.refuses = YES;
    [self type:@"again"];
    [_button pressed];
    XCTAssertEqualObjects(_input.text, @"again and again");
    [_button pressed];
    XCTAssertEqualObjects(_input.text, @"again and again", @"a second tap changes nothing more");
    XCTAssertEqual(g_changed, 1);
    [self waitSeconds:3.5];
    XCTAssertEqualObjects(_input.text, @"again");
    XCTAssertEqualObjects(Guest.shared.text, @"again");
    Guest.shared.refuses = NO;
    [_button pressed];
    [self expect:@"again and again"];
}

- (void)testTypingOnAfterARefusedSendIsKept {
    Guest.shared.refuses = YES;
    [self type:@"/hi"];
    [_button pressed];
    [_input insertText:@", more"];
    [self waitSeconds:3.5];
    XCTAssertEqualObjects(_input.text, @"hello there, more");
}

- (void)testASentMessageDoesNotComeBack {
    [self type:@"/hi"];
    [_button pressed];
    [_input insertText:@"hello there"];
    [self waitSeconds:3.5];
    XCTAssertEqualObjects(_input.text, @"hello there", @"typed anew");
}

- (void)testOtherButtonsAndBoxes {
    [self type:@"/hi"];
    _send.accessibilityIdentifier = @"composer.attachments";
    [_button pressed];
    XCTAssertEqualObjects(Guest.shared.events, @[@"send"], @"not the send button");
    [self type:@"/hi"];
    _send.accessibilityIdentifier = @"send";
    _box->chatInput = false;
    [_button pressed];
    [_input hardwareEnterPressed];
    XCTAssertEqualObjects([Guest.shared.events subarrayWithRange:NSMakeRange(0, 1)], @[@"send"], @"not the message box");
    _box->chatInput = true;
    Box *second = [Box new];
    second->chatInput = true;
    [_box.superview addSubview:second];
    [self type:@"/hi"];
    [_button pressed];
    XCTAssertEqualObjects(Guest.shared.events, @[@"send"], @"two boxes: unclear which");
    XCTAssertEqual(g_changed, 0);
}

- (void)testACancelledMessageStaysInTheBox {
    NSString *(^before)(NSString *, NSString *, NSString *) = g_plugins;
    g_plugins = ^NSString *(NSString *text, NSString *channel, NSString *edited) { return kStop; };
    [self type:@"not this"];
    [Guest.shared.events removeAllObjects];
    [_button pressed];
    XCTAssertTrue([_send accessibilityActivate]);
    [_input hardwareEnterPressed];
    _box->returnSubmits = true;
    XCTAssertFalse([_box textView:_input shouldChangeTextInRange:_input.selectedRange replacementText:@"\n"]);
    XCTAssertEqualObjects(Guest.shared.events, @[], @"Phoenix never hears of it");
    XCTAssertEqualObjects(_input.text, @"not this");
    XCTAssertEqual(g_changed, 0);
    g_plugins = before;
}

- (void)testASlowPluginHoldsTheMessageNotDiscord {
    g_slow = 0.8;
    [self type:@"/hi"];
    [Guest.shared.events removeAllObjects];
    NSDate *start = NSDate.date;
    [_button pressed];
    [_button pressed];
    XCTAssertLessThan(-start.timeIntervalSinceNow, 0.6, @"a second press doesn't wait again");
    XCTAssertEqualObjects(Guest.shared.events, @[], @"held");
    XCTAssertEqualObjects(_input.text, @"/hi");
    [self waitSeconds:1.2];
    [self expect:@"hello there"];

    // The user writes on: nothing is sent behind their back.
    [self type:@"/hi"];
    [_button pressed];
    [_input insertText:@" wait"];
    [self waitSeconds:1.2];
    XCTAssertEqual(Guest.shared.sent.count, 0u);
    XCTAssertEqualObjects(_input.text, @"/hi wait");

    NSString *(^before)(NSString *, NSString *, NSString *) = g_plugins;
    g_plugins = ^NSString *(NSString *text, NSString *channel, NSString *edited) { return kStop; };
    [_button pressed];
    [self waitSeconds:1.2];
    XCTAssertEqual(Guest.shared.sent.count, 0u, @"cancelled late is cancelled");
    XCTAssertEqualObjects(_input.text, @"/hi wait");
    g_plugins = before;
    g_slow = 0;
}

// A fault of Cinder's own: no answer, or an exception. In the box and in the request.
- (void)testAFaultKeepsNobodyFromSending {
    __block BOOL guarded = NO;
    NSMutableArray<NSNumber *> *heard = [NSMutableArray new];
    CinderTransform silent = ^(NSString *text, NSString *channel, NSString *edited, void (^done)(CinderOutcome, NSString *)) {};
    CinderTransform broken = ^(NSString *text, NSString *channel, NSString *edited, void (^done)(CinderOutcome, NSString *)) { [NSException raise:@"x" format:@"y"]; };
    CinderTransform noNote = ^(NSString *text, NSString *channel, NSString *edited, void (^done)(CinderOutcome, NSString *)) { done(CinderOutcomeNone, nil); };
    NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:@"https://discord.com/api/v9/channels/1/messages"]];
    request.HTTPMethod = @"POST";
    NSData *body = [@"{\"content\":\"as typed\"}" dataUsingEncoding:NSUTF8StringEncoding];
    CinderTransform noText = ^(NSString *text, NSString *channel, NSString *edited, void (^done)(CinderOutcome, NSString *)) { done(CinderOutcomeChanged, nil); };
    CinderTransform halfACharacter = ^(NSString *text, NSString *channel, NSString *edited, void (^done)(CinderOutcome, NSString *)) {
        done(CinderOutcomeChanged, [NSString stringWithCharacters:(const unichar[]){0xD83D} length:1]);
    };
    for (CinderTransform fault in @[silent, broken, noNote, noText, halfACharacter]) {
        CinderTransform inTime = CinderInTime(fault, 0.5, ^BOOL { @synchronized (heard) { [heard addObject:@(guarded)]; } return guarded; });
        // What the button does: 1 the message goes on to its request, 0 it doesn't.
        int (^press)(void) = ^int {
            __block int sent = 0;
            if (CinderChangeDraft(self->_box, inTime, nil, ^{ sent++; }) == CinderDraftGo) sent++;
            [self waitSeconds:0.8];
            return sent;
        };
        BOOL (^goesOut)(void) = ^BOOL {
            BOOL cancelled = NO;
            @try {
                NSData *changed = CinderRewriteMessage(request, body, inTime, &cancelled);
                XCTAssertNil(changed, @"never changed");
                XCTAssertFalse(cancelled);
                return YES;
            } @catch (NSException *) { return NO; }   // CinderHookRequests asks the user then
        };
        [heard removeAllObjects];
        [self type:@"as typed"];
        guarded = NO;
        XCTAssertEqual(press(), 1, @"nothing protects: Discord isn't kept from sending");
        XCTAssertTrue(goesOut());
        XCTAssertEqualObjects(heard, (@[@NO, @NO]), @"and the log hears of it");
        guarded = YES;
        XCTAssertEqual(press(), 1, @"a plugin protects something: the request is held, not the box");
        XCTAssertFalse(goesOut());
        XCTAssertEqualObjects(heard, (@[@NO, @NO, @YES]), @"without asking the plugins a second time");
        XCTAssertFalse(goesOut(), @"tried again, they are asked again");
        XCTAssertEqualObjects(heard, (@[@NO, @NO, @YES, @YES]));
        XCTAssertEqualObjects(_input.text, @"as typed");
        guarded = NO;
        XCTAssertEqual(press(), 1, @"the plugin is off: the same message goes out");
        XCTAssertTrue(goesOut());
    }
}

// Only the three answers there are mean what they say. Any other is none, never "send the original".
- (void)testAnOddAnswerIsNone {
    NSString *text;
    XCTAssertEqual(CinderReadAnswer(@{}, &text), CinderOutcomeSame);
    XCTAssertEqual(CinderReadAnswer(@{@"cancel": @YES}, &text), CinderOutcomeStopped);
    XCTAssertEqual(CinderReadAnswer(@{@"body": @{@"content": @"hi", @"tts": @NO}}, &text), CinderOutcomeChanged);
    XCTAssertEqualObjects(text, @"hi");
    for (id odd in @[NSNull.null, @"hi", @1, @[], @{@"body": NSNull.null}, @{@"body": @"hi"}, @{@"body": @{}}, @{@"body": @{@"content": NSNull.null}},
                     @{@"body": @{@"content": @7}}, @{@"cancel": @NO}, @{@"cancel": NSNull.null, @"body": @{@"content": @"hi"}}, @{@"pending": @"x"}, @{@"other": @1}]) {
        XCTAssertEqual(CinderReadAnswer(odd, &text), CinderOutcomeNone, @"%@", odd);
        XCTAssertNil(text);
    }
    XCTAssertEqual(CinderReadAnswer(nil, &text), CinderOutcomeNone);
}

- (void)testALateAnswerCountsForNothing {
    __block void (^late)(CinderOutcome, NSString *);
    CinderTransform slow = ^(NSString *text, NSString *channel, NSString *edited, void (^done)(CinderOutcome, NSString *)) { late = done; };
    __block int answers = 0;
    CinderInTime(slow, 0.3, ^{ return YES; })(@"a", @"", nil, ^(CinderOutcome outcome, NSString *text) {
        answers++;
        XCTAssertEqual(outcome, CinderOutcomeNone);
    });
    [self waitSeconds:0.6];
    late(CinderOutcomeChanged, @"b");
    XCTAssertEqual(answers, 1);
}

- (void)testAnEditFromTheMenuIsLeftToTheRequest {
    [self type:@"/hi"];
    for (NSString *name in @[@"message.actions.edit", @"send"]) {
        _send.accessibilityIdentifier = name;
        [self type:@"/hi"];
        [_button pressed];
    }
    XCTAssertEqual(g_changed, 0);
    [self type:@"/hi"];
    [_button pressed];
    XCTAssertEqual(g_changed, 1, @"only that one send");
    for (NSString *name in @[@"message.actions.edit", @"composer.context.cancel", @"send"]) {
        _send.accessibilityIdentifier = name;
        [self type:@"/hi"];
        [_button pressed];
    }
    XCTAssertEqual(g_changed, 2, @"not after the edit was given up");
}

- (void)testAFailingPluginStopsNoMessage {
    NSString *(^before)(NSString *, NSString *, NSString *) = g_plugins;
    g_plugins = ^NSString *(NSString *text, NSString *channel, NSString *edited) { [NSException raise:@"x" format:@"y"]; return nil; };
    [self type:@"/hi"];
    XCTAssertThrows(plugins(@"/hi"));
    g_plugins = ^NSString *(NSString *text, NSString *channel, NSString *edited) { return nil; };  // switched off
    [_button pressed];
    [self expect:@"/hi"];
    g_plugins = before;
}

- (void)waitSeconds:(NSTimeInterval)seconds {
    XCTestExpectation *done = [self expectationWithDescription:@"time"];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(seconds * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{ [done fulfill]; });
    [self waitForExpectations:@[done] timeout:seconds + 5];
}

@end
