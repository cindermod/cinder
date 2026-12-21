// openUrl(url). The system side checks the scheme again and gives Discord's own links to the running client.
export default host => ({
    native: {
        openUrl: url => host.send("open", String(url)),
    },
});
