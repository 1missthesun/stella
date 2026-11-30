import { Column, Row, Text, Map, DatePicker, List, Chart, Sparkline, Checkbox, Table, Icon, Divider, useState, moveItem } from "@stella/view";

const PLACES = [
  { id: "a", lat: 38.7139, lng: -9.1334, label: "Baixa", icon: "coffee" },
  { id: "b", lat: 38.6916, lng: -9.2160, label: "Belém" },
  { id: "c", lat: 38.7223, lng: -9.1393, label: "Príncipe Real" },
  { id: "d", lat: 38.7077, lng: -9.1365, label: "Chiado" },
];
const ROUTE = [[38.7139, -9.1334], [38.7077, -9.1365], [38.7050, -9.1600], [38.6980, -9.1900], [38.6916, -9.2160]];
const SALES = [
  { month: "Jun", web: 42, store: 30 }, { month: "Jul", web: 48, store: 33 }, { month: "Aug", web: 61, store: 29 },
  { month: "Sep", web: 57, store: 35 }, { month: "Oct", web: 72, store: 38 }, { month: "Nov", web: 81, store: 41 },
];
const LANGS = [
  { lang: "TypeScript", share: 0.382 }, { lang: "Rust", share: 0.215 }, { lang: "Python", share: 0.179 },
  { lang: "Swift", share: 0.121 }, { lang: "Kotlin", share: 0.064 },
];

export default function App() {
  const [chosen, setChosen] = useState<string | null>("a");
  const [day, setDay] = useState<string | null>("2026-12-04");
  const [when, setWhen] = useState<string | null>("2026-12-04T09:30");
  const [trip, setTrip] = useState<{ start: string | null; end: string | null }>({ start: "2026-12-10", end: "2026-12-14" });
  const [todos, setTodos] = useState([
    { id: 1, text: "Book the flight", done: true },
    { id: 2, text: "Pick a hotel near Chiado", done: false },
    { id: 3, text: "Reserve dinner in Belém", done: false },
    { id: 4, text: "Buy a Viva Viagem card", done: false },
  ]);
  return (
    <Column gap={18} padding={20} maxWidth={640}>
      <Text variant="title">Lisbon weekend</Text>
      <Map markers={PLACES} route={ROUTE} selected={chosen ?? undefined} userLocation={{ lat: 38.7169, lng: -9.1399 }} height={260} onMarkerPress={(m) => setChosen(String(m.id))} />
      <Text variant="caption">Chosen: {PLACES.find((p) => p.id === chosen)?.label ?? "none"}</Text>
      <Row gap={12}>
        <DatePicker label="Arrive" value={day} onChange={setDay} min="2026-11-29" />
        <DatePicker label="Dinner" time value={when} onChange={setWhen} minuteStep={30} />
      </Row>
      <DatePicker label="Trip" range value={trip} onChange={setTrip} />
      <Text variant="heading">To do</Text>
      <List items={todos} itemKey={(t) => t.id} dividers gap={6} onReorder={(from, to) => setTodos((l) => moveItem(l, from, to))} renderItem={(t) => (
        <Row gap={10} padding={[6, 4]}>
          <Icon name="grip-vertical" color="muted" />
          <Checkbox checked={t.done} onChange={(v) => setTodos((l) => l.map((x) => (x.id === t.id ? { ...x, done: v } : x)))} />
          <Text strike={t.done} color={t.done ? "muted" : "text"}>{t.text}</Text>
        </Row>
      )} />
      <Row gap={16}>
        <Column gap={4} grow>
          <Text variant="caption">Revenue</Text>
          <Text variant="heading">€81k</Text>
          <Sparkline data={SALES.map((s) => s.web)} type="area" />
        </Column>
        <Column gap={4} grow>
          <Text variant="caption">Store visits</Text>
          <Text variant="heading">41k</Text>
          <Sparkline data={SALES} y="store" color="success" />
        </Column>
        <Column gap={4} grow>
          <Text variant="caption">Weekly</Text>
          <Text variant="heading">+12%</Text>
          <Sparkline data={[3, -1, 4, 2, -2, 5, 6]} type="bar" color="warning" />
        </Column>
      </Row>
      <Chart type="line" data={SALES} x="month" y={["web", "store"]} title="Sales" format="currency" currency="EUR" />
      <Chart type="bar" horizontal data={LANGS} x="lang" y="share" title="Languages" format="percent" />
      <Chart type="bar" data={SALES} x="month" y="web" title="Web orders" />
      <Table columns={[{ key: "month", title: "Month" }, { key: "web", title: "Web", format: "number" }, { key: "trend", title: "Trend", width: 96 }]} rows={SALES.map((s, i) => ({ ...s, trend: i }))} renderCell={(row, col) => (col.key === "trend" ? <Sparkline data={SALES.slice(0, Number(row.trend) + 1).map((s) => s.web)} width={72} height={18} /> : undefined)} />
    </Column>
  );
}
