#ifndef STELLA_SOURCE_KEEPER_H
#define STELLA_SOURCE_KEEPER_H

/* ---- What a launcher decides when Stella won't start, or a move of its files was cut short ----
 *
 * The decisions the Linux, Windows and macOS launchers share, with no I/O: each launcher reads git
 * and files, asks here what the next step is, and does it. A step that needs one more fact (a
 * signature, a file's content) says so and is asked again with it, so nothing is read that the
 * decision doesn't need.
 *
 * The apply journal's format is Stella's (app-source-service.ts ApplyJournal); older launchers and
 * apps read and write it too, so it never changes here. */

#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

/* ---- The apply journal: <git common dir>/stella-apply-journal.json ----
 * {"from","to","phase","dirty","at"[,"receipt"]}, written before a move of HEAD starts and removed
 * once the move was kept or put back. */
#define SK_APPLY_JOURNAL_FILE "stella-apply-journal.json"

typedef struct {
    char *from, *to, *phase; /* two object names; moving | moved | kept | taking-back */
    char **dirty;            /* paths with edits of their own before the move: never touched */
    size_t dirty_count;
    int has_receipt;         /* Stella still owes its receipt: it drops the journal itself */
} SkJournal;

/* 1 with the journal in out; 0 when the text isn't one this launcher can read (Stella logs and
 * drops such a journal too). */
int sk_journal_parse(const char *text, size_t len, SkJournal *out);
void sk_journal_free(SkJournal *j);
/* The journal a launcher writes before its own move from `from` to `to` (malloc'd). */
char *sk_journal_text(const char *from, const char *to, double at_ms);
int sk_journal_dirty(const SkJournal *j, const char *path);

/* ---- Settling a move cut short ----
 * Only a move between two signed versions (both ends verified now) is settled, on `from` for a
 * torn or half-taken-back move and on `to` once the branch got there. */
typedef enum {
    SK_SETTLE_CHECK_SIGNATURES, /* ask again with whether each end is signed */
    SK_SETTLE_KEPT,             /* the move went in; Stella finishes it */
    SK_SETTLE_NOT_AN_END,       /* HEAD is neither end: nothing of it to settle */
    SK_SETTLE_UNSIGNED,         /* not between two signed versions: left to the outside-changes check */
    SK_SETTLE_ON_FROM,
    SK_SETTLE_ON_TO
} SkSettleStep;

/* from_signed, to_signed: 1, 0, or -1 when not checked yet. */
SkSettleStep sk_settle_step(const SkJournal *j, const char *head, int from_signed, int to_signed);
/* The journal goes once the move settled, unless it settled on `to` and Stella still owes its receipt. */
int sk_settle_drops_journal(SkSettleStep settled, int has_receipt);

/* One record of `git diff --raw -z --no-abbrev`, ":<mode> <mode> <from blob> <to blob> <status>":
 * the two blobs, "" for a side without the path. 0 when it isn't one. */
int sk_raw_diff_blobs(const char *record, char from_blob[65], char to_blob[65]);
/* One entry of `git ls-files -s -z`, "<mode> <blob> <stage>\t<path>": its blob and path. 0 when it isn't one. */
int sk_index_entry(const char *line, char blob[65], const char **path);

typedef enum {
    SK_PATH_CHECK_PARTIAL, /* ask again with whether the file is part of either end, as git was writing it */
    SK_PATH_OURS_THERE,    /* the move's own doing, already the target's (or nothing to put back) */
    SK_PATH_OURS_RESTORE,  /* the move's own doing: index and file go to the target */
    SK_PATH_OURS_REMOVE,   /* the move's own doing, a file the target doesn't have */
    SK_PATH_KEPT_RESTORE,  /* someone's edit: kept, its index entry goes to the target */
    SK_PATH_KEPT           /* someone's edit, nothing in the index to put back */
} SkPathStep;

/* A path the move touched, not dirty before it. now: what the file holds (as git would store it,
 * "" when absent); target, other: the two ends' blobs ("" when that end hasn't it); in_index: the
 * index's blob, or NULL. partial: 1, 0, or -1 when not checked yet. */
SkPathStep sk_settle_path(const char *now, const char *target, const char *other, const char *in_index, int partial);

/* ---- A start that failed ----
 * One recovery step per broken version: <root>/engine-fallback lists the trees already left
 * ("<tree> <engine|electron>"). In order:
 *  1. back to the last working version (refs/stella/known-good) with this install's own changes
 *     since then on top, when they apply again onto it;
 *  2. back to it without them when they didn't (they stay under refs/stella/returned-from). */
#define SK_FALLBACK_FILE "engine-fallback"

typedef enum {
    SK_RECOVER_NOTHING,             /* nothing more to try here: pull forward, then the window */
    SK_RECOVER_RETURN_WITH_OWN,     /* return_to_known_good(automatic) */
    SK_RECOVER_RETURN_WITHOUT_OWN,  /* return_to_known_good(not automatic) */
    SK_RECOVER_RESTART              /* it went back: note the tree as left, start again */
} SkRecoverStep;

/* fallback_list: the engine-fallback file's text, or NULL. */
SkRecoverStep sk_recover_first(int has_known_good, const char *head_tree, const char *known_tree,
                               const char *fallback_list);
/* After trying `tried`: rc 0 went back, 1 declined (own changes don't apply again), -1 failed. */
SkRecoverStep sk_recover_next(SkRecoverStep tried, int rc);
/* The engine-fallback line for a tree left after it ran on `engine` (NULL: Electron), malloc'd. */
char *sk_fallback_line(const char *head_tree, const char *engine);

/* ---- Early crashes (TLA U4) ----
 * Consecutive crashes before the run was stable, of one version (HEAD tree) on one engine, however
 * long each start took. A stable run, another version or engine, or a recovery step starts again. */
#define SK_EARLY_CRASHES_TO_RECOVER 2

typedef struct {
    char *key;
    int count;
} SkEarlyCrashes;

/* A crash since_ready seconds after ready: the early crashes in a row now (0 after a stable run).
 * Recovery is due at SK_EARLY_CRASHES_TO_RECOVER. engine: the stella-engine version, NULL for Electron. */
int sk_early_crash(SkEarlyCrashes *c, const char *head_tree, const char *engine, double since_ready,
                   double stable_seconds);
void sk_early_crashes_reset(SkEarlyCrashes *c);

/* ---- A return made by launchers before refs/stella/known-good was gone back to ----
 * Their Undo added a commit with the last working version's tree. */
#define SK_RETURN_SUBJECT "Return to the last working version"

/* `git log --first-parent --format=%H %P%x09%ce%x09%s`: the newest such return commit (a single parent,
 * committed by Stella) and its parent, malloc'd; 0 when there is none. */
int sk_find_return(const char *log, char **ret, char **parent);

/* ---- The sequences around those decisions ----
 * What a launcher runs (git, its signing key, files, its log) for the steps above, written once here
 * and run through the launcher's host: each launcher keeps only spawning processes, its key store,
 * its files and its window. Every string a hook returns is malloc'd and freed here; every string
 * passed to a hook is borrowed for the call. A sequence that fails says why through host->fail, and
 * each launcher keeps its own way of reporting it (Linux's last_error, an exception on Windows and
 * macOS). Where the launchers did a step differently, host->kind keeps each one's way. */
typedef enum { SK_HOST_LINUX, SK_HOST_WINDOWS, SK_HOST_MACOS } SkHostKind;
enum { SK_FILE_NONE, SK_FILE_REGULAR, SK_FILE_OTHER };

typedef struct {
    int code;       /* git's exit code */
    char *out, *err; /* malloc'd, NUL-terminated; out may hold NULs (git's -z output) */
    size_t out_len;
} SkRun;
void sk_run_free(SkRun *r);

typedef struct SkHost SkHost;
struct SkHost {
    void *ctx;
    SkHostKind kind;
    const char *app; /* the checkout, UTF-8 */
    char sep;        /* the path separator files here are named with */
    long pid;
    /* git in the checkout, with "KEY=value" env on top of the launcher's: 0 with out filled (freed
     * here), -1 when git couldn't run (fail said why). */
    int (*git)(const SkHost *h, const char *const *args, const char *const *env, SkRun *out);
    /* The install key: a note for a tree (NULL after fail), and whether a note is one. */
    char *(*sign)(const SkHost *h, const char *tree);
    int (*verify)(const SkHost *h, const char *tree, const char *note);
    void (*log)(const SkHost *h, const char *line);
    void (*progress)(const SkHost *h, const char *status, double from, double to);
    void (*fail)(const SkHost *h, const char *message);
    const char *(*error)(const SkHost *h);
    /* Files by UTF-8 path. A failing write, remove or copy says only what went wrong (fail), and the
     * step it belongs to is put around it here. */
    char *(*read_file)(const SkHost *h, const char *path, size_t *len); /* NULL when there is none */
    int (*write_file)(const SkHost *h, const char *path, const char *data, size_t len); /* atomic; 0 or -1 */
    int (*remove_file)(const SkHost *h, const char *path); /* 0 removed, 1 wasn't there, -1 */
    int (*remove_dir)(const SkHost *h, const char *path); /* 0 when it was empty and went */
    int (*file_kind)(const SkHost *h, const char *path); /* SK_FILE_*, a link not followed */
    int (*copy_file)(const SkHost *h, const char *from, const char *to); /* 0 or -1 */
    double (*now_ms)(const SkHost *h); /* the journal's "at" */
    /* Optional: git's common dir as this host finds it without git (malloc'd), or NULL to ask git. */
    char *(*common_dir)(const SkHost *h);
    /* For pull-forward, heal and return. The published version's remote ref; the published tip
     * fetched into it (malloc'd, NULL after fail); optional: a ref read without git (1 answered,
     * *commit malloc'd or NULL for none; 0 ask git); the start Stella goes back from noted beside
     * SK_RETURNED_FROM_REF; the installed packages forgotten; now, as the stash's ISO stamp. */
    const char *published_ref;
    char *(*fetch_published)(const SkHost *h);
    int (*ref_fast)(const SkHost *h, const char *ref, char **commit);
    void (*note_returned_from)(const SkHost *h, const char *head);
    void (*forget_deps)(const SkHost *h);
    char *(*iso_now)(const SkHost *h);
    /* For a start that failed. The install root (engine-fallback's folder); whether
     * SK_KNOWN_GOOD_REF exists; back to it as this launcher goes (a reinstall when it doesn't
     * exist: 0 went back, 1 not automatically, -1 after fail); optional: the restoring status shown
     * (else progress), and a line added to a file (else the file is written again whole). */
    const char *root;
    int (*has_known_good)(const SkHost *h);
    int (*go_back)(const SkHost *h, int automatic);
    void (*restoring)(const SkHost *h, const char *status, double from, double to);
    int (*append_file)(const SkHost *h, const char *path, const char *data, size_t len);
};

/* HEAD signed with the install key once the checkout is clean (and HEAD is `expected`, unless NULL
 * or ""): HEAD, malloc'd, or NULL. */
char *sk_sign_head(const SkHost *h, const char *expected);
/* `commit`'s tree signed ahead of a move onto it: the commit, malloc'd, or NULL. */
char *sk_sign_commit(const SkHost *h, const char *commit);
/* Whether commit (tree) carries a valid note from the install key: 1, 0 (none, or not this key's), or
 * -1 when git couldn't run to look (Windows only, after fail; Linux and macOS read that as 0). */
int sk_commit_signed(const SkHost *h, const char *commit, const char *tree);
int sk_commit_is_signed(const SkHost *h, const char *commit);
/* The checkout's changes (`git status --porcelain` lines): count, or -1. */
int sk_changed_files(const SkHost *h, char ***lines);
void sk_lines_free(char **lines, int count);
/* Settles a move of the checkout cut short (the decisions above), logging what it did. */
void sk_settle_interrupted_move(const SkHost *h);
/* HEAD fast-forwarded to `to` (signed and journaled first, settled when git refuses): 0, or -1. */
int sk_advance_head(const SkHost *h, const char *to);

#define SK_KNOWN_GOOD_REF "refs/stella/known-good"
#define SK_RETURNED_FROM_REF "refs/stella/returned-from"
#define SK_HEALED_RETURN_REF "refs/stella/healed-return"
/* Stella didn't start: onto a newer published version when there is one (not the one Stella went
 * back from), logging why not. 1 when HEAD moved. */
int sk_pull_forward_after_failure(const SkHost *h);
/* What an old launcher's return commit took out comes back once a newer version is published, once
 * per such commit: 1 when there is nothing to heal (no return, or healed already), 0 when it moved
 * or left it, -1 when a step failed (Windows, macOS; Linux carries on). */
int sk_heal_returned_version(const SkHost *h);
/* Back to SK_KNOWN_GOOD_REF (it exists). Automatic (a start that failed): this install's own changes
 * on top, and not when they wouldn't come along or would make the very tree that failed (1).
 * Chosen by the user (not automatic): the last working version itself; the own changes stay under
 * SK_RETURNED_FROM_REF. 0 when it went back, -1 when a step failed. */
int sk_return_to_known_good(const SkHost *h, int automatic);
/* The stella-engine version rev's packages/desktop/launcher.json pins (malloc'd), or NULL for none. */
char *sk_pinned_engine(const SkHost *h, const char *rev);
/* At start: onto the published version when HEAD pins no stella-engine and it pins one. */
void sk_take_published_engine_version(const SkHost *h);
/* A start that failed heals without asking (sk_recover_first, sk_recover_next), the tree left noted
 * in engine-fallback: 1 when something changed and Stella should start again. ran_engine: the
 * stella-engine version that ran, NULL for Electron. */
int sk_recover_start_failure(const SkHost *h, const char *ran_engine);
#ifdef __cplusplus
}
#endif

#endif