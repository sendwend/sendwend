import type { Props, TemplateEntry } from './template-content';

/** What a project may call the prop a template takes its language from. */
const NAMES = ['locale', 'language', 'lang'];

export interface LocaleProp {
  name: string;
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
 * The prop a template takes its language from, when its schema says which languages there are. A
 * plain string says nothing of them, so there is nothing to choose from.
 */
export function localePropOf(entry: TemplateEntry['entry']): LocaleProp | undefined {
  const { shape = {} } = (entry.props as unknown as { _zod: { def: Def } })._zod.def;
  for (const name of NAMES) {
    if (!Object.hasOwn(shape, name)) continue;
    const outer = shape[name]._zod.def;
    const optional = outer.type === 'optional';
    const def = optional ? outer.innerType?._zod.def : outer;
    const values = (def?.entries !== undefined ? Object.values(def.entries) : def?.values) ?? [];
    const locales = values.filter((value) => typeof value === 'string');
    if (locales.length > 1) return { name, values: locales, optional };
  }
  return undefined;
}

/** `props` in another language; an empty one leaves the choice to the template. */
export function withLocale(props: Props, name: string, locale: string): Props {
  const next = { ...props };
  if (locale === '') delete next[name];
  else next[name] = locale;
  return next;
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
