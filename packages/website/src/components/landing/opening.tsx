"use client";

import { DownloadButton } from "@/components/download-button";
import { TaskClips } from "@/components/task-clip";
import { CLIP_SETS } from "@/lib/task-clips";
import { AuroraField } from "./aurora-field";
import o from "./opening.module.css";

export function Opening() {
  return (
    <section className={o.hero} data-tone="light" data-tone-follow="" data-bg="#ffffff" aria-labelledby="hero-title">
      <div className={o.aurora}>
        <AuroraField className={o.auroraCanvas} followScene />
      </div>
      <div className={o.copy}>
        <h1 id="hero-title" className={o.title}>
          <span className={o.titleLine}>Stella, your</span>
          <span className={o.titleLine}>personal</span>
          <span className={o.titleLine}>assistant.</span>
        </h1>
        <p className={o.sub}>The best way to use ChatGPT, Claude or Gemini. It works on your computer, in your browser and from your phone.</p>
        <div className={o.cta}>
          <DownloadButton />
          <span className={o.free}>Free with the plan you already pay for, or try Stella’s own model first.</span>
        </div>
      </div>

      <TaskClips clips={CLIP_SETS.home} className={o.clip} />
    </section>
  );
}
