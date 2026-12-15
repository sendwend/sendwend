import { createRoute } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { superellipse } from '../../components/corner-shape';
import { EmailDefaults } from '../../components/email-defaults';
import { TabList } from '../../components/tabs/tab-list';
import {
  type SupportedLng,
  languageNames,
  supportedLngs,
} from '../integrations/i18n/root-provider';
import { type Theme, themes, useTheme } from '../integrations/theme/root-provider';
import { PageHeader } from '../page-header';
import { Route as rootRoute } from './__root';

function Settings() {
  const { config } = settingsRoute.useRouteContext();
  const { t, i18n } = useTranslation();
  const { theme, setTheme } = useTheme();

  const current = supportedLngs.find((lng) => i18n.resolvedLanguage === lng) ?? 'en-US';
  const sources = (['reports', 'nodeStats', 'metrics'] as const).filter(
    (key) => config.stats?.[key] !== undefined
  );

  return (
    /* No scroll container of its own: the shell's content column is the only one. */
    <div className="flex-1">
      <PageHeader title={t('nav.settings')} />
      <div className="px-6 pb-6">
        <section
          className="max-w-xl rounded-2xl border border-border bg-card p-5"
          style={superellipse}
        >
          <h2 className="text-sm font-medium">{t('settings.language')}</h2>
          <p className="mt-1 text-xs text-muted">{t('settings.languageHint')}</p>
          <TabList
            id="settings-language"
            className="mt-3"
            items={supportedLngs.map((lng: SupportedLng) => ({
              value: lng,
              label: languageNames[lng],
            }))}
            value={current}
            variant="segmented"
            panel={false}
            label={t('settings.language')}
            onChange={(lng) => void i18n.changeLanguage(lng)}
          />
        </section>

        <section
          className="mt-4 max-w-xl rounded-2xl border border-border bg-card p-5"
          style={superellipse}
        >
          <h2 className="text-sm font-medium">{t('settings.theme')}</h2>
          <p className="mt-1 text-xs text-muted">{t('settings.themeHint')}</p>
          <TabList
            id="settings-theme"
            className="mt-3"
            items={themes.map((option: Theme) => ({
              value: option,
              label: t(`settings.themes.${option}`),
            }))}
            value={theme}
            variant="segmented"
            panel={false}
            label={t('settings.theme')}
            onChange={setTheme}
          />
        </section>

        <EmailDefaults
          unsubscribeUrl={config.email.unsubscribeUrl}
          quickClickMs={config.email.tracking?.quickClickMs}
        />

        <section
          className="mt-4 max-w-xl rounded-2xl border border-border bg-card p-5"
          style={superellipse}
        >
          <h2 className="text-sm font-medium">{t('settings.statsSource')}</h2>
          <p className="mt-2 font-mono text-xs text-secondary">
            {sources.length > 0 ? sources.join(', ') : t('common.notConfigured')}
          </p>
        </section>
      </div>
    </div>
  );
}

export const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  component: Settings,
});
