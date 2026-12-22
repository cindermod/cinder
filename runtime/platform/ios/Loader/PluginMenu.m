#import "PluginMenu.h"

static const CGFloat kRow = 56;

/// One entry, or a submenu, which has `items`.
@interface CinderMenuEntry : NSObject
@property(nonatomic) NSString *plugin, *id, *text, *type;
@property(nonatomic) BOOL checked, plain, disabled, danger;
@property(nonatomic) NSMutableArray<CinderMenuEntry *> *items;
@end
@implementation CinderMenuEntry
- (BOOL)is:(CinderMenuEntry *)other { return [self.plugin isEqual:other.plugin] && [self.id isEqual:other.id] && !self.items == !other.items; }
@end

static NSString *text(id value) { return [value isKindOfClass:NSString.class] ? value : [value isKindOfClass:NSNumber.class] ? [value stringValue] : @""; }
static BOOL flag(id value) { return [value isKindOfClass:NSNumber.class] && [value boolValue]; }

// The flat list as a tree: `path` says which submenus an entry is in.
static NSMutableArray<CinderMenuEntry *> *nest(id entries) {
    NSMutableArray<CinderMenuEntry *> *top = [NSMutableArray new];
    for (NSDictionary *from in [entries isKindOfClass:NSArray.class] ? entries : @[]) {
        if (![from isKindOfClass:NSDictionary.class]) continue;
        NSMutableArray<CinderMenuEntry *> *list = top;
        for (NSDictionary *step in [from[@"path"] isKindOfClass:NSArray.class] ? from[@"path"] : @[]) {
            if (![step isKindOfClass:NSDictionary.class]) continue;
            CinderMenuEntry *sub = nil;
            for (CinderMenuEntry *entry in list) if (entry.items && [entry.id isEqual:text(step[@"id"])] && [entry.plugin isEqual:text(from[@"plugin"])]) sub = entry;
            if (!sub) {
                sub = [CinderMenuEntry new];
                sub.plugin = text(from[@"plugin"]);
                sub.id = text(step[@"id"]);
                sub.text = text(step[@"label"]);
                sub.disabled = flag(step[@"disabled"]);
                sub.items = [NSMutableArray new];
                [list addObject:sub];
            }
            list = sub.items;
        }
        CinderMenuEntry *entry = [CinderMenuEntry new];
        entry.plugin = text(from[@"plugin"]);
        entry.id = text(from[@"id"]);
        entry.text = text(from[@"text"]).length ? text(from[@"text"]) : text(from[@"label"]);
        entry.type = text(from[@"type"]);
        entry.checked = flag(from[@"checked"]);
        entry.plain = flag(from[@"plain"]);
        entry.disabled = flag(from[@"disabled"]);
        entry.danger = flag(from[@"danger"]);
        [list addObject:entry];
    }
    return top;
}

#pragma mark - A row

@interface CinderMenuRow : UIControl
@property(nonatomic) CinderMenuEntry *entry;
@end
@implementation CinderMenuRow {
    dispatch_block_t _tapped;
}

- (instancetype)initWithEntry:(CinderMenuEntry *)entry tapped:(dispatch_block_t)tapped {
    if (!(self = [super initWithFrame:CGRectZero])) return nil;
    _entry = entry;
    _tapped = tapped;
    UILabel *label = [UILabel new];
    label.text = entry.text;
    label.numberOfLines = 2;
    label.font = [[UIFontMetrics metricsForTextStyle:UIFontTextStyleBody] scaledFontForFont:[UIFont systemFontOfSize:16 weight:UIFontWeightMedium]];
    label.adjustsFontForContentSizeCategory = YES;
    label.textColor = entry.danger ? UIColor.systemRedColor : UIColor.labelColor;
    UIStackView *row = [[UIStackView alloc] initWithArrangedSubviews:@[label]];
    NSString *mark = entry.items ? @"chevron.right" : entry.checked ? @"checkmark" : nil;
    if (mark) {
        UIImageView *icon = [[UIImageView alloc] initWithImage:[UIImage systemImageNamed:mark]];
        icon.tintColor = entry.checked ? UIColor.tintColor : UIColor.tertiaryLabelColor;
        [icon setContentHuggingPriority:UILayoutPriorityRequired forAxis:UILayoutConstraintAxisHorizontal];
        [icon setContentCompressionResistancePriority:UILayoutPriorityRequired forAxis:UILayoutConstraintAxisHorizontal];
        [row addArrangedSubview:icon];
    }
    row.spacing = 12;
    row.alignment = UIStackViewAlignmentCenter;
    row.userInteractionEnabled = NO;
    row.translatesAutoresizingMaskIntoConstraints = NO;
    [self addSubview:row];
    [NSLayoutConstraint activateConstraints:@[
        [row.leadingAnchor constraintEqualToAnchor:self.leadingAnchor constant:16], [row.trailingAnchor constraintEqualToAnchor:self.trailingAnchor constant:-16],
        [row.topAnchor constraintGreaterThanOrEqualToAnchor:self.topAnchor constant:8], [row.centerYAnchor constraintEqualToAnchor:self.centerYAnchor],
        [self.heightAnchor constraintGreaterThanOrEqualToConstant:kRow],
    ]];
    self.enabled = !entry.disabled && (!entry.plain || entry.items);
    self.alpha = entry.disabled ? 0.4 : 1;
    self.isAccessibilityElement = YES;
    self.accessibilityLabel = entry.text;
    self.accessibilityIdentifier = [NSString stringWithFormat:@"cinder.menu.%@.%@", entry.plugin, entry.id];
    self.accessibilityTraits = (entry.plain && !entry.items ? UIAccessibilityTraitStaticText : UIAccessibilityTraitButton)
        | (entry.checked ? UIAccessibilityTraitSelected : 0) | (entry.disabled ? UIAccessibilityTraitNotEnabled : 0);
    [self addTarget:self action:@selector(tapped) forControlEvents:UIControlEventTouchUpInside];
    return self;
}

- (void)tapped { _tapped(); }
- (BOOL)accessibilityActivate {
    if (!self.enabled) return NO;
    _tapped();
    return YES;
}
- (void)setHighlighted:(BOOL)highlighted {
    [super setHighlighted:highlighted];
    self.backgroundColor = highlighted ? UIColor.quaternarySystemFillColor : nil;
}

@end

#pragma mark - A submenu

@interface CinderSubmenu : UIViewController
@property(nonatomic) UIStackView *rows;
@end
@implementation CinderSubmenu
- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.backgroundColor = UIColor.systemGroupedBackgroundColor;
    UIScrollView *scroll = [UIScrollView new];
    for (UIView *view in @[scroll, self.rows]) view.translatesAutoresizingMaskIntoConstraints = NO;
    [self.view addSubview:scroll];
    [scroll addSubview:self.rows];
    [NSLayoutConstraint activateConstraints:@[
        [scroll.topAnchor constraintEqualToAnchor:self.view.topAnchor], [scroll.bottomAnchor constraintEqualToAnchor:self.view.bottomAnchor],
        [scroll.leadingAnchor constraintEqualToAnchor:self.view.leadingAnchor], [scroll.trailingAnchor constraintEqualToAnchor:self.view.trailingAnchor],
        [self.rows.topAnchor constraintEqualToAnchor:scroll.contentLayoutGuide.topAnchor constant:16], [self.rows.bottomAnchor constraintEqualToAnchor:scroll.contentLayoutGuide.bottomAnchor constant:-16],
        [self.rows.leadingAnchor constraintEqualToAnchor:scroll.frameLayoutGuide.leadingAnchor constant:16], [self.rows.trailingAnchor constraintEqualToAnchor:scroll.frameLayoutGuide.trailingAnchor constant:-16],
    ]];
}
@end

#pragma mark - The menu

@implementation CinderPluginMenu {
    id<CinderFeatureHost> _host;
    NSDictionary *_target;
    dispatch_block_t _close;
    dispatch_queue_t _queue;
    NSNumber *_number;  // which build of the menu these entries are from
    NSMutableArray<CinderMenuEntry *> *_entries;
    UIStackView *_rows;
    NSMutableArray<CinderMenuEntry *> *_path;  // the open submenus
    UINavigationController *_sheet;
}

- (instancetype)initWithHost:(id<CinderFeatureHost>)host target:(NSDictionary *)target close:(dispatch_block_t)close {
    if ((self = [super init])) {
        _host = host;
        _target = [target copy];
        _close = close;
        _queue = dispatch_queue_create("dev.inimi.cinder.menu", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INITIATED, 0));
        _path = [NSMutableArray new];
        _rows = [self group];
    }
    return self;
}

- (UIStackView *)group {
    UIStackView *rows = [UIStackView new];
    rows.axis = UILayoutConstraintAxisVertical;
    rows.backgroundColor = UIColor.secondarySystemGroupedBackgroundColor;
    rows.layer.cornerRadius = 16;
    rows.layer.cornerCurve = kCACornerCurveContinuous;
    rows.clipsToBounds = YES;
    return rows;
}

- (void)fill:(UIStackView *)rows with:(NSArray<CinderMenuEntry *> *)entries {
    for (UIView *view in rows.arrangedSubviews) [view removeFromSuperview];
    __weak CinderPluginMenu *weak = self;
    for (CinderMenuEntry *entry in entries) [rows addArrangedSubview:[[CinderMenuRow alloc] initWithEntry:entry tapped:^{ [weak tap:entry]; }]];
}

- (void)load:(void (^)(UIView *))done {
    dispatch_async(_queue, ^{
        id answer = [self->_host call:@"entries" args:@[self->_target]];
        dispatch_async(dispatch_get_main_queue(), ^{
            NSDictionary *menu = [answer isKindOfClass:NSDictionary.class] ? answer : @{};
            self->_number = [menu[@"n"] isKindOfClass:NSNumber.class] ? menu[@"n"] : @0;
            self->_entries = nest(menu[@"entries"]);
            [self fill:self->_rows with:self->_entries];
            done(self->_entries.count ? self->_rows : nil);
        });
    });
}

- (void)tap:(CinderMenuEntry *)entry {
    if (entry.items) return [self open:entry];
    if (entry.plain || entry.disabled) return;
    NSArray *args = @[_number, _target, entry.plugin, entry.id];
    if (entry.type.length) {
        // A switch or a choice stays open and shows what became of it.
        dispatch_async(_queue, ^{ (void)[self->_host call:@"act" args:args]; });
        return [self load:^(UIView *rows) { [self refresh]; }];
    }
    void (^act)(void) = ^{
        self->_close();
        [self->_host post:@"act" args:args];
    };
    if (_sheet.presentingViewController) [_sheet dismissViewControllerAnimated:YES completion:act];
    else act();
}

- (void)open:(CinderMenuEntry *)entry {
    CinderSubmenu *page = [CinderSubmenu new];
    page.title = entry.text;
    page.rows = [self group];
    [self fill:page.rows with:entry.items];
    if (_sheet.presentingViewController) {
        [_path addObject:entry];
        [_sheet pushViewController:page animated:YES];
        return;
    }
    UIViewController *top = _rows.window.rootViewController;
    while (top.presentedViewController && !top.presentedViewController.isBeingDismissed) top = top.presentedViewController;
    if (!top) return;
    [_path setArray:@[entry]];
    _sheet = [[UINavigationController alloc] initWithRootViewController:page];
    _sheet.sheetPresentationController.detents = @[UISheetPresentationControllerDetent.mediumDetent, UISheetPresentationControllerDetent.largeDetent];
    _sheet.sheetPresentationController.prefersGrabberVisible = YES;
    [top presentViewController:_sheet animated:YES completion:nil];
}

// The open submenus again, from the new entries. One that is gone stays empty.
- (void)refresh {
    NSArray<CinderMenuEntry *> *list = _entries;
    NSUInteger at = 0;
    for (CinderSubmenu *page in _sheet.viewControllers) {
        if (at >= _path.count) break;
        CinderMenuEntry *found = nil;
        for (CinderMenuEntry *entry in list) if ([entry is:_path[at]]) found = entry;
        list = found.items ?: @[];
        if (found) _path[at] = found;
        [self fill:page.rows with:list];
        at++;
    }
}

@end
