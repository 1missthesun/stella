"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ComponentType } from "react";
import { prefersReducedMotion } from "./motion";
import {
  AgentsScene,
  ChangesScene,
  ComputerScene,
  DevicesScene,
  LiquidGlassScene,
  MemoryScene,
  type SceneProps,
} from "./showcase-scenes";
import s from "./product-showcase.module.css";

type Chapter = {
  id: string;
  label: string;
  summary: string;
  duration: number;
  heroTime: number;
  Component: ComponentType<SceneProps>;
};

const CHAPTERS: readonly Chapter[] = [
  {
    id: "memory",
    label: "Infinite memory",
    summary: "One chat across Claude, ChatGPT and Gemini that never starts over.",
    duration: 9.5,
    heroTime: 4.4,
    Component: MemoryScene,
  },
  {
    id: "agents",
    label: "Agents & media",
    summary: "Multiple models teaming up, plus images, video and music with zero API keys.",
    duration: 10.5,
    heroTime: 7.4,
    Component: AgentsScene,
  },
  {
    id: "computer",
    label: "Browser & files",
    summary: "Works in your browser, organizes files on your computer, and finishes in the cloud.",
    duration: 10.5,
    heroTime: 2.2,
    Component: ComputerScene,
  },
  {
    id: "teleports",
    label: "Across devices",
    summary: "Start on your phone and move a live task from PC to Mac without stopping.",
    duration: 10.5,
    heroTime: 1.5,
    Component: DevicesScene,
  },
  {
    id: "changes-itself",
    label: "Changes itself",
    summary: "Ask for swipeable cards, a departures board or a 3D planet — live, no restart.",
    duration: 11.0,
    heroTime: 6.4,
    Component: ChangesScene,
  },
  {
    id: "liquid-glass",
    label: "Liquid Glass",
    summary: "Real refracting Liquid Glass on macOS, Windows, Linux, iOS and Android.",
    duration: 10.5,
    heroTime: 3.4,
    Component: LiquidGlassScene,
  },
];

function subscribeReducedMotion(onChange: () => void) {
  const mql = window.matchMedia("(prefers-reduced-motion: reduce)");
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

function getReducedMotionSnapshot() {
  return prefersReducedMotion();
}

function getReducedMotionServerSnapshot() {
  return false;
}

export function ProductShowcase() {
  const rootRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLSpanElement>(null);
  const elapsedRef = useRef(0);

  const reduced = useSyncExternalStore(
    subscribeReducedMotion,
    getReducedMotionSnapshot,
    getReducedMotionServerSnapshot,
  );

  const [index, setIndex] = useState(0);
  const [sceneTime, setSceneTime] = useState(0);
  const [visible, setVisible] = useState(false);
  const [userPaused, setUserPaused] = useState<boolean | null>(null);

  const chapter = CHAPTERS[index]!;
  const ActiveScene = chapter.Component;
  const paused = userPaused ?? reduced;
  const displayTime = reduced && userPaused === null && sceneTime === 0 ? chapter.heroTime : sceneTime;

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const seenIo = new IntersectionObserver(
      ([entry]) => {
        setVisible(entry?.isIntersecting ?? false);
      },
      { threshold: 0.2 },
    );
    seenIo.observe(el);
    return () => seenIo.disconnect();
  }, []);

  const shouldPlay = visible && !paused;

  useEffect(() => {
    if (!shouldPlay) return;
    let raf = 0;
    let lastTs = performance.now();
    let lastUiSync = lastTs;

    const tick = (now: number) => {
      const dt = Math.min(0.1, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;

      elapsedRef.current += dt;
      if (elapsedRef.current >= chapter.duration) {
        elapsedRef.current = 0;
        if (fillRef.current) fillRef.current.style.transform = "scaleX(0)";
        setSceneTime(0);
        setIndex((curr) => (curr + 1) % CHAPTERS.length);
        return;
      }

      if (fillRef.current) {
        const pct = Math.min(1, Math.max(0, elapsedRef.current / chapter.duration));
        fillRef.current.style.transform = `scaleX(${pct.toFixed(4)})`;
      }

      if (now - lastUiSync >= 45) {
        lastUiSync = now;
        setSceneTime(elapsedRef.current);
      }

      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [shouldPlay, chapter.duration, index]);

  const handleSeek = useCallback(
    (nextTime: number) => {
      const clamped = Math.min(chapter.duration - 0.1, Math.max(0, nextTime));
      elapsedRef.current = clamped;
      setSceneTime(clamped);
      if (fillRef.current) {
        fillRef.current.style.transform = `scaleX(${(clamped / chapter.duration).toFixed(4)})`;
      }
    },
    [chapter.duration],
  );

  const selectChapter = useCallback(
    (nextIndex: number) => {
      const target = CHAPTERS[nextIndex]!;
      const startAt = reduced ? target.heroTime : 0;
      elapsedRef.current = startAt;
      setSceneTime(startAt);
      if (fillRef.current) {
        fillRef.current.style.transform = `scaleX(${(startAt / target.duration).toFixed(4)})`;
      }
      if (!reduced) setUserPaused(false);
      if (nextIndex !== index) {
        setIndex(nextIndex);
      }
    },
    [index, reduced],
  );

  const togglePlay = useCallback(() => {
    setUserPaused((p) => !(p ?? reduced));
  }, [reduced]);

  return (
    <div ref={rootRef} className={s.showcase} aria-label="Stella in action">
      <div className={s.stage}>
        <div
          className={s.frame}
          data-chapter={chapter.id}
          role="button"
          tabIndex={0}
          aria-label={paused ? `Play ${chapter.label}` : `Pause ${chapter.label}`}
          onClick={togglePlay}
          onKeyDown={(e) => {
            if (e.key === " " || e.key === "Enter") {
              e.preventDefault();
              togglePlay();
            }
          }}
        >
          <ActiveScene key={chapter.id} time={displayTime} paused={paused} reduced={reduced} onSeek={handleSeek} />

          {paused && reduced ? (
            <span className={s.playOverlay} aria-hidden="true">
              <svg viewBox="0 0 16 16">
                <path d="M5 3.2v9.6l8-4.8z" />
              </svg>
            </span>
          ) : null}
        </div>

        <div className={s.bar}>
          <div className={s.chapters} role="tablist" aria-label="Product showcase chapters">
            {CHAPTERS.map((item, i) => {
              const active = i === index;
              const done = i < index;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={s.tab}
                  data-active={active ? "1" : "0"}
                  data-done={done ? "1" : "0"}
                  onClick={() => selectChapter(i)}
                >
                  <span className={s.track} aria-hidden="true">
                    {active ? <span ref={fillRef} className={s.fill} /> : null}
                  </span>
                  <span className={s.label}>{item.label}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            className={s.pause}
            onClick={togglePlay}
            aria-pressed={paused}
            aria-label={paused ? "Play showcase" : "Pause showcase"}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              {paused ? <path d="M5 3.5v9l7.5-4.5z" /> : <path d="M5 3.5v9M11 3.5v9" />}
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
}
