// Below User Settings. createList({ sections }) builds every settings page (see settings.open.js); a section may have
// a text below it (subLabel), which can be an element too. "Log Out" is the last section, except in developer mode.
import { slots } from "./lib/slot.js";
import { ui } from "./lib/ui.js";

export default cinder => {
    const slot = slots(cinder);
    const has = (section, key) => !!section && Array.isArray(section.settings) && section.settings.includes(key);
    return {
        late: true,
        on: slot.on,
        module(exports) {
            if (!cinder.own(exports, "createList") || !cinder.own(exports, "createPressable")) return;
            const createList = cinder.value(exports, "createList");
            if (typeof createList !== "function") return cinder.missing();
            cinder.replace(exports, "createList", function (list) {
                try {
                    const sections = list && list.sections;
                    if (Array.isArray(sections) && sections.some(s => has(s, "ACCOUNT"))) list = Object.assign({}, list, { sections: sections.map(s =>
                        has(s, "LOGOUT") && !s.subLabel ? Object.assign({}, s, { subLabel: ui(cinder).h(slot.Slot, { name: "footer", style: { alignItems: "center" } }) }) : s) });
                } catch (e) { cinder.report("settings-footer"); }
                return createList.call(this, list);
            });
            cinder.ready();
        },
    };
};
