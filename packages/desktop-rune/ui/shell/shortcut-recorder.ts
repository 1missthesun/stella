import type { KeyEvent } from "../../host/rune-jsx/props";

// Records a global-shortcut accelerator ("Control+Shift+K") from the next chord pressed. The
// engine reports only chords an element declares (engine/src/keys.rs), so the recorder is a
// focused element that declares every chord an accelerator can name. Being focused, it takes keys
// before a dialog around it (whose modal would close on Escape) or the window's own chords.

const mac = process.platform === "darwin";

const LETTERS = "abcdefghijklmnopqrstuvwxyz".split("");
const DIGITS = "0123456789".split("");
const PUNCTUATION = ["-", "=", "[", "]", "\\", ";", "'", ",", ".", "/", "`"];
/** US layout: the character Shift types on each key, back to the key. */
const SHIFTED: Record<string, string> = {
  "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0",
  _: "-", "+": "=", "{": "[", "}": "]", "|": "\\", ":": ";", "\"": "'", "<": ",", ">": ".", "?": "/", "~": "`",
};
/** US layout on macOS: the character Option types on each key (dead keys aside), back to the key. */
const OPTION: Record<string, string> = mac
  ? {
      å: "a", "∫": "b", ç: "c", "∂": "d", ƒ: "f", "©": "g", "˙": "h", "∆": "j", "˚": "k", "¬": "l", µ: "m",
      ø: "o", π: "p", œ: "q", "®": "r", ß: "s", "†": "t", "√": "v", "∑": "w", "≈": "x", "¥": "y", Ω: "z",
      "¡": "1", "™": "2", "£": "3", "¢": "4", "∞": "5", "§": "6", "¶": "7", "•": "8", ª: "9", º: "0",
      "–": "-", "≠": "=", "“": "[", "‘": "]", "«": "\\", "…": ";", æ: "'", "≤": ",", "≥": ".", "÷": "/",
      " ": "Space",
    }
  : {};
const NAMED: Record<string, string> = {
  " ": "Space", Enter: "Enter", Tab: "Tab", Backspace: "Backspace", Delete: "Delete", Insert: "Insert",
  Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown",
  ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
};
const FUNCTION_KEYS = Array.from({ length: 24 }, (_, i) => `F${i + 1}`);

/** Chord names (engine/src/keys.rs) for every key an accelerator can name, as the engine reports them. */
const KEY_CHORDS = [
  ...LETTERS, ...DIGITS, ...PUNCTUATION, ...Object.keys(SHIFTED), ...Object.keys(OPTION),
  "space", "Enter", "Tab", "Backspace", "Delete", "Insert", "Home", "End", "PageUp", "PageDown",
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", ...FUNCTION_KEYS,
];

// `mod` is ⌘ on macOS and Ctrl elsewhere; Control is its own modifier only on macOS. The engine
// leaves the logo key out of chords, so Super+K arrives as K with `mods.meta`.
const MODIFIERS = mac ? ["mod", "ctrl", "alt", "shift"] : ["mod", "alt", "shift"];
const MODIFIER_SETS = Array.from({ length: 1 << MODIFIERS.length }, (_, bits) => MODIFIERS.filter((_, i) => bits & (1 << i)));

let recordable: string[] | undefined;
const recordableChords = () =>
  (recordable ??= ["Escape", ...MODIFIER_SETS.flatMap((mods) => KEY_CHORDS.map((key) => [...mods, key].join("+")))]);

/** The key part of an accelerator for the key `e` names, or null for one an accelerator can't name. */
function acceleratorKey(e: KeyEvent): string | null {
  const key = e.key;
  if (NAMED[key]) return NAMED[key];
  if (/^F\d{1,2}$/.test(key)) return key;
  if (key.length !== 1) return null;
  if (/^[a-z]$/i.test(key)) return key.toUpperCase();
  if (/^\d$/.test(key) || PUNCTUATION.includes(key)) return key;
  if (SHIFTED[key] && e.mods.shift) return SHIFTED[key];
  if (OPTION[key] && e.mods.alt) return OPTION[key].length === 1 ? OPTION[key].toUpperCase() : OPTION[key];
  return null;
}

/**
 * Electron-style accelerator for a reported chord, as Settings → Shortcuts saves it. Only a
 * function key stands alone or with just Shift: any other key bound globally without Ctrl, Alt or
 * ⌘ would take that key from typing everywhere.
 */
export function keyEventToAccelerator(e: KeyEvent): string | null {
  const key = acceleratorKey(e);
  if (!key) return null;
  const { mods } = e;
  const control = mac ? mods.ctrl : mods.ctrl || mods.mod;
  const command = mac ? mods.mod || mods.meta : mods.meta;
  if (!control && !command && !mods.alt && !/^F\d/.test(key)) return null;
  const parts: string[] = [];
  if (control) parts.push("Control");
  if (mods.alt) parts.push("Alt");
  if (mods.shift) parts.push("Shift");
  if (command) parts.push("Command");
  parts.push(key);
  return parts.join("+");
}

export type ShortcutRecorderProps = {
  focusable: true;
  autoFocus: true;
  keys: string[];
  onKey: (e: KeyEvent) => void;
  onFocus: (focused: boolean) => void;
};

/**
 * Props for the element that records: it takes focus when it mounts and every key while focused.
 * Escape calls `onCancel`, as does focus leaving it (a click elsewhere); a chord a shortcut can be
 * (`keyEventToAccelerator`) calls `onRecord`; any other key is swallowed until one of those comes.
 * `modifierTap` also records that modifier pressed and released alone (dictation's ⌥ tap on
 * macOS): the engine reports a lone modifier named in `keys` as a tap, on its release.
 */
export function shortcutRecorderProps(
  onRecord: (accelerator: string) => void,
  onCancel: () => void,
  options: { modifierTap?: "Alt" } = {},
): ShortcutRecorderProps {
  const tap = options.modifierTap;
  return {
    focusable: true,
    autoFocus: true,
    keys: tap ? [...recordableChords(), tap] : recordableChords(),
    onKey: (e) => {
      if (e.key === "Escape" && !e.mods.mod && !e.mods.alt && !e.mods.shift && !e.mods.ctrl) {
        onCancel();
        return;
      }
      if (tap && e.chord === tap) {
        onRecord(tap);
        return;
      }
      const accelerator = keyEventToAccelerator(e);
      if (accelerator) onRecord(accelerator);
    },
    onFocus: (focused) => {
      if (!focused) onCancel();
    },
  };
}
