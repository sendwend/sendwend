import {
  Body,
  Button,
  Column,
  Container,
  Head,
  Html,
  Img,
  Link,
  Preview,
  Row,
  Section,
  Tailwind,
  Text,
} from '@react-email/components';
import type { ReactNode } from 'react';
import { useEmailContext } from 'sendwend/email-context';
import { tailwindConfig } from './tailwind';

/*
 * The demo's emails in Sendwend's brand, as the node quickstart's are: the logo above a white card
 * on a soft gray page, a lime button, and a footer with the mark and links.
 */

/**
 * The emails in a mail client that follows the reader's dark setting. Plain classes, not
 * Tailwind's `dark:`: the renderer inlines that variant as if it always applied. `!important`
 * because the light colors are inline. `Body` repeats its style on the table cell inside it, hence
 * the second page selector. The logo files are black, so dark inverts them; the lime button is the
 * same in both.
 */
const DARK = `
:root { color-scheme: light dark; supported-color-schemes: light dark; }
@media (prefers-color-scheme: dark) {
  .email-page, .email-page > table > tbody > tr > td { background-color: #09090b !important; }
  .email-card { background-color: #18181b !important; border-color: #27272a !important; }
  .email-ink { color: #fafafa !important; }
  .email-body { color: #d4d4d8 !important; }
  .email-muted { color: #a1a1aa !important; }
  .email-link { color: #a3e635 !important; }
  .email-logo { filter: invert(1) !important; }
}`;

/**
 * Sendwend's mark as sendwend.com serves it: a 128px PNG, not the brand SVGs, because Gmail and
 * Outlook show no SVG images. The name beside it is text, so it reads with images off too.
 */
const MARK = 'https://sendwend.com/logo.png';

function Header() {
  return (
    <Section className="px-1 pb-4">
      <Row>
        <Column>
          <Img
            src={MARK}
            alt=""
            width={24}
            height={24}
            className="email-logo inline-block align-middle"
          />
          <span className="email-ink text-ink ml-2 align-middle text-[17px] font-semibold">
            Sendwend
          </span>
        </Column>
        <Column align="right">
          <Text className="email-muted text-muted m-0 text-right text-xs">Customer journeys</Text>
        </Column>
      </Row>
    </Section>
  );
}

function Footer() {
  /* The link the engine resolved for this copy; a transactional email has none. */
  const { unsubscribeUrl } = useEmailContext();
  return (
    <Section className="px-1 pt-7 text-center">
      <Img
        src={MARK}
        alt="Sendwend"
        width={24}
        height={24}
        className="email-logo mx-auto mb-1.5 opacity-60"
      />
      <Text className="email-muted text-faint mt-0 mb-3 text-xs leading-[18px]">
        Customer journeys from code. Open source.
      </Text>
      <Text className="email-muted text-muted mt-0 mb-3 text-xs leading-[18px]">
        <Link href="https://sendwend.com/docs" className="email-link text-link no-underline">
          Docs
        </Link>
        {'  ·  '}
        <Link
          href="https://github.com/sendwend/sendwend"
          className="email-link text-link no-underline"
        >
          GitHub
        </Link>
        {unsubscribeUrl !== undefined && (
          <>
            {'  ·  '}
            <Link href={unsubscribeUrl} className="email-link text-link no-underline">
              Unsubscribe
            </Link>
          </>
        )}
      </Text>
      <Text className="email-muted text-faint m-0 text-[11px] leading-4">
        You received this because you have a Sendwend account.
        <br />© 2026 Sendwend
      </Text>
    </Section>
  );
}

/**
 * The document every demo email shares: the inbox preheader, the header and
 * footer, and the card its copy goes in, inside the single `<Tailwind>` that
 * inlines every `className` into `style` at render time — so templates write
 * utilities and never repeat the config.
 */
export function Shell({ preheader, children }: { preheader: string; children: ReactNode }) {
  return (
    <Tailwind config={tailwindConfig}>
      <Html lang="en">
        <Head>
          <meta name="color-scheme" content="light dark" />
          <meta name="supported-color-schemes" content="light dark" />
          <style dangerouslySetInnerHTML={{ __html: DARK }} />
        </Head>
        <Preview>{preheader}</Preview>
        <Body className="email-page bg-page m-0 px-3 pt-7 pb-10 font-sans">
          <Container className="mx-auto max-w-[560px]">
            <Header />
            <Section className="email-card border-line rounded-[16px] border border-solid bg-white px-9 pt-8 pb-9">
              {children}
            </Section>
            <Footer />
          </Container>
        </Body>
      </Html>
    </Tailwind>
  );
}

/** The email's one heading. */
export function Heading({ children }: { children: ReactNode }) {
  return (
    <Text className="email-ink text-ink mt-0 mb-3.5 text-2xl leading-8 font-semibold">
      {children}
    </Text>
  );
}

/** A paragraph of body copy. */
export function Paragraph({ children }: { children: ReactNode }) {
  return <Text className="email-body text-body mt-0 mb-3.5 text-[15px] leading-6">{children}</Text>;
}

/**
 * The call to action: the lime button. The radius is spelled in px:
 * pixelBasedPreset converts the spacing and type scales, not `rounded-*`, which
 * would otherwise inline as rem.
 */
export function Cta({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Button
      href={href}
      className="bg-lime border-lime-edge text-on-lime mt-2.5 inline-block rounded-[10px] border border-solid px-5.5 py-3 text-sm font-semibold no-underline"
    >
      {children}
    </Button>
  );
}

/** Small grey print under everything else in the card. */
export function FinePrint({ children }: { children: ReactNode }) {
  return <Text className="email-muted text-muted mt-6 mb-0 text-xs leading-6">{children}</Text>;
}

/**
 * The shape most demo emails share: preheader, one heading, one paragraph and
 * an optional button. A real project's emails each have their own layout —
 * here the interesting part is the registry contract, so the markup is
 * factored out to keep each module down to its copy.
 */
export interface MessageProps {
  /** Inbox preview line, after the subject. */
  preheader: string;
  heading: string;
  body: string;
  cta?: { label: string; href: string };
}

export function Message({ preheader, heading, body, cta }: MessageProps) {
  return (
    <Shell preheader={preheader}>
      <Heading>{heading}</Heading>
      <Paragraph>{body}</Paragraph>
      {cta !== undefined && <Cta href={cta.href}>{cta.label}</Cta>}
    </Shell>
  );
}
