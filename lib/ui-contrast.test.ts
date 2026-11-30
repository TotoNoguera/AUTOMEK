import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

// En la revisión visual de RC1 el botón principal medía 2,77:1 (texto blanco sobre brand-500).
describe("contraste del botón principal", () => {
  const { colors } = createRequire(import.meta.url)("../tailwind.config.js").theme.extend;
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const onWhite = (hex: string) => 1.05 / (luminance(hex) + 0.05);
  const button = readFileSync(new URL("../components/ui/Button.tsx", import.meta.url), "utf8");
  const primary = /primary:\s*"([^"]+)"/.exec(button)![1];

  for (const pattern of [/(?:^| )bg-brand-(\d+)/, /hover:bg-brand-(\d+)/]) {
    it(`texto blanco legible (4,5:1) en ${pattern.source.includes("hover") ? "el estado al pasar el cursor" : "el estado normal"}`, () => {
      const shade = pattern.exec(primary)![1];
      expect(onWhite(colors.brand[shade])).toBeGreaterThanOrEqual(4.5);
    });
  }
});
