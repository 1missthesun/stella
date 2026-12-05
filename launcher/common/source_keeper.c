/* The decisions every launcher shares when Stella won't start or a move of its files was cut short
 * (source_keeper.h). No I/O. */
#if defined(__GNUC__) || defined(__clang__)
#pragma GCC diagnostic ignored "-Wunused-function"
#endif

#include "source_keeper.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "mini_json.h"

static char *sk_strdup(const char *s) {
    size_t n = strlen(s) + 1;
    char *out = (char *)malloc(n);
    if (!out) abort();
    memcpy(out, s, n);
    return out;
}

static int sk_object_name(const char *s) {
    size_t n = s ? strlen(s) : 0, i;
    if (n != 40 && n != 64) return 0;
    for (i = 0; i < n; i++)
        if (!((s[i] >= '0' && s[i] <= '9') || (s[i] >= 'a' && s[i] <= 'f'))) return 0;
    return 1;
}

int sk_journal_parse(const char *text, size_t len, SkJournal *out) {
    mj_value *json = text ? mj_parse(text, len) : NULL;
    const char *from = json ? mj_get_string(json, "from") : NULL, *to = json ? mj_get_string(json, "to") : NULL;
    const char *phase = json ? mj_get_string(json, "phase") : NULL;
    const mj_value *dirty, *receipt;
    memset(out, 0, sizeof(*out));
    if (!sk_object_name(from) || !sk_object_name(to) || !phase ||
        (strcmp(phase, "moving") && strcmp(phase, "moved") && strcmp(phase, "kept") && strcmp(phase, "taking-back"))) {
        mj_free(json);
        return 0;
    }
    out->from = sk_strdup(from);
    out->to = sk_strdup(to);
    out->phase = sk_strdup(phase);
    dirty = mj_get(json, "dirty");
    if (dirty && dirty->type == MJ_ARRAY && dirty->count) {
        size_t i;
        out->dirty = (char **)calloc(dirty->count, sizeof(char *));
        if (!out->dirty) abort();
        for (i = 0; i < dirty->count; i++)
            if (dirty->items[i].type == MJ_STRING) out->dirty[out->dirty_count++] = sk_strdup(dirty->items[i].string);
    }
    receipt = mj_get(json, "receipt");
    out->has_receipt = receipt && receipt->type == MJ_OBJECT;
    mj_free(json);
    return 1;
}

void sk_journal_free(SkJournal *j) {
    size_t i;
    free(j->from);
    free(j->to);
    free(j->phase);
    for (i = 0; i < j->dirty_count; i++) free(j->dirty[i]);
    free(j->dirty);
    memset(j, 0, sizeof(*j));
}

char *sk_journal_text(const char *from, const char *to, double at_ms) {
    char *qf = mj_quote(from), *qt = mj_quote(to), *text;
    size_t n = strlen(qf) + strlen(qt) + 96;
    text = (char *)malloc(n);
    if (!text) abort();
    snprintf(text, n, "{\"from\":%s,\"to\":%s,\"phase\":\"moving\",\"dirty\":[],\"at\":%.0f}", qf, qt, at_ms);
    free(qf);
    free(qt);
    return text;
}

int sk_journal_dirty(const SkJournal *j, const char *path) {
    size_t i;
    for (i = 0; i < j->dirty_count; i++)
        if (!strcmp(j->dirty[i], path)) return 1;
    return 0;
}

SkSettleStep sk_settle_step(const SkJournal *j, const char *head, int from_signed, int to_signed) {
    if (!strcmp(j->phase, "kept")) return SK_SETTLE_KEPT;
    if (strcmp(head, j->from) && strcmp(head, j->to)) return SK_SETTLE_NOT_AN_END;
    if (from_signed < 0 || to_signed < 0) return SK_SETTLE_CHECK_SIGNATURES;
    if (!from_signed || !to_signed) return SK_SETTLE_UNSIGNED;
    return !strcmp(j->phase, "taking-back") || !strcmp(head, j->from) ? SK_SETTLE_ON_FROM : SK_SETTLE_ON_TO;
}

int sk_settle_drops_journal(SkSettleStep settled, int has_receipt) {
    return settled == SK_SETTLE_ON_FROM || !has_receipt;
}

static int sk_null_object(const char *sha) {
    for (; *sha; sha++)
        if (*sha != '0') return 0;
    return 1;
}

int sk_raw_diff_blobs(const char *record, char from_blob[65], char to_blob[65]) {
    from_blob[0] = to_blob[0] = 0;
    if (sscanf(record, ":%*s %*s %64s %64s", from_blob, to_blob) != 2) return 0;
    if (sk_null_object(from_blob)) from_blob[0] = 0;
    if (sk_null_object(to_blob)) to_blob[0] = 0;
    return 1;
}

int sk_index_entry(const char *line, char blob[65], const char **path) {
    const char *tab = strchr(line, '\t');
    blob[0] = 0;
    if (!tab || sscanf(line, "%*s %64s", blob) != 1) return 0;
    *path = tab + 1;
    return 1;
}

SkPathStep sk_settle_path(const char *now, const char *target, const char *other, const char *in_index, int partial) {
    int restorable = *target || in_index;
    if (*now && strcmp(now, target) && strcmp(now, other)) {
        if (partial < 0) return SK_PATH_CHECK_PARTIAL;
        if (!partial) return restorable ? SK_PATH_KEPT_RESTORE : SK_PATH_KEPT;
    }
    /* One end's content (or part of it, as git was writing it), or nothing: git's own doing, or not
     * done yet. */
    if (!strcmp(now, target) && !strcmp(in_index ? in_index : "", target)) return SK_PATH_OURS_THERE;
    if (restorable) return SK_PATH_OURS_RESTORE;
    return *now ? SK_PATH_OURS_REMOVE : SK_PATH_OURS_THERE;
}

SkRecoverStep sk_recover_first(int has_known_good, const char *head_tree, const char *known_tree,
                               const char *fallback_list) {
    if (!has_known_good || !head_tree || !*head_tree || !known_tree || !*known_tree) return SK_RECOVER_NOTHING;
    if (!strcmp(head_tree, known_tree)) return SK_RECOVER_NOTHING;
    if (fallback_list && strstr(fallback_list, head_tree)) return SK_RECOVER_NOTHING;
    return SK_RECOVER_RETURN_WITH_OWN;
}

SkRecoverStep sk_recover_next(SkRecoverStep tried, int rc) {
    if (rc == 0) return SK_RECOVER_RESTART;
    if (tried == SK_RECOVER_RETURN_WITH_OWN && rc > 0) return SK_RECOVER_RETURN_WITHOUT_OWN;
    return SK_RECOVER_NOTHING;
}

char *sk_fallback_line(const char *head_tree, const char *engine) {
    const char *e = engine && *engine ? engine : "electron";
    size_t n = strlen(head_tree) + strlen(e) + 3;
    char *line = (char *)malloc(n);
    if (!line) abort();
    snprintf(line, n, "%s %s\n", head_tree, e);
    return line;
}

int sk_early_crash(SkEarlyCrashes *c, const char *head_tree, const char *engine, double since_ready,
                   double stable_seconds) {
    char *key;
    size_t n;
    if (since_ready >= stable_seconds) {
        c->count = 0;
        return 0;
    }
    n = strlen(head_tree ? head_tree : "") + strlen(engine ? engine : "") + 16;
    key = (char *)malloc(n);
    if (!key) abort();
    snprintf(key, n, "%s|%s%s", head_tree ? head_tree : "", engine && *engine ? "rune:" : "electron",
             engine && *engine ? engine : "");
    if (!c->key || strcmp(c->key, key)) {
        free(c->key);
        c->key = key;
        c->count = 0;
    } else {
        free(key);
    }
    return ++c->count;
}

void sk_early_crashes_reset(SkEarlyCrashes *c) {
    free(c->key);
    c->key = NULL;
    c->count = 0;
}

int sk_find_return(const char *log, char **ret, char **parent) {
    const char *line = log;
    *ret = *parent = NULL;
    while (line && *line) {
        const char *end = strchr(line, '\n'), *tab, *tab2, *space, *subject, *subject_end;
        size_t n = end ? (size_t)(end - line) : strlen(line);
        tab = (const char *)memchr(line, '\t', n);
        tab2 = tab ? (const char *)memchr(tab + 1, '\t', n - (size_t)(tab + 1 - line)) : NULL;
        if (tab2 && (size_t)(tab2 - tab - 1) == strlen("stella@localhost") &&
            !memcmp(tab + 1, "stella@localhost", (size_t)(tab2 - tab - 1))) {
            subject = tab2 + 1;
            subject_end = line + n;
            while (subject < subject_end && (*subject == ' ' || *subject == '\t')) subject++;
            while (subject_end > subject && (subject_end[-1] == ' ' || subject_end[-1] == '\t' || subject_end[-1] == '\r'))
                subject_end--;
            space = (const char *)memchr(line, ' ', (size_t)(tab - line));
            if ((size_t)(subject_end - subject) == strlen(SK_RETURN_SUBJECT) &&
                !memcmp(subject, SK_RETURN_SUBJECT, strlen(SK_RETURN_SUBJECT)) && space && space + 1 < tab &&
                !memchr(space + 1, ' ', (size_t)(tab - space - 1)) && space > line) {
                size_t a = (size_t)(space - line), b = (size_t)(tab - space - 1);
                *ret = (char *)malloc(a + 1);
                *parent = (char *)malloc(b + 1);
                if (!*ret || !*parent) abort();
                memcpy(*ret, line, a);
                (*ret)[a] = 0;
                memcpy(*parent, space + 1, b);
                (*parent)[b] = 0;
                return 1;
            }
        }
        line = end ? end + 1 : NULL;
    }
    return 0;
}
/* ---- The sequences (source_keeper.h, "The sequences around those decisions") ---- */

#include <stdarg.h>

typedef struct {
    char **items;
    size_t count, cap;
} SkList;

static void sl_add(SkList *l, const char *s) {
    if (l->count == l->cap) {
        l->cap = l->cap ? l->cap * 2 : 16;
        l->items = (char **)realloc(l->items, l->cap * sizeof(char *));
        if (!l->items) abort();
    }
    l->items[l->count++] = sk_strdup(s);
}

static void sl_clear(SkList *l) {
    size_t i;
    for (i = 0; i < l->count; i++) free(l->items[i]);
    free(l->items);
    memset(l, 0, sizeof(*l));
}

static int sk_str_cmp(const void *a, const void *b) { return strcmp(*(char *const *)a, *(char *const *)b); }

static int sl_sorted_has(const SkList *sorted, const char *s) {
    return sorted->count && bsearch(&s, sorted->items, sorted->count, sizeof(char *), sk_str_cmp) != NULL;
}

static char *sk_vfmt(const char *fmt, va_list ap) {
    va_list again;
    int n;
    char *out;
    va_copy(again, ap);
    n = vsnprintf(NULL, 0, fmt, ap);
    if (n < 0) abort();
    out = (char *)malloc((size_t)n + 1);
    if (!out) abort();
    vsnprintf(out, (size_t)n + 1, fmt, again);
    va_end(again);
    return out;
}

static char *sk_fmt(const char *fmt, ...) {
    va_list ap;
    char *out;
    va_start(ap, fmt);
    out = sk_vfmt(fmt, ap);
    va_end(ap);
    return out;
}

static void sk_logf(const SkHost *h, const char *fmt, ...) {
    va_list ap;
    char *line;
    va_start(ap, fmt);
    line = sk_vfmt(fmt, ap);
    va_end(ap);
    h->log(h, line);
    free(line);
}

static void sk_failf(const SkHost *h, const char *fmt, ...) {
    va_list ap;
    char *message;
    va_start(ap, fmt);
    message = sk_vfmt(fmt, ap);
    va_end(ap);
    h->fail(h, message);
    free(message);
}

/* The host's error, copied: a later fail frees the one it holds. */
static char *sk_error_copy(const SkHost *h) {
    const char *e = h->error(h);
    return sk_strdup(e ? e : "");
}

static int sk_space(char c) { return c == ' ' || c == '\n' || c == '\r' || c == '\t'; }

static char *sk_trimmed(const char *s) {
    const char *end;
    size_t n;
    char *out;
    while (*s && sk_space(*s)) s++;
    end = s + strlen(s);
    while (end > s && sk_space(end[-1])) end--;
    n = (size_t)(end - s);
    out = (char *)malloc(n + 1);
    if (!out) abort();
    memcpy(out, s, n);
    out[n] = 0;
    return out;
}

void sk_run_free(SkRun *r) {
    free(r->out);
    free(r->err);
    memset(r, 0, sizeof(*r));
}

static int sk_git_raw(const SkHost *h, const char *const *args, const char *const *env, SkRun *r) {
    memset(r, 0, sizeof(*r));
    if (h->git(h, args, env, r) != 0) {
        sk_run_free(r);
        return -1;
    }
    if (!r->out) r->out = sk_strdup("");
    if (!r->err) r->err = sk_strdup("");
    return 0;
}

/* "git <command> failed: ..." as each launcher words it. */
static void sk_git_failed(const SkHost *h, const char *command, const SkRun *r) {
    char *detail = sk_trimmed(r->err);
    if (*detail) sk_failf(h, "git %s failed: %s", command, detail);
    else if (h->kind == SK_HOST_WINDOWS) sk_failf(h, "git %s failed: exit %lu", command, (unsigned long)(unsigned)r->code);
    else sk_failf(h, "git %s failed: exit %d", command, r->code);
    free(detail);
}

/* git's trimmed output, or NULL after fail. */
static char *sk_git(const SkHost *h, const char *const *args, const char *const *env) {
    SkRun r;
    char *out;
    if (sk_git_raw(h, args, env, &r) != 0) return NULL;
    if (r.code != 0) {
        sk_git_failed(h, args[0], &r);
        sk_run_free(&r);
        return NULL;
    }
    out = sk_trimmed(r.out);
    sk_run_free(&r);
    return out;
}

#define SK_ARGS(...) ((const char *const[]){__VA_ARGS__, NULL})
#define SK_GIT(h, ...) sk_git(h, SK_ARGS(__VA_ARGS__), NULL)

static const char *const SK_IDENTITY_ENV[] = {"GIT_AUTHOR_NAME=Stella", "GIT_AUTHOR_EMAIL=stella@localhost",
                                              "GIT_COMMITTER_NAME=Stella", "GIT_COMMITTER_EMAIL=stella@localhost", NULL};
#define SK_NOTES_REF "stella-signed"

/* A path git printed (maybe relative to the checkout), or a checkout path, as a path here. */
static char *sk_here(const SkHost *h, const char *printed) {
    char *p = sk_strdup(printed), *c, *out;
    int absolute;
    if (h->sep != '/')
        for (c = p; *c; c++)
            if (*c == '/') *c = h->sep;
    if (h->kind == SK_HOST_WINDOWS)
        absolute = (p[0] && p[1] == ':') || (p[0] == '\\' && p[1] == '\\');
    else
        absolute = p[0] == '/';
    if (absolute) return p;
    out = sk_fmt("%s%c%s", h->app, h->sep, p);
    free(p);
    return out;
}

static char *sk_short(const char *s) { return sk_fmt("%.12s", s ? s : ""); }

int sk_changed_files(const SkHost *h, char ***lines) {
    char *status, *line, *next;
    SkList l = {0};
    *lines = NULL;
    if (h->kind == SK_HOST_WINDOWS) {
        /* A clean checkout answers the same without walking untracked folders; only a dirty one is
         * listed in full. */
        char *quick = SK_GIT(h, "status", "--porcelain=v1", "--untracked-files=normal");
        int clean;
        if (!quick) return -1;
        clean = !*quick;
        free(quick);
        if (clean) return 0;
    }
    status = SK_GIT(h, "status", "--porcelain=v1", "--untracked-files=all");
    if (!status) return -1;
    for (line = status; line && *line; line = next) {
        next = strchr(line, '\n');
        if (next) *next++ = 0;
        if (*line) sl_add(&l, line);
    }
    free(status);
    *lines = l.items;
    return (int)l.count;
}

void sk_lines_free(char **lines, int count) {
    int i;
    for (i = 0; i < count; i++) free(lines[i]);
    free(lines);
}

static int sk_add_note(const SkHost *h, const char *commit, const char *note) {
    char *added = sk_git(h, SK_ARGS("notes", "--ref", SK_NOTES_REF, "add", "-f", "-m", note, commit), SK_IDENTITY_ENV);
    free(added);
    return added ? 0 : -1;
}

char *sk_sign_head(const SkHost *h, const char *expected) {
    char *head = SK_GIT(h, "rev-parse", "HEAD"), *tree = NULL, *note = NULL, **dirty;
    int n;
    if (!head) return NULL;
    if (expected && *expected && strcmp(expected, head) != 0) {
        sk_failf(h, "HEAD is %.12s, not %.12s.", head, expected);
        goto failed;
    }
    if ((n = sk_changed_files(h, &dirty)) < 0) goto failed;
    if (n) {
        if (h->kind == SK_HOST_MACOS) {
            /* Up to five of them. */
            char *joined = sk_strdup(""), *next;
            int i;
            for (i = 0; i < n && i < 5; i++) {
                next = sk_fmt("%s%s%s", joined, i ? ", " : "", dirty[i]);
                free(joined);
                joined = next;
            }
            sk_failf(h, "The checkout has uncommitted changes: %s.", joined);
            free(joined);
        } else {
            sk_failf(h, "The checkout has uncommitted changes: %s%s", dirty[0], n > 1 ? ", ..." : ".");
        }
        sk_lines_free(dirty, n);
        goto failed;
    }
    sk_lines_free(dirty, n);
    if (!(tree = SK_GIT(h, "rev-parse", "HEAD^{tree}")) || !(note = h->sign(h, tree)) || sk_add_note(h, head, note) != 0)
        goto failed;
    sk_logf(h, "signing: signed %.12s tree %.12s", head, tree);
    free(note);
    free(tree);
    return head;
failed:
    free(note);
    free(tree);
    free(head);
    return NULL;
}

int sk_commit_signed(const SkHost *h, const char *commit, const char *tree) {
    SkRun note;
    int ok;
    if (sk_git_raw(h, SK_ARGS("notes", "--ref", SK_NOTES_REF, "show", commit), NULL, &note) != 0) return 0;
    ok = note.code == 0 && h->verify(h, tree, note.out);
    sk_run_free(&note);
    return ok;
}

int sk_commit_is_signed(const SkHost *h, const char *commit) {
    char *spec = sk_fmt("%s^{tree}", commit), *tree;
    SkRun r;
    int ok = 0;
    if (sk_git_raw(h, SK_ARGS("rev-parse", "--verify", "--quiet", spec), NULL, &r) == 0) {
        tree = sk_trimmed(r.out);
        ok = r.code == 0 && *tree && sk_commit_signed(h, commit, tree);
        free(tree);
        sk_run_free(&r);
    }
    free(spec);
    return ok;
}

char *sk_sign_commit(const SkHost *h, const char *commit) {
    char *spec, *resolved = NULL, *tree = NULL, *note = NULL;
    SkRun r;
    if (!commit || !*commit || commit[0] == '-') {
        sk_failf(h, "No commit to sign.");
        return NULL;
    }
    spec = sk_fmt("%s^{commit}", commit);
    if (sk_git_raw(h, SK_ARGS("rev-parse", "--verify", "--quiet", spec), NULL, &r) != 0) {
        if (h->kind == SK_HOST_LINUX) sk_failf(h, "%.12s is not a commit here.", commit);
    } else {
        resolved = sk_trimmed(r.out);
        if (r.code != 0 || !*resolved) {
            free(resolved);
            resolved = NULL;
            sk_failf(h, "%.12s is not a commit here.", commit);
        }
        sk_run_free(&r);
    }
    free(spec);
    if (!resolved) return NULL;
    spec = sk_fmt("%s^{tree}", resolved);
    tree = SK_GIT(h, "rev-parse", spec);
    free(spec);
    if (!tree) goto failed;
    if (sk_commit_signed(h, resolved, tree)) {
        free(tree);
        return resolved;
    }
    if (!(note = h->sign(h, tree)) || sk_add_note(h, resolved, note) != 0) goto failed;
    sk_logf(h, "signing: signed %.12s tree %.12s ahead of the move onto it", resolved, tree);
    free(note);
    free(tree);
    return resolved;
failed:
    free(note);
    free(tree);
    free(resolved);
    return NULL;
}

/* ---- The apply journal on disk ---- */

static char *sk_journal_path(const SkHost *h) {
    char *dir = h->common_dir ? h->common_dir(h) : NULL, *here, *path;
    if (dir) {
        here = dir;
        dir = NULL;
    } else {
        if (!(dir = SK_GIT(h, "rev-parse", "--git-common-dir"))) return NULL;
        here = sk_here(h, dir);
    }
    path = sk_fmt("%s%c%s", here, h->sep, SK_APPLY_JOURNAL_FILE);
    free(here);
    free(dir);
    return path;
}

/* 1 with the journal, 0 when there is none (or it can't be read: Stella logs and drops it too), -1
 * when where it lives couldn't be asked. */
static int sk_read_journal(const SkHost *h, SkJournal *j) {
    char *path = sk_journal_path(h), *text;
    size_t len = 0;
    int ok;
    memset(j, 0, sizeof(*j));
    if (!path) return -1;
    text = h->read_file(h, path, &len);
    free(path);
    if (!text) return 0;
    ok = sk_journal_parse(text, len, j);
    free(text);
    if (!ok) sk_logf(h, "settle: the apply journal can't be read; leaving it to Stella");
    return ok;
}

static int sk_write_journal(const SkHost *h, const char *from, const char *to) {
    char *path = sk_journal_path(h), *text, *detail;
    int rc;
    if (!path) return -1;
    text = sk_journal_text(from, to, h->now_ms(h));
    rc = h->write_file(h, path, text, strlen(text));
    if (rc != 0) {
        detail = sk_error_copy(h);
        if (h->kind == SK_HOST_LINUX) sk_failf(h, "could not write %s: %s", path, detail);
        else if (h->kind == SK_HOST_WINDOWS) sk_failf(h, "could not write %s", path);
        free(detail);
    }
    free(text);
    free(path);
    return rc;
}

/* "<what>: <why>" / "<what> (error <n>)" / the error alone, as each launcher words a file that
 * couldn't be changed. */
static void sk_file_failed(const SkHost *h, const char *what) {
    char *detail = sk_error_copy(h);
    if (h->kind == SK_HOST_LINUX) sk_failf(h, "%s: %s", what, detail);
    else if (h->kind == SK_HOST_WINDOWS) sk_failf(h, "%s (error %s)", what, detail);
    free(detail);
}

static void sk_remove_journal(const SkHost *h) {
    char *path = sk_journal_path(h);
    if (path && h->remove_file(h, path) < 0) {
        char *detail = sk_error_copy(h);
        if (h->kind == SK_HOST_WINDOWS) sk_logf(h, "settle: could not remove %s (error %s)", path, detail);
        else sk_logf(h, "settle: could not remove %s: %s", path, detail);
        free(detail);
    }
    free(path);
}

/* git with paths after "--" in batches (a command line has a length limit): 0 when each batch went. */
static int sk_git_paths(const SkHost *h, const char *const *head, const SkList *paths, const char *const *env) {
    size_t at = 0;
    while (at < paths->count) {
        SkList argv = {0};
        size_t i, n = 0, batch = 0;
        char *out;
        for (i = 0; head[i]; i++) sl_add(&argv, head[i]);
        sl_add(&argv, "--");
        for (; at < paths->count; at++, batch++) {
            if (h->kind == SK_HOST_LINUX ? n >= 64 * 1024 : h->kind == SK_HOST_WINDOWS ? n >= 16000 : batch >= 200) break;
            sl_add(&argv, paths->items[at]);
            n += strlen(paths->items[at]) + (h->kind == SK_HOST_WINDOWS ? 3 : 1);
        }
        sl_add(&argv, "");
        free(argv.items[--argv.count]);
        argv.items[argv.count] = NULL;
        out = sk_git(h, (const char *const *)argv.items, env);
        sl_clear(&argv);
        if (!out) return -1;
        free(out);
    }
    return 0;
}

/* git's -z output split at its NULs: 0, or -1. */
static int sk_git_nul_list(const SkHost *h, const char *const *args, const char *const *env, SkList *out) {
    SkRun r;
    size_t at = 0;
    if (sk_git_raw(h, args, env, &r) != 0) return -1;
    if (r.code != 0) {
        char *detail = sk_trimmed(r.err);
        if (h->kind == SK_HOST_LINUX) sk_failf(h, "git %s failed: %s", args[0], *detail ? detail : "no output");
        else sk_failf(h, "git %s failed: %s", args[0], h->kind == SK_HOST_WINDOWS ? detail : r.err);
        free(detail);
        sk_run_free(&r);
        return -1;
    }
    while (at < r.out_len) {
        size_t n = strlen(r.out + at);
        sl_add(out, r.out + at);
        at += n + 1;
    }
    sk_run_free(&r);
    return 0;
}

/* A move cut short can leave git's lock files behind (git killed mid-write): nothing else runs git
 * here now (the launcher holds Stella's lock), and they would make every git step fail. -1 when the
 * git folder couldn't be asked. */
static int sk_remove_stale_git_locks(const SkHost *h) {
    char *printed = SK_GIT(h, "rev-parse", "--absolute-git-dir"), *branch, *dir;
    const char *names[3];
    size_t i;
    if (!printed) return -1;
    branch = SK_GIT(h, "symbolic-ref", "-q", "HEAD");
    dir = sk_here(h, printed);
    names[0] = "index.lock";
    names[1] = "HEAD.lock";
    names[2] = branch && *branch ? branch : NULL;
    for (i = 0; i < 3; i++) {
        char *name, *lock;
        if (!names[i]) continue;
        name = i == 2 ? sk_fmt("%s.lock", names[i]) : sk_strdup(names[i]);
        lock = sk_fmt("%s%c%s", dir, h->sep, name);
        free(name);
        name = sk_here(h, lock); /* the branch's slashes as this computer's */
        if (h->file_kind(h, name) != SK_FILE_NONE && h->remove_file(h, name) == 0)
            sk_logf(h, "settle: removed %s left by the interrupted move", name);
        free(name);
        free(lock);
    }
    free(dir);
    free(printed);
    free(branch);
    return 0;
}

/* An index's entries (`ls-files -s`), sorted by path. */
typedef struct {
    char *path;
    char blob[65];
} SkIndexEntry;

typedef struct {
    SkIndexEntry *items;
    size_t count;
} SkIndex;

static int sk_index_cmp(const void *a, const void *b) {
    return strcmp(((const SkIndexEntry *)a)->path, ((const SkIndexEntry *)b)->path);
}

static void sk_index_free(SkIndex *l) {
    size_t i;
    for (i = 0; i < l->count; i++) free(l->items[i].path);
    free(l->items);
    memset(l, 0, sizeof(*l));
}

static int sk_index_read(const SkHost *h, const char *const *env, SkIndex *out) {
    SkList listed = {0};
    size_t i;
    memset(out, 0, sizeof(*out));
    if (sk_git_nul_list(h, SK_ARGS("ls-files", "-s", "-z"), env, &listed) != 0) return -1;
    out->items = (SkIndexEntry *)calloc(listed.count ? listed.count : 1, sizeof(SkIndexEntry));
    if (!out->items) abort();
    for (i = 0; i < listed.count; i++) {
        SkIndexEntry *e = &out->items[out->count];
        const char *path;
        if (!sk_index_entry(listed.items[i], e->blob, &path)) continue;
        e->path = sk_strdup(path);
        out->count++;
    }
    sl_clear(&listed);
    qsort(out->items, out->count, sizeof(SkIndexEntry), sk_index_cmp);
    return 0;
}

static const char *sk_index_blob(const SkIndex *l, const char *path) {
    SkIndexEntry key, *found;
    if (!l->count) return NULL;
    key.path = (char *)path;
    found = (SkIndexEntry *)bsearch(&key, l->items, l->count, sizeof(SkIndexEntry), sk_index_cmp);
    return found ? found->blob : NULL;
}

/* What each of `paths` holds in the working tree now, as git would store it (filters applied, a
 * symlink as its target): a scratch copy of the index takes them in. Absent files get "". */
static int sk_working_blobs(const SkHost *h, const SkList *paths, SkList *blobs) {
    char *printed = SK_GIT(h, "rev-parse", "--git-path", "index"), *index, *scratch, *env;
    SkIndex listed = {0};
    int rc = -1;
    size_t i;
    if (!printed) return -1;
    index = sk_here(h, printed);
    free(printed);
    scratch = sk_fmt("%s.stella-settle-%ld", index, h->pid);
    h->remove_file(h, scratch);
    env = sk_fmt("GIT_INDEX_FILE=%s", scratch);
    if (h->file_kind(h, index) != SK_FILE_NONE && h->copy_file(h, index, scratch) != 0) {
        if (h->kind == SK_HOST_LINUX) sk_failf(h, "could not copy the git index");
        else sk_file_failed(h, "could not copy the git index");
        goto out;
    }
    {
        const char *const extra[] = {env, NULL};
        if (sk_git_paths(h, SK_ARGS("update-index", "--add", "--remove", "--replace"), paths, extra) != 0) goto out;
        if (sk_index_read(h, extra, &listed) != 0) goto out;
    }
    for (i = 0; i < paths->count; i++) {
        const char *blob = sk_index_blob(&listed, paths->items[i]);
        sl_add(blobs, blob ? blob : "");
    }
    rc = 0;
out:
    h->remove_file(h, scratch);
    free(scratch);
    free(env);
    free(index);
    sk_index_free(&listed);
    return rc;
}

/* Whether the file at `path` holds a strict prefix of `blob`'s content as git checks it out
 * (filters applied): a file git was still writing when it was stopped. Its content is in git. */
static int sk_partial_write_of(const SkHost *h, const char *path, const char *blob) {
    char *file, *data, *path_arg;
    size_t len = 0;
    SkRun r;
    int partial = 0;
    if (!*blob) return 0;
    file = sk_here(h, path);
    if (h->file_kind(h, file) != SK_FILE_REGULAR || !(data = h->read_file(h, file, &len))) {
        free(file);
        return 0;
    }
    free(file);
    path_arg = sk_fmt("--path=%s", path);
    if (sk_git_raw(h, SK_ARGS("cat-file", "--filters", path_arg, blob), NULL, &r) == 0) {
        partial = r.code == 0 && len < r.out_len && memcmp(data, r.out, len) == 0;
        sk_run_free(&r);
    }
    free(path_arg);
    free(data);
    return partial;
}

/* Settles a move of the checkout that was cut short, before the outside-changes check.
 * Only a move between two signed versions (both ends verified now) is settled: every path it
 * touches that holds exactly one end's content (or is missing) goes to the end the move settles
 * on (`from` for a torn or half-taken-back move, `to` once the branch got there); a path holding
 * anything else is someone's edit and is kept, so the check shows it; paths that had edits of
 * their own before the move ("dirty") are never touched. The journal goes once the move is
 * settled, unless Stella still owes its receipt (it writes that at launch, then drops it).
 * Linux carries on past a failed look at HEAD (not settled); Windows and macOS stop there. */
void sk_settle_interrupted_move(const SkHost *h) {
    SkJournal j;
    SkSettleStep step;
    char *head = NULL;
    const char *target;
    SkList raw = {0}, paths = {0}, from_blobs = {0}, to_blobs = {0}, now = {0};
    SkIndex indexed = {0};
    SkList ours = {0}, ours_restore = {0}, ours_remove = {0}, theirs_restore = {0}, kept = {0};
    size_t i;
    int target_is_from, linux_host = h->kind == SK_HOST_LINUX, read = sk_read_journal(h, &j);
    if (read == 0 || (read < 0 && linux_host)) return;
    if (read < 0) goto failed;
    if (!(head = SK_GIT(h, "rev-parse", "HEAD"))) {
        if (linux_host) goto out;
        goto failed;
    }
    step = sk_settle_step(&j, head, -1, -1);
    if (step == SK_SETTLE_CHECK_SIGNATURES)
        step = sk_settle_step(&j, head, sk_commit_is_signed(h, j.from), sk_commit_is_signed(h, j.to));
    if (step == SK_SETTLE_KEPT) {
        sk_logf(h, "settle: Stella's move %.12s -> %.12s went in; Stella finishes it", j.from, j.to);
        goto out;
    }
    if (step == SK_SETTLE_NOT_AN_END) {
        sk_logf(h, "settle: HEAD %.12s is neither end of the move %.12s -> %.12s; nothing of it to settle", head, j.from,
                j.to);
        goto out;
    }
    if (step == SK_SETTLE_UNSIGNED) {
        sk_logf(h, "settle: the move %.12s -> %.12s isn't between two signed versions; leaving it to the check", j.from,
                j.to);
        goto out;
    }
    target_is_from = step == SK_SETTLE_ON_FROM;
    target = target_is_from ? j.from : j.to;
    if (sk_remove_stale_git_locks(h) != 0 && !linux_host) goto failed;
    if (sk_git_nul_list(h, SK_ARGS("diff", "--raw", "-z", "--no-abbrev", "--no-renames", j.from, j.to), NULL, &raw) != 0)
        goto failed;
    /* ":<mode> <mode> <from blob> <to blob> <status>", then the path. */
    for (i = 0; i + 1 < raw.count; i += 2) {
        char fb[65] = "", tb[65] = "";
        if (!sk_raw_diff_blobs(raw.items[i], fb, tb)) continue;
        if (sk_journal_dirty(&j, raw.items[i + 1])) continue;
        sl_add(&paths, raw.items[i + 1]);
        sl_add(&from_blobs, fb);
        sl_add(&to_blobs, tb);
    }
    if (paths.count && sk_working_blobs(h, &paths, &now) != 0) goto failed;
    if (sk_index_read(h, NULL, &indexed) != 0) goto failed;
    for (i = 0; i < paths.count; i++) {
        const char *t = target_is_from ? from_blobs.items[i] : to_blobs.items[i];
        const char *o = target_is_from ? to_blobs.items[i] : from_blobs.items[i];
        const char *n = now.items[i];
        const char *in_index = sk_index_blob(&indexed, paths.items[i]);
        SkPathStep what = sk_settle_path(n, t, o, in_index, -1);
        if (what == SK_PATH_CHECK_PARTIAL)
            what = sk_settle_path(n, t, o, in_index,
                                  sk_partial_write_of(h, paths.items[i], o) || sk_partial_write_of(h, paths.items[i], t));
        if (what == SK_PATH_KEPT || what == SK_PATH_KEPT_RESTORE) {
            sl_add(&kept, paths.items[i]);
            if (what == SK_PATH_KEPT_RESTORE) sl_add(&theirs_restore, paths.items[i]);
            continue;
        }
        sl_add(&ours, paths.items[i]);
        if (what == SK_PATH_OURS_RESTORE) sl_add(&ours_restore, paths.items[i]);
        else if (what == SK_PATH_OURS_REMOVE) sl_add(&ours_remove, paths.items[i]);
    }
    if (strcmp(head, target) != 0) {
        char *reset = SK_GIT(h, "reset", "--quiet", "--soft", target);
        if (!reset) goto failed;
        free(reset);
    }
    {
        const char *const literal[] = {"GIT_LITERAL_PATHSPECS=1", NULL};
        char *source = sk_fmt("--source=%s", target);
        int rc = sk_git_paths(h, SK_ARGS("restore", source, "--staged", "--worktree"), &ours_restore, literal);
        if (rc == 0) rc = sk_git_paths(h, SK_ARGS("restore", source, "--staged"), &theirs_restore, literal);
        free(source);
        if (rc != 0) goto failed;
    }
    for (i = 0; i < ours_remove.count; i++) {
        char *file = sk_here(h, ours_remove.items[i]), *slash;
        size_t app_len = strlen(h->app);
        /* macOS goes on past a file it couldn't remove (the check below then finds it). */
        if (h->remove_file(h, file) < 0 && h->kind != SK_HOST_MACOS) {
            char *what = sk_fmt("could not remove %s", ours_remove.items[i]);
            sk_file_failed(h, what);
            free(what);
            free(file);
            goto failed;
        }
        /* Folders the move made for it, now empty. */
        while ((slash = strrchr(file, h->sep)) && slash > file + app_len) {
            *slash = 0;
            if (h->remove_dir(h, file) != 0) break;
        }
        free(file);
    }
    /* Settled once HEAD is the target, every touched path's index entry is the target's, and every
     * path of ours holds the target's content. */
    {
        SkList off = {0}, staged = {0}, unstaged = {0};
        char *at = SK_GIT(h, "rev-parse", "HEAD");
        int settled = at && !strcmp(at, target), looked = at != NULL;
        free(at);
        if (!looked && !linux_host) goto failed;
        if (settled && paths.count) {
            if (sk_git_nul_list(h, SK_ARGS("diff", "--cached", "--name-only", "-z", "--no-renames", target), NULL, &staged) != 0 ||
                sk_git_nul_list(h, SK_ARGS("diff", "--name-only", "-z", "--no-renames"), NULL, &unstaged) != 0) {
                if (!linux_host) {
                    sl_clear(&staged);
                    sl_clear(&unstaged);
                    goto failed;
                }
                settled = 0;
            }
            qsort(paths.items, paths.count, sizeof(char *), sk_str_cmp);
            qsort(ours.items, ours.count, sizeof(char *), sk_str_cmp);
            for (i = 0; i < staged.count; i++)
                if (sl_sorted_has(&paths, staged.items[i])) sl_add(&off, staged.items[i]);
            for (i = 0; i < unstaged.count; i++)
                if (sl_sorted_has(&ours, unstaged.items[i])) sl_add(&off, unstaged.items[i]);
            for (i = 0; i < ours_remove.count; i++) {
                char *file = sk_here(h, ours_remove.items[i]);
                if (h->file_kind(h, file) != SK_FILE_NONE) sl_add(&off, ours_remove.items[i]);
                free(file);
            }
        }
        sl_clear(&staged);
        sl_clear(&unstaged);
        if (!settled || off.count) {
            sk_logf(h, "settle: the move %.12s -> %.12s is still not settled%s%s; leaving it to the check", j.from, j.to,
                    off.count ? ": " : "", off.count ? off.items[0] : "");
            sl_clear(&off);
            goto out;
        }
        sl_clear(&off);
    }
    sk_logf(h,
            "settle: Stella's move %.12s -> %.12s (%s) was cut short; settled on %s %.12s: %lu file(s) put back, %lu "
            "already there, %lu with other edits kept",
            j.from, j.to, j.phase, target_is_from ? "from" : "to", target,
            (unsigned long)(ours_restore.count + ours_remove.count),
            (unsigned long)(ours.count - ours_restore.count - ours_remove.count), (unsigned long)kept.count);
    if (kept.count) sk_logf(h, "settle: kept edits in %s%s", kept.items[0], kept.count > 1 ? " and more" : "");
    if (sk_settle_drops_journal(step, j.has_receipt)) sk_remove_journal(h);
    goto out;
failed:
    {
        char *why = sk_error_copy(h);
        if (j.from && j.to) sk_logf(h, "settle: could not settle the move %.12s -> %.12s: %s", j.from, j.to, why);
        else sk_logf(h, "settle: could not settle the move : %s", why);
        free(why);
    }
out:
    free(head);
    sk_journal_free(&j);
    sl_clear(&raw); sl_clear(&paths); sl_clear(&from_blobs); sl_clear(&to_blobs); sl_clear(&now); sk_index_free(&indexed);
    sl_clear(&ours); sl_clear(&ours_restore); sl_clear(&ours_remove); sl_clear(&theirs_restore); sl_clear(&kept);
}

/* Fast-forwards HEAD to `to` (a descendant) and signs it. `to` is signed and the move journaled
 * before git touches a file, as Stella's own moves are: one cut short is settled at the next
 * start (sk_settle_interrupted_move). Not while an earlier move is still unsettled (its journal
 * would be lost). */
int sk_advance_head(const SkHost *h, const char *to) {
    SkJournal earlier;
    char *from = NULL, *presigned, *signed_head;
    int read;
    SkRun moved;
    if (h->kind == SK_HOST_LINUX && !(from = SK_GIT(h, "rev-parse", "HEAD"))) return -1;
    read = sk_read_journal(h, &earlier);
    if (read > 0) {
        sk_journal_free(&earlier);
        free(from);
        sk_failf(h, "An earlier move of Stella's files is still being finished.");
        return -1;
    }
    if (read < 0 && h->kind != SK_HOST_LINUX) return -1;
    if (!from && !(from = SK_GIT(h, "rev-parse", "HEAD"))) return -1;
    if (!(presigned = sk_sign_commit(h, to))) { free(from); return -1; }
    free(presigned);
    if (sk_write_journal(h, from, to) != 0) { free(from); return -1; }
    free(from);
    if (sk_git_raw(h, SK_ARGS("merge", "--ff-only", "--quiet", to), NULL, &moved) != 0) {
        if (h->kind == SK_HOST_LINUX) sk_settle_interrupted_move(h);
        return -1;
    }
    if (moved.code != 0) {
        /* git refused before or after writing files: put back what it wrote. */
        if (h->kind == SK_HOST_LINUX) {
            sk_git_failed(h, "merge", &moved);
            sk_settle_interrupted_move(h);
        } else {
            char *detail = sk_trimmed(moved.err);
            sk_settle_interrupted_move(h);
            sk_failf(h, "git merge failed: %s", detail);
            free(detail);
        }
        sk_run_free(&moved);
        return -1;
    }
    sk_run_free(&moved);
    if (!(signed_head = sk_sign_head(h, to))) return -1;
    free(signed_head);
    sk_remove_journal(h);
    return 0;
}