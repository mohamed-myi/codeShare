import { expect, type Locator } from "@playwright/test";

// CSSOM can serialize color-mix as color(srgb ...), and minified tokens as hex.
export function channels(color: string): number[] {
  const value = color.trim();
  if (value.startsWith("#")) {
    const hex = value.length < 6 ? value.slice(1).replace(/./g, "$&$&") : value.slice(1);
    const [r, g, b, a = 255] = hex.match(/../g)?.map((v) => Number.parseInt(v, 16)) ?? [];
    return [r, g, b, a / 255];
  }
  const match = value.match(/^(rgba?|color\(srgb)\(?([\d., /]+)\)$/);
  if (!match) throw Error(`Unexpected CSS color ${value}`);
  const [r, g, b, a = 1] = match[2]
    .trim()
    .split(/[, /]+/)
    .map(Number);
  return match[1] === "color(srgb" ? [r * 255, g * 255, b * 255, a] : [r, g, b, a];
}

export function checkColor(actual: string, expected: string) {
  const want = channels(expected);
  for (const [i, v] of channels(actual).entries())
    expect(Math.abs(v - want[i]), `${actual} vs ${expected}`).toBeLessThanOrEqual(
      i === 3 ? 1 / 255 : 1,
    );
}

export async function expectColor(locator: Locator, property: string, expected: string) {
  await expect(locator).toBeVisible();
  await expect(async () =>
    checkColor(
      await locator.evaluate((el, prop) => getComputedStyle(el).getPropertyValue(prop), property),
      expected,
    ),
  ).toPass({ timeout: 3000 });
}
