// Flow says when an account's credits refill in the PC's own time, in English: "11:21 AM" (daily, while credits
// remain) or "Dec 1 at 3:49 PM" (a date, once they ran out). This turns that into an exact moment (ISO), so the
// dashboard can show it in the viewer's own Indonesian time zone (WIB/WITA/WIT), on a 24-hour clock.
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
function clock(text) {
  const match = /(\d{1,2}):(\d{2})\s?(AM|PM)/i.exec(text ?? "");
  if (!match) return undefined;
  let hour = Number(match[1]) % 12;
  if (/pm/i.test(match[3])) hour += 12;
  return { hour, minute: Number(match[2]) };
}
export function refreshAtOf(refresh, kind, now = new Date()) {
  const time = clock(refresh);
  if (!time) return null;
  const at = new Date(now);
  at.setSeconds(0, 0);
  at.setHours(time.hour, time.minute);
  if (kind === "date") {
    const day = /([A-Za-z]{3})\s+(\d{1,2})/.exec(refresh);
    const month = day ? MONTHS.indexOf(day[1].toLowerCase()) : -1;
    if (month < 0) return null;
    at.setMonth(month, Number(day[2]));
    // "Dec 1" seen in late December means next year's.
    if (at.getTime() < now.getTime() - 24 * 3600_000) at.setFullYear(at.getFullYear() + 1);
    return at.toISOString();
  }
  // Daily: the next time that clock comes round.
  if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
  return at.toISOString();
}
