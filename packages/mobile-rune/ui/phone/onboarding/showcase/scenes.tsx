import { useT } from "@/shared/i18n";
import { Icon, Icons } from "../../../../../desktop-rune/ui/kit";
import { alpha, font } from "../../../../../desktop-rune/ui/theme";
import { glyph } from "../../icons";
import { rt } from "../../kit";
import { onboardingGlyph } from "../glyphs";
import { useOnboardingColors } from "../card";
import { chapterKey, type ChapterId } from "./chapters";
import { MiniAgentWindow, SNAPPY, SOFT } from "./MiniChat";
import type { Has } from "./use-choreography";

// packages/mobile's showcase scenes: what Stella's agent is doing in each demo, in miniature.

const useChapterT = (id: ChapterId) => {
  const t = useT();
  return (field: string) => t(chapterKey(id, field));
};

export function ChapterScene({ id, has }: { id: ChapterId; has: Has }) {
  switch (id) {
    case "errands":
      return <ErrandsScene has={has} />;
    case "shopping":
      return <ShopScene has={has} />;
    case "work":
      return <WorkScene has={has} />;
    case "routines":
      return <RoutineScene has={has} />;
    case "research":
      return <ResearchScene has={has} />;
  }
}

function FormField({ label, value, filled }: { label: string; value: string; filled: boolean }) {
  const c = useOnboardingColors();
  return (
    <col grow={1} basis={0} minW={0} gap={3}>
      <text {...rt(9.5, 500, 0.3)} textCase="upper" color={c.textMuted} maxLines={1}>
        {label}
      </text>
      <col h={26} px={7} justify="center" radius={7} fill={c.background} border={c.border} borderWidth={0.5}>
        <text {...rt(11, 600)} color={c.text} maxLines={1} opacity={filled ? 1 : 0} y={filled ? 0 : 5} motion={SOFT}>
          {value}
        </text>
      </col>
    </col>
  );
}

/** A scene's button whose label gives way to a check and `doneLabel` once it's done. */
function SceneButton({ label, doneLabel, pressed, done }: { label: string; doneLabel: string; pressed: boolean; done: boolean }) {
  const c = useOnboardingColors();
  const look = rt(11.5, 600);
  return (
    <box w="full" h={28} radius={9} center fill={done ? alpha(c.ok, 0.16) : c.accent} scale={pressed && !done ? 0.93 : 1} motion={SNAPPY}>
      <text {...look} color={c.accentForeground} opacity={done ? 0 : 1} motion={SNAPPY}>
        {label}
      </text>
      <row absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} center gap={4} opacity={done ? 1 : 0} scale={done ? 1 : 0.6} motion={SNAPPY}>
        <Icon icon={glyph("check")} size={11} color={c.ok} />
        <text {...look} color={c.ok}>
          {doneLabel}
        </text>
      </row>
    </box>
  );
}

function ErrandsScene({ has }: { has: Has }) {
  const ct = useChapterT("errands");
  return (
    <MiniAgentWindow title={ct("scene.site")} icon="globe" live={!has("confirmed")}>
      <col w="full" gap={8}>
        <row w="full" gap={6}>
          <FormField label={ct("scene.party")} value={ct("scene.partyValue")} filled={has("fill-1")} />
          <FormField label={ct("scene.date")} value={ct("scene.dateValue")} filled={has("fill-2")} />
          <FormField label={ct("scene.time")} value={ct("scene.timeValue")} filled={has("fill-3")} />
        </row>
        <SceneButton label={ct("scene.reserve")} doneLabel={ct("scene.reserved")} pressed={has("click")} done={has("confirmed")} />
      </col>
    </MiniAgentWindow>
  );
}

const SIZES = ["9", "9½", "10", "10½", "11"];

function ShopScene({ has }: { has: Has }) {
  const ct = useChapterT("shopping");
  const c = useOnboardingColors();
  const inCart = has("cart");
  const button = rt(10.5, 600);
  return (
    <MiniAgentWindow title={ct("scene.site")} icon="globe" live={!has("confirm-done")}>
      <col w="full" gap={8}>
        <row w="full" align="center" gap={9}>
          <box w={38} h={38} radius={10} center shrink={false} fill={c.accent}>
            <Icon icon={Icons.stella.Box} size={18} color={c.accentForeground} />
            <box absolute={{ right: -5, top: -5 }} w={16} h={16} radius={8} center fill={c.text} border={c.card} borderWidth={1.5} opacity={inCart ? 1 : 0} scale={inCart ? 1 : 0.2} motion={{ dur: 0.36, bounce: 0.45 }}>
              <text {...rt(9, 700)} color={c.background}>
                1
              </text>
            </box>
          </box>
          <col grow={1} minW={0}>
            <text {...rt(12, 600)} color={c.text} maxLines={1}>
              {ct("scene.product")}
            </text>
            <text {...rt(11, 400)} color={c.textMuted} maxLines={1}>
              {ct("amount")}
            </text>
          </col>
          <box h={24} minW={74} px={8} radius={12} center border={c.border} borderWidth={0.5}>
            <text {...button} color={c.text} maxLines={1} opacity={inCart ? 0 : 1} motion={SNAPPY}>
              {ct("scene.addToCart")}
            </text>
            <row absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} center gap={4} opacity={inCart ? 1 : 0} scale={inCart ? 1 : 0.7} motion={SNAPPY}>
              <Icon icon={glyph("check")} size={10} color={c.accent} />
              <text {...button} color={c.accent} maxLines={1}>
                {ct("scene.inCart")}
              </text>
            </row>
          </box>
        </row>
        <row w="full" gap={5}>
          {SIZES.map((size) => {
            const on = size === "10" && has("size");
            return (
              <box key={size} grow={1} basis={0} h={22} radius={8} center fill={on ? c.text : undefined} border={on ? c.text : c.border} borderWidth={0.5} motion={SNAPPY}>
                <text {...rt(10.5, on ? 600 : 500)} color={on ? c.background : c.textMuted}>
                  {size}
                </text>
              </box>
            );
          })}
        </row>
      </col>
    </MiniAgentWindow>
  );
}

type SlideKind = "title" | "bars" | "bullets" | "split" | "end";
const SLIDES: SlideKind[] = ["title", "bars", "bullets", "split", "bars", "end"];

function Slide({ kind, shown, title }: { kind: SlideKind; shown: boolean; title: string }) {
  const c = useOnboardingColors();
  const bar = (w: `${number}%`, strong = false) => <box w={w} h={3} radius={1.5} fill={strong ? c.text : c.border} />;
  return (
    <col w="31.4%" aspect={16 / 10} pad={5} radius={5} fill={c.background} border={c.border} borderWidth={0.5} opacity={shown ? 1 : 0} y={shown ? 0 : 8} scale={shown ? 1 : 0.84} motion={SOFT}>
      {kind === "title" ? (
        <col grow={1} align="center" justify="center" gap={3}>
          <text {...rt(9.5, 600, -0.2, undefined, font.display)} color={c.text} maxLines={1}>
            {title}
          </text>
          {bar("50%")}
        </col>
      ) : kind === "bars" ? (
        <row grow={1} align="end" justify="center" gap={3} px={4}>
          {[0.45, 0.7, 0.55, 0.9].map((h, index) => (
            <box key={index} grow={1} basis={0} h={`${h * 100}%`} radius={1.5} fill={index === 3 ? c.accent : c.border} />
          ))}
        </row>
      ) : kind === "bullets" ? (
        <col grow={1} justify="center" gap={3.5}>
          {bar("60%", true)}
          {bar("85%")}
          {bar("75%")}
          {bar("80%")}
        </col>
      ) : kind === "split" ? (
        <row grow={1} gap={4}>
          <box w="40%" h="full" radius={3} fill={c.accentSoft} />
          <col grow={1} minW={0} justify="center" gap={3.5}>
            {bar("90%", true)}
            {bar("70%")}
            {bar("80%")}
          </col>
        </row>
      ) : (
        <col grow={1} align="center" justify="center">
          <Icon icon={onboardingGlyph("star")} size={12} color={c.accent} />
        </col>
      )}
    </col>
  );
}

function WorkScene({ has }: { has: Has }) {
  const ct = useChapterT("work");
  return (
    <MiniAgentWindow title={ct("scene.file")} icon="artifacts" live={!has("work-2-done")}>
      <row w="full" wrap gap={6}>
        {SLIDES.map((kind, index) => (
          <Slide key={index} kind={kind} shown={has(`slide-${index + 1}`)} title={ct("scene.slideTitle")} />
        ))}
      </row>
    </MiniAgentWindow>
  );
}

function RoutineScene({ has }: { has: Has }) {
  const ct = useChapterT("routines");
  const c = useOnboardingColors();
  const notify = has("notify");
  return (
    <MiniAgentWindow title={ct("scene.when")} icon="clock" live={false}>
      <col w="full" gap={8} pt={10} pb={8} px={8} radius={10} clip={10} fill={c.background}>
        <col w="full" align="center" opacity={notify ? 0.55 : 1} scale={notify ? 0.94 : 1} motion={SOFT}>
          <text {...rt(10.5, 500)} color={c.textMuted}>
            {ct("scene.day")}
          </text>
          <text {...rt(32, 600, -1, 42, font.display)} color={c.text}>
            {ct("scene.time")}
          </text>
        </col>
        <row
          w="full"
          align="start"
          gap={8}
          pad={8}
          radius={12}
          fill={c.card}
          border={c.border}
          borderWidth={0.5}
          shadows={[{ x: 0, y: 4, blur: 10, color: alpha("#000000", 0.08) }]}
          opacity={notify ? 1 : 0}
          y={notify ? 0 : -26}
          scale={notify ? 1 : 0.94}
          motion={SOFT}
        >
          <box w={22} h={22} radius={6} center shrink={false} fill={c.accent}>
            <Icon icon={onboardingGlyph("star")} size={12} color={c.accentForeground} />
          </box>
          <col grow={1} minW={0}>
            <row w="full" justify="between">
              <text {...rt(9.5, 600, 0.2)} textCase="upper" color={c.textMuted}>
                Stella
              </text>
              <text {...rt(9.5, 400)} color={c.textMuted}>
                {ct("scene.now")}
              </text>
            </row>
            <text {...rt(11.5, 600)} color={c.text} maxLines={1}>
              {ct("scene.title")}
            </text>
            <text {...rt(11, 400, 0, 14.5)} color={c.textBase} maxLines={2}>
              {ct("scene.body")}
            </text>
          </col>
        </row>
      </col>
    </MiniAgentWindow>
  );
}

function SourceRow({ icon, label, count, read }: { icon: "globe" | "message" | "file"; label: string; count: string; read: boolean }) {
  const c = useOnboardingColors();
  const mark = icon === "globe" ? Icons.stella.Globe : icon === "message" ? Icons.stella.MessageSquare : Icons.stella.FileText;
  return (
    <row w="full" align="center" gap={6}>
      <Icon icon={mark} size={10} color={c.textMuted} />
      <text {...rt(11, 500)} color={c.text} w={92} maxLines={1}>
        {label}
      </text>
      <box grow={1} h={4} radius={2} fill={c.muted} clip={2}>
        <box h={4} radius={2} fill={c.accent} w={read ? "100%" : "2%"} motion={{ dur: 0.9, bounce: 0 }} />
      </box>
      <text {...rt(10, 400, 0, undefined, font.mono)} color={c.textMuted} w={16} textAlign="end" opacity={read ? 1 : 0} motion={{ dur: 0.9, bounce: 0 }}>
        {count}
      </text>
    </row>
  );
}

const RANKS = [
  { key: "scene.rank1", score: "4.8" },
  { key: "scene.rank2", score: "4.5" },
  { key: "scene.rank3", score: "4.3" },
];

function ResearchScene({ has }: { has: Has }) {
  const ct = useChapterT("research");
  const c = useOnboardingColors();
  const ranked = has("rank");
  return (
    <MiniAgentWindow title={ct("scene.title")} icon="search" live={!ranked}>
      <box w="full" h={86}>
        {ranked ? null : (
          <col key="sources" absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} justify="center" gap={7} exit={{ opacity: 0, dur: 0.24, bounce: 0 }}>
            <SourceRow icon="globe" label={ct("scene.source1")} count="9" read={has("src-1")} />
            <SourceRow icon="message" label={ct("scene.source2")} count="11" read={has("src-2")} />
            <SourceRow icon="file" label={ct("scene.source3")} count="4" read={has("src-3")} />
          </col>
        )}
        {ranked ? (
          <col key="ranks" absolute={{ left: 0, top: 0, right: 0, bottom: 0 }} justify="center" gap={4} enter={{ opacity: 0, dur: 0.42, bounce: 0 }}>
            {RANKS.map((rank, index) => {
              const top = index === 0;
              const tone = top ? c.text : c.textMuted;
              return (
                <row key={rank.key} w="full" align="center" gap={7} px={7} py={5} radius={8} fill={top ? c.accentSoft : undefined}>
                  <text {...rt(10.5, top ? 600 : 500, 0, undefined, font.mono)} color={tone} w={10}>
                    {String(index + 1)}
                  </text>
                  <text {...rt(11.5, top ? 600 : 500)} color={c.text} grow={1} minW={0} maxLines={1}>
                    {ct(rank.key)}
                  </text>
                  <text {...rt(10.5, top ? 600 : 500)} color={tone}>
                    ★ {rank.score}
                  </text>
                </row>
              );
            })}
          </col>
        ) : null}
      </box>
    </MiniAgentWindow>
  );
}
