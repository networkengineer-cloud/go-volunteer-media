import { type Locator, type Page } from '@playwright/test';

interface Measured { text: string; contrast: number }

/** Measures an element's text, or with `everything` all text that can be seen in it. */
async function measure(root: Element, everything: boolean): Promise<Measured[]> {
  await Promise.allSettled(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished));
  if (!root.isConnected) throw new Error('The page replaced the element while it was measured');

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
  const withParents = (element: Element) => {
    const all: Element[] = [];
    for (let at: Element | null = element; at; at = at.parentElement) all.unshift(at);
    return all;
  };
  const contrast = (target: Element) => {
    const layers = withParents(target).map((at) => parse(getComputedStyle(at).backgroundColor));
    const background = layers.reduce((below, top) => over(top, below), [255, 255, 255, 1] as Color);
    // What the text is really painted with: it can differ from `color`.
    const text = over(parse(getComputedStyle(target).webkitTextFillColor), background);
    const [light, dark] = [luminance(text), luminance(background)].sort((a, b) => b - a);
    return (light + 0.05) / (dark + 0.05);
  };
  const isMeasurable = (element: Element) =>
    [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && /[\p{L}\p{N}]/u.test(node.textContent!))
    && element.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    && !element.closest(':disabled, option')
    && withParents(element).every((at) => at.matches('select') || getComputedStyle(at).backgroundImage === 'none');

  const elements = everything ? [...root.querySelectorAll('*')].filter(isMeasurable) : [root];
  return elements.map((element) => ({
    text: `${element.tagName.toLowerCase()}.${element.getAttribute('class') ?? ''} "${element.textContent!.trim().slice(0, 40)}"`,
    contrast: contrast(element),
  }));
}

/** The contrast that normal text needs. */
export const READABLE = 4.5;

/**
 * How well an element's text stands out from what is behind it, as in WCAG: from 1
 * (can't be seen) to 21. Waits for color transitions first, which would otherwise be
 * measured halfway. Pictures and gradients aren't counted.
 */
export const contrast = async (element: Locator): Promise<number> => (await element.evaluate(measure, false))[0].contrast;

/**
 * All text on the page that is hard to read, each with its contrast. Leaves out what is
 * disabled, and text on a picture or a gradient, which can't be measured this way.
 */
export const hardToRead = async (page: Page): Promise<string[]> =>
  (await page.locator('body').evaluate(measure, true))
    .filter((measured) => measured.contrast < READABLE)
    .map(({ text, contrast: value }) => `${value.toFixed(2)} ${text}`);
