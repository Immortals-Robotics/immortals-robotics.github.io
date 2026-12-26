/** The letters after a number: 1 → "st", 2 → "nd", 11 → "th" */
export function ordinalSuffix(n: number) {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  return (!teen && ['th', 'st', 'nd', 'rd'][n % 10]) || 'th';
}
