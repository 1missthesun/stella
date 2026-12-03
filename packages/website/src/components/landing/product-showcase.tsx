"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { prefersReducedMotion } from "./motion";
import s from "./product-showcase.module.css";

type Chapter = {
  id: string;
  label: string;
  summary: string;
  src: string;
  poster: string;
  duration: number;
};

const CHAPTERS: readonly Chapter[] = [
  {
    id: "memory",
    label: "Infinite memory",
    summary: "One chat across Claude, ChatGPT and Gemini that never starts over.",
    src: "/landing/showcase/memory.mp4",
    poster: "/landing/showcase/memory.jpg",
    duration: 10.9,
  },
  {
    id: "agents",
    label: "Agents & media",
    summary: "Multiple models teaming up, plus images, video and music.",
    src: "/landing/showcase/agents.mp4",
    poster: "/landing/showcase/agents.jpg",
    duration: 13.8,
  },
  {
    id: "computer",
    label: "Browser & files",
    summary: "Works in your browser, organizes files on your computer, and finishes in the cloud.",
    src: "/landing/showcase/computer.mp4",
    poster: "/landing/showcase/computer.jpg",
    duration: 13.0,
  },
  {
    id: "teleports",
    label: "Across devices",
    summary: "Start on your phone and move a live task from PC to Mac without stopping.",
    src: "/landing/showcase/teleports.mp4",
    poster: "/landing/showcase/teleports.jpg",
    duration: 18.0,
  },
  {
    id: "changes-itself",
    label: "Changes itself",
    summary: "Ask for swipeable cards, a departures board or a 3D planet — live, no restart.",
    src: "/landing/showcase/changes-itself.mp4",
    poster: "/landing/showcase/changes-itself.jpg",
    duration: 14.8,
  },
  {
    id: "liquid-glass",
    label: "Liquid Glass",
    summary: "Real refracting Liquid Glass on macOS, Windows, Linux, iOS and Android.",
    src: "/landing/showcase/liquid-glass.mp4",
    poster: "/landing/showcase/liquid-glass.jpg",
    duration: 17.4,
  },
];

export function ProductShowcase() {
  const rootRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const fillRef = useRef<HTMLSpanElement>(null);

  const [index, setIndex] = useState(0);
  const [near, setNear] = useState(false);
  const [visible, setVisible] = useState(false);
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(false);
  const [videoReady, setVideoReady] = useState(false);

  const chapter = CHAPTERS[index]!;

  useEffect(() => {
    const r = prefersReducedMotion();
    setReduced(r);
    if (r) setPaused(true);
  }, []);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const nearIo = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        setNear(true);
        nearIo.disconnect();
      },
      { rootMargin: "500px 0px" },
    );
    const seenIo = new IntersectionObserver(
      ([entry]) => {
        const on = entry?.isIntersecting ?? false;
        if (on) setNear(true);
        setVisible(on);
      },
      { threshold: 0.25 },
    );
    nearIo.observe(el);
    seenIo.observe(el);
    return () => {
      nearIo.disconnect();
      seenIo.disconnect();
    };
  }, []);

  const shouldPlay = near && visible && !paused;

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !near) return;
    if (shouldPlay) {
      const p = video.play();
      if (p) p.catch(() => undefined);
    } else {
      video.pause();
    }
  }, [shouldPlay, near, index]);

  useEffect(() => {
    if (!shouldPlay) return;
    let raf = 0;
    const tick = () => {
      const video = videoRef.current;
      const fill = fillRef.current;
      if (video && fill) {
        const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : chapter.duration;
        const pct = Math.min(1, Math.max(0, video.currentTime / dur));
        fill.style.transform = `scaleX(${pct.toFixed(4)})`;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [shouldPlay, chapter.duration, index]);

  const selectChapter = useCallback(
    (nextIndex: number) => {
      setPaused(false);
      setNear(true);
      if (fillRef.current) fillRef.current.style.transform = "scaleX(0)";
      if (nextIndex === index) {
        const video = videoRef.current;
        if (video) {
          video.currentTime = 0;
          const p = video.play();
          if (p) p.catch(() => undefined);
        }
        return;
      }
      setIndex(nextIndex);
      setVideoReady(false);
    },
    [index],
  );

  const handleEnded = useCallback(() => {
    setIndex((curr) => (curr + 1) % CHAPTERS.length);
    setVideoReady(false);
    if (fillRef.current) fillRef.current.style.transform = "scaleX(0)";
  }, []);

  const togglePlay = useCallback(() => {
    setNear(true);
    setPaused((p) => !p);
  }, []);

  return (
    <div ref={rootRef} className={s.showcase} aria-label="Stella in action">
      <div className={s.stage}>
        <div
          className={s.frame}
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
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={chapter.poster}
            alt={chapter.summary}
            width={1280}
            height={720}
            decoding="async"
            fetchPriority="high"
            className={s.poster}
          />
          {near ? (
            <video
              key={chapter.id}
              ref={videoRef}
              className={s.video}
              data-ready={videoReady ? "1" : "0"}
              src={chapter.src}
              poster={chapter.poster}
              muted
              playsInline
              preload="auto"
              onLoadedData={() => setVideoReady(true)}
              onPlaying={() => setVideoReady(true)}
              onEnded={handleEnded}
            />
          ) : null}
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
