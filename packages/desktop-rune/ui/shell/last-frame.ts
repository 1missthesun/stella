/**
 * When the interface can take the main window over from the last frame a launch opened on (the
 * engine shows the window's last real frame until then, engine `last_frame.rs`): once the launch
 * splash is gone and the conversation shows its messages, or has none to show, so the window never
 * goes from the chat to an empty column the messages fill in later.
 */
let splashGone = false;
let transcriptSettled = false;
let told = false;

const tell = () => {
  if (told || !splashGone || !transcriptSettled) return;
  told = true;
  globalThis.stella?.command?.({ cmd: "lastFrame.live" });
};

/** The launch splash went (or the launch had none). */
export function noteSplashGone(): void {
  splashGone = true;
  tell();
}

/** A readiness phase (`reportCloudReadiness`): the conversation's messages drawn, or none cached. */
export function noteReadiness(phase: string, outcome?: string): void {
  if (phase === "cloud.transcript-shown" || (phase === "cloud.cache-read" && outcome !== "hit")) {
    transcriptSettled = true;
    tell();
  }
}