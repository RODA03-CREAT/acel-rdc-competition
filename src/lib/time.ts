export function localDateTimeInZone(value: string, timeZone: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) throw new Error("Saisissez une date et une heure valides.");
  const target = match.slice(1).map(Number);
  const targetUtc = Date.UTC(target[0], target[1] - 1, target[2], target[3], target[4]);
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  let guess = targetUtc;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(guess)).map((part) => [part.type, Number(part.value)]));
    const shownUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    const adjustment = targetUtc - shownUtc;
    guess += adjustment;
    if (adjustment === 0) break;
  }
  const check = Object.fromEntries(formatter.formatToParts(new Date(guess)).map((part) => [part.type, Number(part.value)]));
  if (check.year !== target[0] || check.month !== target[1] || check.day !== target[2]
    || check.hour !== target[3] || check.minute !== target[4]) {
    throw new Error("Cette heure locale n’existe pas dans le fuseau choisi.");
  }
  return new Date(guess).toISOString();
}

export function dateTimeInZone(value: string, timeZone: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
  return `${parts.replace(" ", "T")}`;
}
