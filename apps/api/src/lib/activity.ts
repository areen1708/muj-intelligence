import { db } from "./db.ts";
/** Calendar day in India, where the students are; UTC would break streaks after 18:30. */
export const day = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(d);
export const studied = async (userId: string) => { await db.studyDay.createMany({ data: [{ userId, day: day() }], skipDuplicates: true }); };
export async function streak(userId: string) {
  const days = new Set((await db.studyDay.findMany({ where: { userId }, orderBy: { day: "desc" }, take: 400 })).map((d) => d.day));
  let n = 0, t = Date.now(); if (!days.has(day(new Date(t)))) t -= 864e5; // today still counts as open
  while (days.has(day(new Date(t)))) { n++; t -= 864e5; }
  return { days: n, studiedToday: days.has(day()) };
}
