// Phoenix draws its own toasts in Rust, where nothing can be called.
#import "Toast.h"

static const NSUInteger kLongest = 300;
static const NSTimeInterval kSeconds = 3, kFade = 0.25;

// Vencord's Toasts.Type.
typedef NS_ENUM(NSInteger, CinderToastKind) { CinderToastMessage, CinderToastSuccess, CinderToastFailure };

@interface CinderToastView : UIView
@end
@implementation CinderToastView

- (instancetype)initWithText:(NSString *)text kind:(NSInteger)kind {
    if (!(self = [super initWithFrame:CGRectZero])) return nil;
    self.translatesAutoresizingMaskIntoConstraints = NO;
    self.userInteractionEnabled = NO;
    self.accessibilityIdentifier = @"cinder-toast";
    self.backgroundColor = [UIColor colorWithWhite:0.12 alpha:0.96];
    self.layer.cornerRadius = 20;
    self.layer.cornerCurve = kCACornerCurveContinuous;
    self.layer.shadowOpacity = 0.3;
    self.layer.shadowRadius = 8;
    self.layer.shadowOffset = CGSizeMake(0, 2);

    UILabel *label = [UILabel new];
    label.text = text;
    label.textColor = UIColor.whiteColor;
    label.font = [UIFont preferredFontForTextStyle:UIFontTextStyleSubheadline];
    label.adjustsFontForContentSizeCategory = YES;
    label.numberOfLines = 3;
    UIStackView *row = [[UIStackView alloc] initWithArrangedSubviews:@[label]];
    row.spacing = 8;
    row.alignment = UIStackViewAlignmentCenter;
    row.translatesAutoresizingMaskIntoConstraints = NO;
    if (kind == CinderToastSuccess || kind == CinderToastFailure) {
        BOOL good = kind == CinderToastSuccess;
        UIImageView *icon = [[UIImageView alloc] initWithImage:[UIImage systemImageNamed:good ? @"checkmark.circle.fill" : @"xmark.circle.fill"
            withConfiguration:[UIImageSymbolConfiguration configurationWithTextStyle:UIFontTextStyleSubheadline]]];
        icon.tintColor = good ? UIColor.systemGreenColor : UIColor.systemRedColor;
        [icon setContentHuggingPriority:UILayoutPriorityRequired forAxis:UILayoutConstraintAxisHorizontal];
        [icon setContentCompressionResistancePriority:UILayoutPriorityRequired forAxis:UILayoutConstraintAxisHorizontal];
        [row insertArrangedSubview:icon atIndex:0];
    }
    [self addSubview:row];
    [NSLayoutConstraint activateConstraints:@[
        [row.leadingAnchor constraintEqualToAnchor:self.leadingAnchor constant:16],
        [row.trailingAnchor constraintEqualToAnchor:self.trailingAnchor constant:-16],
        [row.topAnchor constraintEqualToAnchor:self.topAnchor constant:10],
        [row.bottomAnchor constraintEqualToAnchor:self.bottomAnchor constant:-10],
    ]];
    return self;
}

@end

static UIWindow *activeWindow(void) {
    for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
        if (![scene isKindOfClass:UIWindowScene.class] || scene.activationState != UISceneActivationStateForegroundActive) continue;
        for (UIWindow *window in ((UIWindowScene *)scene).windows)
            if (window.isKeyWindow && window.rootViewController) return window;
    }
    return nil;
}

BOOL CinderShowToast(NSString *text, NSInteger kind) {
    static __weak CinderToastView *shown;
    text = [text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if (text.length > kLongest) text = [[text substringToIndex:[text rangeOfComposedCharacterSequenceAtIndex:kLongest].location] stringByAppendingString:@"…"];
    UIWindow *window = activeWindow();
    if (!window) return NO;
    [shown removeFromSuperview];
    CinderToastView *toast = [[CinderToastView alloc] initWithText:text kind:kind];
    shown = toast;
    toast.alpha = 0;
    [window addSubview:toast];
    UILayoutGuide *safe = window.safeAreaLayoutGuide;
    [NSLayoutConstraint activateConstraints:@[
        [toast.topAnchor constraintEqualToAnchor:safe.topAnchor constant:8],
        [toast.centerXAnchor constraintEqualToAnchor:safe.centerXAnchor],
        [toast.leadingAnchor constraintGreaterThanOrEqualToAnchor:safe.leadingAnchor constant:16],
        [toast.widthAnchor constraintLessThanOrEqualToConstant:480],
    ]];
    [UIView animateWithDuration:kFade animations:^{ toast.alpha = 1; }];
    UIAccessibilityPostNotification(UIAccessibilityAnnouncementNotification, text);
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kSeconds * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        [UIView animateWithDuration:kFade animations:^{ toast.alpha = 0; } completion:^(BOOL done) { [toast removeFromSuperview]; }];
    });
    return YES;
}
