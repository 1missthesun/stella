import { useCallback, useState, type ReactElement } from "react";

const BUFFER = 12;
const INITIAL = 32;
const WINDOW_ABOVE = 64;

/** Rune lays out only the visible list rows. Keep the corresponding React subtrees windowed too. */
export function LibraryRows({ children, height, gap }: { children: ReactElement[]; height: number; gap: number }) {
  const [range, setRange] = useState({ first: 0, end: INITIAL });
  const reveal = useCallback(({ first, last }: { first: number; last: number }) => {
    setRange((range) => {
      if ((range.first === 0 || first - range.first >= BUFFER / 2) && (range.end >= children.length || range.end - last > BUFFER / 2)) return range;
      return { first: Math.max(0, first - BUFFER), end: Math.min(children.length, last + 1 + BUFFER) };
    });
  }, [children.length]);
  if (children.length <= WINDOW_ABOVE) return children;
  return (
    <list w="full" estimate={height + gap} overscan={[4, 6]} growth={false} onVisibleRows={reveal}>
      {children.map((child, i) => {
        const key = child.key ?? i;
        const after = i + 1 < children.length ? gap : 0;
        return i >= range.first && i < range.end
          ? <col key={key} w="full" pb={after}>{child}</col>
          : <col key={key} w="full" h={height + after} />;
      })}
    </list>
  );
}
