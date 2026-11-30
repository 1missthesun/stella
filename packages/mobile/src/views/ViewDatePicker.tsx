// A view's `<DatePicker>` on the phone: a field that opens a sheet with the month calendar (or the
// calendar alone, `inline`), for one day, a day and time, or a range. Values are calendar strings
// (@stella/views/dates), the same on every device.
import { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, View, type ViewStyle } from "react-native";
import {
  addMonths,
  compareYmd,
  dateLabel,
  dayBlocked,
  formatDateValue,
  monthGrid,
  monthTitle,
  parseDateValue,
  parseRange,
  pickDay,
  rangeLabel,
  sameDay,
  timeLabel,
  timeSlots,
  todayYmd,
  weekStart,
  weekdayNames,
  ymdKey,
  type Ymd,
} from "@stella/views/dates";
import { Text } from "../components/Text";
import { selectionTick } from "../lib/haptics";
import type { Colors } from "../theme/colors";
import { fonts } from "../theme/fonts";
import { ViewIcon } from "./ViewIcon";
import { mix } from "./view-style";
import { BottomSheet, FieldLabel } from "./ViewRenderer";

type Change = ((value?: unknown) => void) | undefined;
type Picked = { start: Ymd | null; end: Ymd | null; hour: number; minute: number };
const TIME_ROW = 46;
const DAY_H = 42;

function picked(p: Record<string, unknown>): Picked {
  if (p.range) return { ...parseRange(p.value), hour: 9, minute: 0 };
  const v = parseDateValue(p.value);
  return { start: v.date, end: null, hour: v.hour, minute: v.minute };
}

export function ViewDatePicker({ p, colors, onChange, fill }: { p: Record<string, unknown>; colors: Colors; onChange: Change; fill: ViewStyle }) {
  const [open, setOpen] = useState(false);
  const state = picked(p);
  const disabled = Boolean(p.disabled);
  const time = Boolean(p.time) && !p.range;
  const text = p.range ? rangeLabel(state.start, state.end) : state.start ? dateLabel(state.start, time, state.hour, state.minute) : "";
  const placeholder = typeof p.placeholder === "string" ? p.placeholder : p.range ? "Pick dates" : time ? "Pick a date and time" : "Pick a date";
  const label = typeof p.label === "string" ? p.label : undefined;
  if (p.inline) {
    return (
      <View style={[fill, { gap: 6 }]}>
        <FieldLabel text={p.label} />
        <View style={{ borderRadius: 16, borderWidth: 1, borderColor: colors.border, padding: 12, opacity: disabled ? 0.5 : 1 }} pointerEvents={disabled ? "none" : "auto"}>
          <Calendar p={p} state={state} colors={colors} onPick={(value) => onChange?.(value)} />
        </View>
      </View>
    );
  }
  return (
    <View style={[fill, { gap: 6 }]}>
      <FieldLabel text={p.label} />
      <Pressable
        disabled={disabled}
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={label ?? placeholder}
        accessibilityValue={{ text }}
        style={({ pressed }) => ({
          height: 42,
          paddingHorizontal: 12,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: pressed ? mix(colors.text, 7, colors.background) : mix(colors.text, 3, colors.background),
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          opacity: disabled ? 0.5 : 1,
        })}
      >
        <ViewIcon name="calendar" size={16} color={colors.textMuted} />
        <Text style={{ flex: 1, fontFamily: fonts.sans.regular, fontSize: 16, color: text ? colors.text : colors.textWeaker }} numberOfLines={1}>
          {text || placeholder}
        </Text>
      </Pressable>
      <BottomSheet open={open} onClose={() => setOpen(false)} title={label ?? placeholder}>
        <Calendar
          p={p}
          state={state}
          colors={colors}
          onPick={(value, done) => {
            onChange?.(value);
            if (done) setOpen(false);
          }}
        />
      </BottomSheet>
    </View>
  );
}

function Calendar({ p, state, colors, onPick }: { p: Record<string, unknown>; state: Picked; colors: Colors; onPick: (value: unknown, done: boolean) => void }) {
  const today = todayYmd();
  const anchor = state.end ?? state.start ?? today;
  const [month, setMonth] = useState({ y: anchor.y, m: anchor.m });
  const [pane, setPane] = useState<"days" | "times">("days");
  const anchorKey = ymdKey(anchor);
  // A new value from the view (another device, a reset) shows its month.
  useEffect(() => setMonth({ y: anchor.y, m: anchor.m }), [anchorKey]);
  const first = useMemo(() => weekStart(), []);
  const names = useMemo(() => weekdayNames(first), [first]);
  const grid = monthGrid(month.y, month.m, first);
  const time = Boolean(p.time) && !p.range;
  const accent = colors.accent;
  const onAccent = colors.accentForeground;
  const ranged = !!p.range && !!state.start && !!state.end && !sameDay(state.start, state.end);
  const nav = (by: number) => setMonth(addMonths(month.y, month.m, by));
  const iconButton = (name: string, label: string, onPress: () => void) => (
    <Pressable onPress={onPress} hitSlop={6} accessibilityRole="button" accessibilityLabel={label} style={({ pressed }) => ({ width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? mix(colors.text, 8, "transparent") : "transparent" })}>
      <ViewIcon name={name} size={18} color={colors.text} />
    </Pressable>
  );

  if (pane === "times") {
    const slots = timeSlots(p.minuteStep);
    const want = state.hour * 60 + state.minute;
    let at = 0;
    slots.forEach((s, i) => {
      if (Math.abs(s.hour * 60 + s.minute - want) < Math.abs(slots[at]!.hour * 60 + slots[at]!.minute - want)) at = i;
    });
    return (
      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          {iconButton("chevron-left", "Back to the calendar", () => setPane("days"))}
          <Text style={{ fontFamily: fonts.sans.semiBold, fontSize: 16, color: colors.text }}>{state.start ? dateLabel(state.start, false, 0, 0) : "Time"}</Text>
        </View>
        <ScrollView style={{ height: TIME_ROW * 6 }} contentOffset={{ x: 0, y: Math.max(0, at - 2) * TIME_ROW }} showsVerticalScrollIndicator={false} nestedScrollEnabled>
          {slots.map((s) => {
            const on = s.hour === state.hour && s.minute === state.minute;
            return (
              <Pressable
                key={`${s.hour}:${s.minute}`}
                onPress={() => {
                  setPane("days");
                  onPick(formatDateValue(state.start ?? today, true, s.hour, s.minute), true);
                }}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                style={({ pressed }) => ({ height: TIME_ROW - 4, marginBottom: 4, borderRadius: 12, paddingHorizontal: 14, justifyContent: "center", backgroundColor: on ? accent : pressed ? mix(colors.text, 7, "transparent") : "transparent" })}
              >
                <Text style={{ fontFamily: on ? fonts.sans.semiBold : fonts.sans.regular, fontSize: 16, color: on ? onAccent : colors.text, fontVariant: ["tabular-nums"] }}>{timeLabel(s.hour, s.minute)}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
    );
  }

  const weeks: (typeof grid)[] = [];
  for (let i = 0; i < grid.length; i += 7) weeks.push(grid.slice(i, i + 7));
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
        <Text style={{ flex: 1, fontFamily: fonts.sans.semiBold, fontSize: 17, color: colors.text }}>{monthTitle(month.y, month.m)}</Text>
        {month.y !== today.y || month.m !== today.m ? (
          <Pressable onPress={() => setMonth({ y: today.y, m: today.m })} accessibilityRole="button" hitSlop={6} style={{ paddingHorizontal: 10, height: 36, justifyContent: "center" }}>
            <Text style={{ fontFamily: fonts.sans.medium, fontSize: 15, color: colors.textMuted }}>Today</Text>
          </Pressable>
        ) : null}
        {iconButton("chevron-left", "Previous month", () => nav(-1))}
        {iconButton("chevron-right", "Next month", () => nav(1))}
      </View>
      <View style={{ flexDirection: "row" }}>
        {names.map((n, i) => (
          <Text key={i} style={{ flex: 1, textAlign: "center", fontFamily: fonts.sans.medium, fontSize: 12, color: colors.textMuted }}>
            {n}
          </Text>
        ))}
      </View>
      {weeks.map((week, wi) => (
        <View key={wi} style={{ flexDirection: "row" }}>
          {week.map(({ date, inMonth }) => {
            const blocked = dayBlocked(date, p.min, p.max);
            const isStart = sameDay(date, state.start);
            const isEnd = sameDay(date, state.end);
            const chosen = isStart || isEnd;
            const between = ranged && compareYmd(date, state.start!) > 0 && compareYmd(date, state.end!) < 0;
            const isToday = sameDay(date, today);
            const band = ranged && (between || chosen);
            const color = chosen ? onAccent : blocked ? mix(colors.text, 28, colors.background) : !inMonth ? colors.textMuted : isToday ? accent : colors.text;
            return (
              <View key={ymdKey(date)} style={{ flex: 1, height: DAY_H, justifyContent: "center", alignItems: "center" }}>
                {band ? <View style={{ position: "absolute", top: 2, bottom: 2, left: isStart ? "50%" : 0, right: isEnd ? "50%" : 0, backgroundColor: mix(accent, 16, "transparent") }} /> : null}
                <Pressable
                  disabled={blocked}
                  onPress={() => {
                    selectionTick();
                    const next = pickDay(date, p, state);
                    if (time && !next.done) setPane("times");
                    onPick(next.value, next.done);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={dateLabel(date, false, 0, 0)}
                  accessibilityState={{ selected: chosen, disabled: blocked }}
                  style={({ pressed }) => ({
                    width: DAY_H - 4,
                    height: DAY_H - 4,
                    borderRadius: (DAY_H - 4) / 2,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: chosen ? accent : pressed ? mix(colors.text, 8, "transparent") : "transparent",
                    borderWidth: isToday && !chosen ? 1 : 0,
                    borderColor: mix(accent, 45, "transparent"),
                  })}
                >
                  <Text style={{ fontFamily: chosen || isToday ? fonts.sans.semiBold : fonts.sans.regular, fontSize: 16, color, fontVariant: ["tabular-nums"] }}>{String(date.d)}</Text>
                </Pressable>
              </View>
            );
          })}
        </View>
      ))}
      {time ? (
        <Pressable
          onPress={() => setPane("times")}
          accessibilityRole="button"
          style={({ pressed }) => ({ marginTop: 6, height: 46, borderRadius: 12, paddingHorizontal: 14, flexDirection: "row", alignItems: "center", backgroundColor: mix(colors.text, pressed ? 9 : 5, "transparent") })}
        >
          <Text style={{ flex: 1, fontFamily: fonts.sans.medium, fontSize: 15, color: colors.textMuted }}>Time</Text>
          <Text style={{ fontFamily: fonts.sans.regular, fontSize: 16, color: colors.text, fontVariant: ["tabular-nums"] }}>{timeLabel(state.hour, state.minute)}</Text>
          <ViewIcon name="chevron-right" size={16} color={colors.textMuted} />
        </Pressable>
      ) : null}
    </View>
  );
}
