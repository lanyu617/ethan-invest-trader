// Shared by the browser's trading plan and the Node quote parser.
const zone = 'America/New_York';
const nyDate = new Intl.DateTimeFormat('sv-SE', { timeZone: zone });
const nyHour = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' });

export function newYorkDay(ms) {
  return nyDate.format(ms);
}

// US clock changes happen on Sundays. On an equity trading day UTC noon
// and the regular session always use the same New York offset.
export function marketTime(day, hour, minute = 0) {
  const noon = Date.parse(day + 'T12:00:00Z');
  return new Date(noon + (hour - Number(nyHour.format(noon))) * 3600000 + minute * 60000).toISOString();
}

// Short sessions on trading days, per the NYSE / Nasdaq equity calendars.
// https://www.nasdaq.com/market-activity/stock-market-holiday-schedule
export function earlyClose(day) {
  const monthDay = day.slice(5);
  if (monthDay === '07-03' || monthDay === '12-24') {
    const dow = new Date(day).getUTCDay();
    return dow >= 1 && dow <= 4;
  }
  // Friday following the fourth Thursday in November.
  return monthDay >= '11-23' && monthDay <= '11-29' && new Date(day).getUTCDay() === 5;
}
