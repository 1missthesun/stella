// A local lint rule for ui/**: corner radii, text sizes and colours come from the theme
// (radius.*, fontSize.* / look(), t.c.* / fixed.* / brand.*), not literals. ui/theme, ui/kit,
// ui/looks and ui/gallery define those tokens and are left out in eslint.config.js.

const HEX = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/** Rune's text-drawing elements: their `size` is a text size. */
const TEXT_ELEMENTS = new Set(["text", "input"]);

const numberOf = (node) => {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "number") return node.value;
  if (node.type === "UnaryExpression" && node.operator === "-" && node.argument.type === "Literal" && typeof node.argument.value === "number") return -node.argument.value;
  return null;
};

const keyName = (prop) => (prop.key && (prop.key.type === "Identifier" ? prop.key.name : prop.key.type === "Literal" ? String(prop.key.value) : null)) || null;

/** An object literal's own keys, to tell a text look (`size` beside `weight` / `lineHeight`) and a gradient (`stops`) from other objects. */
const siblingKeys = (objectNode) => new Set(objectNode.properties.filter((p) => p.type === "Property").map(keyName).filter(Boolean));

export default {
  rules: {
    "theme-tokens": {
      meta: {
        type: "problem",
        docs: { description: "Radii, text sizes and colours in ui/** come from theme tokens, not literals." },
        messages: {
          radius: "Use a radius token (radius.xs … radius.full) instead of {{value}}.",
          size: "Use a fontSize token (or look()) instead of the text size {{value}}.",
          hex: "Use a theme colour (t.c.*, fixed.*, brand.*) instead of {{value}}.",
        },
        schema: [],
      },
      create(context) {
        const checkHex = (node, value) => {
          if (typeof value === "string" && HEX.test(value)) context.report({ node, messageId: "hex", data: { value } });
        };
        return {
          Literal(node) {
            checkHex(node, node.value);
          },
          TemplateLiteral(node) {
            if (node.expressions.length === 0) checkHex(node, node.quasis[0]?.value.cooked);
          },
          JSXAttribute(node) {
            const name = node.name && node.name.type === "JSXIdentifier" ? node.name.name : null;
            if (name !== "radius" && name !== "size") return;
            const element = node.parent && node.parent.name && node.parent.name.type === "JSXIdentifier" ? node.parent.name.name : null;
            // Rune elements are lowercase; a component's `size` (an icon's, a button's) is its own prop.
            if (!element || element[0] !== element[0].toLowerCase()) return;
            if (name === "size" && !TEXT_ELEMENTS.has(element)) return;
            const expr = node.value && node.value.type === "JSXExpressionContainer" ? node.value.expression : node.value;
            const value = numberOf(expr);
            if (value === null || value === 0) return;
            context.report({ node, messageId: name, data: { value: String(value) } });
          },
          Property(node) {
            if (node.parent.type !== "ObjectExpression") return;
            const key = keyName(node);
            if (key !== "radius" && key !== "size") return;
            const value = numberOf(node.value);
            if (value === null || value === 0) return;
            const keys = siblingKeys(node.parent);
            if (key === "radius") {
              // A radial gradient's reach, not a corner.
              if (keys.has("stops") || keys.has("center")) return;
              context.report({ node, messageId: "radius", data: { value: String(value) } });
              return;
            }
            // `size` is a text size only in a text look (beside its weight or line height).
            if (keys.has("weight") || keys.has("lineHeight")) context.report({ node, messageId: "size", data: { value: String(value) } });
          },
        };
      },
    },
  },
};