#ifndef STELLA_SETUP_REPORT_H
#define STELLA_SETUP_REPORT_H

/* What the launchers count about a new install's setup (the anonymous counts'
 * `setup_outcome`, packages/contracts/telemetry/anonymous-counts.ts): which
 * stage, how it ended, its step, and for a failure a class of its error. Only
 * these fixed names leave the computer, never an error's text. The macOS
 * launcher has the same rules in SetupReport.swift. */

#include <ctype.h>
#include <string.h>
#ifndef _WIN32
#include <signal.h>
#endif

static int setup_report_has(const char *lower, const char *needle) { return strstr(lower, needle) != NULL; }

/* A class for a failure's message: SETUP_FAILURE_CAUSES. */
static const char *setup_failure_cause(const char *message) {
    char lower[1024];
    size_t i, n = message ? strlen(message) : 0;
    if (n >= sizeof lower) n = sizeof lower - 1;
    for (i = 0; i < n; i++) lower[i] = (char)tolower((unsigned char)message[i]);
    lower[n] = 0;
    if (setup_report_has(lower, "checksum")) return "checksum";
    if (setup_report_has(lower, "no space") || setup_report_has(lower, "not enough space") ||
        setup_report_has(lower, "disk full") || setup_report_has(lower, "disk is full") ||
        setup_report_has(lower, "enospc") || setup_report_has(lower, "error 112)") ||
        setup_report_has(lower, "quota"))
        return "disk";
    if (setup_report_has(lower, "permission denied") || setup_report_has(lower, "access is denied") ||
        setup_report_has(lower, "access denied") || setup_report_has(lower, "operation not permitted") ||
        setup_report_has(lower, "eacces") || setup_report_has(lower, "eperm") ||
        setup_report_has(lower, "error 5)") || setup_report_has(lower, "error 32)") ||
        setup_report_has(lower, "being used by another process") || setup_report_has(lower, "read-only file system"))
        return "access";
    if (setup_report_has(lower, "timed out") || setup_report_has(lower, "timeout") ||
        setup_report_has(lower, "within ") || setup_report_has(lower, "took too long"))
        return "timeout";
    if (setup_report_has(lower, "http") || setup_report_has(lower, "could not resolve") ||
        setup_report_has(lower, "couldn't resolve") || setup_report_has(lower, "could not connect") ||
        setup_report_has(lower, "couldn't connect") || setup_report_has(lower, "connection") ||
        setup_report_has(lower, "network") || setup_report_has(lower, "reach") || setup_report_has(lower, "ssl") ||
        setup_report_has(lower, "tls") || setup_report_has(lower, "certificate") || setup_report_has(lower, "download") ||
        setup_report_has(lower, "offline") || setup_report_has(lower, "internet") || setup_report_has(lower, "curl") ||
        setup_report_has(lower, "winhttp") || setup_report_has(lower, "error 120") || setup_report_has(lower, "error 121"))
        return "network";
    if (setup_report_has(lower, "crash") || setup_report_has(lower, "stopped before") ||
        setup_report_has(lower, "signal") || setup_report_has(lower, "quit before"))
        return "crash";
    if (setup_report_has(lower, "git") || setup_report_has(lower, "bun") || setup_report_has(lower, "tar") ||
        setup_report_has(lower, "exit") || setup_report_has(lower, "failed"))
        return "tool";
    return "other";
}

/* What marks an install's `started` in a queued line: it is sent in a batch of
 * its own, since an older telemetry worker refuses it and a refused batch is
 * not sent again. */
#define SETUP_STARTED_MARK "\"outcome\":\"started\""

/* A step name from SETUP_OUTCOME_STEPS, or "other". */
static const char *setup_step_name(const char *step) {
    static const char *const known[] = {"bootstrap", "bundle", "bun",      "engine", "git",
                                        "source",    "sign",   "packages", "start",  NULL};
    size_t i;
    for (i = 0; step && known[i]; i++)
        if (!strcmp(step, known[i])) return known[i];
    return "other";
}


/* Startup dimension values in packages/contracts/telemetry/anonymous-counts.ts.
 * Only the main supervisor thread mutates this; hydration never reads it. */
typedef struct {
    char app_release[13];
    char engine_version[13];
    const char *termination;
    const char *phase;
} SetupStartup;

static void setup_startup_revision(char out[13], const char *revision, int app) {
    size_t n = revision ? strlen(revision) : 0;
    if ((!app && n == 12) || (app && (n == 40 || n == 64))) {
        if (strspn(revision, "0123456789abcdef") == n) {
            memcpy(out, revision, 12);
            out[12] = 0;
            return;
        }
    }
    strcpy(out, "other");
}

static void setup_startup_begin(SetupStartup *startup, const char *app_release, const char *engine_version) {
    setup_startup_revision(startup->app_release, app_release, 1);
    if (engine_version) setup_startup_revision(startup->engine_version, engine_version, 0);
    else strcpy(startup->engine_version, "electron");
    startup->termination = "other";
    startup->phase = "launching";
}

static void setup_startup_progress(SetupStartup *startup, const char *phase) {
    if (!startup->phase || !phase) return;
    if (!strcmp(phase, "window-painted")) startup->phase = "window-painted";
    else if (!strcmp(phase, "host-connected") && !strcmp(startup->phase, "spawned")) startup->phase = "host-connected";
}

static const char *setup_startup_exit_code(unsigned long code) {
    switch (code) {
    case 0: return "exit-0";
    case 1: return "exit-1";
    case 126: return "exit-126";
    case 127: return "exit-127";
#ifdef _WIN32
    case 0xC0000005UL: return "windows-access-violation";
    case 0xC000001DUL: return "windows-illegal-instruction";
    case 0xC0000135UL: return "windows-dll-not-found";
    case 0xC0000142UL: return "windows-dll-init";
    case 0xC00000FDUL: return "windows-stack-overflow";
    case 0xC0000409UL: return "windows-fast-fail";
    case 0xC000013AUL: return "windows-control-c";
    default: return (code & 0xC0000000UL) == 0xC0000000UL ? "windows-other-exception" : "exit-other";
#else
    default: return "exit-other";
#endif
    }
}

#ifndef _WIN32
static const char *setup_startup_signal(int signal_number) {
    switch (signal_number) {
    case SIGABRT: return "signal-abort";
    case SIGSEGV: return "signal-segv";
    case SIGBUS: return "signal-bus";
    case SIGILL: return "signal-ill";
    case SIGKILL: return "signal-kill";
    case SIGTERM: return "signal-term";
    case SIGTRAP: return "signal-trap";
    default: return "signal-other";
    }
}
#endif

#define SETUP_STARTUP_MARK ",\"startup\":{"
#define SETUP_STARTUP_FORMAT SETUP_STARTUP_MARK "\"appRelease\":\"%s\",\"engineVersion\":\"%s\"," \
                             "\"termination\":\"%s\",\"phase\":\"%s\"}"

/* Generated startup objects contain only the values above, not escaped strings or nested objects.
 * Drop just the optional object on a legacy worker's 400; keep the old event and its dedupe ID. */
static int setup_strip_startup(char *json) {
    int stripped = 0;
    char *start = json;
    while ((start = strstr(start, SETUP_STARTUP_MARK))) {
        char *end = strchr(start, '}');
        if (!end) break;
        memmove(start, end + 1, strlen(end + 1) + 1);
        stripped = 1;
    }
    return stripped;
}

#endif
