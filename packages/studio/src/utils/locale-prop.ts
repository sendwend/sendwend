import type { Props, TemplateEntry } from './template-content';

export interface LocaleProp {
  /** The languages the template is written in, in the order its schema lists them. */
  values: string[];
  /** The template picks one itself when it is not given. */
  optional: boolean;
}

/** The parts of a zod definition read here; templates allow enums and literals, plain or optional. */
interface Def {
  type: string;
  shape?: Record<string, { _zod: { def: Def } }>;
  innerType?: { _zod: { def: Def } };
  entries?: Record<string, unknown>;
  values?: unknown[];
}

/**
 * A template's `locale` prop, when its schema says which languages there are. A plain string says
 * nothing of them, so there is nothing to choose from.
 */
export function localePropOf(entry: TemplateEntry['entry']): LocaleProp | undefined {
  const { shape = {} } = (entry.props as unknown as { _zod: { def: Def } })._zod.def;
  if (!Object.hasOwn(shape, 'locale')) return undefined;
  const outer = shape.locale._zod.def;
  const optional = outer.type === 'optional';
  const def = optional ? outer.innerType?._zod.def : outer;
  const values = (def?.entries !== undefined ? Object.values(def.entries) : def?.values) ?? [];
  const locales = values.filter((value) => typeof value === 'string');
  return locales.length > 1 ? { values: locales, optional } : undefined;
}

/** `props` in another language; an empty one leaves the choice to the template. */
export function withLocale(props: Props, locale: string): Props {
  if (locale !== '') return { ...props, locale };
  const { locale: _, ...rest } = props;
  return rest;
}

/** A language in its own words: "English (US)", "中文（中国）"; the tag itself when it is not one. */
export function localeName(locale: string): string {
  /* `zh_CN` is written as often as `zh-CN`; only the second is a tag. */
  const tag = locale.replaceAll('_', '-');
  try {
    const name = new Intl.DisplayNames([tag], {
      type: 'language',
      languageDisplay: 'standard',
      fallback: 'code',
      style: 'short',
    }).of(tag);
    return name === undefined ? locale : name.charAt(0).toLocaleUpperCase(tag) + name.slice(1);
  } catch {
    return locale;
  }
}
