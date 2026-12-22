// Small icons and pictures inside a text or an element of a plugin: lib/picture.js and lib/tree.js draw them.
export default cinder => ({
    module(exports, { path }) { if (path === "design/components/Icon/native/BaseIconImage.tsx") cinder.ready(); },
});
