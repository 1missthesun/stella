/**
 * Real screen recordings of Stella doing a job end to end (public/clips/<id>/): no mock-ups, no
 * coded animation. Each has clip.webm and clip.mp4 for wide screens, clip-phone.mp4 (square) for
 * phones, and poster.jpg. `w`/`h` are the wide clip's pixel size, so the frame reserves its space.
 */
export type TaskClip = {
  id: string;
  caption: string;
  w: number;
  h: number;
  phone?: boolean;
};

export const TASK_CLIPS = {
  files: {
    id: "receipts-to-spreadsheet",
    caption: "Eight receipt photos, turned into a spreadsheet.",
    w: 1280,
    h: 960,
    phone: true,
  },
  plan: {
    id: "connect-your-plan",
    caption: "Connect the Claude plan you already pay for, then ask.",
    w: 1280,
    h: 960,
    phone: true,
  },
  self: {
    id: "self-modification",
    caption: "Stella changes its own app when you ask. Keep it or undo it.",
    w: 1280,
    h: 960,
    phone: true,
  },
} satisfies Record<string, TaskClip>;

/** The clips a page plays, in order, by the job a visitor came for. */
export const CLIP_SETS: Record<"home" | "guide" | "compare" | "model", TaskClip[]> = {
  home: [TASK_CLIPS.files, TASK_CLIPS.plan, TASK_CLIPS.self],
  guide: [TASK_CLIPS.files, TASK_CLIPS.plan, TASK_CLIPS.self],
  compare: [TASK_CLIPS.plan, TASK_CLIPS.files, TASK_CLIPS.self],
  model: [TASK_CLIPS.plan, TASK_CLIPS.files, TASK_CLIPS.self],
};

/** An app page's own recording (public/clips/app-<name>/), the app Stella made for that job. */
export const appClip = (id: string, caption: string): TaskClip => ({ id: `app-${id}`, caption, w: 1280, h: 960 });

export const clipPath = (clip: TaskClip, file: string) => `/clips/${clip.id}/${file}`;
