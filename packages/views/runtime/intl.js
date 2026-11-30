// `Intl` for Stella Views. The view VM has no `Intl` global and its `Number.prototype.toLocaleString`
// ignores locales and options, while models format with both from habit. The compiler adds this file
// to the program of any view that mentions `Intl` or `toLocaleString` (compile.ts), after the runtime:
// numbers, plurals, lists and relative times are formatted here; dates go through the VM's own
// `Date.prototype.toLocale…String`, which is ICU and takes the same options.
const Intl = (function () {
  "use strict";
  const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const DEFAULT_LOCALE = "en-US";
  const nativeDateString = Date.prototype.toLocaleString;
  const nativeDateOnly = Date.prototype.toLocaleDateString;
  const nativeTimeOnly = Date.prototype.toLocaleTimeString;
  const nativeNumberString = Number.prototype.toLocaleString;

  function localeOf(locales) {
    const first = Array.isArray(locales) ? locales[0] : locales;
    return typeof first === "string" && first ? first : DEFAULT_LOCALE;
  }
  const lang = (locale) => locale.split(/[-_]/)[0].toLowerCase();

  // ---------------------------------------------------------------- numbers

  /** Group and decimal marks, and where a currency goes, for the languages people use most. */
  const SYMBOLS = {
    en: [",", ".", true], ja: [",", ".", true], zh: [",", ".", true], ko: [",", ".", true], he: [",", ".", true], th: [",", ".", true], hi: [",", ".", true],
    de: [".", ",", false], es: [".", ",", false], it: [".", ",", false], nl: [".", ",", false], pt: [".", ",", false], id: [".", ",", false], tr: [".", ",", false], da: [".", ",", false], el: [".", ",", false],
    fr: [" ", ",", false], ru: [" ", ",", false], sv: [" ", ",", false], nb: [" ", ",", false], no: [" ", ",", false], fi: [" ", ",", false], pl: [" ", ",", false], cs: [" ", ",", false], uk: [" ", ",", false], hu: [" ", ",", false],
  };
  function symbolsOf(locale) {
    if (/^de-(CH|LI)$/i.test(locale)) return ["’", ".", true];
    if (/^en-(IN)$/i.test(locale)) return [",", ".", true, true];
    if (/^pt-BR$/i.test(locale)) return [".", ",", true];
    return SYMBOLS[lang(locale)] || SYMBOLS.en;
  }

  const CURRENCY_SYMBOLS = {
    USD: "$", EUR: "€", GBP: "£", JPY: "¥", CNY: "CN¥", INR: "₹", KRW: "₩", CAD: "CA$", AUD: "A$", NZD: "NZ$", HKD: "HK$", SGD: "SGD",
    BRL: "R$", MXN: "MX$", CHF: "CHF", SEK: "SEK", NOK: "NOK", DKK: "DKK", PLN: "PLN", RUB: "RUB", TRY: "TRY", ZAR: "ZAR", ILS: "₪",
    THB: "THB", PHP: "₱", VND: "₫", TWD: "NT$", IDR: "IDR", MYR: "MYR", AED: "AED", SAR: "SAR", NGN: "NGN", EGP: "EGP", PKR: "PKR",
    BTC: "BTC", ETH: "ETH",
  };
  const NARROW_SYMBOLS = { USD: "$", CAD: "$", AUD: "$", NZD: "$", HKD: "$", SGD: "$", MXN: "$", TWD: "$", CNY: "¥", JPY: "¥", BRL: "R$", SEK: "kr", NOK: "kr", DKK: "kr", PLN: "zł", RUB: "₽", TRY: "₺", ZAR: "R", THB: "฿", IDR: "Rp", MYR: "RM", NGN: "₦", PKR: "Rs", EGP: "E£", KRW: "₩", INR: "₹", EUR: "€", GBP: "£", ILS: "₪", PHP: "₱", VND: "₫" };
  const CURRENCY_NAMES = { USD: ["US dollar", "US dollars"], EUR: ["euro", "euros"], GBP: ["British pound", "British pounds"], JPY: ["Japanese yen", "Japanese yen"], INR: ["Indian rupee", "Indian rupees"], CAD: ["Canadian dollar", "Canadian dollars"], AUD: ["Australian dollar", "Australian dollars"], CNY: ["Chinese yuan", "Chinese yuan"], CHF: ["Swiss franc", "Swiss francs"], MXN: ["Mexican peso", "Mexican pesos"], BRL: ["Brazilian real", "Brazilian reals"], KRW: ["South Korean won", "South Korean won"] };
  const ZERO_DECIMAL = { JPY: 1, KRW: 1, VND: 1, IDR: 1, CLP: 1, ISK: 1, HUF: 0, TWD: 0 };

  const UNITS = {
    percent: ["%", "percent", "%"], byte: ["byte", "bytes", "B"], kilobyte: ["kB", "kilobytes", "kB"], megabyte: ["MB", "megabytes", "MB"], gigabyte: ["GB", "gigabytes", "GB"], terabyte: ["TB", "terabytes", "TB"],
    bit: ["bit", "bits", "bit"], kilobit: ["kb", "kilobits", "kb"], megabit: ["Mb", "megabits", "Mb"],
    millisecond: ["ms", "milliseconds", "ms"], second: ["sec", "seconds", "s"], minute: ["min", "minutes", "m"], hour: ["hr", "hours", "h"], day: ["day", "days", "d"], week: ["wk", "weeks", "w"], month: ["mth", "months", "m"], year: ["yr", "years", "y"],
    millimeter: ["mm", "millimeters", "mm"], centimeter: ["cm", "centimeters", "cm"], meter: ["m", "meters", "m"], kilometer: ["km", "kilometers", "km"], inch: ["in", "inches", "″"], foot: ["ft", "feet", "′"], yard: ["yd", "yards", "yd"], mile: ["mi", "miles", "mi"],
    gram: ["g", "grams", "g"], kilogram: ["kg", "kilograms", "kg"], ounce: ["oz", "ounces", "oz"], pound: ["lb", "pounds", "lb"], stone: ["st", "stones", "st"],
    liter: ["L", "liters", "L"], milliliter: ["mL", "milliliters", "mL"], gallon: ["gal", "gallons", "gal"], "fluid-ounce": ["fl oz", "fluid ounces", "fl oz"],
    celsius: ["°C", "degrees Celsius", "°C"], fahrenheit: ["°F", "degrees Fahrenheit", "°"], degree: ["deg", "degrees", "°"],
    "kilometer-per-hour": ["km/h", "kilometers per hour", "km/h"], "mile-per-hour": ["mph", "miles per hour", "mph"], "meter-per-second": ["m/s", "meters per second", "m/s"],
    calorie: ["cal", "calories", "cal"], kilocalorie: ["kcal", "kilocalories", "kcal"], kilowatt: ["kW", "kilowatts", "kW"], watt: ["W", "watts", "W"], "kilowatt-hour": ["kWh", "kilowatt-hours", "kWh"],
    acre: ["ac", "acres", "ac"], hectare: ["ha", "hectares", "ha"],
  };
  const TIGHT_UNITS = { percent: 1, celsius: 1, fahrenheit: 1, degree: 1 };

  /** The shortest decimal digits of a finite, non-negative number: [digits, exponent] with value = 0.digits × 10^exponent. */
  function decimalOf(x) {
    let s = String(x);
    let exp = 0;
    const e = s.indexOf("e");
    if (e >= 0) {
      exp = Number(s.slice(e + 1));
      s = s.slice(0, e);
    }
    const dot = s.indexOf(".");
    let int = dot >= 0 ? s.slice(0, dot) : s;
    let frac = dot >= 0 ? s.slice(dot + 1) : "";
    let digits = (int + frac).replace(/^0+/, "");
    let point = int.replace(/^0+/, "").length + exp;
    if (!int.replace(/^0+/, "")) {
      const lead = frac.length - frac.replace(/^0+/, "").length;
      point = -lead + exp;
    }
    digits = digits.replace(/0+$/, "");
    return { digits: digits || "0", point: digits ? point : 1 };
  }

  /** Adds one to a string of digits ("199" → "200", "99" → "100"). */
  function increment(digits) {
    const arr = digits.split("");
    let i = arr.length - 1;
    for (; i >= 0; i--) {
      if (arr[i] === "9") arr[i] = "0";
      else {
        arr[i] = String.fromCharCode(arr[i].charCodeAt(0) + 1);
        break;
      }
    }
    return i < 0 ? "1" + arr.join("") : arr.join("");
  }

  /** Keeps the first `keep` digits, rounding half away from zero (as Intl does); the point moves when it carries. */
  function keepDigits(d, keep) {
    let digits = d.digits;
    let point = d.point;
    if (keep < 0) return { digits: "", point };
    if (digits.length > keep) {
      const up = digits.charCodeAt(keep) >= 53;
      digits = digits.slice(0, keep);
      if (up) {
        const next = increment(digits);
        if (next.length > digits.length) point += 1;
        digits = next;
      }
    }
    return { digits, point };
  }

  /** Digits and a point as [integer digits, fraction digits]. */
  function split(digits, point) {
    if (!digits) return ["0", ""];
    if (point <= 0) return ["0", "0".repeat(-point) + digits];
    if (point >= digits.length) return [digits + "0".repeat(point - digits.length), ""];
    return [digits.slice(0, point), digits.slice(point)];
  }

  /** Rounds to `places` decimals, as [integer digits, fraction digits padded to `places`]. */
  function roundFixed(x, places) {
    const d = decimalOf(x);
    if (d.digits === "0") return ["0", "0".repeat(places)];
    const kept = keepDigits(d, d.point + places);
    let [int, frac] = split(kept.digits, kept.point);
    frac = frac.slice(0, places);
    while (frac.length < places) frac += "0";
    return [int.replace(/^0+(?=\d)/, "") || "0", frac];
  }

  /** Rounds to `sig` significant digits, as [integer digits, fraction digits]. */
  function roundSignificant(x, sig) {
    const d = decimalOf(x);
    if (d.digits === "0") return ["0", ""];
    const kept = keepDigits(d, sig);
    const [int, frac] = split(kept.digits.replace(/0+$/, "") || "0", kept.point);
    return [int.replace(/^0+(?=\d)/, "") || "0", frac];
  }

  /** How many significant digits [int, frac] shows. */
  const significant = (int, frac) => (/^0*$/.test(int) ? frac.replace(/^0+/, "").length : int.replace(/^0+/, "").length + frac.length);

  function trimFraction(frac, min) {
    let f = frac;
    while (f.length > min && f[f.length - 1] === "0") f = f.slice(0, -1);
    return f;
  }

  function groupInt(int, sep, indian, useGrouping, min2) {
    if (useGrouping === false || int.length < 4 || (min2 && int.length < 5)) return int;
    if (indian && int.length > 3) {
      const last = int.slice(-3);
      let rest = int.slice(0, -3);
      const parts = [];
      while (rest.length > 2) {
        parts.unshift(rest.slice(-2));
        rest = rest.slice(0, -2);
      }
      if (rest) parts.unshift(rest);
      return parts.join(sep) + sep + last;
    }
    let out = "";
    for (let i = 0; i < int.length; i++) {
      if (i > 0 && (int.length - i) % 3 === 0) out += sep;
      out += int[i];
    }
    return out;
  }

  const COMPACT_SHORT = [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "K"]];
  const COMPACT_LONG = [[1e12, " trillion"], [1e9, " billion"], [1e6, " million"], [1e3, " thousand"]];

  class NumberFormat {
    constructor(locales, options) {
      const o = options || {};
      this.locale = localeOf(locales);
      this.style = o.style || "decimal";
      this.currency = o.currency ? String(o.currency).toUpperCase() : undefined;
      if (this.style === "currency" && !this.currency) throw new TypeError("Currency code is required with currency style.");
      this.currencyDisplay = o.currencyDisplay || "symbol";
      this.currencySign = o.currencySign || "standard";
      this.unit = o.unit;
      this.unitDisplay = o.unitDisplay || "short";
      this.notation = o.notation || "standard";
      this.compactDisplay = o.compactDisplay || "short";
      this.signDisplay = o.signDisplay || "auto";
      this.useGrouping = o.useGrouping === undefined ? (this.notation === "compact" ? "min2" : "auto") : o.useGrouping;
      this.minimumIntegerDigits = o.minimumIntegerDigits || 1;
      const curDigits = this.style === "currency" ? (ZERO_DECIMAL[this.currency] === 1 ? 0 : 2) : 0;
      const defMax = this.style === "currency" ? curDigits : this.style === "percent" ? 0 : 3;
      const defMin = this.style === "currency" ? curDigits : 0;
      let min = o.minimumFractionDigits;
      let max = o.maximumFractionDigits;
      if (min !== undefined) min = Math.max(0, Math.min(100, Number(min)));
      if (max !== undefined) max = Math.max(0, Math.min(100, Number(max)));
      if (min === undefined && max === undefined) {
        min = defMin;
        max = defMax;
      } else if (min === undefined) min = Math.min(defMin, max);
      else if (max === undefined) max = Math.max(defMax, min);
      else if (min > max) throw new RangeError("maximumFractionDigits value is out of range.");
      this.minimumFractionDigits = min;
      this.maximumFractionDigits = max;
      this.minimumSignificantDigits = o.minimumSignificantDigits;
      this.maximumSignificantDigits = o.maximumSignificantDigits;
      this.fractionGiven = o.minimumFractionDigits !== undefined || o.maximumFractionDigits !== undefined;
      if (this.minimumSignificantDigits !== undefined || this.maximumSignificantDigits !== undefined) {
        this.minimumSignificantDigits = this.minimumSignificantDigits || 1;
        this.maximumSignificantDigits = this.maximumSignificantDigits || 21;
      }
    }
  }

  /** The parts of one number, as `formatToParts` gives them. */
  NumberFormat.prototype.formatToParts = function (value) {
    const parts = [];
    const add = (type, text) => {
      if (text !== "") parts.push({ type, value: text });
    };
    let x = typeof value === "bigint" ? Number(value) : Number(value);
    const [group, decimal, currencyFirst, indian] = symbolsOf(this.locale);
    if (x !== x) {
      add("nan", "NaN");
      return parts;
    }
    const negative = x < 0 || Object.is(x, -0);
    x = Math.abs(x);
    if (this.style === "percent") x = x * 100;
    let suffix = "";
    let compactWord = "";
    let int;
    let frac;
    let exponent = null;
    if (x === Infinity) {
      int = "∞";
      frac = "";
    } else {
      if (this.notation === "compact") {
        const table = this.compactDisplay === "long" ? COMPACT_LONG : COMPACT_SHORT;
        for (let i = 0; i < table.length; i++) {
          if (x >= table[i][0] * 0.9995) {
            const scaled = x / table[i][0];
            const r = this.roundCompact(scaled);
            int = r[0];
            frac = r[1];
            compactWord = table[i][1];
            break;
          }
        }
        if (int === undefined) [int, frac] = this.roundCompact(x);
      } else if (this.notation === "scientific" || this.notation === "engineering") {
        let e = x === 0 ? 0 : Math.floor(Math.log10(x));
        if (this.notation === "engineering") e = Math.floor(e / 3) * 3;
        const mant = x === 0 ? 0 : x / Math.pow(10, e);
        [int, frac] = this.round(mant, 3);
        if (Number(int) >= 10 && this.notation === "scientific") {
          e += 1;
          [int, frac] = this.round(mant / 10, 3);
        }
        exponent = String(e);
      } else [int, frac] = this.round(x, null);
    }
    if (int !== "∞") while (int.length < this.minimumIntegerDigits) int = "0" + int;
    const zero = int !== "∞" && /^0*$/.test(int) && /^0*$/.test(frac);
    const accounting = this.currencySign === "accounting" && negative && !zero;
    let sign = "";
    const s = this.signDisplay;
    if (s === "never") sign = "";
    else if (s === "always") sign = negative ? "-" : "+";
    else if (s === "exceptZero") sign = zero ? "" : negative ? "-" : "+";
    else if (s === "negative") sign = negative && !zero ? "-" : "";
    else sign = negative ? "-" : "";
    if (accounting) sign = "";

    let currency = "";
    let currencyAfterWord = false;
    if (this.style === "currency") {
      const code = this.currency;
      if (this.currencyDisplay === "code") currency = code;
      else if (this.currencyDisplay === "name") {
        const names = CURRENCY_NAMES[code];
        currency = names ? (int === "1" && !frac ? names[0] : names[1]) : code;
        currencyAfterWord = true;
      } else if (this.currencyDisplay === "narrowSymbol") currency = NARROW_SYMBOLS[code] || CURRENCY_SYMBOLS[code] || code;
      else currency = (lang(this.locale) !== "en" && NARROW_SYMBOLS[code] && code !== "USD" && code !== "CAD" && code !== "AUD") ? NARROW_SYMBOLS[code] : CURRENCY_SYMBOLS[code] || code;
      if (code === "USD" && lang(this.locale) !== "en" && this.currencyDisplay === "symbol") currency = "$";
      if (code === "JPY" && lang(this.locale) === "ja" && this.currencyDisplay === "symbol") currency = "￥";
    }
    const spaced = currency && /^[A-Z]{3}$/.test(currency);
    const before = currency && !currencyAfterWord && currencyFirst;
    if (accounting) add("literal", "(");
    if (sign) add(sign === "-" ? "minusSign" : "plusSign", sign);
    if (before) {
      add("currency", currency);
      if (spaced) add("literal", " ");
    }
    if (int === "∞") add("infinity", "∞");
    else {
      const grouped = groupInt(int, group, indian, this.useGrouping !== false && this.useGrouping !== "false", this.useGrouping === "min2");
      const chunks = grouped.split(group);
      for (let i = 0; i < chunks.length; i++) {
        if (i > 0) add("group", group);
        add("integer", chunks[i]);
      }
      if (frac) {
        add("decimal", decimal);
        add("fraction", frac);
      }
    }
    if (exponent !== null) {
      add("exponentSeparator", "E");
      if (exponent[0] === "-") {
        add("exponentMinusSign", "-");
        add("exponentInteger", exponent.slice(1));
      } else add("exponentInteger", exponent);
    }
    if (compactWord) {
      if (compactWord[0] === " ") add("literal", " ");
      add("compact", compactWord.trim());
    }
    if (this.style === "percent") {
      if (lang(this.locale) !== "en" && !/^(ja|zh|ko|he|th|hi)$/.test(lang(this.locale))) add("literal", " ");
      add("percentSign", "%");
    }
    if (this.style === "unit") {
      const u = UNITS[this.unit];
      const plural = !(int === "1" && !frac);
      const word = u ? (this.unitDisplay === "long" ? (plural ? u[1] : u[1].replace(/s$/, "").replace(/feet$/, "foot").replace(/inche$/, "inch")) : this.unitDisplay === "narrow" ? u[2] : u[0]) : String(this.unit || "");
      const shortPlural = u && this.unitDisplay === "short" && (this.unit === "day" || this.unit === "byte") && plural ? word + "s" : word;
      if (!(TIGHT_UNITS[this.unit] === 1 && this.unitDisplay !== "long") && this.unitDisplay !== "narrow") add("literal", " ");
      add("unit", shortPlural);
    }
    if (currency && !before) {
      add("literal", currencyAfterWord ? " " : " ");
      add("currency", currency);
    }
    if (accounting) add("literal", ")");
    return parts;
  };

  NumberFormat.prototype.round = function (x, maxFracOverride) {
    if (this.minimumSignificantDigits !== undefined) {
      let [int, frac] = roundSignificant(x, this.maximumSignificantDigits);
      while (significant(int, frac) < this.minimumSignificantDigits && frac.length < 20) frac += "0";
      return [int, frac];
    }
    const max = maxFracOverride === null || maxFracOverride === undefined ? this.maximumFractionDigits : maxFracOverride;
    const min = maxFracOverride === null || maxFracOverride === undefined ? this.minimumFractionDigits : 0;
    const [int, frac] = roundFixed(x, max);
    return [int, trimFraction(frac, min)];
  };

  /** Compact numbers round to two significant digits, or to whole units once there are more (1.2K, 12K, 123K). */
  NumberFormat.prototype.roundCompact = function (x) {
    if (this.minimumSignificantDigits !== undefined || this.fractionGiven) return this.round(x, null);
    const whole = roundFixed(x, 0);
    if (whole[0].length >= 2) return [whole[0], ""];
    const [int, frac] = roundSignificant(x, 2);
    return [int, trimFraction(frac, 0)];
  };

  NumberFormat.prototype.format = function (value) {
    const parts = this.formatToParts(value);
    let s = "";
    for (let i = 0; i < parts.length; i++) s += parts[i].value;
    return s;
  };
  NumberFormat.prototype.formatRange = function (a, b) {
    return this.format(a) + "–" + this.format(b);
  };
  NumberFormat.prototype.resolvedOptions = function () {
    const out = { locale: this.locale, numberingSystem: "latn", style: this.style, minimumIntegerDigits: this.minimumIntegerDigits, minimumFractionDigits: this.minimumFractionDigits, maximumFractionDigits: this.maximumFractionDigits, useGrouping: this.useGrouping, notation: this.notation, signDisplay: this.signDisplay };
    if (this.currency) {
      out.currency = this.currency;
      out.currencyDisplay = this.currencyDisplay;
      out.currencySign = this.currencySign;
    }
    if (this.unit) {
      out.unit = this.unit;
      out.unitDisplay = this.unitDisplay;
    }
    if (this.minimumSignificantDigits !== undefined) {
      out.minimumSignificantDigits = this.minimumSignificantDigits;
      out.maximumSignificantDigits = this.maximumSignificantDigits;
    }
    return out;
  };
  NumberFormat.supportedLocalesOf = (locales) => (Array.isArray(locales) ? locales : locales ? [locales] : []);

  // ---------------------------------------------------------------- dates

  const COMPONENTS = ["weekday", "era", "year", "month", "day", "dayPeriod", "hour", "minute", "second", "fractionalSecondDigits", "dateStyle", "timeStyle"];
  const UTC_ZONES = { utc: 1, "etc/utc": 1, gmt: 1, "etc/gmt": 1, "etc/universal": 1, "etc/zulu": 1, z: 1, zulu: 1, universal: 1 };

  /** Formats `date` as `toLocaleString` with `options`; a time zone the VM can't resolve falls back to UTC arithmetic or the local zone instead of throwing. */
  function formatDate(date, locale, options, dateOnly) {
    const fn = dateOnly === "time" ? nativeTimeOnly : dateOnly ? nativeDateOnly : nativeDateString;
    try {
      return fn.call(date, locale, options);
    } catch (error) {
      if (!options || options.timeZone === undefined) throw error;
      const zone = String(options.timeZone).toLowerCase();
      const rest = {};
      for (const k in options) if (k !== "timeZone" && k !== "timeZoneName") rest[k] = options[k];
      if (UTC_ZONES[zone] === 1) {
        // The UTC wall clock is the local wall clock moved by the local offset.
        const shifted = new Date(date.getTime() + date.getTimezoneOffset() * 60000);
        const text = fn.call(shifted, locale, rest);
        return options.timeZoneName ? text + " UTC" : text;
      }
      return fn.call(date, locale, rest);
    }
  }

  class DateTimeFormat {
    constructor(locales, options) {
      this.locale = localeOf(locales);
      const o = {};
      for (const k in options || {}) if (options[k] !== undefined) o[k] = options[k];
      this.options = o;
      this.hasComponents = COMPONENTS.some((k) => hasOwn(o, k));
    }
  }
  const dateOf = (value) => (value === undefined ? new Date() : value instanceof Date ? value : new Date(value));
  DateTimeFormat.prototype.format = function (value) {
    const d = dateOf(value);
    if (isNaN(d.getTime())) throw new RangeError("Invalid time value");
    // With no date or time fields, Intl.DateTimeFormat shows the date alone.
    return formatDate(d, this.locale, this.options, !this.hasComponents);
  };
  DateTimeFormat.prototype.formatToParts = function (value) {
    const d = dateOf(value);
    const whole = this.format(d);
    const o = this.options;
    const fields = [];
    const want = (k) => hasOwn(o, k) || (!this.hasComponents && (k === "year" || k === "month" || k === "day"));
    const one = (opts) => formatDate(d, this.locale, { ...opts, ...(o.timeZone ? { timeZone: o.timeZone } : {}), ...(o.hour12 !== undefined ? { hour12: o.hour12 } : {}) }, false);
    if (want("weekday")) fields.push(["weekday", one({ weekday: o.weekday || "long" })]);
    if (want("month")) fields.push(["month", one({ month: o.month || "numeric", ...(o.month === "long" || o.month === "short" ? { day: "numeric" } : {}) }).replace(/[\s\d,.]+/g, (m) => (/^\D+$/.test(m) ? m : "")).trim()]);
    if (want("day")) fields.push(["day", String(o.day === "2-digit" ? String(d.getDate()).padStart(2, "0") : d.getDate())]);
    if (want("year")) fields.push(["year", one({ year: o.year || "numeric" })]);
    if (want("hour")) {
      const text = one({ hour: o.hour });
      fields.push(["hour", text.replace(/\D+/g, "")]);
      const period = text.replace(/[\d\s]+/g, "");
      if (period) fields.push(["dayPeriod", period]);
    }
    if (want("minute")) fields.push(["minute", String(d.getMinutes()).padStart(2, "0")]);
    if (want("second")) fields.push(["second", String(d.getSeconds()).padStart(2, "0")]);
    const claimed = [];
    for (let i = 0; i < fields.length; i++) {
      const [type, text] = fields[i];
      if (!text) continue;
      let from = 0;
      for (;;) {
        const at = whole.indexOf(text, from);
        if (at < 0) break;
        if (!claimed.some((c) => at < c[1] && at + text.length > c[0])) {
          claimed.push([at, at + text.length, type]);
          break;
        }
        from = at + 1;
      }
    }
    claimed.sort((a, b) => a[0] - b[0]);
    const parts = [];
    let at = 0;
    for (let i = 0; i < claimed.length; i++) {
      const c = claimed[i];
      if (c[0] > at) parts.push({ type: "literal", value: whole.slice(at, c[0]) });
      parts.push({ type: c[2], value: whole.slice(c[0], c[1]) });
      at = c[1];
    }
    if (at < whole.length) parts.push({ type: "literal", value: whole.slice(at) });
    return parts;
  };
  DateTimeFormat.prototype.formatRange = function (a, b) {
    return this.format(a) + " – " + this.format(b);
  };
  DateTimeFormat.prototype.resolvedOptions = function () {
    let timeZone = this.options.timeZone;
    if (!timeZone) {
      const offset = -new Date().getTimezoneOffset();
      timeZone = offset === 0 ? "UTC" : "Etc/GMT" + (offset > 0 ? "-" : "+") + Math.abs(Math.round(offset / 60));
    }
    return { locale: this.locale, calendar: "gregory", numberingSystem: "latn", timeZone, ...this.options };
  };
  DateTimeFormat.supportedLocalesOf = NumberFormat.supportedLocalesOf;

  // ---------------------------------------------------------------- plurals, relative times, lists, collation

  class PluralRules {
    constructor(locales, options) {
      this.locale = localeOf(locales);
      this.type = (options && options.type) || "cardinal";
    }
  }
  PluralRules.prototype.select = function (n) {
    const x = Math.abs(Number(n));
    const l = lang(this.locale);
    if (this.type === "ordinal") {
      if (l !== "en") return "other";
      const ten = x % 10;
      const hundred = x % 100;
      if (ten === 1 && hundred !== 11) return "one";
      if (ten === 2 && hundred !== 12) return "two";
      if (ten === 3 && hundred !== 13) return "few";
      return "other";
    }
    if (l === "ja" || l === "zh" || l === "ko" || l === "th" || l === "id" || l === "vi") return "other";
    if (l === "fr" || l === "pt") return x < 2 ? "one" : "other";
    if (l === "ru" || l === "uk" || l === "pl") {
      if (x !== Math.floor(x)) return "other";
      const ten = x % 10;
      const hundred = x % 100;
      if (ten === 1 && hundred !== 11) return l === "pl" && x !== 1 ? "many" : "one";
      if (ten >= 2 && ten <= 4 && (hundred < 12 || hundred > 14)) return "few";
      return "many";
    }
    return x === 1 ? "one" : "other";
  };
  PluralRules.prototype.resolvedOptions = function () {
    return { locale: this.locale, type: this.type };
  };

  const REL_UNITS = { year: "year", years: "year", quarter: "quarter", quarters: "quarter", month: "month", months: "month", week: "week", weeks: "week", day: "day", days: "day", hour: "hour", hours: "hour", minute: "minute", minutes: "minute", second: "second", seconds: "second" };
  const REL_SHORT = { year: "yr.", quarter: "qtr.", month: "mo.", week: "wk.", day: "day", hour: "hr.", minute: "min.", second: "sec." };
  const REL_WORDS = { day: ["yesterday", "today", "tomorrow"], year: ["last year", "this year", "next year"], month: ["last month", "this month", "next month"], week: ["last week", "this week", "next week"], quarter: ["last quarter", "this quarter", "next quarter"], hour: [null, "this hour", null], minute: [null, "this minute", null], second: [null, "now", null] };

  class RelativeTimeFormat {
    constructor(locales, options) {
      this.locale = localeOf(locales);
      this.numeric = (options && options.numeric) || "always";
      this.style = (options && options.style) || "long";
    }
  }
  RelativeTimeFormat.prototype.format = function (value, unit) {
    const u = REL_UNITS[unit];
    if (!u) throw new RangeError("Invalid unit argument for format() '" + unit + "'");
    const n = Number(value);
    if (this.numeric === "auto" && (n === -1 || n === 0 || n === 1) && REL_WORDS[u] && REL_WORDS[u][n + 1]) return REL_WORDS[u][n + 1];
    const abs = Math.abs(n);
    const count = new NumberFormat(this.locale).format(abs);
    const word = this.style === "long" ? u + (abs === 1 ? "" : "s") : REL_SHORT[u] === "day" ? (abs === 1 ? "day" : "days") : REL_SHORT[u];
    return n < 0 || Object.is(n, -0) ? count + " " + word + " ago" : "in " + count + " " + word;
  };
  RelativeTimeFormat.prototype.formatToParts = function (value, unit) {
    return [{ type: "literal", value: this.format(value, unit) }];
  };
  RelativeTimeFormat.prototype.resolvedOptions = function () {
    return { locale: this.locale, numeric: this.numeric, style: this.style, numberingSystem: "latn" };
  };

  class ListFormat {
    constructor(locales, options) {
      this.locale = localeOf(locales);
      this.type = (options && options.type) || "conjunction";
      this.style = (options && options.style) || "long";
    }
  }
  ListFormat.prototype.format = function (list) {
    const items = Array.from(list || [], String);
    if (items.length === 0) return "";
    if (items.length === 1) return items[0];
    if (this.type === "unit") return items.join(this.style === "narrow" ? " " : ", ");
    const word = this.type === "disjunction" ? "or" : this.style === "long" ? "and" : "&";
    if (items.length === 2) return items[0] + " " + word + " " + items[1];
    return items.slice(0, -1).join(", ") + ", " + word + " " + items[items.length - 1];
  };
  ListFormat.prototype.formatToParts = function (list) {
    return [{ type: "literal", value: this.format(list) }];
  };

  class Collator {
    constructor(locales, options) {
      this.locale = localeOf(locales);
      const o = options || {};
      this.numeric = !!o.numeric;
      this.sensitivity = o.sensitivity || "variant";
      const self = this;
      this.compare = function (a, b) {
        return self.compareStrings(String(a), String(b));
      };
    }
  }
  const fold = (s, sensitivity) => {
    let t = s;
    if (sensitivity === "base" || sensitivity === "accent") t = t.toLowerCase();
    if (sensitivity === "base" && typeof t.normalize === "function") t = t.normalize("NFD").replace(/[̀-ͯ]/g, "");
    return t;
  };
  Collator.prototype.compareStrings = function (a, b) {
    const x = fold(a, this.sensitivity);
    const y = fold(b, this.sensitivity);
    if (this.numeric) {
      const re = /(\d+)|(\D+)/g;
      const xs = x.match(re) || [];
      const ys = y.match(re) || [];
      for (let i = 0; i < Math.min(xs.length, ys.length); i++) {
        const p = xs[i];
        const q = ys[i];
        if (/^\d/.test(p) && /^\d/.test(q)) {
          const d = Number(p) - Number(q);
          if (d !== 0) return d < 0 ? -1 : 1;
        } else {
          const c = p.localeCompare(q);
          if (c !== 0) return c < 0 ? -1 : 1;
        }
      }
      return xs.length === ys.length ? 0 : xs.length < ys.length ? -1 : 1;
    }
    const c = x.localeCompare(y);
    return c < 0 ? -1 : c > 0 ? 1 : 0;
  };
  Collator.prototype.resolvedOptions = function () {
    return { locale: this.locale, numeric: this.numeric, sensitivity: this.sensitivity, usage: "sort" };
  };

  const intl = {
    NumberFormat,
    DateTimeFormat,
    PluralRules,
    RelativeTimeFormat,
    ListFormat,
    Collator,
    getCanonicalLocales: (locales) => (Array.isArray(locales) ? locales.slice() : locales ? [String(locales)] : []),
    supportedValuesOf: () => [],
  };

  // The VM's own Number#toLocaleString ignores its arguments; Date's take them but throw on a time zone it can't resolve.
  Number.prototype.toLocaleString = function (locales, options) {
    if (locales === undefined && options === undefined) return nativeNumberString.call(this);
    return new NumberFormat(locales, options).format(Number(this));
  };
  Date.prototype.toLocaleString = function (locales, options) {
    return formatDate(this, locales, options, false);
  };
  Date.prototype.toLocaleDateString = function (locales, options) {
    return formatDate(this, locales, options, true);
  };
  Date.prototype.toLocaleTimeString = function (locales, options) {
    return formatDate(this, locales, options, "time");
  };
  return intl;
})();
