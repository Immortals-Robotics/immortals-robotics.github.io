/** 1 → "1st", 2 → "2nd", 11 → "11th" */
export function ordinal(n: number) {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  return n + ((!teen && ['th', 'st', 'nd', 'rd'][n % 10]) || 'th');
}
