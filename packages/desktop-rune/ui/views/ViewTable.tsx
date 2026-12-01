// A view's `<Table>`: columns sized to their content (or `fr` shares of the free width), a sticky
// header, sorting on sortable columns, striping, and rows that press.
import { useMemo, useState, type ReactNode } from "react";
import type { ViewChild, ViewNode } from "@stella/views/protocol";
import { TABLE_CELL_PAD_X, tableCellText, tableColumnWidths, tableColumns, tableLayout } from "@stella/views/format";
import { Icon, Icons } from "../kit";
import { font, fontSize, look, mix, useTokens } from "../theme";
import type { Paint } from "./ViewRenderer";


// `localeCompare` with options builds a collator on every call, once per comparison of a sort.
const byText = new Intl.Collator(undefined, { numeric: true }).compare;
const BODY = look(fontSize.base, 400, { lh: 1.45 });
const HEAD = look(fontSize.sm, font.emphasisWeight, { lh: 1.4 });

export function ViewTable({ id, node, paint, onRowPress, renderSlot }: { id: string; node: ViewNode; paint: Paint; onRowPress?: (v: unknown) => void; renderSlot: (nodes: ViewChild[], key: string) => ReactNode }) {
  const t = useTokens();
  const p = node.p ?? {};
  const columns = useMemo(() => tableColumns(p.columns), [p.columns]);
  const rows = (Array.isArray(p.rows) ? p.rows : []) as Record<string, unknown>[];
  const cells = (Array.isArray(p.cells) ? p.cells : null) as (ViewChild[] | null)[][] | null;
  const initial = p.sort && typeof p.sort === "object" ? (p.sort as { key: string; direction: "asc" | "desc" }) : null;
  const [sort, setSort] = useState(initial);

  const order = useMemo(() => {
    const index = rows.map((_, i) => i);
    if (!sort) return index;
    const dir = sort.direction === "desc" ? -1 : 1;
    return index.sort((a, b) => {
      const x = rows[a]?.[sort.key];
      const y = rows[b]?.[sort.key];
      if (typeof x === "number" && typeof y === "number") return (x - y) * dir;
      return byText(String(x ?? ""), String(y ?? "")) * dir;
    });
  }, [rows, sort]);

  // Short values (numbers, amounts, ranges with units) get the width to sit on one line. Spare width goes to fr
  // columns or the first text column; when the table is narrow, text columns wrap first, then short values.
  const [room, setRoom] = useState(0);
  const layout = useMemo(() => tableLayout(columns, rows, { head: fontSize.sm, body: fontSize.base }), [columns, rows]);
  const widths = useMemo(() => tableColumnWidths(layout, room), [layout, room]);
  // Until the table's width is measured (its first frame), growing columns take the spare width as flex items.
  const box = (c: number) => (room === 0 && layout[c]!.grow > 0 ? { basis: layout[c]!.w, grow: layout[c]!.grow } : { w: widths[c] });
  const stripe = mix(t.c.foreground, 3, "transparent");
  const headFill = t.c.background;
  const justify = (a?: string) => (a === "end" ? "end" : a === "center" ? "center" : "start");

  const header = (
    <row {...(p.maxHeight !== undefined ? { sticky: "top" as const, fill: headFill } : {})} borderSides={[0, 0, 1, 0]} border={t.c.border} w="full" minW="fit">
      {columns.map((column, c) => {
        const active = sort?.key === column.key;
        const press = column.sortable
          ? () => setSort(active ? (sort!.direction === "asc" ? { key: column.key, direction: "desc" } : null) : { key: column.key, direction: "asc" })
          : undefined;
        return (
          <row key={column.key} {...box(c)} shrink={false} px={TABLE_CELL_PAD_X} py={8} gap={4} justify={justify(column.align)} {...(press ? { onPress: press, cursor: "pointer", hoverFill: mix(t.c.foreground, 4, "transparent") } : {})}>
            <text {...HEAD} color={t.c.textWeak} nowrap>
              {column.title}
            </text>
            {active ? (
              <box rotate={sort!.direction === "asc" ? Math.PI : 0}>
                <Icon icon={Icons.stella.ChevronDown} size={12} color={t.c.textWeak} />
              </box>
            ) : null}
          </row>
        );
      })}
    </row>
  );

  return (
    <col id={id} w="full" onSize={(size) => setRoom(Math.floor(size.w))} scrollX {...(p.maxHeight !== undefined ? { maxH: p.maxHeight as number, scrollY: true } : {})} radius={8} border={t.c.border} borderWidth={1} clip={8}>
      <col minW="full" w="fit">
      {header}
      {order.map((r, position) => {
        const row = rows[r] ?? {};
        return (
          <row
            key={String(row.id ?? r)}
            w="full"
            minW="fit"
            {...(p.striped && position % 2 === 1 ? { fill: stripe } : {})}
            {...(position < order.length - 1 ? { borderSides: [0, 0, 1, 0], border: mix(t.c.border, 60, "transparent") } : {})}
            {...(onRowPress ? { onPress: () => onRowPress(r), cursor: "pointer", hoverFill: mix(t.c.foreground, 4, "transparent"), pressFill: mix(t.c.foreground, 7, "transparent") } : {})}
          >
            {columns.map((column, c) => {
              const custom = cells?.[r]?.[c];
              return (
                <row key={column.key} {...box(c)} shrink={false} px={TABLE_CELL_PAD_X} py={8} justify={justify(column.align)} align="center">
                  {custom ? (
                    renderSlot(custom, `c${r}.${c}`)
                  ) : (
                    <text
                      {...BODY}
                      color={paint("text")}
                      {...(column.align === "end" || typeof row[column.key] === "number" ? { features: "'tnum' 1" } : {})}
                      textAlign={column.align ?? "start"}
                      maxLines={layout[c]!.compact ? 4 : 5}
                      truncate
                    >
                      {tableCellText(row, column, layout[c]!.compact)}
                    </text>
                  )}
                </row>
              );
            })}
          </row>
        );
      })}
      </col>
    </col>
  );
}
