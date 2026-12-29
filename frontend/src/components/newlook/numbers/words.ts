// "1 day", "46 days"
export const days = (count: number) => `${count} ${count === 1 ? 'day' : 'days'}`;

// "December"
export const monthName = (date: string) => new Date(`${date}T00:00:00`).toLocaleDateString('en-US', { month: 'long' });
