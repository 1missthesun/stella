// The Meet Stella guide as a native Stella View (@stella/view TSX).
// Every Rune desktop, web, and mobile client carries this copy and renders it
// natively with zero WebView / iframe, so it works signed out and offline.
export const MEET_STELLA_GUIDE_VIEW_PATH = "stella-guide/meet-stella.view.tsx";

export const MEET_STELLA_GUIDE_VIEW_SOURCE: string = `import {
  Column,
  Divider,
  Icon,
  Pressable,
  Progress,
  Row,
  Spacer,
  Text,
  useEffect,
  useMemo,
  useState,
  useTheme,
  useViewport,
  type Child,
} from "@stella/view";

const USER_BUBBLE = "#2871c9";
const USER_BUBBLE_TEXT = "#f5faff";

type Palette = {
  stage: string;
  card: string;
  cardMuted: string;
  assistantBubble: string;
  pill: string;
  pillHover: string;
  switcher: string;
  border: string;
  borderStrong: string;
  ink: string;
  body: string;
  muted: string;
  accent: string;
  accentSoft: string;
  success: string;
  successSoft: string;
  paperBg: string;
  paperBorder: string;
  paperBubble: string;
};

function usePalette(): Palette {
  const { dark } = useTheme();
  return useMemo(
    () =>
      dark
        ? {
            stage: "#161619",
            card: "#1f1f24",
            cardMuted: "#28282f",
            assistantBubble: "#2d2d33",
            pill: "#2c2c33",
            pillHover: "#36363f",
            switcher: "#1b1b20",
            border: "#2d2d35",
            borderStrong: "#3d3d47",
            ink: "#f4f4f5",
            body: "#b2b2bc",
            muted: "#858592",
            accent: "#5ba0f2",
            accentSoft: "#192a40",
            success: "#30d158",
            successSoft: "#172e1f",
            paperBg: "#24201a",
            paperBorder: "#3c352b",
            paperBubble: "#312b22",
          }
        : {
            stage: "#f5f5f7",
            card: "#ffffff",
            cardMuted: "#f2f2f5",
            assistantBubble: "#ececf0",
            pill: "#ececf0",
            pillHover: "#e2e2e8",
            switcher: "#eaeaeE",
            border: "#e4e4e8",
            borderStrong: "#d2d2d9",
            ink: "#111113",
            body: "#4a4a52",
            muted: "#70707a",
            accent: "#2871c9",
            accentSoft: "#eaf2fc",
            success: "#1e9647",
            successSoft: "#e7f6ec",
            paperBg: "#faf6ee",
            paperBorder: "#e7dfd0",
            paperBubble: "#f0e8da",
          },
    [dark],
  );
}

// ------------------------------------------------------------------ shared UI

function Switcher<T extends string>({
  items,
  value,
  onChange,
  p,
  compact,
}: {
  items: { value: T; label: string; icon?: string }[];
  value: T;
  onChange: (next: T) => void;
  p: Palette;
  compact: boolean;
}) {
  return (
    <Row width="full" padding={4} gap={4} radius={13} background={p.switcher}>
      {items.map((item) => {
        const active = item.value === value;
        return (
          <Pressable
            key={item.value}
            grow
            padding={[8, compact ? 6 : 10]}
            radius={9}
            align="center"
            justify="center"
            background={active ? p.card : undefined}
            hoverBackground={active ? p.card : p.pillHover}
            border={active ? p.border : undefined}
            shadow={active ? "sm" : undefined}
            onPress={() => onChange(item.value)}
          >
            <Row gap={5} align="center" justify="center">
              {item.icon && !compact ? (
                <Icon name={item.icon} size={14} color={active ? p.ink : p.muted} />
              ) : null}
              <Text size={compact ? 13 : 13.5} weight={active ? 600 : 500} color={active ? p.ink : p.muted} lines={1}>
                {item.label}
              </Text>
            </Row>
          </Pressable>
        );
      })}
    </Row>
  );
}

function Stage({ p, narrow, children }: { p: Palette; narrow: boolean; children: Child }) {
  return (
    <Column
      width="full"
      padding={narrow ? 12 : 16}
      gap={12}
      radius={20}
      background={p.stage}
      border={p.border}
    >
      {children}
    </Column>
  );
}

function ChatCard({
  p,
  narrow,
  background,
  border,
  children,
}: {
  p: Palette;
  narrow: boolean;
  background?: string;
  border?: string;
  children: Child;
}) {
  return (
    <Column
      width="full"
      padding={narrow ? 14 : 18}
      gap={11}
      radius={16}
      background={background ?? p.card}
      border={border ?? p.border}
    >
      {children}
    </Column>
  );
}

function UserBubble({ text, size = 14.5 }: { text: string; size?: number }) {
  return (
    <Row width="full" justify="end">
      <Column maxWidth="86%" padding={[9, 14]} radius={18} background={USER_BUBBLE}>
        <Text size={size} color={USER_BUBBLE_TEXT}>
          {text}
        </Text>
      </Column>
    </Row>
  );
}

function StellaBubble({
  text,
  p,
  background,
  size = 14.5,
}: {
  text: string;
  p: Palette;
  background?: string;
  size?: number;
}) {
  return (
    <Row width="full" justify="start">
      <Column maxWidth="92%" padding={[9, 14]} radius={18} background={background ?? p.assistantBubble}>
        <Text size={size} color={p.ink}>
          {text}
        </Text>
      </Column>
    </Row>
  );
}

function ScheduleNotice({
  icon,
  headline,
  meta,
  p,
}: {
  icon: string;
  headline: string;
  meta: string;
  p: Palette;
}) {
  return (
    <Row width="full" justify="start">
      <Row
        maxWidth="96%"
        padding={[10, 12]}
        gap={10}
        radius={16}
        background={p.assistantBubble}
        align="center"
      >
        <Column width={32} height={32} radius={9} background={p.card} align="center" justify="center" shrink={0}>
          <Icon name={icon} size={16} color={p.muted} />
        </Column>
        <Column grow gap={1} minWidth={0}>
          <Text size={14} weight={500} color={p.ink}>
            {headline}
          </Text>
          <Text size={12.5} color={p.muted}>
            {meta}
          </Text>
        </Column>
      </Row>
    </Row>
  );
}

function FilePill({
  icon,
  name,
  active,
  p,
  onPress,
}: {
  icon: string;
  name: string;
  active?: boolean;
  p: Palette;
  onPress?: () => void;
}) {
  return (
    <Pressable
      padding={[6, 12]}
      radius="full"
      background={active ? p.accentSoft : p.pill}
      hoverBackground={active ? p.accentSoft : p.pillHover}
      onPress={onPress}
    >
      <Row gap={6} align="center">
        <Icon name={icon} size={14} color={active ? p.accent : p.body} />
        <Text size={13.5} weight={500} color={active ? p.accent : p.ink}>
          {name}
        </Text>
      </Row>
    </Pressable>
  );
}

function SectionHead({
  title,
  body,
  p,
  narrow,
}: {
  title: string;
  body: string;
  p: Palette;
  narrow: boolean;
}) {
  return (
    <Column width="full" gap={8}>
      <Text size={narrow ? 20 : 21.5} weight={600} color={p.ink}>
        {title}
      </Text>
      <Text size={narrow ? 15 : 15.5} color={p.body}>
        {body}
      </Text>
    </Column>
  );
}

// ------------------------------------------------------------------ Section 1

type ShowcaseTab = "errands" | "shopping" | "work" | "build";

function ErrandsDemo({ p, narrow }: { p: Palette; narrow: boolean }) {
  const [step, setStep] = useState(2);
  const [runId, setRunId] = useState(0);

  useEffect(() => {
    if (runId === 0) return;
    setStep(0);
    const t1 = setTimeout(() => setStep(1), 650);
    const t2 = setTimeout(() => setStep(2), 1550);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [runId]);

  return (
    <ChatCard p={p} narrow={narrow}>
      <UserBubble text="Book a table for 4 at Osteria Mozza this Friday around 7:30, and put it on my calendar." />

      {step >= 1 ? (
        <Column width="full" padding={1} radius={14} border={p.border} background={p.stage} enter="fade">
          <Row width="full" padding={[8, 12]} gap={8} align="center" justify="between">
            <Row gap={6} align="center" grow>
              <Icon name="globe" size={13} color={p.muted} />
              <Text size={12.5} color={p.muted} lines={1}>
                resy.com/cities/la/osteria-mozza
              </Text>
            </Row>
            <Pressable
              padding={[3, 8]}
              radius="full"
              hoverBackground={p.pill}
              onPress={() => setRunId((n) => n + 1)}
            >
              <Row gap={4} align="center">
                <Icon name="rotate-ccw" size={11} color={p.muted} />
                <Text size={12} weight={500} color={p.muted}>
                  Replay
                </Text>
              </Row>
            </Pressable>
          </Row>
          <Divider />
          <Column width="full" padding={12} gap={10} background={p.card} radius={13}>
            <Row width="full" justify="between" align="center" gap={8}>
              <Column gap={2} grow>
                <Text size={14.5} weight={600} color={p.ink}>
                  Osteria Mozza
                </Text>
                <Text size={13} color={p.muted}>
                  Party of 4 · Fri, Dec 4 · 7:30 PM
                </Text>
              </Column>
              {step >= 2 ? (
                <Row gap={5} align="center" shrink={0}>
                  <Icon name="check" size={15} color={p.success} />
                  <Text size={13} weight={600} color={p.success}>
                    Reserved
                  </Text>
                </Row>
              ) : (
                <Row shrink={0}>
                  <Text size={13} color={p.muted}>
                    Confirming…
                  </Text>
                </Row>
              )}
            </Row>
            <Row width="full" gap={8} wrap>
              <Column grow padding={[7, 10]} radius={9} background={p.stage}>
                <Text size={11.5} color={p.muted}>
                  Name
                </Text>
                <Text size={13} weight={500} color={p.ink}>
                  Alex Rivera
                </Text>
              </Column>
              <Column grow padding={[7, 10]} radius={9} background={p.stage}>
                <Text size={11.5} color={p.muted}>
                  Seating
                </Text>
                <Text size={13} weight={500} color={p.ink}>
                  Main dining
                </Text>
              </Column>
            </Row>
          </Column>
        </Column>
      ) : null}

      {step >= 2 ? (
        <Column width="full" gap={10} enter="rise">
          <StellaBubble
            p={p}
            text="Booked for 4 at Osteria Mozza this Friday at 7:30 PM — confirmation #4819. I added it to your calendar too."
          />
          <ScheduleNotice
            icon="calendar"
            headline="Dinner at Osteria Mozza"
            meta="Fri · 7:30 PM · Added to Calendar"
            p={p}
          />
        </Column>
      ) : null}
    </ChatCard>
  );
}

function ShoppingDemo({ p, narrow }: { p: Palette; narrow: boolean }) {
  const [choice, setChoice] = useState<"yes" | "hold" | null>(null);

  return (
    <ChatCard p={p} narrow={narrow}>
      <UserBubble text="Find the Nike Pegasus 41 in size 10 and take it to checkout." />
      <StellaBubble
        p={p}
        text="Found them in stock for $139.99 with free delivery by Thursday. I'm at checkout — ready for me to place it?"
      />

      <Column width="full" padding={16} gap={10} radius={16} background={p.stage} border={p.border}>
        <Column width="full" gap={4}>
          <Text size={15.5} weight={600} color={p.ink}>
            Place this order for $139.99?
          </Text>
          <Text size={13.5} color={p.muted}>
            Nike Pegasus 41 (Size 10) · Ships to Home · Free delivery Thursday
          </Text>
        </Column>

        <Column width="full" gap={4} padding={[2, 0, 0, 0]}>
          <Pressable
            width="full"
            padding={[11, 12]}
            radius={11}
            background={choice === "yes" ? p.accentSoft : p.card}
            hoverBackground={choice === "yes" ? p.accentSoft : p.pill}
            onPress={() => setChoice("yes")}
          >
            <Row width="full" justify="between" align="center" gap={8}>
              <Text size={14.5} weight={500} color={p.ink}>
                Yes, place the order
              </Text>
              {choice === "yes" ? <Icon name="check" size={16} color={p.accent} /> : null}
            </Row>
          </Pressable>
          <Pressable
            width="full"
            padding={[11, 12]}
            radius={11}
            background={choice === "hold" ? p.accentSoft : p.card}
            hoverBackground={choice === "hold" ? p.accentSoft : p.pill}
            onPress={() => setChoice("hold")}
          >
            <Row width="full" justify="between" align="center" gap={8}>
              <Text size={14.5} weight={500} color={p.ink}>
                Hold off for now
              </Text>
              {choice === "hold" ? <Icon name="check" size={16} color={p.accent} /> : null}
            </Row>
          </Pressable>
        </Column>
      </Column>

      {choice === "yes" ? (
        <Column width="full" enter="rise">
          <StellaBubble
            p={p}
            text="Order placed — confirmation #NK-88421 is in your inbox. Arriving Thursday."
          />
        </Column>
      ) : choice === "hold" ? (
        <Column width="full" enter="rise">
          <StellaBubble
            p={p}
            text="No problem — I left them in your cart so they're ready whenever you want."
          />
        </Column>
      ) : (
        <Text size={13} color={p.muted}>
          Tap an option above — Stella always asks before spending money.
        </Text>
      )}
    </ChatCard>
  );
}

type WorkFileId = "expenses" | "summary" | "nda";

const WORK_FILES: {
  id: WorkFileId;
  name: string;
  icon: string;
  heading: string;
  rows: { label: string; value: string }[];
}[] = [
  {
    id: "expenses",
    name: "Q3_Expenses_Clean.xlsx",
    icon: "file-spreadsheet",
    heading: "Q3 Expenses · 142 rows sorted",
    rows: [
      { label: "Travel & Flights", value: "$4,280.00" },
      { label: "Software & Tools", value: "$1,640.50" },
      { label: "Duplicate charges removed", value: "2 flagged" },
    ],
  },
  {
    id: "summary",
    name: "Q3_Client_Summary.pdf",
    icon: "file-text",
    heading: "One-Page Executive Summary",
    rows: [
      { label: "Total Q3 spend", value: "$9,840.50" },
      { label: "Under budget by", value: "11.4%" },
      { label: "Formatted for", value: "Client handoff" },
    ],
  },
  {
    id: "nda",
    name: "Acme_NDA_Signed.pdf",
    icon: "file-check",
    heading: "Found in Downloads",
    rows: [
      { label: "Counterparty", value: "Acme Studio LLC" },
      { label: "Signed", value: "Nov 18, 2026" },
      { label: "Status", value: "Both signatures verified" },
    ],
  },
];

function WorkDemo({ p, narrow }: { p: Palette; narrow: boolean }) {
  const [selected, setSelected] = useState<WorkFileId>("expenses");
  const active = WORK_FILES.find((f) => f.id === selected) ?? WORK_FILES[0];

  return (
    <ChatCard p={p} narrow={narrow}>
      <UserBubble text="Clean up my Q3 expenses spreadsheet and turn the highlights into a one-page client summary PDF." />
      <UserBubble text="Also grab the signed NDA from my Downloads folder." />
      <StellaBubble
        p={p}
        text="All set — I sorted all 142 rows by category, caught two duplicate charges, and put together the summary. Here's the signed NDA too."
      />

      <Row width="full" gap={8} wrap>
        {WORK_FILES.map((file) => (
          <FilePill
            key={file.id}
            icon={file.icon}
            name={file.name}
            active={file.id === selected}
            p={p}
            onPress={() => setSelected(file.id)}
          />
        ))}
      </Row>

      <Column width="full" padding={14} gap={8} radius={14} background={p.stage} border={p.border}>
        <Row width="full" gap={8} align="center">
          <Icon name={active.icon} size={15} color={p.accent} />
          <Text size={13.5} weight={600} color={p.ink}>
            {active.heading}
          </Text>
        </Row>
        <Divider />
        {active.rows.map((r) => (
          <Row key={r.label} width="full" justify="between" align="center" gap={8}>
            <Text size={13.5} color={p.muted}>
              {r.label}
            </Text>
            <Text size={13.5} weight={500} color={p.ink}>
              {r.value}
            </Text>
          </Row>
        ))}
      </Column>
    </ChatCard>
  );
}

type WorkoutItem = { id: string; day: string; title: string; detail: string };

const WORKOUTS: WorkoutItem[] = [
  { id: "mon", day: "Mon", title: "Upper body", detail: "40 min" },
  { id: "tue", day: "Tue", title: "Easy 5K run", detail: "28 min" },
  { id: "thu", day: "Thu", title: "Lower body", detail: "45 min" },
  { id: "fri", day: "Fri", title: "Core & mobility", detail: "20 min" },
  { id: "sat", day: "Sat", title: "Long walk", detail: "60 min" },
];

function BuildDemo({ p, narrow }: { p: Palette; narrow: boolean }) {
  const [done, setDone] = useState<Record<string, boolean>>({
    mon: true,
    tue: true,
    thu: true,
    fri: false,
    sat: false,
  });

  const completed = WORKOUTS.filter((w) => done[w.id]).length;
  const toggle = (id: string) => setDone((prev) => ({ ...prev, [id]: !prev[id] }));

  return (
    <ChatCard p={p} narrow={narrow}>
      <UserBubble text="Build me a simple weekly workout tracker I can use on my computer and phone." />
      <StellaBubble
        p={p}
        text="Made it for you — it's saved in your Apps and stays synced on your phone."
      />

      <Column width="full" padding={1} radius={16} border={p.border} background={p.card}>
        <Row width="full" padding={[10, 14]} justify="between" align="center">
          <Text size={14} weight={600} color={p.ink}>
            Weekly Workouts
          </Text>
          <Icon name="maximize-2" size={14} color={p.muted} />
        </Row>
        <Divider />
        <Column width="full" padding={14} gap={12}>
          <Column width="full" gap={6}>
            <Row width="full" justify="between" align="center">
              <Text size={13.5} weight={500} color={p.ink}>
                {completed} of {WORKOUTS.length} workouts done
              </Text>
              <Text size={13} color={p.muted}>
                {Math.round((completed / WORKOUTS.length) * 100)}%
              </Text>
            </Row>
            <Progress value={completed / WORKOUTS.length} color={p.accent} />
          </Column>

          <Column width="full" gap={4}>
            {WORKOUTS.map((item) => {
              const checked = Boolean(done[item.id]);
              return (
                <Pressable
                  key={item.id}
                  width="full"
                  padding={[8, 10]}
                  radius={10}
                  background={checked ? p.stage : undefined}
                  hoverBackground={p.stage}
                  onPress={() => toggle(item.id)}
                >
                  <Row width="full" gap={10} align="center">
                    <Column
                      width={18}
                      height={18}
                      radius={5}
                      align="center"
                      justify="center"
                      background={checked ? USER_BUBBLE : p.card}
                      border={checked ? USER_BUBBLE : p.borderStrong}
                      shrink={0}
                    >
                      {checked ? <Icon name="check" size={12} color="#ffffff" /> : null}
                    </Column>
                    <Text size={13} weight={500} color={p.muted} width={34}>
                      {item.day}
                    </Text>
                    <Text size={14} weight={500} color={checked ? p.muted : p.ink} strike={checked} grow>
                      {item.title}
                    </Text>
                    <Text size={12.5} color={p.muted}>
                      {item.detail}
                    </Text>
                  </Row>
                </Pressable>
              );
            })}
          </Column>
        </Column>
      </Column>
    </ChatCard>
  );
}

// ------------------------------------------------------------------ Section 2

type AnywhereTab = "file" | "task";

function AnywhereSection({ p, narrow }: { p: Palette; narrow: boolean }) {
  const [tab, setTab] = useState<AnywhereTab>("file");
  const [previewOpen, setPreviewOpen] = useState(true);

  return (
    <Column width="full" gap={18}>
      <SectionHead
        title="Text it from anywhere"
        body="Message Stella from your phone while you're away from your desk. Grab a file sitting on your home computer, or kick off a task there and see the result right on your phone."
        p={p}
        narrow={narrow}
      />

      <Stage p={p} narrow={narrow}>
        <Switcher
          p={p}
          compact={narrow}
          value={tab}
          onChange={setTab}
          items={[
            { value: "file", label: "Grab a file at home", icon: "file-text" },
            { value: "task", label: "Run a task at home", icon: "laptop" },
          ]}
        />

        <ChatCard p={p} narrow={narrow}>
          <Row width="full" justify="between" align="center" gap={8}>
            <Row gap={6} align="center">
              <Icon name="smartphone" size={14} color={p.ink} />
              <Text size={13.5} weight={600} color={p.ink}>
                Stella on iPhone
              </Text>
            </Row>
            <Row gap={6} align="center">
              <Icon name="laptop" size={13} color={p.muted} />
              <Text size={12.5} color={p.muted}>
                Home MacBook
              </Text>
            </Row>
          </Row>
          <Divider />

          {tab === "file" ? (
            <Column width="full" gap={11}>
              <UserBubble text="Send me the apartment lease PDF from the Desktop on my Mac." />
              <StellaBubble
                p={p}
                text="Found it on your MacBook and sent it straight to your phone."
              />
              <Row width="full" gap={8} wrap>
                <FilePill
                  icon="file-text"
                  name="Apartment_Lease_2026.pdf"
                  active={previewOpen}
                  p={p}
                  onPress={() => setPreviewOpen((v) => !v)}
                />
              </Row>
              {previewOpen ? (
                <Column width="full" padding={12} gap={6} radius={13} background={p.stage} border={p.border}>
                  <Column width="full" gap={2}>
                    <Text size={13.5} weight={600} color={p.ink}>
                      Apartment_Lease_2026.pdf
                    </Text>
                    <Text size={12} color={p.muted}>
                      1.4 MB · 12 pages
                    </Text>
                  </Column>
                  <Text size={13} color={p.body}>
                    Term: May 1, 2026 – Apr 30, 2027 · Monthly rent: $2,450 · Security deposit paid.
                  </Text>
                </Column>
              ) : null}
            </Column>
          ) : (
            <Column width="full" gap={11}>
              <UserBubble text="Export the birthday montage from my home computer and send it here so I can share it." />
              <StellaBubble
                p={p}
                text="Rendered it on your MacBook at home — ready to play or save right from your phone."
              />
              <Row width="full" gap={8} wrap>
                <FilePill icon="film" name="Birthday_Montage_Final.mp4" active p={p} />
              </Row>
              <Row width="full" padding={12} gap={12} radius={13} background={p.stage} border={p.border} align="center">
                <Column width={36} height={36} radius={10} background={p.card} border={p.border} align="center" justify="center" shrink={0}>
                  <Icon name="play" size={16} color={p.ink} />
                </Column>
                <Column grow gap={2}>
                  <Text size={13.5} weight={600} color={p.ink}>
                    Birthday_Montage_Final.mp4
                  </Text>
                  <Text size={12.5} color={p.muted}>
                    1080p · 2:14 · Synced from Home MacBook
                  </Text>
                </Column>
              </Row>
            </Column>
          )}
        </ChatCard>
      </Stage>
    </Column>
  );
}

// ------------------------------------------------------------------ Section 3

type WatchTab = "flight" | "restock" | "email";

const WATCH_CASES: Record<
  WatchTab,
  {
    ask: string;
    cardTitle: string;
    cardMeta: string;
    quietNote: string;
    hitTime: string;
    hitReply: string;
  }
> = {
  flight: {
    ask: "Let me know if nonstop flights from Denver to Tokyo drop under $750.",
    cardTitle: "Denver → Tokyo under $750",
    cardMeta: "Watch · Checks hourly · Cloud",
    quietNote: "Checked 84 times over 4 days — stayed silent.",
    hitTime: "Thursday, 6:14 AM",
    hitReply:
      "Just dropped to $689 nonstop on United (May 12–21). Want me to open the booking page?",
  },
  restock: {
    ask: "Watch the matte black espresso grinder and message me the second it's back in stock.",
    cardTitle: "Matte black grinder restock",
    cardMeta: "Watch · Every 30 min · Cloud",
    quietNote: "Checked 19 times while sold out — stayed silent.",
    hitTime: "Tuesday, 2:08 PM",
    hitReply:
      "Back in stock right now ($199) with 6 left. Want me to take it to checkout?",
  },
  email: {
    ask: "Ping me on my phone as soon as Sarah replies about the contract, even if my laptop is closed.",
    cardTitle: "Reply from Sarah on contract",
    cardMeta: "Watch · Checks inbox · Cloud",
    quietNote: "Watched quietly all afternoon while laptop was off.",
    hitTime: "Today, 4:42 PM",
    hitReply:
      "Sarah just replied — she signed off on the timeline and attached the final PDF.",
  },
};

function WatchesSection({ p, narrow }: { p: Palette; narrow: boolean }) {
  const [tab, setTab] = useState<WatchTab>("flight");
  const [triggered, setTriggered] = useState(true);
  const current = WATCH_CASES[tab];

  return (
    <Column width="full" gap={18}>
      <SectionHead
        title="Watches things for you"
        body="Ask Stella to keep an eye on a flight price, restock, package, or important email. It runs quietly in the background even when your computer is off, stays silent when nothing changed, and messages your phone the moment it hits."
        p={p}
        narrow={narrow}
      />

      <Stage p={p} narrow={narrow}>
        <Switcher
          p={p}
          compact={narrow}
          value={tab}
          onChange={(next) => {
            setTab(next);
            setTriggered(true);
          }}
          items={[
            { value: "flight", label: "Flight price", icon: "plane" },
            { value: "restock", label: "Restock", icon: "package" },
            { value: "email", label: "Email", icon: "mail" },
          ]}
        />

        <ChatCard p={p} narrow={narrow}>
          <UserBubble text={current.ask} />
          <ScheduleNotice
            icon="clock"
            headline={current.cardTitle}
            meta={current.cardMeta}
            p={p}
          />

          <Row width="full" padding={[9, 12]} gap={10} radius={12} background={p.stage} align="center" justify="between" wrap>
            <Row gap={8} align="center" grow>
              <Icon name="bell-off" size={14} color={p.muted} />
              <Text size={13} color={p.muted} grow>
                {current.quietNote}
              </Text>
            </Row>
            <Pressable
              padding={[5, 11]}
              radius="full"
              background={p.card}
              hoverBackground={p.pill}
              border={p.border}
              onPress={() => setTriggered((v) => !v)}
            >
              <Text size={12.5} weight={500} color={p.ink}>
                {triggered ? "Hide alert" : "Simulate alert"}
              </Text>
            </Pressable>
          </Row>

          {triggered ? (
            <Column width="full" gap={8} enter="rise">
              <Row width="full" justify="center" padding={[2, 0]}>
                <Text size={12} color={p.muted}>
                  {current.hitTime}
                </Text>
              </Row>
              <StellaBubble p={p} text={current.hitReply} />
            </Column>
          ) : null}
        </ChatCard>
      </Stage>
    </Column>
  );
}

// ------------------------------------------------------------------ Section 4

type MemoryTab = "months" | "prefs";

function MemorySection({ p, narrow }: { p: Palette; narrow: boolean }) {
  const [tab, setTab] = useState<MemoryTab>("months");

  return (
    <Column width="full" gap={18}>
      <SectionHead
        title="One chat that remembers everything"
        body="No sidebar of old threads and no starting over with 'New chat.' It's one ongoing conversation — like texting a friend who remembers how you like things and finds anything from months ago."
        p={p}
        narrow={narrow}
      />

      <Stage p={p} narrow={narrow}>
        <Switcher
          p={p}
          compact={narrow}
          value={tab}
          onChange={setTab}
          items={[
            { value: "months", label: "From months ago", icon: "search" },
            { value: "prefs", label: "Your preferences", icon: "heart" },
          ]}
        />

        <ChatCard p={p} narrow={narrow}>
          {tab === "months" ? (
            <Column width="full" gap={11}>
              <Row width="full" justify="center">
                <Text size={12} color={p.muted}>
                  March 14
                </Text>
              </Row>
              <Column width="full" gap={9} opacity={0.68}>
                <UserBubble text="That ramen spot near Union Station was incredible — Uncle, spicy miso with extra noodles." />
                <StellaBubble p={p} text="Noted — I'll remember Uncle next time you're downtown." />
              </Column>

              <Row width="full" justify="center" padding={[4, 0, 0, 0]}>
                <Text size={12} color={p.muted}>
                  Today
                </Text>
              </Row>
              <UserBubble text="What was that ramen place I liked near Union Station?" />
              <StellaBubble
                p={p}
                text="Uncle — you had the spicy miso with extra noodles back in March. Want me to check if there's a wait tonight?"
              />
            </Column>
          ) : (
            <Column width="full" gap={11}>
              <Row width="full" justify="center">
                <Text size={12} color={p.muted}>
                  2 months ago
                </Text>
              </Row>
              <Column width="full" gap={9} opacity={0.68}>
                <UserBubble text="When I fly, I always want a window seat and nothing before 8 AM." />
                <StellaBubble p={p} text="Got it — window seats and nothing earlier than 8 AM." />
              </Column>

              <Row width="full" justify="center" padding={[4, 0, 0, 0]}>
                <Text size={12} color={p.muted}>
                  Today
                </Text>
              </Row>
              <UserBubble text="Find me a flight to Austin next Thursday." />
              <StellaBubble
                p={p}
                text="Found three nonstop flights after 8 AM with window seats open — best option is 9:40 AM on Delta for $218."
              />
            </Column>
          )}
        </ChatCard>
      </Stage>
    </Column>
  );
}

// ------------------------------------------------------------------ Section 5

type PlanId = "claude" | "chatgpt" | "gemini";

const PLANS: {
  id: PlanId;
  name: string;
  tier: string;
  ask: string;
  reply: string;
}[] = [
  {
    id: "claude",
    name: "Claude",
    tier: "Pro or Max",
    ask: "Use Claude to rewrite this email so it sounds warm but firm.",
    reply:
      "Using Claude for this — here's a cleaner draft that sets the boundary without sounding cold.",
  },
  {
    id: "chatgpt",
    name: "ChatGPT",
    tier: "Plus or Pro",
    ask: "Use ChatGPT to brainstorm 10 short names for a neighborhood bakery.",
    reply:
      "Using ChatGPT for this — here are 10 short, memorable names grouped by feel.",
  },
  {
    id: "gemini",
    name: "Gemini",
    tier: "Google AI Pro or Ultra",
    ask: "Use Gemini to turn these 40 pages of lecture notes into a quick study guide.",
    reply:
      "Using Gemini for this — I pulled out the 6 main themes and a 10-question practice quiz.",
  },
];

function PlansSection({ p, narrow }: { p: Palette; narrow: boolean }) {
  const [selected, setSelected] = useState<PlanId>("claude");
  const active = PLANS.find((plan) => plan.id === selected) ?? PLANS[0];

  return (
    <Column width="full" gap={18}>
      <SectionHead
        title="Use plans you already pay for"
        body="Connect your existing ChatGPT, Claude, or Gemini subscription in one click at $0 extra cost — then just ask in plain English whenever you want a specific model."
        p={p}
        narrow={narrow}
      />

      <Stage p={p} narrow={narrow}>
        <Column width="full" padding={6} gap={4} radius={16} border={p.border} background={p.card}>
          {PLANS.map((plan) => {
            const on = plan.id === selected;
            return (
              <Pressable
                key={plan.id}
                width="full"
                padding={[11, 12]}
                radius={11}
                background={on ? p.accentSoft : p.card}
                hoverBackground={on ? p.accentSoft : p.stage}
                onPress={() => setSelected(plan.id)}
              >
                <Row width="full" justify="between" align="center" gap={10}>
                  <Column gap={1} grow>
                    <Text size={15} weight={600} color={p.ink}>
                      {plan.name}
                    </Text>
                    <Text size={13} color={p.muted}>
                      {plan.tier}
                    </Text>
                  </Column>
                  <Row gap={6} align="center" shrink={0}>
                    <Icon name="check" size={15} color={on ? p.accent : p.success} />
                    <Text size={13.5} weight={500} color={on ? p.accent : p.body}>
                      Connected
                    </Text>
                  </Row>
                </Row>
              </Pressable>
            );
          })}
          <Column width="full" padding={[4, 6, 0, 6]} gap={8}>
            <Divider />
            <Row width="full" padding={[0, 6, 4, 6]} align="center">
              <Text size={13} color={p.muted}>
                $0 extra from Stella — uses the subscription you already have.
              </Text>
            </Row>
          </Column>
        </Column>

        <ChatCard p={p} narrow={narrow}>
          <UserBubble text={active.ask} />
          <StellaBubble p={p} text={active.reply} />
        </ChatCard>
      </Stage>
    </Column>
  );
}

// ------------------------------------------------------------------ Section 6

type ChangeTab = "look" | "feature";

function ChangeSection({ p, narrow }: { p: Palette; narrow: boolean }) {
  const [tab, setTab] = useState<ChangeTab>("look");
  const [undoneLook, setUndoneLook] = useState(false);
  const [undoneFeature, setUndoneFeature] = useState(false);

  const isLook = tab === "look";
  const undone = isLook ? undoneLook : undoneFeature;
  const toggleUndo = () => {
    if (isLook) setUndoneLook((v) => !v);
    else setUndoneFeature((v) => !v);
  };

  const chatBg = isLook && !undone ? p.paperBg : p.card;
  const chatBorder = isLook && !undone ? p.paperBorder : p.border;
  const bubbleBg = isLook && !undone ? p.paperBubble : p.assistantBubble;
  const bubbleSize = isLook && !undone ? 15.5 : 14;

  return (
    <Column width="full" gap={18}>
      <SectionHead
        title="Change anything about Stella or the app"
        body="Tell Stella how to talk, give it standing rules, or ask in plain English to redesign the interface, add a button, or build a feature right into the app."
        p={p}
        narrow={narrow}
      />

      <Stage p={p} narrow={narrow}>
        <Switcher
          p={p}
          compact={narrow}
          value={tab}
          onChange={setTab}
          items={[
            { value: "look", label: "Change the look", icon: "palette" },
            { value: "feature", label: "Add a button", icon: "square-plus" },
          ]}
        />

        <ChatCard p={p} narrow={narrow} background={chatBg} border={chatBorder}>
          {!isLook ? (
            <Column width="full" gap={10}>
              <Row width="full" justify="between" align="center" gap={8}>
                <Row gap={12} align="center">
                  <Text size={13.5} weight={600} color={p.ink}>
                    Chat
                  </Text>
                  <Text size={13.5} color={p.muted}>
                    Apps
                  </Text>
                </Row>
                {!undone ? (
                  <Row
                    padding={[5, 10]}
                    gap={6}
                    radius={8}
                    background={p.stage}
                    border={p.border}
                    align="center"
                    enter="pop"
                  >
                    <Icon name="sticky-note" size={13} color={p.ink} />
                    <Text size={13} weight={500} color={p.ink}>
                      Quick Notes
                    </Text>
                  </Row>
                ) : (
                  <Text size={12.5} color={p.muted}>
                    Default top bar
                  </Text>
                )}
              </Row>
              <Divider />
            </Column>
          ) : null}

          <UserBubble
            size={bubbleSize}
            text={
              isLook
                ? "Switch to a warmer paper theme and make the chat text a little bigger."
                : "Add a Quick Notes button to the top bar so I can jot things down fast."
            }
          />
          <StellaBubble
            p={p}
            background={bubbleBg}
            size={bubbleSize}
            text={
              isLook
                ? "Done — applied a warm paper look and bumped the text size. You can undo it anytime below."
                : "Added Quick Notes to your top bar — tap Undo anytime if you want it back how it was."
            }
          />

          <Row
            width="full"
            padding={[11, 12]}
            gap={12}
            radius={16}
            border={p.border}
            background={p.card}
            align="center"
          >
            <Column
              width={32}
              height={32}
              radius={9}
              background={undone ? p.cardMuted : p.successSoft}
              align="center"
              justify="center"
              shrink={0}
            >
              <Icon
                name={undone ? "rotate-ccw" : "check"}
                size={16}
                color={undone ? p.muted : p.success}
              />
            </Column>
            <Column grow gap={1}>
              <Text size={14} weight={600} color={p.ink} lines={1}>
                {isLook ? "Warmer paper theme & larger text" : "Added Quick Notes to top bar"}
              </Text>
              <Text size={12.5} color={p.muted}>
                {undone ? "Undone just now" : "Updated just now"}
              </Text>
            </Column>
            <Pressable
              padding={[6, 14]}
              radius="full"
              background={p.pill}
              hoverBackground={p.pillHover}
              onPress={toggleUndo}
            >
              <Text size={13} weight={600} color={p.ink}>
                {undone ? "Re-apply" : "Undo"}
              </Text>
            </Pressable>
          </Row>
        </ChatCard>
      </Stage>
    </Column>
  );
}

// ------------------------------------------------------------------ Root

export default function MeetStella() {
  const p = usePalette();
  const { width } = useViewport();
  const narrow = width > 0 && width < 440;
  const [showcase, setShowcase] = useState<ShowcaseTab>("errands");

  return (
    <Column width="full" maxWidth={656} gap={28} padding={[4, 4, 44, 4]}>
      <Column width="full" gap={8}>
        <Text size={narrow ? 28 : 32} weight={700} color={p.ink}>
          Meet Stella
        </Text>
        <Text size={narrow ? 15.5 : 16} color={p.body}>
          Your personal assistant on your computer and phone — ready to handle real errands, files, and apps right from one conversation.
        </Text>
      </Column>

      <Divider />

      <Column width="full" gap={18}>
        <SectionHead
          title="Real errands, work, and apps on your computer and the web"
          body="Stella clicks through websites you're already signed into, works across your files and desktop apps while you keep talking, and builds native apps you can keep."
          p={p}
          narrow={narrow}
        />

        <Stage p={p} narrow={narrow}>
          <Switcher
            p={p}
            compact={narrow}
            value={showcase}
            onChange={setShowcase}
            items={[
              { value: "errands", label: "Errands", icon: "calendar" },
              { value: "shopping", label: "Shopping", icon: "shopping-bag" },
              { value: "work", label: "Work", icon: "briefcase" },
              { value: "build", label: "Build", icon: "layout-grid" },
            ]}
          />

          {showcase === "errands" ? <ErrandsDemo p={p} narrow={narrow} /> : null}
          {showcase === "shopping" ? <ShoppingDemo p={p} narrow={narrow} /> : null}
          {showcase === "work" ? <WorkDemo p={p} narrow={narrow} /> : null}
          {showcase === "build" ? <BuildDemo p={p} narrow={narrow} /> : null}
        </Stage>
      </Column>

      <Divider />

      <AnywhereSection p={p} narrow={narrow} />

      <Divider />

      <WatchesSection p={p} narrow={narrow} />

      <Divider />

      <MemorySection p={p} narrow={narrow} />

      <Divider />

      <PlansSection p={p} narrow={narrow} />

      <Divider />

      <ChangeSection p={p} narrow={narrow} />

      <Spacer size={8} />
    </Column>
  );
}
`;
