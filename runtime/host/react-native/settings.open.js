// A Cinder section at the top of User Settings, whose row opens Cinder's settings.
const KEY = "CINDER";

export default cinder => {
    let setting = false, section = false;
    const check = () => { if (setting && section) cinder.ready(); };

    // SETTING_RENDERER_CONFIG: every setting by key. It is frozen, so it is copied.
    function addSetting(exports) {
        const config = cinder.value(exports, "SETTING_RENDERER_CONFIG");
        if (!config || cinder.own(config, KEY)) return;
        cinder.replace(exports, "SETTING_RENDERER_CONFIG", Object.freeze(Object.assign({}, config, {
            [KEY]: {
                type: "pressable",
                parent: null,
                useTitle: () => "Cinder",
                IconComponent: config.ADVANCED && config.ADVANCED.IconComponent,
                withArrow: true,
                onPress: () => cinder.post("open"),
            },
        })));
        setting = true;
        cinder.report("setting");
    }

    // createList builds every settings page. The overview is the one with both of these.
    function addSection(exports) {
        const createList = cinder.value(exports, "createList");
        if (typeof createList !== "function") return;
        cinder.replace(exports, "createList", function (list) {
            const sections = list && list.sections;
            const has = key => sections.some(s => s && Array.isArray(s.settings) && s.settings.includes(key));
            if (setting && Array.isArray(sections) && has("ACCOUNT") && has("LOGOUT") && !has(KEY))
                list = Object.assign({}, list, { sections: [{ label: "Cinder", settings: [KEY] }].concat(sections) });
            return createList.call(this, list);
        });
        section = true;
        cinder.report("section");
    }

    return {
        late: true,   // both load when the user opens Discord's settings
        module(exports) {
            if (!setting && cinder.own(exports, "SETTING_RENDERER_CONFIG")) addSetting(exports);
            if (!section && cinder.own(exports, "createList") && cinder.own(exports, "createPressable")) addSection(exports);
            check();
        },
    };
};
