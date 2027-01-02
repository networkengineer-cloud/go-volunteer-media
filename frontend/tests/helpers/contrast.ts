import { type Locator } from '@playwright/test';

/**
 * How well an element's text stands out from what is behind it, as in WCAG: from 1
 * (can't be seen) to 21. Normal text needs 4.5. Waits for color transitions first,
 * which would otherwise be measured halfway. Pictures and gradients aren't counted.
 */
export async function contrast(element: Locator): Promise<number> {
  return element.evaluate(async (target) => {
    await Promise.allSettled(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished));
    if (!target.isConnected) throw new Error('The page replaced the element while it was measured');

    type Color = [number, number, number, number];
    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const parse = (css: string): Color => {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = css;
      canvas.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const over = (top: Color, below: Color): Color =>
      [0, 1, 2].map((i) => top[i] * top[3] + below[i] * (1 - top[3])).concat(1) as Color;
    const luminance = (color: Color) => {
      const [r, g, b] = color.slice(0, 3).map((part) => {
        const value = part / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };

    const layers: Color[] = [];
    for (let at: Element | null = target; at; at = at.parentElement) layers.unshift(parse(getComputedStyle(at).backgroundColor));
    const background = layers.reduce((below, top) => over(top, below), [255, 255, 255, 1] as Color);
    // What the text is really painted with: it can differ from `color`.
    const text = over(parse(getComputedStyle(target).webkitTextFillColor), background);
    const [light, dark] = [luminance(text), luminance(background)].sort((a, b) => b - a);
    return (light + 0.05) / (dark + 0.05);
  });
}
