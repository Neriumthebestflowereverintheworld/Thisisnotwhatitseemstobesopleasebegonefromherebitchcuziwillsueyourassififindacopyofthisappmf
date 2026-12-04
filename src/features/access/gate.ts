/**
 * Client-side access gate: mirrors the server's edge block using signals a
 * client can inspect itself — system timezone, system language and OS region
 * — on top of the API's country/ASN verdicts (surfaced as 403s the app turns
 * into the same blocked screen).
 *
 * Signals are spoofable; this is one layer of several (the edge check in
 * api-worker/src/geo.ts is the authoritative one).
 */

export type BlockedReason = "region" | "vpn";

export interface AccessVerdict {
  blocked: boolean;
  reason?: BlockedReason;
  detail?: string;
}

export interface ClientSignals {
  timeZone?: string;
  /** BCP-47 tags from the OS, best first: "en-US", "ru-RU", … */
  languages?: readonly string[];
}

/** IANA zones that are Russian/Belarusian territory (observers included). */
export const BLOCKED_TIMEZONES: ReadonlySet<string> = new Set([
  // Russia
  "Europe/Kaliningrad", "Europe/Moscow", "Europe/Simferopol", "Europe/Kirov",
  "Europe/Volgograd", "Europe/Astrakhan", "Europe/Saratov", "Europe/Ulyanovsk",
  "Europe/Samara", "Asia/Yekaterinburg", "Europe/Ufa", "Asia/Chelyabinsk",
  "Asia/Omsk", "Asia/Barnaul", "Asia/Novosibirsk", "Asia/Tomsk",
  "Asia/Novokuznetsk", "Asia/Krasnoyarsk", "Asia/Irkutsk", "Asia/Ust-Nera",
  "Asia/Yakutsk", "Asia/Chita", "Asia/Srednekolymsk", "Asia/Vladivostok",
  "Asia/Magadan", "Asia/Sakhalin", "Asia/Srednekolymsk", "Asia/Kamchatka",
  "Asia/Anadyr",
  // Belarus
  "Europe/Minsk",
]);

/** Primary language subtags treated as the region's own. */
export const BLOCKED_LANGUAGES: ReadonlySet<string> = new Set(["ru", "be"]);

/** Region suffixes (ISO country) treated as the region's own. */
export const BLOCKED_REGIONS: ReadonlySet<string> = new Set(["RU", "BY"]);

export function collectClientSignals(): ClientSignals {
  if (typeof Intl === "undefined") return {};
  let timeZone: string | undefined;
  let languages: readonly string[] | undefined;
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? undefined;
  } catch {
    /* no-op */
  }
  try {
    languages = typeof navigator !== "undefined" ? navigator.languages : undefined;
  } catch {
    /* no-op */
  }
  return { timeZone, languages };
}

function regionOf(tag: string): string | undefined {
  try {
    const region = new Intl.Locale(tag).region;
    return region ? region.toUpperCase() : undefined;
  } catch {
    const match = tag.match(/[-_]([A-Za-z]{2})\b/);
    return match ? match[1].toUpperCase() : undefined;
  }
}

/**
 * Order of evidence: timezone first (hardest to fake casually), then
 * language, then region suffix.
 */
export function evaluateClientAccess(signals: ClientSignals): AccessVerdict {
  const { timeZone, languages } = signals;

  if (timeZone && BLOCKED_TIMEZONES.has(timeZone)) {
    return { blocked: true, reason: "region", detail: timeZone };
  }

  for (const tag of languages ?? []) {
    if (!tag) continue;
    const primary = tag.toLowerCase().split("-")[0];
    if (BLOCKED_LANGUAGES.has(primary)) {
      return { blocked: true, reason: "region", detail: tag };
    }
    const region = regionOf(tag);
    if (region && BLOCKED_REGIONS.has(region)) {
      return { blocked: true, reason: "region", detail: tag };
    }
  }

  return { blocked: false };
}

/** Server verdicts arrive as these codes on 403 responses. */
export function isServerBlockCode(code: unknown): code is BlockedReason {
  return code === "region_blocked" || code === "vpn_blocked";
}

/** Maps a server code to the client verdict shape. */
export function serverBlockVerdict(code: "region_blocked" | "vpn_blocked"): AccessVerdict {
  return { blocked: true, reason: code === "region_blocked" ? "region" : "vpn" };
}
