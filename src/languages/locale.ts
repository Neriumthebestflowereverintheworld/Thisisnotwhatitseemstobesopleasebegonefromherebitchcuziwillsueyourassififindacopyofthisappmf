export const SUPPORTED_LOCALES = ["en"] as const;

export type Locale = (typeof SUPPORTED_LOCALES)[number];

export function getStoredLocale(): Locale {
  return "en";
}

export function storeLocale(locale: Locale): void {
  void locale;
}

export function getBrowserLocale(): Locale {
  return "en";
}
