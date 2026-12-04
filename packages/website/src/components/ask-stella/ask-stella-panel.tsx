"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { DownloadButton, usePlatform } from "@/components/download-button";
import { isPhonePlatform } from "@/lib/platform";
import { Rich, manrope } from "@/components/stella-demo/demo-view";
import { StellaMark } from "@/components/stella-mark";
import { readBackendUrl } from "@/lib/backend-url";
import type { AskEngine, AskItem, AskState } from "./engine";
import styles from "./ask-stella.module.css";

const SUGGESTIONS = ["Can you sort out my Downloads folder?", "Do you work with my ChatGPT plan?", "What do you cost?"];
const GREETING = "Hi, I'm Stella. Ask me anything about what I can do for you, how I work, or what I cost.";

declare global {
  interface Window {
    /** Timings of this page's questions (sent → first words shown), for the site's own checks. */
    __askStella?: { sentAt: number; shownAt?: number }[];
  }
}

/** One engine per tab, kept while the panel is closed, so reopening it shows the same chat. */
let sharedEngine: Promise<AskEngine> | null = null;
const openShared = (backend: string): Promise<AskEngine> =>
  (sharedEngine ??= import("./engine")
    .then(({ openAskEngine }) => openAskEngine(backend))
    .catch((error: unknown) => {
      sharedEngine = null;
      throw error;
    }));

function useEngine() {
  const [engine, setEngine] = useState<AskEngine | null>(null);
  const [state, setState] = useState<AskState>({ items: [], busy: false, activity: "thinking" });
  const [backend] = useState(readBackendUrl);
  const [loadFailed, setFailed] = useState(false);
  const failed = loadFailed || !backend;
  useEffect(() => {
    let off = () => {};
    let live = true;
    if (!backend) return;
    openShared(backend)
      .then((opened) => {
        if (!live) return;
        setEngine(opened);
        off = opened.subscribe(setState);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
      off();
    };
  }, [backend]);
  return { engine, state, failed };
}

/** Keeps the request where the app can't lose it: the clipboard, and this site's storage. */
const keepRequest = async (ask: string): Promise<boolean> => {
  try {
    localStorage.setItem("ask-stella:first-request", ask);
  } catch {
    // Private mode: the clipboard still has it.
  }
  return navigator.clipboard?.writeText(ask).then(
    () => true,
    () => false,
  ) ?? false;
};

function HandOff({ ask }: { ask: string }) {
  const platform = usePlatform();
  const phone = isPhonePlatform(platform);
  const [note, setNote] = useState<string | null>(null);
  const download = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      // On a phone the button copies a download link to send to a computer instead.
      const link = (event.target as HTMLElement).closest("a");
      if (phone || !link || link.href.startsWith("stella:")) return;
      // Windows and Mac downloads carry the request into the first run; Linux installs may not.
      void keepRequest(ask).then((copied) =>
        setNote(
          platform !== "linux"
            ? "I'll have it ready when I first open."
            : copied
              ? "It's copied. Paste it as your first message when I open."
              : null,
        ),
      );
    },
    [ask, phone, platform],
  );
  // The link itself opens Stella (the system hands stella:// to the app); this keeps a copy in case.
  const open = useCallback(() => {
    void keepRequest(ask).then((copied) =>
      setNote(copied ? "If I didn't open, paste it there as your first message. It's copied." : "If I didn't open, start me and ask again."),
    );
  }, [ask]);
  return (
    <div className={styles.handoff}>
      <p className={styles.handoffLabel}>Ask me in the app</p>
      <p className={styles.handoffAsk}>{ask}</p>
      <div className={styles.handoffActions} onClickCapture={download}>
        <DownloadButton desktopOnly ask={ask} />
        {phone ? null : (
          <a className={styles.openLink} href={`stella://ask?text=${encodeURIComponent(ask)}`} onClick={open}>
            I have Stella
          </a>
        )}
      </div>
      <p className={styles.handoffNote} aria-live="polite">
        {note}
      </p>
    </div>
  );
}

function Row({ item, previous }: { item: AskItem; previous: AskItem | undefined }) {
  const gap = !previous ? 0 : item.kind === "user" && previous.kind === "user" ? 4 : 18;
  if (item.kind === "user") {
    return (
      <div className="event-row event-row--user" style={{ marginTop: gap }}>
        <div className="event-item user">
          <div className="event-user-body">
            <div className="event-body chat-bubble-text">{item.text}</div>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="event-row event-row--assistant" style={{ marginTop: gap }}>
      <div className="event-item assistant">
        <div className="message-line message-line--assistant">
          <div className={`assistant-message-text chat-bubble-text ${item.kind === "error" ? styles.error : ""}`}>
            <Rich text={item.text} />
          </div>
        </div>
      </div>
      {item.kind === "assistant" && item.ask ? <HandOff ask={item.ask} /> : null}
    </div>
  );
}

export default function AskStellaPanel({ onClose }: { onClose: () => void }) {
  const { engine, state, failed } = useEngine();
  const [draft, setDraft] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const shown = useRef(0);

  useEffect(() => {
    field.current?.focus({ preventScroll: true });
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Measure the time to Stella's first words for each question.
  useEffect(() => {
    const answers = state.items.filter((item) => item.kind !== "user").length;
    if (answers > shown.current) {
      const pending = window.__askStella?.find((entry) => entry.shownAt === undefined);
      if (pending) pending.shownAt = performance.now();
    }
    shown.current = answers;
  }, [state.items]);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [state.items.length, state.busy]);

  const send = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || !engine) return;
      (window.__askStella ??= []).push({ sentAt: performance.now() });
      setDraft("");
      void engine.send(trimmed);
    },
    [engine],
  );

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send(draft);
    }
  };

  const empty = state.items.length === 0;
  return (
    <div className={styles.panel} role="dialog" aria-label="Ask Stella">
      <header className={styles.header}>
        <StellaMark size={22} />
        <span className={styles.title}>Stella</span>
        <button
          type="button"
          className={styles.iconButton}
          onClick={() => void engine?.reset()}
          disabled={!engine || empty}
          aria-label="New chat"
          title="New chat"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 20h9" />
            <path d="M16.4 3.6a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
          </svg>
        </button>
        <button type="button" className={styles.iconButton} onClick={onClose} aria-label="Close" title="Close">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </header>

      <div className={`sd ${manrope.variable} ${styles.chat}`} data-theme="light">
        <div ref={scroller} className={styles.scroll}>
          <div className={styles.column}>
            <Row item={{ kind: "assistant", id: "greeting", text: GREETING }} previous={undefined} />
            {empty ? (
              <ul className={styles.suggestions}>
                {SUGGESTIONS.map((text) => (
                  <li key={text}>
                    <button type="button" onClick={() => send(text)} disabled={!engine}>
                      {text}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {state.items.map((item, i) => (
              <Row key={item.id} item={item} previous={i === 0 ? { kind: "assistant", id: "greeting", text: "" } : state.items[i - 1]} />
            ))}
            {state.busy ? (
              <p className={styles.working} aria-live="polite">
                {state.activity === "reading" ? "Reading stella.sh" : "Thinking"}
              </p>
            ) : null}
            {failed ? <p className={styles.working}>I can&apos;t answer here right now. Download me and ask me there.</p> : null}
          </div>
        </div>

        <form
          className="composer"
          onSubmit={(event) => {
            event.preventDefault();
            send(draft);
          }}
        >
          <div className="composer-shell">
            <div className="composer-shell-content">
              <div className="composer-form">
                <div className="composer-model-mention-field">
                  <textarea
                    ref={field}
                    className={`composer-input chat-composer-field chat-composer-textarea ${styles.field}`}
                    rows={1}
                    maxLength={2000}
                    placeholder="Ask me anything"
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={onKeyDown}
                    aria-label="Message Stella"
                  />
                </div>
                <div className="composer-toolbar">
                  <div className="composer-toolbar-right">
                    <button
                      type="submit"
                      className="chat-composer-icon-button chat-composer-icon-button--submit composer-submit"
                      disabled={!engine || !draft.trim()}
                      aria-label="Send"
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M12 19V5M5 12l7-7 7 7" />
                      </svg>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </form>
        <p className={styles.fine}>
          Chats are kept to improve Stella. <a href="/privacy">Privacy</a>
        </p>
      </div>
    </div>
  );
}
