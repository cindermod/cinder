// Phoenix shows a message as soon as it is sent, from the text in its message box. To have the plugins'
// text there from the start, the box has to hold it before Phoenix hears about the send. Its box is a
// UIKit text view that reports each change to the Rust side at once, and so does the send button. So
// we change the text right before the button's own method runs, and Phoenix gets the two in order.
// Nothing is changed while the user types.
#import "PhoenixDraft.h"
#import <objc/runtime.h>
#import "PhoenixMessages.h"

static NSString *const kBox = @"_TtC14LibdiscordHost8InputBox";
static const NSTimeInterval kNotSent = 3, kHoldUp = 0.25;

#pragma mark - The text

static id<UITextInput> inputIn(UIView *box) {
    for (UIView *view in box.subviews)
        if ([view isKindOfClass:UITextView.class] || [view isKindOfClass:UITextField.class]) return (id<UITextInput>)view;
    return nil;
}

static NSString *textOf(id<UITextInput> input) {
    return [input textInRange:[input textRangeFromPosition:input.beginningOfDocument toPosition:input.endOfDocument]] ?: @"";
}

static UITextRange *rangeIn(id<UITextInput> input, NSRange range) {
    UITextPosition *start = [input positionFromPosition:input.beginningOfDocument offset:range.location];
    UITextPosition *end = start ? [input positionFromPosition:start offset:range.length] : nil;
    return end ? [input textRangeFromPosition:start toPosition:end] : nil;
}

// Words and the space between them, in order.
static NSArray<NSString *> *pieces(NSString *text) {
    NSMutableArray *out = [NSMutableArray new];
    NSCharacterSet *space = NSCharacterSet.whitespaceAndNewlineCharacterSet;
    for (NSUInteger i = 0; i < text.length;) {
        BOOL blank = [space characterIsMember:[text characterAtIndex:i]];
        NSUInteger end = i + 1;
        while (end < text.length && [space characterIsMember:[text characterAtIndex:end]] == blank) end++;
        [out addObject:[text substringWithRange:NSMakeRange(i, end - i)]];
        i = end;
    }
    return out;
}

@interface CinderEdit : NSObject
@property(nonatomic) NSRange range;  // in the old text
@property(nonatomic, copy) NSString *text;
@end
@implementation CinderEdit
@end

// What to replace, first to last. Words that stay the same are not touched, so a mention or emoji next
// to a change stays the one the user picked.
static NSArray<CinderEdit *> *edits(NSString *from, NSString *to) {
    NSArray<NSString *> *old = pieces(from), *new = pieces(to);
    NSOrderedCollectionDifference *difference = [new differenceFromArray:old];
    NSMutableIndexSet *gone = [NSMutableIndexSet new], *added = [NSMutableIndexSet new];
    for (NSOrderedCollectionChange *change in difference.removals) [gone addIndex:change.index];
    for (NSOrderedCollectionChange *change in difference.insertions) [added addIndex:change.index];
    NSMutableArray<CinderEdit *> *out = [NSMutableArray new];
    NSUInteger at = 0;
    for (NSUInteger i = 0, j = 0; i < old.count || j < new.count;) {
        if (![gone containsIndex:i] && ![added containsIndex:j]) {
            at += old[i].length;
            i++, j++;
            continue;
        }
        CinderEdit *edit = [CinderEdit new];
        NSMutableString *text = [NSMutableString new];
        NSUInteger start = at;
        while ([gone containsIndex:i]) at += old[i++].length;
        while ([added containsIndex:j]) [text appendString:new[j++]];
        edit.range = NSMakeRange(start, at - start);
        edit.text = text;
        // Only space since the last one: one edit, so Phoenix isn't told about half a replacement.
        CinderEdit *last = out.lastObject;
        NSUInteger end = NSMaxRange(last.range);
        NSString *between = last ? [from substringWithRange:NSMakeRange(end, start - end)] : @"x";
        if ([between stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length) {
            [out addObject:edit];
            continue;
        }
        last.range = NSMakeRange(last.range.location, at - last.range.location);
        last.text = [NSString stringWithFormat:@"%@%@%@", last.text, between, text];
    }
    return out;
}

static BOOL isUnclear(NSString *text, NSString *changed, NSArray<CinderEdit *> *all) {
    // Still a command afterwards: Phoenix may run it instead of sending it.
    if ([text hasPrefix:@"/"] && [changed hasPrefix:@"/"]) return YES;
    // U+FFFC stands for a picture in the text.
    NSCharacterSet *special = [NSCharacterSet characterSetWithCharactersInString:@"@#<\uFFFC"];
    for (CinderEdit *edit in all)
        if ([text rangeOfCharacterFromSet:special options:0 range:edit.range].location != NSNotFound) return YES;
    return NO;
}

// As typing does it: UIKit tells the keyboard and the box about the change.
static BOOL apply(id<UITextInput> input, NSArray<CinderEdit *> *all, NSString *result) {
    for (CinderEdit *edit in all.reverseObjectEnumerator) {
        UITextRange *range = rangeIn(input, edit.range);
        if (!range) break;
        [input replaceRange:range withText:edit.text];
    }
    return [textOf(input) isEqualToString:result];
}

// Puts the plugins' text into the box. NO: left alone, and the request gets it.
static BOOL put(UIView *box, id<UITextInput> input, NSString *text, NSString *changed) {
    NSArray<CinderEdit *> *all = edits(text, changed);
    if (isUnclear(text, changed, all)) return NO;
    // Before the change, because the request can follow at once on another thread.
    CinderChange *change = CinderMarkChanged(text, changed, [all valueForKey:@"text"]);
    NSMutableArray *removed = [NSMutableArray new];
    for (CinderEdit *edit in all) [removed addObject:[text substringWithRange:edit.range]];
    change.removed = removed;
    change.waiting = YES;
    if (!apply(input, all, changed)) {
        change.waiting = NO;
        if (![textOf(input) isEqualToString:text]) apply(input, edits(textOf(input), text), text);
        return NO;
    }
    // Phoenix empties the box when it takes the message. If it doesn't (slow mode, no permission), the
    // user gets back what they typed.
    __weak UIView *weakBox = box;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kNotSent * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        id<UITextInput> now = inputIn(weakBox);
        if (now && !now.markedTextRange && !change.sent && [textOf(now) isEqualToString:changed]) apply(now, edits(changed, text), text);
        change.waiting = NO;
    });
    return YES;
}

CinderDraft CinderChangeDraft(UIView *box, CinderTransform transform, dispatch_block_t changed, dispatch_block_t then) {
    static __weak UIView *busy;  // the box whose message a plugin is still working on
    id<UITextInput> input = inputIn(box);
    if (!input || input.markedTextRange) return CinderDraftGo;
    NSString *text = textOf(input);
    // A second tap before the first one was handled finds the text we left.
    if (!text.length || CinderIsWaiting(text) || CinderIsPickedLink(text)) return CinderDraftGo;
    if (busy && busy == box) return CinderDraftLater;

    __block CinderOutcome outcome = CinderOutcomeSame;
    __block NSString *result;
    dispatch_semaphore_t answered = dispatch_semaphore_create(0);
    NSLock *lock = [NSLock new];
    __block BOOL there = NO, late = NO;
    CinderDraft (^use)(void) = ^CinderDraft {
        if (outcome == CinderOutcomeStopped) return CinderDraftStopped;
        if (outcome == CinderOutcomeNone) CinderHoldNext();
        if (outcome == CinderOutcomeChanged && result && ![result isEqualToString:text] && put(box, input, text, result) && changed) changed();
        return CinderDraftGo;
    };
    transform(text, @"", nil, ^(CinderOutcome what, NSString *with) {
        [lock lock];
        outcome = what;
        result = with;
        there = YES;
        BOOL waited = late;
        [lock unlock];
        if (!waited) { dispatch_semaphore_signal(answered); return; }
        dispatch_async(dispatch_get_main_queue(), ^{
            if (busy == box) busy = nil;
            // Not if the user went on typing, or left the chat.
            if (!box.window || input.markedTextRange || ![textOf(input) isEqualToString:text]) return;
            if (use() == CinderDraftGo) then();
        });
    });
    dispatch_semaphore_wait(answered, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kHoldUp * NSEC_PER_SEC)));
    [lock lock];
    late = !there;
    [lock unlock];
    if (!late) return use();
    busy = box;
    return CinderDraftLater;
}

#pragma mark - The send

static BOOL flag(id object, const char *name) {
    Ivar ivar = class_getInstanceVariable(object_getClass(object), name);
    return ivar && *((const BOOL *)(__bridge const void *)object + ivar_getOffset(ivar));
}

BOOL CinderIsMessageBox(UIView *box) { return flag(box, "chatInput"); }

// The box that belongs to a send button: the only one in the closest view around both.
static UIView *boxNear(UIView *button, BOOL (^isBox)(UIView *)) {
    Class cls = NSClassFromString(kBox);
    UIView *around = button.superview;
    for (int level = 0; around && level < 12; level++, around = around.superview) {
        NSMutableArray<UIView *> *queue = [NSMutableArray arrayWithObject:around];
        UIView *found = nil;
        for (NSUInteger i = 0; i < queue.count && i < 500; i++) {
            UIView *view = queue[i];
            if ([view isKindOfClass:cls]) {
                if (!isBox(view) || view.hidden) continue;
                if (found) return nil;
                found = view;
            } else if (!view.hidden) [queue addObjectsFromArray:view.subviews];
        }
        if (found) return found;
    }
    return nil;
}

static UIView *boxAround(UIView *view) {
    Class cls = NSClassFromString(kBox);
    while (view && ![view isKindOfClass:cls]) view = view.superview;
    return view;
}

// The object that gets the taps of Phoenix's buttons. Its class is private to one Swift file, so it is
// found by what it has.
static Class pressClass(void) {
    unsigned count = 0;
    const char *image = class_getImageName(NSClassFromString(kBox));
    const char **names = image ? objc_copyClassNamesForImage(image, &count) : NULL;
    Class found = Nil;
    for (unsigned i = 0; i < count && !found; i++) {
        size_t length = strlen(names[i]);
        if (length < 9 || strcmp(names[i] + length - 9, "8Handlers")) continue;
        Class cls = objc_getClass(names[i]);
        if (class_getInstanceMethod(cls, NSSelectorFromString(@"pressed")) && class_getInstanceVariable(cls, "tap")) found = cls;
    }
    free(names);
    return found;
}

BOOL CinderHookDrafts(NSString *send, BOOL (^isBox)(UIView *), CinderTransform transform, dispatch_block_t changed) {
    Class box = NSClassFromString(kBox), press = pressClass(), text = NSClassFromString(@"_TtC14LibdiscordHost11KeyTextView");
    Class view = NSClassFromString(@"_TtC14LibdiscordHost7BoxView");
    if (!box || !press || !text || !view || !class_getInstanceVariable(box, "chatInput")) return NO;
    // The user picked "Edit" in a message's menu. Forgotten with the next send, whatever came of it.
    __block BOOL editing = NO;
    // Whatever goes wrong here, the send itself goes on, and the request gets the plugins.
    CinderDraft (^prepare)(UIView *, dispatch_block_t) = ^CinderDraft(UIView *found, dispatch_block_t then) {
        @try {
            if (!found || !isBox(found)) return CinderDraftGo;
            BOOL edit = editing;
            editing = NO;
            return edit ? CinderDraftGo : CinderChangeDraft(found, transform, changed, then);
        } @catch (NSException *) {
            return CinderDraftGo;
        }
    };
    // YES when the press must not be passed on.
    BOOL (^press_)(NSString *, UIView *, dispatch_block_t) = ^BOOL(NSString *name, UIView *button, dispatch_block_t then) {
        if ([name isEqualToString:send]) return prepare(boxNear(button, isBox), then) != CinderDraftGo;
        if ([name isEqualToString:@"message.actions.edit"]) editing = YES;
        else if ([@[@"message.actions.reply", @"composer.context.cancel"] containsObject:name ?: @""]) editing = NO;
        return NO;
    };
    SEL pressed = NSSelectorFromString(@"pressed"), enter = NSSelectorFromString(@"hardwareEnterPressed");
    Ivar tap = class_getInstanceVariable(press, "tap");
    CinderReplaceMethod(press, pressed, ^id(IMP original) {
        return ^(id me) {
            UIGestureRecognizer *recognizer = object_getIvar(me, tap);
            UIView *button = [recognizer isKindOfClass:UIGestureRecognizer.class] ? recognizer.view : nil;
            dispatch_block_t go = ^{ ((void (*)(id, SEL))original)(me, pressed); };
            if (!press_(button.accessibilityIdentifier, button, go)) go();
        };
    });
    // VoiceOver's double tap.
    CinderReplaceMethod(view, @selector(accessibilityActivate), ^id(IMP original) {
        return ^BOOL(UIView *button) {
            BOOL (^go)(void) = ^{ return ((BOOL (*)(id, SEL))original)(button, @selector(accessibilityActivate)); };
            return press_(button.accessibilityIdentifier, button, ^{ go(); }) ? YES : go();
        };
    });
    CinderReplaceMethod(text, enter, ^id(IMP original) {
        return ^(UIView *me) {
            UIView *around = boxAround(me);
            dispatch_block_t go = ^{ ((void (*)(id, SEL))original)(me, enter); };
            if (!around || !flag(around, "hardwareEnterSubmits") || prepare(around, go) == CinderDraftGo) go();
        };
    });
    CinderReplaceMethod(box, @selector(textView:shouldChangeTextInRange:replacementText:), ^id(IMP original) {
        return ^BOOL(UIView *me, UITextView *input, NSRange range, NSString *typed) {
            if ([typed isEqualToString:@"\n"] && flag(me, "returnSubmits") && !flag(me, "suppress")) {
                SEL typing = @selector(textView:shouldChangeTextInRange:replacementText:);
                if (prepare(me, ^{ ((BOOL (*)(id, SEL, id, NSRange, id))original)(me, typing, input, input.selectedRange, typed); }) != CinderDraftGo) return NO;
                if (NSMaxRange(range) > input.text.length || CinderIsWaiting(input.text)) range = input.selectedRange;
            }
            return ((BOOL (*)(id, SEL, id, NSRange, id))original)(me, @selector(textView:shouldChangeTextInRange:replacementText:), input, range, typed);
        };
    });
    return YES;
}
