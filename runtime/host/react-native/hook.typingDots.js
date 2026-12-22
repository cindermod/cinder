// The three dots of the typing indicator, also those on an avatar. Discord has still ones for people who have
// reduced motion on; this draws the same.
import { choice } from "./lib/choices.js";
import { ui } from "./lib/ui.js";

export default cinder => ({
    late: true,
    module(exports, { path }) {
        if (path !== "design/void/Ellipsis/native/Ellipsis.tsx") return;
        const Moving = cinder.value(exports, "default");
        if (!Moving) return cinder.missing();
        let useStyles;
        function Still({ dotStyle, style }) {
            const { h, RN, part } = ui(cinder), { colors, radii } = part("tokens");
            if (!useStyles) useStyles = part("createStyles")({
                dots: { justifyContent: "center", alignItems: "center", flexDirection: "row", marginRight: 4 },
                dot: { backgroundColor: colors.TEXT_DEFAULT, borderRadius: radii.round, marginRight: 2, width: 6, height: 6, opacity: 0.4 },
            });
            const { dots, dot } = useStyles();
            return h(RN.View, { style: [dots, style], collapsable: false }, [0, 1, 2].map(key => h(RN.View, { key, style: [dot, dotStyle] })));
        }
        cinder.replace(exports, "default", function Ellipsis(props) {
            const { h, RN, part } = ui(cinder);
            return h(choice("typing.dots") === "still" && RN && part("tokens") && part("createStyles") ? Still : Moving, props);
        });
        cinder.ready();
    },
});
