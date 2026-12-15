import { ChevronsUpDown, Languages, Monitor, Moon, Sun, SunMoon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconSwitch } from '../components/icon-switch';
import { Menu } from '../components/menu';
import { languageNames, supportedLngs } from './integrations/i18n/root-provider';
import { type Theme, themes, useTheme } from './integrations/theme/root-provider';

const THEME_ICON = { light: Sun, dark: Moon, system: Monitor } as const satisfies Record<
  Theme,
  unknown
>;

/** A nav item's box (see `itemClass` in __root.tsx), so the footer's icons stand in the rail's column. */
const ITEM =
  'flex h-9 min-w-0 items-center gap-2.5 rounded-lg px-2.5 text-sm font-medium text-secondary hover:bg-selected hover:text-primary';

/**
 * The studio's own settings, all two of them, at the foot of the sidebar: the interface's language
 * and its theme. They are remembered in the browser; nothing here touches the project.
 *
 * Open, each has a row: the theme as three icons, one click each, and the language's menu. Collapsed there is room for one icon a row, so
 * each opens a menu.
 */
export function Preferences({ collapsed = false }: { collapsed?: boolean }) {
  const { t, i18n } = useTranslation();
  const { theme, setTheme } = useTheme();
  const language = supportedLngs.find((lng) => i18n.resolvedLanguage === lng) ?? 'en-US';
  const Current = THEME_ICON[theme];

  const languageMenu = (
    <Menu
      aria-label={t('preferences.language')}
      placement={collapsed ? 'right-end' : 'top-start'}
      className={ITEM}
      trigger={
        <>
          <Languages className="size-4 shrink-0" strokeWidth={2} aria-hidden />
          {!collapsed && (
            <>
              <span className="min-w-0 flex-1 truncate text-left">{languageNames[language]}</span>
              <ChevronsUpDown className="size-4 shrink-0 text-muted" strokeWidth={2} aria-hidden />
            </>
          )}
        </>
      }
      items={supportedLngs.map((lng) => ({
        key: lng,
        label: languageNames[lng],
        current: lng === language,
        onSelect: () => void i18n.changeLanguage(lng),
      }))}
    />
  );

  if (collapsed) {
    return (
      <>
        <Menu
          aria-label={t('preferences.theme')}
          placement="right-end"
          className={ITEM}
          trigger={<Current className="size-4 shrink-0" strokeWidth={2} aria-hidden />}
          items={themes.map((option) => {
            const Icon = THEME_ICON[option];
            return {
              key: option,
              label: t(`preferences.themes.${option}`),
              icon: <Icon size={16} strokeWidth={2} aria-hidden />,
              current: option === theme,
              onSelect: () => setTheme(option),
            };
          })}
        />
        {languageMenu}
      </>
    );
  }

  return (
    <>
      <div className="flex h-9 items-center gap-2.5 pr-1 pl-2.5 text-sm font-medium text-secondary">
        <SunMoon className="size-4 shrink-0" strokeWidth={2} aria-hidden />
        <span className="min-w-0 flex-1 truncate">{t('preferences.theme')}</span>
        <IconSwitch
          label={t('preferences.theme')}
          value={theme}
          onChange={setTheme}
          options={themes.map((option) => ({
            value: option,
            label: t(`preferences.themes.${option}`),
            icon: THEME_ICON[option],
          }))}
        />
      </div>
      {languageMenu}
    </>
  );
}
