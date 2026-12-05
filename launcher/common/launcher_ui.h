/* The launcher's window, drawn without a web view.
 *
 * One layout for every platform: this core owns the screens (home with its
 * idle / starting / running / stopping / failed panels, files changed outside
 * Stella, settings), their animations, hit testing and keyboard focus. Each
 * launcher hands it a painter (cairo + pango on Linux, Core Graphics + Core
 * Text on macOS, Direct2D + DirectWrite on Windows), feeds it pointer and key
 * events, and carries out the actions it reports.
 *
 * Everything is in window points (380 x 460); the painter scales for the
 * display. The core is single-threaded: call it from the UI thread only.
 * Valid C99 and C++. */
#ifndef STELLA_LAUNCHER_UI_H
#define STELLA_LAUNCHER_UI_H

#ifdef __cplusplus
extern "C" {
#endif

#define LUI_WIDTH 380
#define LUI_HEIGHT 460

typedef struct {
    float r, g, b, a;
} LuiColor;

/* The fonts the launcher embeds (launcher/common/fonts), plus the system's
 * monospace face. A painter maps each to a face it loaded. */
typedef enum {
    LUI_FONT_DISPLAY,  /* Stella Display (600) */
    LUI_FONT_TEXT_400, /* Stella Text 400 */
    LUI_FONT_TEXT_500,
    LUI_FONT_TEXT_600,
    LUI_FONT_TEXT_650,
    LUI_FONT_MONO,
    LUI_FONT_COUNT
} LuiFont;

typedef struct {
    LuiFont font;
    float size;     /* px */
    float tracking; /* px added after every character (CSS letter-spacing) */
    int tabular;    /* tabular figures (OpenType tnum) */
} LuiTextStyle;

typedef enum { LUI_PATH_MOVE, LUI_PATH_LINE, LUI_PATH_CUBIC, LUI_PATH_CLOSE } LuiPathVerb;

/* For LUI_PATH_CUBIC, (x1, y1) and (x2, y2) are the control points and (x, y) the end. */
typedef struct {
    LuiPathVerb verb;
    float x, y, x1, y1, x2, y2;
} LuiPathOp;

typedef struct {
    float offset;
    LuiColor color;
} LuiStop;

typedef enum { LUI_PAINT_SOLID, LUI_PAINT_LINEAR, LUI_PAINT_RADIAL } LuiPaintKind;

/* Linear: from (x1, y1) to (x2, y2). Radial: centre (x1, y1), radius r. */
typedef struct {
    LuiPaintKind kind;
    LuiColor color;
    float x1, y1, x2, y2, r;
    const LuiStop *stops;
    int stop_count;
} LuiPaint;

typedef struct {
    void *ctx;
    /* A rectangle with rounded corners (radius 0: square). */
    void (*fill_rect)(void *ctx, float x, float y, float w, float h, float radius, LuiColor color);
    /* Its outline, centred on the given rectangle's edge. */
    void (*stroke_rect)(void *ctx, float x, float y, float w, float h, float radius, float width, LuiColor color);
    /* Filled with the nonzero rule. */
    void (*fill_path)(void *ctx, const LuiPathOp *ops, int count, const LuiPaint *paint);
    /* Round caps and joins. */
    void (*stroke_path)(void *ctx, const LuiPathOp *ops, int count, float width, LuiColor color);
    /* Ascent and descent (positive, px) of the style's font. */
    void (*metrics)(void *ctx, const LuiTextStyle *style, float *ascent, float *descent);
    /* Advance width of UTF-8 text, tracking included. */
    float (*measure)(void *ctx, const LuiTextStyle *style, const char *text, int len);
    /* One line of UTF-8 text, its left end at x and its baseline at y. */
    void (*draw_text)(void *ctx, const LuiTextStyle *style, float x, float y, LuiColor color, const char *text, int len);
    void (*push_clip)(void *ctx, float x, float y, float w, float h);
    void (*pop_clip)(void *ctx);
} LuiPainter;

typedef enum { LUI_LINUX, LUI_MACOS, LUI_WINDOWS } LuiPlatform;

typedef enum { LUI_IDLE, LUI_STARTING, LUI_RUNNING, LUI_STOPPING, LUI_FAILED, LUI_CHANGED } LuiPhase;

typedef struct {
    const char *path; /* relative to the app, '/'-separated */
    const char *kind; /* "added", "removed" or "modified" */
} LuiChange;

/* What the launcher shows. Strings are copied; NULL is "". */
typedef struct {
    LuiPhase phase;
    const char *status;
    const char *reason;
    const char *title;
    const char *version;
    double progress, progress_to; /* the current step runs from progress to progress_to (0..1) */
    int offer_recovery;           /* 1: a start failure: Repair / Undo; 0: Try again; 2: Try again, Undo beside it */
    int can_repair;
    int has_known_good;
    const char *const *output;
    int output_count;
    const LuiChange *changes;
    int change_count;
    int more_changes;
} LuiState;

typedef enum {
    LUI_ACT_NONE,
    LUI_ACT_START,
    LUI_ACT_REPAIR,
    LUI_ACT_RETURN,
    LUI_ACT_REINSTALL,
    LUI_ACT_ACCEPT,
    LUI_ACT_SHUTDOWN,
    LUI_ACT_OPEN_LOGS,
    LUI_ACT_CLOSE,
    LUI_ACT_REVEAL, /* index: which change */
    LUI_ACT_DRAG,   /* Linux and macOS: move the window from here (Linux has no title bar) */
    LUI_ACT_COPY    /* put lui_log_text() on the clipboard */
} LuiActionKind;

typedef struct {
    LuiActionKind kind;
    int index;
} LuiAction;

typedef enum { LUI_KEY_ENTER, LUI_KEY_SPACE, LUI_KEY_ESCAPE, LUI_KEY_TAB, LUI_KEY_COPY } LuiKey;

typedef struct Lui Lui;

Lui *lui_new(LuiPlatform platform);
void lui_free(Lui *ui);
const char *lui_action_name(LuiActionKind kind);

void lui_set_dark(Lui *ui, int dark);
/* The window's background, for the platform to clear to before the first frame. */
LuiColor lui_background(const Lui *ui);
void lui_set_state(Lui *ui, const LuiState *state, double now);
void lui_show_settings(Lui *ui, int open, double now);

/* Draws a frame. Returns 1 while something moves: draw again on the next frame. */
int lui_paint(Lui *ui, const LuiPainter *painter, double now);
/* 1 when the window needs a new frame (state, hover or scroll changed). */
int lui_dirty(const Lui *ui);

/* Input, in window points. buttons: the primary button only. */
void lui_pointer_move(Lui *ui, float x, float y, double now);
void lui_pointer_leave(Lui *ui, double now);
void lui_pointer_down(Lui *ui, float x, float y, double now);
void lui_pointer_up(Lui *ui, float x, float y, double now);
/* dy > 0 scrolls down (content moves up), in points. */
void lui_scroll(Lui *ui, float x, float y, float dy, double now);
void lui_key(Lui *ui, LuiKey key, int shift, double now);

/* The next thing the user asked for, oldest first; 0 when none is left. */
int lui_next_action(Lui *ui, LuiAction *action);
/* The settings' "Last error" text (reason and output), "" when none. */
const char *lui_log_text(const Lui *ui);

#ifdef __cplusplus
}
#endif

#endif
