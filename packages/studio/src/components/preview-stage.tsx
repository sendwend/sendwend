import { Minus, Monitor, Moon, Plus, Smartphone, Sun } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../utils/cn';
import { Button } from './button';

export type PreviewScheme = 'light' | 'dark';
export type PreviewDevice = 'desktop' | 'mobile';

/** One control on the floating preview toolbar: a round 32px icon button. */
export function ToolButton({
  active = false,
  label,
  onClick,
  children,
}: {
  active?: boolean;
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      variant="text"
      size="xs"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'size-7 justify-center px-0',
        active ? 'bg-selected text-primary hover:bg-selected' : 'text-muted hover:text-primary'
      )}
    >
      {children}
    </Button>
  );
}

export interface PreviewStageProps {
  scheme: PreviewScheme;
  onSchemeChange: (scheme: PreviewScheme) => void;
  zoom: number;
  onZoomChange: (zoom: number) => void;
  /** Device widths are an email concern: the toolbar offers them only when this is given. */
  device?: PreviewDevice | undefined;
  onDeviceChange?: ((device: PreviewDevice) => void) | undefined;
  /** Whether there is anything to frame yet; the toolbar waits for it. */
  toolbar?: boolean;
  className?: string;
  children: ReactNode;
}

/**
 * The preview stage shared by the template page and a sent message's page: a dot grid with the
 * workflow canvas's look (its two themes' canvas and grid colours, 16px gap) marking everything
 * around the preview as the studio's surface, and under it a floating toolbar for the client's
 * light/dark, the device width and the zoom. The grid follows the toolbar's light/dark rather
 * than the studio theme, so flipping the simulated client visibly flips the whole stage.
 */
export function PreviewStage({
  scheme,
  onSchemeChange,
  zoom,
  onZoomChange,
  device,
  onDeviceChange,
  toolbar = true,
  className,
  children,
}: PreviewStageProps) {
  const { t } = useTranslation();
  return (
    <div
      className={cn('relative flex flex-col', className)}
      style={{
        backgroundColor: scheme === 'dark' ? '#000' : 'var(--color-gray-50)',
        /* 0.5px radius: react-flow draws its dots at r=0.5 for zoom 1. */
        backgroundImage: `radial-gradient(${
          scheme === 'dark' ? 'var(--color-gray-700)' : 'var(--color-gray-400)'
        } 0.5px, transparent 0.5px)`,
        backgroundSize: '16px 16px',
      }}
    >
      {/* The stage grows with its content and the page scrolls it; the toolbar rides along as `sticky`. */}
      <div className="flex-1 p-6 pb-4">{children}</div>

      {/*
        Sticky rather than absolute: the stage is no fixed frame, so anchoring to its bottom would
        park the toolbar at the end of a long email instead of keeping it to hand. The wrapper
        spans the stage and must not swallow clicks meant for it.
      */}
      {toolbar && (
        <div className="pointer-events-none sticky bottom-0 z-10 flex justify-center pt-2 pb-4">
          {/* Drawn like the design system's outline Button: a ring, a transparent border, shadow-xs. */}
          <div className="pointer-events-auto flex items-center gap-0.5 rounded-lg border border-transparent bg-card p-1 shadow-xs ring-1 ring-edge">
            <ToolButton
              active={scheme === 'light'}
              label={t('emails.previewLight')}
              onClick={() => onSchemeChange('light')}
            >
              <Sun size={16} strokeWidth={2} aria-hidden />
            </ToolButton>
            <ToolButton
              active={scheme === 'dark'}
              label={t('emails.previewDark')}
              onClick={() => onSchemeChange('dark')}
            >
              <Moon size={16} strokeWidth={2} aria-hidden />
            </ToolButton>
            {device !== undefined && onDeviceChange !== undefined && (
              <>
                <div className="mx-1 h-4 w-px bg-border" />
                <ToolButton
                  active={device === 'desktop'}
                  label={t('emails.previewDesktop')}
                  onClick={() => onDeviceChange('desktop')}
                >
                  <Monitor size={16} strokeWidth={2} aria-hidden />
                </ToolButton>
                <ToolButton
                  active={device === 'mobile'}
                  label={t('emails.previewMobile')}
                  onClick={() => onDeviceChange('mobile')}
                >
                  <Smartphone size={16} strokeWidth={2} aria-hidden />
                </ToolButton>
              </>
            )}
            <div className="mx-1 h-4 w-px bg-border" />
            <ToolButton
              label={t('emails.zoomOut')}
              onClick={() => onZoomChange(Math.max(0.5, zoom - 0.25))}
            >
              <Minus size={16} strokeWidth={2} aria-hidden />
            </ToolButton>
            <Button
              variant="text"
              size="xs"
              title={t('emails.zoomReset')}
              onClick={() => onZoomChange(1)}
              className="w-12 justify-center px-0 font-medium text-secondary tabular-nums hover:text-primary"
            >
              {Math.round(zoom * 100)}%
            </Button>
            <ToolButton
              label={t('emails.zoomIn')}
              onClick={() => onZoomChange(Math.min(1.5, zoom + 0.25))}
            >
              <Plus size={16} strokeWidth={2} aria-hidden />
            </ToolButton>
          </div>
        </div>
      )}
    </div>
  );
}
