/** The languages the emails are written in. The first is for anyone whose language is not one. */
export const LOCALES = ['en-US', 'zh-CN'] as const;
export type Locale = (typeof LOCALES)[number];
