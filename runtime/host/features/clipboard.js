// copy(text)
export default host => ({
    native: {
        copy: text => host.send("copy", String(text)),
    },
});
