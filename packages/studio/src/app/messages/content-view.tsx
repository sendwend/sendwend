import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmailFrame } from '../../components/email-frame';
import {
  type PreviewDevice,
  type PreviewScheme,
  PreviewStage,
} from '../../components/preview-stage';
import { type PushPlatform, PushPreview } from '../../components/push-preview';
import type { MessageContentView } from '../../config';
import { emailDocument } from '../../utils/email-document';
import { useTheme } from '../integrations/theme/root-provider';

/** The lock screen a push copy went to; a web push has none of its own, so it shows both. */
const PLATFORM_OF: Record<string, PushPlatform | undefined> = {
  push_ios: 'ios',
  push_android: 'android',
};

/**
 * What the copy said, on the same stage the template page previews with: the email in its frame,
 * a push on both platforms' lock screens, with the stage's light/dark, device and zoom controls.
 */
export function ContentView({
  content,
  channel,
  appName,
}: {
  content: MessageContentView;
  /** Where the copy landed (`push_ios`, `push_android`…): a push shows that platform's lock screen. */
  channel: string;
  appName: string;
}) {
  const { t } = useTranslation();
  const { resolved: studioScheme } = useTheme();
  /* The stage follows the studio theme until the toggle is clicked, like the template page. */
  const [schemeOverride, setSchemeOverride] = useState<PreviewScheme | undefined>(undefined);
  const scheme = schemeOverride ?? studioScheme;
  const [device, setDevice] = useState<PreviewDevice>('desktop');
  const [zoom, setZoom] = useState(1);
  return (
    <>
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1.5 border-b px-4 py-3 text-sm sm:px-5">
        {content.channel === 'email' ? (
          <>
            <dt className="text-secondary">{t('messages.fields.from')}</dt>
            <dd className="[overflow-wrap:anywhere]">{content.from}</dd>
            {content.replyTo !== undefined && (
              <>
                <dt className="text-secondary">{t('messages.fields.replyTo')}</dt>
                <dd className="[overflow-wrap:anywhere]">{content.replyTo}</dd>
              </>
            )}
            <dt className="text-secondary">{t('messages.fields.subject')}</dt>
            <dd className="font-medium break-words">{content.subject}</dd>
          </>
        ) : (
          <>
            <dt className="text-secondary">{t('messages.fields.title')}</dt>
            <dd className="font-medium break-words">{content.title}</dd>
            {content.url !== undefined && (
              <>
                <dt className="text-secondary">{t('messages.fields.url')}</dt>
                <dd className="font-mono text-xs [overflow-wrap:anywhere]">{content.url}</dd>
              </>
            )}
            {content.image !== undefined && (
              <>
                <dt className="text-secondary">{t('messages.fields.image')}</dt>
                <dd className="font-mono text-xs [overflow-wrap:anywhere]">{content.image}</dd>
              </>
            )}
          </>
        )}
      </dl>
      <PreviewStage
        scheme={scheme}
        onSchemeChange={setSchemeOverride}
        zoom={zoom}
        onZoomChange={setZoom}
        {...(content.channel === 'email' ? { device, onDeviceChange: setDevice } : {})}
      >
        {content.channel === 'email' ? (
          <EmailFrame
            title={content.subject}
            html={emailDocument(content.html, scheme)}
            /* Square corners: this box is the email's viewport, as on the template page. */
            className="mx-auto border"
            style={{
              borderColor: scheme === 'dark' ? 'var(--color-gray-700)' : 'var(--color-gray-300)',
              backgroundColor: '#fff',
              width: device === 'mobile' ? 375 : '100%',
              maxWidth: device === 'mobile' ? 375 : 672,
              transform: `scale(${zoom})`,
              transformOrigin: 'top center',
            }}
          />
        ) : (
          <PushPreview
            appName={appName}
            title={content.title}
            body={content.body}
            scheme={scheme}
            zoom={zoom}
            {...(PLATFORM_OF[channel] === undefined ? {} : { platforms: [PLATFORM_OF[channel]] })}
          />
        )}
      </PreviewStage>
    </>
  );
}
