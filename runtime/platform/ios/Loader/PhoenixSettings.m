// Phoenix draws its settings as UIKit views in a scroll view. It names the rows for UI tests
// (accessibilityIdentifier settings.row.account, settings.row.logout, ...) and lays its own views out
// itself. The Cinder row therefore isn't part of that layout: it sits in space added with the scroll
// view's bottom inset, which Phoenix doesn't use, and copies the look of the card above it.
#import "PhoenixSettings.h"
#import <objc/runtime.h>

static NSString *const kRowPrefix = @"settings.row.";
static const CGFloat kGap = 16;
static const NSUInteger kMaxViews = 1500;  // far more than the settings have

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

static UIView *findRow(UIScrollView *scroll) {
    NSMutableArray<UIView *> *queue = [NSMutableArray new];
    for (UIView *view in scroll.subviews)
        if (![view isKindOfClass:CinderSettingsRow.class]) [queue addObject:view];
    for (NSUInteger i = 0; i < queue.count && i < kMaxViews; i++) {
        UIView *view = queue[i];
        if (view.hidden) continue;
        NSString *name = view.accessibilityIdentifier;
        if ([name hasPrefix:kRowPrefix] && view.bounds.size.height > 0) return view;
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

UIControl *CinderPlaceSettingsRow(UIScrollView *scroll, dispatch_block_t open, BOOL (^first)(void)) {
    static char key, lookedKey;
    CinderSettingsRow *row = objc_getAssociatedObject(scroll, &key);
    // Layout also runs for every step of a scroll. The names are only looked up again when the page
    // changed size, and otherwise twice a second.
    NSArray *looked = objc_getAssociatedObject(scroll, &lookedKey);
    CFTimeInterval now = CACurrentMediaTime();
    NSValue *size = [NSValue valueWithCGSize:scroll.contentSize];
    CGFloat inset = scroll.contentInset.bottom;
    if (looked && now - [looked[0] doubleValue] < 0.5 && [looked[1] isEqual:size] && (!row || inset == row.inset)) return row;
    objc_setAssociatedObject(scroll, &lookedKey, @[@(now), size], OBJC_ASSOCIATION_RETAIN_NONATOMIC);

    UIEdgeInsets insets = scroll.contentInset;
    // Without our part. If the inset isn't the one we left, Discord set a new one.
    if (row && insets.bottom == row.inset) insets.bottom -= row.extra;
    UIView *anchor = scroll.window ? findRow(scroll) : nil;
    if (!anchor) {
        if (!row) return nil;
        [row removeFromSuperview];
        objc_setAssociatedObject(scroll, &key, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        scroll.contentInset = insets;
        return nil;
    }
    if (!row) {
        if (!first()) return nil;
        row = [CinderSettingsRow new];
        row.open = open;
        objc_setAssociatedObject(scroll, &key, row, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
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
