/*
 * macOS bundle executable (Contents/MacOS/VeloTrace).
 *
 * Starts the bundled Python on desktop/launcher.py, as `python3 -I launcher.py "$@"`. It is a native binary rather
 * than a shell script because macOS cannot tell a script's architecture and asks Apple silicon users to install
 * Rosetta before opening the app.
 */
#include <libgen.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

int main(int argc, char *argv[]) {
    char exe[PATH_MAX];
    uint32_t size = sizeof(exe);
    char real[PATH_MAX];
    if (_NSGetExecutablePath(exe, &size) != 0 || realpath(exe, real) == NULL) {
        fprintf(stderr, "VeloTrace: cannot resolve the executable path\n");
        return 1;
    }
    char relative[PATH_MAX];
    char resources[PATH_MAX];
    char python[PATH_MAX];
    char script[PATH_MAX];
    /* <bundle>/Contents/MacOS/VeloTrace -> <bundle>/Contents/Resources, normalized like the former `cd && pwd`. */
    snprintf(relative, sizeof(relative), "%s/../Resources", dirname(real));
    if (realpath(relative, resources) == NULL) {
        fprintf(stderr, "VeloTrace: cannot find %s\n", relative);
        return 1;
    }
    snprintf(python, sizeof(python), "%s/python/bin/python3", resources);
    snprintf(script, sizeof(script), "%s/app/desktop/launcher.py", resources);

    char **args = calloc((size_t)argc + 3, sizeof(char *));
    if (args == NULL) {
        return 1;
    }
    args[0] = python;
    args[1] = "-I";
    args[2] = script;
    for (int i = 1; i < argc; i++) {
        args[i + 2] = argv[i];
    }
    execv(python, args);
    perror("VeloTrace: cannot start the bundled Python");
    return 1;
}
