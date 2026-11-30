// The copy a value crosses between the UI and the services as: a structured clone, with a fast
// path for plain objects, arrays, bytes and dates. Neither side ever holds the other's objects.

function fastClone(value: unknown, depth: number): unknown {
  if (value === undefined || value === null || typeof value !== "object") return value;
  if (depth > 32) return structuredClone(value);
  if (Array.isArray(value)) {
    const out = new Array(value.length);
    for (let i = 0; i < value.length; i++) out[i] = fastClone(value[i], depth + 1);
    return out;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto === Object.prototype || proto === null) {
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = proto === null ? Object.create(null) : {};
    for (const k in src) out[k] = fastClone(src[k], depth + 1);
    return out;
  }
  if (value instanceof Uint8Array) {
    return Buffer.isBuffer(value) ? Buffer.from(value) : value.slice();
  }
  if (value instanceof Date) return new Date(value.getTime());
  return structuredClone(value);
}

export const clone = <T>(value: T): T => fastClone(value, 0) as T;
