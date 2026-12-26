// The five session ratings, by the number the API stores.
export const RATINGS: Record<number, { label: string; tone: 'good' | 'okay' | 'poor' }> = {
  1: { label: 'Poor', tone: 'poor' },
  2: { label: 'Fair', tone: 'okay' },
  3: { label: 'Okay', tone: 'okay' },
  4: { label: 'Good', tone: 'good' },
  5: { label: 'Great', tone: 'good' },
};
