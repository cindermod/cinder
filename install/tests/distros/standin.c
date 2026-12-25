/* Stands in for Discord's program in the distribution tests (prepare.py). Started by Cinder's launcher, it waits until
 * Cinder says in its log that it is loaded in this process, writes down how it was started, and ends as Discord does. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static int in_file(const char *path, const char *text) {
    char line[4096];
    int found = 0;
    FILE *f = fopen(path, "r");
    if (!f) return 0;
    while (!found && fgets(line, sizeof line, f)) found = strstr(line, text) != NULL;
    fclose(f);
    return found;
}

int main(int argc, char **argv) {
    char path[1024], loaded[64];
    const char *home = getenv("HOME"), *data = getenv("CINDER_DATA_DIR");   /* (the launcher sets the second) */
    int with = in_file("/proc/self/maps", "/libcinder.so"), started = 0;
    if (!home) return 2;
    snprintf(loaded, sizeof loaded, "loaded: pid=%ld ", (long)getpid());
    for (int i = 0; with && !started && i < 600; i++) {
        /* (the log has another name in older releases) */
        static const char *names[] = {"cindercore.log", "vpcore.log"};
        for (int n = 0; n < 2; n++) {
            snprintf(path, sizeof path, "%s/%s", data ? data : "", names[n]);
            started |= in_file(path, loaded);
        }
        usleep(100000);
    }
    snprintf(path, sizeof path, "%s/discord-was-started", home);
    FILE *f = fopen(path, "a");
    if (!f) return 3;
    fprintf(f, "%s%s\n", !with ? "without Cinder" : started ? "with Cinder" : "with a Cinder that didn't start", argc > 1 ? ", with arguments" : "");
    fclose(f);
    return 0;
}
