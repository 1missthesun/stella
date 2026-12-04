// How a view's numbers, money and dates read in `<Table>` cells and `<Chart>` axes, the same on
// every platform: in the user's locale, and in the currency the view names (`currency: "EUR"`) or
// else the one of the user's region. Pure JavaScript with Intl, which Bun, browsers and Hermes have;
// every Intl call has a plain fallback for engines with a partial Intl.

let locale: string | null = null;

/** The device's locale ("en-GB", "pt-PT"), read once: a table formats every cell with it on every render, and building an Intl formatter to read it costs more than the formatting. */
export const viewLocale = (): string => {
  if (locale !== null) return locale;
  try {
    locale = Intl.DateTimeFormat().resolvedOptions().locale || "en-US";
  } catch {
    locale = "en-US";
  }
  return locale;
};

const EURO = "AT BE CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK AD MC SM VA ME XK";
const CURRENCY_OF_REGION: Record<string, string> = {
  US: "USD", GB: "GBP", JP: "JPY", CN: "CNY", IN: "INR", CA: "CAD", AU: "AUD", NZ: "NZD", CH: "CHF", LI: "CHF",
  SE: "SEK", NO: "NOK", DK: "DKK", IS: "ISK", PL: "PLN", CZ: "CZK", HU: "HUF", RO: "RON", BG: "BGN", RS: "RSD",
  UA: "UAH", RU: "RUB", TR: "TRY", IL: "ILS", AE: "AED", SA: "SAR", QA: "QAR", KW: "KWD", EG: "EGP", MA: "MAD",
  ZA: "ZAR", NG: "NGN", KE: "KES", GH: "GHS", BR: "BRL", MX: "MXN", AR: "ARS", CL: "CLP", CO: "COP", PE: "PEN",
  KR: "KRW", SG: "SGD", HK: "HKD", TW: "TWD", TH: "THB", ID: "IDR", MY: "MYR", PH: "PHP", VN: "VND", PK: "PKR",
  BD: "BDT", LK: "LKR", NP: "NPR",
};
for (const region of EURO.split(" ")) CURRENCY_OF_REGION[region] = "EUR";

const regions = new Map<string, string | null>();
const regionOf = (locale: string): string | null => {
  let region = regions.get(locale);
  if (region === undefined) regions.set(locale, (region = readRegion(locale)));
  return region;
};

const readRegion = (locale: string): string | null => {
  try {
    const Locale = (Intl as { Locale?: new (tag: string) => { maximize(): { region?: string } } }).Locale;
    const region = Locale ? new Locale(locale).maximize().region : undefined;
    if (region) return region.toUpperCase();
  } catch {
    // An engine without Intl.Locale: read the tag.
  }
  return /[-_]([A-Za-z]{2})(?:[-_]|$)/u.exec(locale)?.[1]?.toUpperCase() ?? null;
};

/** The currency of the user's region (EUR in Portugal, GBP in the UK), USD when it isn't known. */
export const localCurrency = (locale = viewLocale()): string => CURRENCY_OF_REGION[regionOf(locale) ?? ""] ?? "USD";

const currencyCode = (currency: unknown, locale: string): string =>
  typeof currency === "string" && /^[A-Za-z]{3}$/u.test(currency.trim()) ? currency.trim().toUpperCase() : localCurrency(locale);

const numberFormats = new Map<string, Intl.NumberFormat | null>();
const numberFormat = (locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat | null => {
  const key = locale + JSON.stringify(options);
  let made = numberFormats.get(key);
  if (made === undefined) {
    try {
      made = new Intl.NumberFormat(locale, options);
    } catch {
      made = null;
    }
    numberFormats.set(key, made);
  }
  return made;
};

const plain = (v: number, digits: number) => String(Math.round(v * 10 ** digits) / 10 ** digits);

/** A currency's symbol in this locale ("€", "$", "£"), and whether it goes before the number. */
function currencyParts(code: string, locale: string): { symbol: string; before: boolean } {
  const format = numberFormat(locale, { style: "currency", currency: code, currencyDisplay: "narrowSymbol" }) ?? numberFormat(locale, { style: "currency", currency: code });
  try {
    const parts = format?.formatToParts(1) ?? [];
    const at = parts.findIndex((p) => p.type === "currency");
    const integer = parts.findIndex((p) => p.type === "integer");
    if (at >= 0) return { symbol: parts[at]!.value, before: at < integer };
  } catch {
    // formatToParts missing: fall through to the code.
  }
  return { symbol: code === "USD" ? "$" : code === "EUR" ? "€" : code === "GBP" ? "£" : `${code} `, before: true };
}

const withCurrency = (text: string, code: string, locale: string) => {
  const { symbol, before } = currencyParts(code, locale);
  if (text.startsWith("-")) return before ? `-${symbol}${text.slice(1)}` : `${text} ${symbol}`;
  return before ? `${symbol}${text}` : `${text} ${symbol}`;
};

/** A table cell's value, in full ("€1,234.50", "12.5%", "Mar 4, 2026"). */
export function formatValue(v: unknown, format: string | undefined, options: { currency?: unknown; locale?: string } = {}): string {
  const locale = options.locale ?? viewLocale();
  if (typeof v === "number" && Number.isFinite(v)) {
    if (format === "currency") {
      const code = currencyCode(options.currency, locale);
      return numberFormat(locale, { style: "currency", currency: code })?.format(v) ?? withCurrency(plain(v, 2), code, locale);
    }
    if (format === "percent") return `${numberFormat(locale, { maximumFractionDigits: 1 })?.format(v * 100) ?? plain(v * 100, 1)}%`;
    if (format === "date") return formatDate(v, locale);
    return numberFormat(locale, { maximumFractionDigits: 2 })?.format(v) ?? plain(v, 2);
  }
  if (format === "date" && typeof v === "string") return formatDate(v, locale);
  if (v === null || v === undefined) return "";
  return typeof v === "object" ? JSON.stringify(v) : String(v);
}

// One per locale and UTC offset: `toLocaleDateString` builds a formatter on every call, and a
// formatter keeps the time zone it was made in, so a new offset (the user travelled) makes a new one.
const dateFormats = new Map<string, Intl.DateTimeFormat>();

function formatDate(v: number | string, locale: string): string {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  try {
    const key = `${locale}|${d.getTimezoneOffset()}`;
    let made = dateFormats.get(key);
    if (!made) dateFormats.set(key, (made = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", year: "numeric" })));
    return made.format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

/** An axis label, short ("€12k", "1.5M", "40%"). */
export function formatAxis(v: number, format: string | undefined, options: { currency?: unknown; locale?: string } = {}): string {
  const locale = options.locale ?? viewLocale();
  if (format === "percent") return `${numberFormat(locale, { maximumFractionDigits: 1 })?.format(v * 100) ?? plain(v * 100, 1)}%`;
  const abs = Math.abs(v);
  const [scaled, suffix] = abs >= 1e9 ? [v / 1e9, "B"] : abs >= 1e6 ? [v / 1e6, "M"] : abs >= 1e4 ? [v / 1e3, "k"] : [v, ""];
  const digits = suffix ? 1 : abs > 0 && abs < 1 ? 2 : abs < 10 ? 1 : 0;
  const text = (numberFormat(locale, { maximumFractionDigits: digits })?.format(scaled) ?? plain(scaled, digits)) + suffix;
  return format === "currency" ? withCurrency(text, currencyCode(options.currency, locale), locale) : text;
}

/**
 * About how wide `text` sets at `size` points in a UI sans, for sizing table columns before
 * layout: tabular digits and currency signs are wider than the average letter, punctuation and
 * spaces narrower, so a column of amounts isn't cut off by a per-character guess.
 */
export function estimateTextWidth(text: string, size: number): number {
  let em = 0;
  for (const ch of text) em += charEm(ch);
  return em * size;
}

const charEm = (ch: string) => (/[0-9]/u.test(ch) ? 0.6 : /[\s.,:;'|!il()[\]]/u.test(ch) ? 0.3 : /[A-Z@%&#€£$¥₹mwMW]/u.test(ch) ? 0.7 : 0.55);

/** A `<Table>` column as the devices draw it. */
export type TableColumnSpec = { key: string; title: string; align?: "start" | "center" | "end"; width?: number | string; format?: string; currency?: string; sortable?: boolean };

const textOf = (v: unknown): string | null => (typeof v === "string" ? v : typeof v === "number" ? String(v) : null);

/**
 * A `<Table>`'s `columns` prop made safe to draw: views are written by models and only linted,
 * so a column may name its header `label` or `header`, or leave it out (the key stands in).
 */
export function tableColumns(value: unknown): TableColumnSpec[] {
  if (!Array.isArray(value)) return [];
  const columns: TableColumnSpec[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const c = raw as Record<string, unknown>;
    const key = textOf(c.key) ?? "";
    const title = textOf(c.title) ?? textOf(c.label) ?? textOf(c.header) ?? key;
    columns.push({
      key,
      title,
      ...(c.align === "start" || c.align === "center" || c.align === "end" ? { align: c.align } : {}),
      ...(typeof c.width === "number" || typeof c.width === "string" ? { width: c.width } : {}),
      ...(typeof c.format === "string" ? { format: c.format } : {}),
      ...(typeof c.currency === "string" ? { currency: c.currency } : {}),
      ...(c.sortable === true ? { sortable: true } : {}),
    });
  }
  return columns;
}

/** A `<Table>` cell's text as every platform draws it. */
export function tableCellText(row: Record<string, unknown>, column: TableColumnSpec, compact = false): string {
  const text = formatValue(row[column.key], column.format, { currency: column.currency });
  // A value and its unit are one thing: "480 ms" never ends a line after "480".
  return compact ? text.replace(/(\d) (?=[^\s\d])/gu, "$1\u00a0") : text;
}

/**
 * A `<Table>` column as laid out: `w` is its natural width in points (what its values need, or the
 * `width` the view gave), `min` how far it may narrow when the table is narrower than its columns,
 * `grow` its share of spare width (`fr` columns, or else the first text column), and `compact` whether
 * it holds short values (numbers, amounts, ranges with units) that read on one line.
 */
export type TableColumnLayout = { w: number; min: number; grow: number; compact: boolean };

/** Horizontal padding inside a cell (12 each side): what the renderers draw. */
export const TABLE_CELL_PAD_X = 12;

const SHARE_MIN = 48;
const blank = (v: unknown) => v === null || v === undefined || (typeof v === "string" && /^[\s\-–—/.?]*$|^n\/?a$/iu.test(v.trim()));
// A number with an optional sign or symbol before it and a short unit, range or suffix after it:
// "3–39 s", "$1,204.50", "−4%", "~85 ms", "2026-11-30", "1.2k".
const numericText = (v: string) => v.length <= 24 && /^[^\p{L}\d]{0,3}\d/u.test(v.trim()) && (v.match(/\p{L}/gu)?.length ?? 0) <= 6;
// Where a line may break: after spaces (not the no-break space between a value and its unit) and after dashes and slashes.
const pieces = (text: string) => text.replace(/([-–—/])/gu, "$1\n").split(/[ \t\n]+/u);

/**
 * About the narrowest width (in ems) that sets `text` on at most two lines, breaking where text
 * renderers do: at a space (not the no-break space that keeps a value with its unit), after an en
 * or em dash, and after a hyphen or slash that isn't followed by a digit ("-20", "2026-11-30" and
 * "1/2" stay whole). With no such place, the whole text on one line.
 */
function twoLineEm(text: string): number {
  const chars = [...text];
  const at = [0];
  for (const ch of chars) at.push(at[at.length - 1]! + charEm(ch));
  const span = (from: number, to: number) => {
    while (from < to && chars[from] === " ") from++;
    while (to > from && chars[to - 1] === " ") to--;
    return at[to]! - at[from]!;
  };
  let best = span(0, chars.length);
  for (let i = 1; i < chars.length; i++) {
    const before = chars[i - 1]!;
    const breaks = before === " " || before === "–" || before === "—" || ((before === "-" || before === "/") && /[\p{L}\d]/u.test(chars[i - 2] ?? "") && !/\d/u.test(chars[i]!));
    if (breaks) best = Math.min(best, Math.max(span(0, i), span(i, chars.length)));
  }
  return best;
}

/**
 * Lays out a `<Table>`'s columns from their values, the same on every platform. Short values
 * (end- or center-aligned columns, numbers, amounts, ranges with units) get the width to sit on one
 * line, even past a `width` the view gave (a model's guess, usually too tight). Text columns keep a
 * given `width`. `head` and `body` are the header and cell font sizes in points.
 */
export function tableLayout(columns: TableColumnSpec[], rows: Record<string, unknown>[], sizes: { head: number; body: number }): TableColumnLayout[] {
  const sample = rows.slice(0, 200);
  const pad = TABLE_CELL_PAD_X * 2;
  const compact = columns.map((column) => {
    if (column.align === "end" || column.align === "center") return true;
    const values = sample.map((row) => row[column.key]).filter((v) => !blank(v));
    return values.length > 0 && values.every((v) => typeof v === "number" || (typeof v === "string" && numericText(v)));
  });
  const anyShare = columns.some((column) => typeof column.width === "string" && column.width.endsWith("fr"));
  // The first text column sized by its values takes the spare width; with none, the first column sized by its values.
  const text = columns.findIndex((column, c) => column.width === undefined && !compact[c]);
  const flexible = anyShare ? -1 : text >= 0 ? text : columns.findIndex((column) => column.width === undefined);
  return columns.map((column, c): TableColumnLayout => {
    const head = estimateTextWidth(column.title, sizes.head) + (column.sortable ? 18 : 0);
    if (typeof column.width === "string" && column.width.endsWith("fr")) return { w: SHARE_MIN, min: SHARE_MIN, grow: Number.parseFloat(column.width) || 1, compact: compact[c]! };
    let widest = head;
    let piece = head;
    for (const row of sample) {
      const value = tableCellText(row, column, compact[c]);
      // A per-character guess runs up to a tenth narrower than the real font; a short value is set on one line, so give it that.
      widest = Math.max(widest, estimateTextWidth(value, sizes.body) * (compact[c] ? 1.1 : 1));
      // A short value may take two lines when the table is narrow, never more: "-20 °C to 40 °C" breaks once, after "°C" or "to".
      if (compact[c]) piece = Math.max(piece, twoLineEm(value) * sizes.body * 1.1);
      else for (const part of pieces(value)) piece = Math.max(piece, estimateTextWidth(part, sizes.body));
    }
    const fit = Math.min(320, Math.max(48, Math.ceil(widest) + pad));
    const given = typeof column.width === "number" && column.width > 0 ? column.width : undefined;
    const w = given === undefined ? fit : compact[c] ? Math.max(given, fit) : given;
    // A text column narrows to its longest word (120–200 points); a short value to where it still sets on two lines.
    const min = given !== undefined && !compact[c] ? w : Math.min(w, compact[c] ? Math.max(48, Math.ceil(piece) + pad) : Math.max(120, Math.min(200, Math.ceil(piece) + pad)));
    return { w, min, grow: c === flexible ? 1 : 0, compact: compact[c]! };
  });
}

/**
 * Each column's width when the table has `room` points: spare width goes to the growing columns;
 * when there is too little, text columns narrow (wrapping) first and short values only after them,
 * so a value never breaks while a text column has room. Below every column's minimum the table
 * scrolls sideways. Without a measured `room` (0), columns keep their natural widths.
 */
export function tableColumnWidths(layout: TableColumnLayout[], room: number): number[] {
  const widths = layout.map((column) => column.w);
  if (room <= 0) return widths;
  let spare = room - widths.reduce((a, b) => a + b, 0);
  if (spare >= 0) {
    const shares = layout.reduce((sum, column) => sum + column.grow, 0);
    return shares > 0 ? widths.map((w, c) => w + (spare * layout[c]!.grow) / shares) : widths;
  }
  for (const compactTurn of [false, true]) {
    const give = layout.map((column, c) => (column.compact === compactTurn ? widths[c]! - column.min : 0));
    const total = give.reduce((a, b) => a + b, 0);
    if (total <= 0) continue;
    const take = Math.min(-spare, total);
    for (let c = 0; c < widths.length; c++) widths[c] = widths[c]! - (take * give[c]!) / total;
    spare += take;
    if (spare >= 0) break;
  }
  return widths;
}
