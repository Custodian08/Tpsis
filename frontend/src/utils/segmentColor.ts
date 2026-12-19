const COLORS = ['#087f75', '#486bb0', '#9d5929', '#7453a4', '#316e97', '#9a476d', '#527937', '#526477'];

export function segmentColor(pattern: string): string {
  let index = 0;
  for (const digit of pattern) {
    index = (index * 31 + digit.charCodeAt(0)) % COLORS.length;
  }
  return COLORS[index];
}
