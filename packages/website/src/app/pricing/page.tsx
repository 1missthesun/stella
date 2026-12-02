import { PRICE_LINE } from "@/lib/answers";
import type { Metadata } from "next";
import Link from "next/link";
import {
  Bot,
  Check,
  FolderOpen,
  KeyRound,
  MonitorSmartphone,
  Plus,
  Wand2,
  type LucideIcon,
} from "lucide-react";
import { Finale } from "@/components/landing/closing";
import { InView } from "@/components/landing/in-view";
import { PageShell } from "@/components/landing/page-shell";
import pg from "@/components/landing/page.module.css";
import f from "@/components/landing/faq.module.css";
import {
  FEATURED_PLAN,
  INCLUDED_IN_EVERY_PLAN,
  PLAN_CATALOG,
  PLAN_ORDER,
  formatPlanPrice,
  planSummary,
} from "@/lib/plans";
import { BudgetVisual, PaceVisual } from "./budget-visuals";
import pr from "./pricing.module.css";

export const metadata: Metadata = {
  title: "Pricing",
  description: `Stella plans: ${PLAN_ORDER.map(planSummary).join("; ")}. One budget pays for everything Stella runs for you.`,
  alternates: { canonical: "/pricing" },
};

const INCLUDED_ICONS: Record<(typeof INCLUDED_IN_EVERY_PLAN)[number], LucideIcon> = {
  "Desktop, web and mobile apps": MonitorSmartphone,
  "Change Stella by asking it": Wand2,
  "Work with your files and apps": FolderOpen,
  "Use your own Claude, ChatGPT or Gemini plan": Bot,
  "Bring your own models and keys": KeyRound,
  "Top up with extra credit anytime": Plus,
};

const QUESTIONS = [
  {
    q: "What's the difference between Plus, Pro and Max?",
    a: "All three give you the same smarter Stella: GPT-6.1 Terra in your main chat and Muse Ember in tasks. They differ in how much use they include: Pro gives over 2.5 times Plus's usage and lets you run many tasks at once, and Max gives over 5 times. Live voice comes to about 300, 800 and 1,700 minutes a month.",
  },
  {
    q: "What does the usage budget pay for?",
    a: "Everything Stella runs for you on its own servers: its models, the tasks it works on, image, video, music and 3D, live voice, web search, maps, the cloud browser, and hosted apps. Replies and voice share one budget, so you spend it on whatever you use most.",
  },
  {
    q: "What happens when I get close to a limit?",
    a: "5-hour and weekly limits pace your usage across the month. Near a limit, new chats and tasks start on a lighter model until it resets, while conversations already running keep their model. If you hit 100%, Stella pauses until the reset — add extra credit or move to a bigger plan to keep going right away.",
  },
  {
    q: "Do my own models count against it?",
    a: "No. When Stella runs on your own Claude, ChatGPT or Gemini plan, your API keys, or a local model, those runs don't touch your budget.",
  },
  {
    q: "Can I change or cancel?",
    a: "Anytime, from Plan & usage in the app or stella.sh/billing. Upgrades start right away; cancelling keeps your plan until the end of the month you paid for.",
  },
] as const;

export default function Pricing() {
  return (
    <PageShell closing={<Finale title="Choose Stella and get started" note={`${PRICE_LINE} No credit card.`} />}>
      <section className={`${pg.hero} ${pg.center} ${pr.hero}`} data-tone="light" data-bg="#ffffff">
        <p className={pg.eyebrow}>Pricing</p>
        <h1 className={pg.title}>Free with your AI plan</h1>
        <p className={`${pg.lede} ${pr.heroLede}`}>
          Sign in with ChatGPT, Claude or Gemini, and Stella costs nothing. No AI plan? Plus, Pro and Max run Stella&rsquo;s own smarter model, with tasks in the cloud and image, video and music.
        </p>
      </section>

      <section className={pr.plans} data-tone="light" data-bg="#ffffff" aria-label="Plans">
        <InView className={pr.table} threshold={0.15}>
          {PLAN_ORDER.map((id, i) => {
            const plan = PLAN_CATALOG[id];
            const featured = id === FEATURED_PLAN;
            return (
              <article key={id} className={pr.col} data-featured={featured ? "1" : "0"} style={{ ["--i" as string]: i }}>
                <p className={pr.flag}>{featured ? "Recommended" : "\u00a0"}</p>
                <h2 className={pr.name}>{plan.label}</h2>
                <p className={pr.tagline}>{id === "free" ? "On the ChatGPT, Claude or Gemini plan you already have" : plan.tagline}</p>
                <p className={pr.price}>
                  <span className={pr.amount}>{formatPlanPrice(plan.monthlyPriceCents)}</span>
                  <span className={pr.period}>{plan.interval ? "per month" : "No card needed"}</span>
                </p>
                {plan.interval ? (
                  <Link className={featured ? pr.ctaPrimary : pr.cta} href={`/billing?plan=${id}`}>
                    Choose {plan.label}
                  </Link>
                ) : (
                  <a className={pr.cta} href="#get">
                    Get Stella
                  </a>
                )}
                <ul className={pr.features}>
                  {plan.includes.map((line) => (
                    <li key={line}>
                      <Check size={15} strokeWidth={2.4} aria-hidden="true" />
                      {line}
                    </li>
                  ))}
                </ul>
              </article>
            );
          })}
        </InView>
      </section>

      <section className={`${pg.split} ${pr.act}`} data-tone="light" data-bg="#f1f1f4" aria-labelledby="budget-title">
        <div className={pg.copy}>
          <h2 id="budget-title" className={pg.h2}>
            One budget for everything
          </h2>
          <p>On Plus, Pro and Max: models, tasks, images, voice. One pool, no separate meters.</p>
        </div>
        <div className={pr.stage}>
          <BudgetVisual />
        </div>
      </section>

      <section className={`${pg.split} ${pg.flip} ${pr.act}`} data-tone="light" data-bg="#f1f1f4" aria-labelledby="pace-title">
        <div className={pg.copy}>
          <h2 id="pace-title" className={pg.h2}>
            Paced to last the month
          </h2>
          <p>5-hour and weekly limits reset quickly. Near a limit, new chats use a lighter model until it resets; extra credit covers the gap.</p>
        </div>
        <div className={pr.stage}>
          <PaceVisual />
        </div>
      </section>

      <section className={pr.included} data-tone="light" data-bg="#ffffff" aria-labelledby="included-title">
        <div className={pr.includedHead}>
          <h2 id="included-title" className={pg.h2}>
            Every plan includes
          </h2>
        </div>
        <InView className={pr.tiles}>
          {INCLUDED_IN_EVERY_PLAN.map((label, i) => {
            const Icon = INCLUDED_ICONS[label];
            return (
              <div key={label} className={pr.tile} style={{ ["--i" as string]: i }}>
                <span className={pr.tileIcon}>
                  <Icon size={22} strokeWidth={1.8} aria-hidden="true" />
                </span>
                <p>{label}</p>
              </div>
            );
          })}
        </InView>
      </section>

      <section className={f.faq} data-tone="light" data-bg="#ffffff" aria-labelledby="pricing-faq-title">
        <div className={f.head}>
          <h2 id="pricing-faq-title" className={f.title}>
            Questions.
          </h2>
        </div>
        <div className={f.list}>
          {QUESTIONS.map((item, i) => (
            <details key={item.q} className={f.item} open={i === 0}>
              <summary className={f.q}>
                <span>{item.q}</span>
                <i className={f.icon} aria-hidden="true" />
              </summary>
              <div className={f.a}>
                <p>{item.a}</p>
              </div>
            </details>
          ))}
        </div>
      </section>
    </PageShell>
  );
}
