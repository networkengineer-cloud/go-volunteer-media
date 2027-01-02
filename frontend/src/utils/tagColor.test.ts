import { describe, expect, it } from 'vitest';
import { filledTag } from './tagColor';

describe('filledTag', () => {
  it.each(['#006b54', '#1d4ed8', '#000000', '#6b7280', '#036'])('has white text on the dark %s', (color) => {
    expect(filledTag(color)).toEqual({ backgroundColor: color, borderColor: color, color: '#fff' });
  });

  // Among them the colors of the tags that every group starts with.
  it.each(['#22c55e', '#ef4444', '#3b82f6', '#f97316', '#06b6d4', '#FFFFFF', '#fc0'])('has black text on the light %s', (color) => {
    expect(filledTag(color)).toEqual({ backgroundColor: color, borderColor: color, color: '#000' });
  });

  it('keeps white text on a color that it can\'t read', () => {
    expect(filledTag('teal')).toEqual({ backgroundColor: 'teal', borderColor: 'teal', color: '#fff' });
  });
});
