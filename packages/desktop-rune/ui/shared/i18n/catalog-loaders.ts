import type { Locale } from "@stella/contracts/locales";
import type { Catalog } from "./catalogs";

const LAZY_LOADERS = import.meta.glob<{ default: Catalog }>(
  "./locales/*.json",
);

export const loaderForLocale = (locale: Locale) =>
  LAZY_LOADERS[`./locales/${locale}.json`];
