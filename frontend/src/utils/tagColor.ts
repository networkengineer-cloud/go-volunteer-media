/** The part of WCAG's contrast formula that a color has: 0 is black, 1 is white. */
function luminance(hex: string): number {
  const [r, g, b] = [0, 2, 4].map((at) => {
    const part = parseInt(hex.slice(at, at + 2), 16) / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * The colors of a tag that is filled with its own color. People choose that color, so
 * the text is white where that can be read (4.5:1) and black everywhere else.
 */
export function filledTag(color: string): { backgroundColor: string; borderColor: string; color: string } {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(color);
  const hex = short ? short.slice(1).map((digit) => digit + digit).join('') : /^#([0-9a-f]{6})$/i.exec(color)?.[1];
  const isWhiteReadable = !hex || 1.05 / (luminance(hex) + 0.05) >= 4.5;
  return { backgroundColor: color, borderColor: color, color: isWhiteReadable ? '#fff' : '#000' };
}
