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

/**
 * A /how guide's own recording: Stella doing that guide's task (public/clips/guide-<niche>-<slug>/),
 * keyed by guide id (`niche/slug`). Guides without one play the home set.
 */
export const GUIDE_CLIPS: Record<string, TaskClip> = {
  "game-mods/gta-6-mods": {
    id: "guide-game-mods-gta-6-mods",
    caption: "Asked for a GTA 6 PC port, Stella finds there's no real one: every download is malware bait. It downloads nothing and watches for the PC release.",
    w: 1280,
    h: 960,
    phone: true,
  },
  "downloads/download-youtube-playlist": {
    id: "guide-downloads-download-youtube-playlist",
    caption: "A playlist link in, every video saved in order: six NASA videos in about a minute and a half.",
    w: 1280,
    h: 960,
    phone: true,
  },
  "reverse-engineering/decompile-exe-to-source-code": {
    id: "guide-reverse-engineering-decompile-exe-to-source-code",
    caption: "An EXE with no source, written back as C you can build and checked against the original.",
    w: 1280,
    h: 960,
    phone: true,
  },
  "torrenting/speed-up-qbittorrent": {
    id: "guide-torrenting-speed-up-qbittorrent",
    caption: "qBittorrent at 47 KiB/s. Stella lifts four speed limits and the download takes off.",
    w: 1280,
    h: 960,
    phone: true,
  },
  "sideloading/install-apk-from-pc-to-android": {
    id: "guide-sideloading-install-apk-from-pc-to-android",
    caption: "Three APKs from this PC, installed on Android (an emulator here) and opened.",
    w: 1280,
    h: 960,
    phone: true,
  },
  "reverse-engineering/extract-renpy-rpa": {
    id: "guide-reverse-engineering-extract-renpy-rpa",
    caption: "A Ren'Py game's archive, unpacked into 60 pictures and a readable script.",
    w: 1280,
    h: 960,
    phone: true,
  },
};

export const guideClips = (guide: string): TaskClip[] => {
  const own = GUIDE_CLIPS[guide];
  return own ? [own] : CLIP_SETS.guide;
};

/** An app page's own recording (public/clips/app-<name>/), the app Stella made for that job. */
export const appClip = (id: string, caption: string): TaskClip => ({ id: `app-${id}`, caption, w: 1280, h: 960 });

export const clipPath = (clip: TaskClip, file: string) => `/clips/${clip.id}/${file}`;
