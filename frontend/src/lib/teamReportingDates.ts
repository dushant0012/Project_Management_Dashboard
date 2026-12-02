export function teamDay(date: Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

export function shiftTeamDay(day: string, amount: number) {
  const [year, month, date] = day.split("-").map(Number);
  return teamDay(new Date(year, month - 1, date + amount));
}

export function currentTeamWeek(now = new Date()) {
  const date = new Date(now);
  date.setDate(date.getDate() - (date.getDay() + 6) % 7);
  return teamDay(date);
}
