"use client";

import Link from "next/link";
import { useEffect, useRef, type ReactNode } from "react";
import { APP_STORE_URL, DownloadButton, PLAY_STORE_URL, useDownloadHref } from "@/components/download-button";
import { FooterLegalLinks } from "@/components/footer-legal-links";
import { homeFooterGroups } from "@/components/site-footer-groups";
import { StellaMark } from "@/components/stella-mark";
import { AuroraField } from "./aurora-field";
import { useInViewOnce } from "./motion";
import l from "./landing.module.css";
import o from "./closing.module.css";

const SOURCE = `  private async take(
    cwd: string,
    source: TakeSource,
  ): Promise<void | { background: true }> {
    const head = await git(cwd, ["rev-parse", "HEAD"]);
    const plan = await classifyUpdate(cwd, head, source.ref);
    this.options.log("app-source.take-planned", {
      from: source.kind,
      kind: plan.kind,
    });
    if (plan.kind === "none") throw new Error(source.emptyMessage);
    let to = plan.kind === "fast-forward" ? plan.tip : "";
    if (plan.kind === "conflict") {
      return await this.dispatchMerge(cwd, source, source.brief(plan, head));
    }
    if (plan.kind === "clean") {
      // The merge exists as objects only: nothing is checked out and the
      // checkout's branch has not moved, so giving up here leaves no state.
      to = await git(
        cwd,
        ["commit-tree", plan.tree, "-p", head, "-p", plan.tip, "-m", source.subject],
        { env: await this.identityEnv(cwd) },
      );
      if (!(source.trustIdenticalTree && plan.identical)) {
        const gate = await checkMergedUpdate(cwd, to, this.options.updateScratchDir);
        if (!gate.ok) {
          return await this.dispatchMerge(cwd, source, source.brief(plan, head, gate.output));
        }
      }
    }
    // No line in the chat for this: it applied while the user watched the
    // button, exactly like a fast-forward.
    await git(cwd, ["merge", "--ff-only", to]);
    await source.settle?.(to);
    await this.swapIn(cwd, head, to);
  }`;

export function OpenSourceAct() {
  const ref = useRef<HTMLElement>(null);
  const lines = SOURCE.split("\n");

  useInViewOnce(ref);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        el.dataset.near = "1";
        io.disconnect();
      },
      { rootMargin: "600px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <section ref={ref} className={o.source} data-tone="light" data-bg="#ffffff" aria-labelledby="source-title">
      <div className={o.wall} aria-hidden="true">
        {[0, 1, 2].map((col) => (
          <pre key={col} className={o.col}>
            {lines.map((line, i) => (
              <span key={i}>
                {line || " "}
                {"\n"}
              </span>
            ))}
          </pre>
        ))}
      </div>
      <h2 id="source-title" className={o.sourceTitle}>
        Open <span>source.</span>
      </h2>
      <a
        className={o.hot}
        href="https://github.com/1missthesun/stella"
        target="_blank"
        rel="noopener noreferrer"
      >
        github.com/1missthesun/stella
      </a>
      <span className={o.license}>MIT</span>
    </section>
  );
}

export function Finale({
  title,
  body,
  actions,
  note = "Free.",
}: {
  title?: ReactNode;
  body?: ReactNode;
  actions?: ReactNode;
  note?: ReactNode;
}) {
  const allDownloads = useDownloadHref("/download");
  return (
    <section id="get" className={`${o.finale} ${l.invert}`} data-tone="dark" data-bg="#060609" aria-labelledby="get-title">
      <div className={o.finaleAurora}>
        <AuroraField className={o.finaleCanvas} dark defer />
      </div>
      {title ? (
        <h2 id="get-title" className={o.line}>
          {title}
        </h2>
      ) : (
        <h2 id="get-title" className={o.word}>
          <StellaMark className={o.wordMark} />
          Stella
        </h2>
      )}
      {body ? <p className={o.body}>{body}</p> : null}
      <div className={o.getRow}>
        {actions}
        <DownloadButton />
        <span className={o.free}>{note}</span>
      </div>
      <div className={o.stores}>
        <a href={APP_STORE_URL} target="_blank" rel="noopener noreferrer">
          iPhone
        </a>
        <a href={PLAY_STORE_URL} target="_blank" rel="noopener noreferrer">
          Android
        </a>
        <Link href="/chat">Web</Link>
        <Link href={allDownloads}>All downloads</Link>
      </div>
    </section>
  );
}

function FooterLink({ href, label }: { href: string; label: string }) {
  const guided = useDownloadHref(href);
  return <a href={href.startsWith("/download") ? guided : href}>{label}</a>;
}

export function LandingFooter() {
  return (
    <footer className={o.footer} data-tone="dark" data-bg="#060609">
      <div className={o.footBrand}>
        <StellaMark size={26} />
        <span>Stella</span>
      </div>
      <nav className={o.footCols} aria-label="Footer">
        {homeFooterGroups.map((group) => (
          <div key={group.title}>
            <h3>{group.title}</h3>
            <ul>
              {group.items.map((item) => (
                <li key={item.label}>
                  {item.external ? (
                    <a href={item.href} target="_blank" rel="noopener noreferrer">
                      {item.label}
                    </a>
                  ) : (
                    <FooterLink href={item.href} label={item.label} />
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div className={o.legal}>
        <FooterLegalLinks />
      </div>
    </footer>
  );
}
