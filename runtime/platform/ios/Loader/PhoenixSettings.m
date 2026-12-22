// Phoenix draws its settings as UIKit views in a scroll view. It names the rows for UI tests
// (accessibilityIdentifier settings.row.account, settings.row.logout, ...) and lays its own views out
// itself. The Cinder row therefore isn't part of that layout: it sits in space added with the scroll
// view's bottom inset, which Phoenix doesn't use, and copies the look of the card above it.
#import "PhoenixSettings.h"
#import <objc/runtime.h>

static NSString *const kRowPrefix = @"settings.row.";
static const CGFloat kGap = 16;
static const NSUInteger kMaxViews = 500;  // the settings have fewer above their first row
static const NSUInteger kMaxFights = 5;

@interface CinderSettingsRow : UIControl
@property(nonatomic, copy) dispatch_block_t open;
@property(nonatomic) CGFloat extra, inset;  // what we added, and the whole bottom inset with it
@end

@implementation CinderSettingsRow {
    UIImageView *_icon, *_arrow;
    UILabel *_label;
}

- (instancetype)initWithFrame:(CGRect)frame {
    if ((self = [super initWithFrame:frame])) {
        _icon = [[UIImageView alloc] initWithImage:[UIImage systemImageNamed:@"flame.fill"]];
        _icon.tintColor = UIColor.systemOrangeColor;
        _icon.contentMode = UIViewContentModeScaleAspectFit;
        _label = [UILabel new];
        _label.text = @"Cinder";
        _label.font = [UIFontMetrics.defaultMetrics scaledFontForFont:[UIFont systemFontOfSize:16 weight:UIFontWeightMedium] maximumPointSize:28];
        _label.adjustsFontForContentSizeCategory = YES;
        _arrow = [[UIImageView alloc] initWithImage:[UIImage systemImageNamed:@"chevron.right"]];
        _arrow.contentMode = UIViewContentModeScaleAspectFit;
        for (UIView *view in @[_icon, _label, _arrow]) [self addSubview:view];
        self.isAccessibilityElement = YES;
        self.accessibilityLabel = @"Cinder";
        self.accessibilityTraits = UIAccessibilityTraitButton;
        self.accessibilityIdentifier = @"cinder.settings";
        [self addTarget:self action:@selector(tapped) forControlEvents:UIControlEventTouchUpInside];
    }
    return self;
}

- (void)tapped { self.open(); }

- (BOOL)accessibilityActivate {
    self.open();
    return YES;
}

- (void)setHighlighted:(BOOL)highlighted {
    [super setHighlighted:highlighted];
    self.alpha = highlighted ? 0.6 : 1;
}

- (void)layoutSubviews {
    [super layoutSubviews];
    CGFloat width = self.bounds.size.width, middle = self.bounds.size.height / 2;
    BOOL mirrored = self.effectiveUserInterfaceLayoutDirection == UIUserInterfaceLayoutDirectionRightToLeft;
    CGRect (^place)(CGRect) = ^(CGRect frame) {
        if (mirrored) frame.origin.x = width - CGRectGetMaxX(frame);
        return frame;
    };
    _icon.frame = place(CGRectMake(16, middle - 12, 24, 24));
    _label.frame = place(CGRectMake(56, 0, MAX(0, width - 100), middle * 2));
    _arrow.transform = CGAffineTransformIdentity;
    _arrow.frame = place(CGRectMake(width - 28, middle - 7, 12, 14));
    if (mirrored) _arrow.transform = CGAffineTransformMakeScale(-1, 1);
    _label.textAlignment = mirrored ? NSTextAlignmentRight : NSTextAlignmentLeft;
}

- (void)lookLike:(UIView *)card {
    UIColor *back = [card.backgroundColor ?: UIColor.secondarySystemBackgroundColor resolvedColorWithTraitCollection:card.traitCollection];
    CGFloat radius = card.layer.cornerRadius > 0 ? card.layer.cornerRadius : 16;
    if (![back isEqual:self.backgroundColor]) {
        self.backgroundColor = back;
        CGFloat r = 0, g = 0, b = 0, a = 0;
        [back getRed:&r green:&g blue:&b alpha:&a];
        BOOL light = a > 0.5 ? 0.299 * r + 0.587 * g + 0.114 * b > 0.5 : card.traitCollection.userInterfaceStyle != UIUserInterfaceStyleDark;
        _label.textColor = light ? UIColor.blackColor : UIColor.whiteColor;
        _arrow.tintColor = [_label.textColor colorWithAlphaComponent:0.5];
    }
    if (self.layer.cornerRadius != radius) {
        self.layer.cornerRadius = radius;
        self.layer.cornerCurve = kCACornerCurveContinuous;
    }
}
@end

// What we know about one scroll view.
@interface CinderPage : NSObject
@property(nonatomic, strong) CinderSettingsRow *row;
@property(nonatomic, weak) UIView *anchor;  // one of Discord's settings rows on it
@property(nonatomic) CGSize size;           // of its content, when we last looked for one
@property(nonatomic) NSUInteger looks;      // at that size
@property(nonatomic) CFTimeInterval looked, placed, fought;
@property(nonatomic) NSUInteger fights;
@property(nonatomic) BOOL gaveUp;
@end
@implementation CinderPage
@end

static NSHashTable<CinderSettingsRow *> *rows(void) {
    static NSHashTable *table;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ table = [NSHashTable weakObjectsHashTable]; });
    return table;
}

static BOOL isAnchor(UIView *view, UIScrollView *scroll) {
    if (![view.accessibilityIdentifier hasPrefix:kRowPrefix] || view.bounds.size.height <= 0) return NO;
    for (; view && view != scroll; view = view.superview)
        if (view.hidden) return NO;
    return view == scroll;
}

// Breadth first: the rows are near the top of the page. A scroll view inside this one is a page of
// its own.
static UIView *findAnchor(UIScrollView *scroll) {
    NSMutableArray<UIView *> *queue = [NSMutableArray arrayWithObject:scroll];
    for (NSUInteger i = 0; i < queue.count && i < kMaxViews; i++) {
        UIView *view = queue[i];
        if (i && (view.hidden || [view isKindOfClass:UIScrollView.class] || [view isKindOfClass:CinderSettingsRow.class])) continue;
        if (i && isAnchor(view, scroll)) return view;
        [queue addObjectsFromArray:view.subviews];
    }
    return nil;
}

static BOOL painted(UIView *view) { return view.backgroundColor && CGColorGetAlpha(view.backgroundColor.CGColor) > 0; }

// The card a row is in: the nearest painted view around it that is narrower than the page.
static UIView *cardAround(UIView *row, UIScrollView *scroll) {
    for (UIView *view = row; view && view != scroll; view = view.superview)
        if (painted(view) && view.bounds.size.width < scroll.bounds.size.width) return view;
    return row;
}

// Where the last thing on the page ends. The space below it, for the tab bar, belongs to the page.
static CGFloat contentEnd(UIView *row, UIScrollView *scroll) {
    UIView *page = row;
    while (page.superview != scroll) page = page.superview;
    while (page.subviews.count == 1 && page != row) page = page.subviews.firstObject;
    CGFloat end = 0;
    for (UIView *view in page.subviews)
        if (!view.hidden && view.bounds.size.height > 0) end = MAX(end, CGRectGetMaxY([view convertRect:view.bounds toView:scroll]));
    return end > 0 && end < scroll.contentSize.height ? end : scroll.contentSize.height;
}

static void takeAway(CinderPage *page, UIScrollView *scroll) {
    CinderSettingsRow *row = page.row;
    if (!row) return;
    page.row = nil;
    [row removeFromSuperview];
    UIEdgeInsets insets = scroll.contentInset;
    if (insets.bottom != row.inset) return;
    insets.bottom -= row.extra;
    scroll.contentInset = insets;
}

UIControl *CinderPlaceSettingsRow(UIScrollView *scroll, dispatch_block_t open, BOOL (^first)(void)) {
    static char key;
    CinderPage *page = objc_getAssociatedObject(scroll, &key);
    if (!page) {
        page = [CinderPage new];
        objc_setAssociatedObject(scroll, &key, page, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
    if (page.gaveUp || !scroll.window) return page.row;

    // This runs for every step of a scroll, on every page of the app. Look for Discord's rows only when
    // the content changed size, and twice more in case their names came later.
    CFTimeInterval now = CACurrentMediaTime();
    BOOL resized = !CGSizeEqualToSize(scroll.contentSize, page.size);
    UIView *anchor = page.anchor;
    if (!anchor || !isAnchor(anchor, scroll)) {
        if (resized) page.looks = 0;
        else if (!page.row && (page.looks >= 3 || now - page.looked < 0.5)) return nil;
        page.looks++;
        page.looked = now;
        page.anchor = anchor = findAnchor(scroll);
    }
    page.size = scroll.contentSize;
    if (!anchor) {
        takeAway(page, scroll);
        return nil;
    }

    CinderSettingsRow *row = page.row;
    UIEdgeInsets insets = scroll.contentInset;
    if (row && insets.bottom == row.inset) {
        if (!resized && row.superview == scroll && now - page.placed < 0.5) return row;
        insets.bottom -= row.extra;  // without our part
    } else if (row) {
        // Discord set an inset of its own. Once is fine. If it keeps answering ours, both would lay out
        // the page forever, so we stop.
        if (now - page.fought > 1) {
            page.fought = now;
            page.fights = 0;
        }
        if (++page.fights > kMaxFights) {
            page.gaveUp = YES;
            takeAway(page, scroll);
            return nil;
        }
    }
    if (!row) {
        if (!first()) {
            page.gaveUp = YES;
            return nil;
        }
        page.row = row = [CinderSettingsRow new];
        row.open = open;
        [rows() addObject:row];
    }
    page.placed = now;
    if (row.superview != scroll) [scroll addSubview:row];
    UIView *card = cardAround(anchor, scroll);
    CGRect frame = [card convertRect:card.bounds toView:scroll];
    frame.origin.y = contentEnd(anchor, scroll) + kGap;
    frame.size.height = MIN(MAX(anchor.bounds.size.height, 48), 72);
    if (!CGRectEqualToRect(row.frame, frame)) row.frame = frame;
    [row lookLike:card];
    row.extra = kGap + frame.size.height;
    insets.bottom += row.extra;
    row.inset = insets.bottom;
    if (scroll.contentInset.bottom != insets.bottom) scroll.contentInset = insets;
    return row;
}

static UIView *viewOf(id element) {
    for (int i = 0; element && i < 50; i++) {
        if ([element isKindOfClass:UIView.class]) return element;
        element = [element respondsToSelector:@selector(accessibilityContainer)] ? [element accessibilityContainer] : nil;
    }
    return nil;
}

NSArray *CinderWithSettingsRow(UIView *view, NSArray *elements) {
    if (!elements) return nil;  // VoiceOver walks the subviews, and finds the row there
    for (CinderSettingsRow *row in rows().allObjects) {
        if (!row.window || ![row isDescendantOfView:view] || [elements containsObject:row]) continue;
        NSUInteger last = NSNotFound;
        BOOL inside = NO;
        for (NSUInteger i = 0; i < elements.count && !inside; i++) {
            UIView *owner = viewOf(elements[i]);
            // A container around the row leads to it by itself.
            inside = owner == elements[i] && !owner.isAccessibilityElement && [row isDescendantOfView:owner];
            if ([owner isDescendantOfView:row.superview]) last = i;
        }
        // Nothing from the settings in the list: they are covered, and so is the row.
        if (inside || last == NSNotFound) continue;
        NSMutableArray *with = [elements mutableCopy];
        [with insertObject:row atIndex:last + 1];
        elements = with;
    }
    return elements;
}
