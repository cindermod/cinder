// What plugins chose (features/choices.js). lib/choices.js keeps it for the files that read it, one for each
// place in Discord: hook.*.js. Only names and values of the contract get through here too.
import { choices } from "../contract.json";
import { checked } from "../features/lib/choose.js";
import { set } from "./lib/choices.js";

export default cinder => ({
    on: {
        set(values) {
            const good = {};
            for (const name of Object.keys(values)) {
                const value = cinder.own(choices, name) ? checked(choices[name], values[name]) : undefined;
                if (value === undefined) cinder.report("choice"); else good[name] = value;
            }
            set(good);
        },
    },
});
