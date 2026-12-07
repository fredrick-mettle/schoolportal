export function formatGhs(amount: number | string) {
  const value = typeof amount === "string" ? Number(amount) : amount;
  return new Intl.NumberFormat("en-GH", {
    style: "currency",
    currency: "GHS",
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(value) ? value : 0).replace("GHS", "GH₵");
}

export function formatGhanaDate(value: Date | string, options?: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Accra",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    ...options,
  }).format(typeof value === "string" ? new Date(value) : value);
}

/** Date plus 24-hour clock time in Ghana, for logs where the hour matters. */
export function formatGhanaDateTime(value: Date | string, options?: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Accra",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    ...options,
  }).format(typeof value === "string" ? new Date(value) : value);
}

/** "3 hours ago" / "yesterday" / the Ghana date, for log and feed rows. */
export function formatGhanaRelative(value: Date | string, now = new Date()) {
  const date = typeof value === "string" ? new Date(value) : value;
  const seconds = Math.round((now.getTime() - date.getTime()) / 1000);
  if (Number.isNaN(seconds)) return formatGhanaDate(date);
  if (seconds < 60) return "just now";
  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ["minute", 60],
    ["hour", 3600],
    ["day", 86400],
  ];
  for (const [unit, size] of units) {
    if (Math.abs(seconds) < size * (unit === "minute" ? 60 : unit === "hour" ? 24 : 7)) {
      return new Intl.RelativeTimeFormat("en-GB", { numeric: "auto" }).format(-Math.round(seconds / size), unit);
    }
  }
  return formatGhanaDate(date);
}

export function accraDateKey(value = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Accra",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(value);
}

export function dateOnlyUtc(key: string) {
  return new Date(`${key}T00:00:00.000Z`);
}

export function dayKeysEndingAt(endKey: string, count: number) {
  const end = new Date(`${endKey}T00:00:00.000Z`);
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(end);
    date.setUTCDate(end.getUTCDate() - (count - index - 1));
    return date.toISOString().slice(0, 10);
  });
}
