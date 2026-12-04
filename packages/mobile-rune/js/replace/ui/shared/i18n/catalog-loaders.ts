// Native apps have no module server. Each translation sits beside the active (baked or
// signed OTA) bundle and is read only when selected. English is already in the entry point.
import { DEFAULT_LOCALE, SUPPORTED_LOCALES, type Locale } from "@stella/contracts/locales";
import type { Catalog } from "@/shared/i18n/catalogs";

export const loaderForLocale = (locale: Locale) => {
  if (locale === DEFAULT_LOCALE || !SUPPORTED_LOCALES.includes(locale)) return undefined;
  return async (): Promise<{ default: Catalog }> => {
    const source = __native.readText(`${__native.env.bundle ?? __native.env.resources}/assets/locale-${locale}.json`);
    if (!source) throw new Error(`Missing translation: ${locale}`);
    return { default: JSON.parse(source) as Catalog };
  };
};
