#ifndef STELLA_SETUP_REPORT_H
#define STELLA_SETUP_REPORT_H

/* What the launchers count about a new install's setup (the anonymous counts'
 * `setup_outcome`, packages/contracts/telemetry/anonymous-counts.ts): which
 * stage, how it ended, its step, and for a failure a class of its error. Only
 * these fixed names leave the computer, never an error's text. The macOS
 * launcher has the same rules in SetupReport.swift. */

#include <ctype.h>
#include <string.h>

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

#endif
