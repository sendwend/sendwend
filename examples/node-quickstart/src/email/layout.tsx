import {
  Body,
  Button,
  Column,
  Container,
  Head,
  Heading,
  Html,
  Img,
  Link,
  Preview,
  Row,
  Section,
  Text,
} from '@react-email/components';
import type { CSSProperties, ReactNode } from 'react';
import { useEmailContext } from 'sendwend/email-context';
import { LOCALES, type Locale } from './locales';

/*
 * The quickstart's emails in Sendwend's brand, shared by every template:
 *
 * - header: Sendwend's logo (mark and name) above the card, with "Customer journeys" on the right;
 * - card: white on a soft gray page, one heading, the copy and a lime button (lime-300 under lime-950 text: the Studio's accent);
 * - footer: the mark alone, the tagline, links (docs, GitHub, and the unsubscribe link when the
 *   template has one: `useEmailContext` gives the URL the engine resolved), and why they got it.
 *
 * Light styles are inline, so they render the same in every mail client. Dark ones are the media
 * query in `DARK`: Apple Mail and others that follow the reader's setting use it; a client that
 * ignores it (Gmail) shows the light email or recolors that itself.
 */

const LIME = '#bef264';
const LIME_EDGE = '#a3e635';
const ON_LIME = '#1a2e05';
const INK = '#18181b';
const BODY = '#3f3f46';
const MUTED = '#71717a';
const FAINT = '#a1a1aa';
const LINE = '#e4e4e7';
const PAGE = '#f4f4f5';

const font =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, "PingFang SC", "Microsoft YaHei", sans-serif';

const styles = {
  body: { backgroundColor: PAGE, margin: 0, padding: '28px 12px 40px', fontFamily: font },
  frame: { margin: '0 auto', maxWidth: 560 },
  header: { padding: '0 4px 16px' },
  headerNote: { color: MUTED, fontSize: 12, margin: 0, textAlign: 'right' },
  card: {
    backgroundColor: '#ffffff',
    border: `1px solid ${LINE}`,
    borderRadius: 16,
    padding: '32px 36px 36px',
  },
  heading: { color: INK, fontSize: 24, fontWeight: 650, lineHeight: '32px', margin: '0 0 14px' },
  text: { color: BODY, fontSize: 15, lineHeight: '24px', margin: '0 0 14px' },
  button: {
    backgroundColor: LIME,
    border: `1px solid ${LIME_EDGE}`,
    borderRadius: 10,
    color: ON_LIME,
    display: 'inline-block',
    fontSize: 14,
    fontWeight: 600,
    padding: '12px 22px',
    textDecoration: 'none',
  },
  footer: { padding: '28px 4px 0', textAlign: 'center' },
  tagline: { color: FAINT, fontSize: 12, lineHeight: '18px', margin: '0 0 12px' },
  links: { color: MUTED, fontSize: 12, lineHeight: '18px', margin: '0 0 12px' },
  link: { color: '#4d7c0f', textDecoration: 'none' },
  why: { color: FAINT, fontSize: 11, lineHeight: '16px', margin: 0 },
} satisfies Record<string, CSSProperties>;

/*
 * `!important` because the light colors are inline. `Body` repeats its style on the table cell
 * inside it, hence the second selector. The logo files are black, so dark inverts them to white.
 * The lime button is the same in both.
 */
const DARK = `
:root { color-scheme: light dark; supported-color-schemes: light dark; }
@media (prefers-color-scheme: dark) {
  .page, .page > table > tbody > tr > td { background-color: #09090b !important; }
  .card { background-color: #18181b !important; border-color: #27272a !important; }
  .heading { color: #fafafa !important; }
  .text { color: #d4d4d8 !important; }
  .muted { color: #a1a1aa !important; }
  .link { color: #a3e635 !important; }
  .logo { filter: invert(1) !important; }
}`;

/**
 * Sendwend's logo files as sendwend.com serves them: `logo.svg`
 * the mark and the name, `icon.svg` the mark alone. Referenced, not inlined, so every email
 * carries the same file; `alt` stands in for it where a client shows no images.
 */
const BRAND = 'https://sendwend.com/brand';

/** The header's and footer's own words, in each language an email can be in. */
const WORDS: Record<
  Locale,
  Record<'note' | 'tagline' | 'docs' | 'unsubscribe' | 'whyAccount' | 'whyTips', string>
> = {
  'en-US': {
    note: 'Customer journeys',
    tagline: 'Customer journeys from code. Open source.',
    docs: 'Docs',
    unsubscribe: 'Unsubscribe',
    whyAccount: 'You received this because you created a Sendwend account.',
    whyTips: 'You received these tips because you have a Sendwend account.',
  },
  'zh-CN': {
    note: '客户旅程',
    tagline: '用代码编写客户旅程，开源。',
    docs: '文档',
    unsubscribe: '退订',
    whyAccount: '你收到这封邮件，是因为你注册了 Sendwend 账号。',
    whyTips: '你收到这些使用建议，是因为你有 Sendwend 账号。',
  },
};

function Header({ locale }: { locale: Locale }) {
  return (
    <Section style={styles.header}>
      <Row>
        <Column>
          <Img src={`${BRAND}/logo.svg`} alt="Sendwend" width={123} height={24} className="logo" />
        </Column>
        <Column align="right">
          <Text className="muted" style={styles.headerNote}>
            {WORDS[locale].note}
          </Text>
        </Column>
      </Row>
    </Section>
  );
}

function Footer({ locale }: { locale: Locale }) {
  const words = WORDS[locale];
  const { unsubscribeUrl } = useEmailContext();
  return (
    <Section style={styles.footer}>
      <Img
        src={`${BRAND}/icon.svg`}
        alt="Sendwend"
        width={24}
        height={24}
        className="logo"
        style={{ margin: '0 auto 6px', opacity: 0.6 }}
      />
      <Text className="muted" style={styles.tagline}>
        {words.tagline}
      </Text>
      <Text className="muted" style={styles.links}>
        <Link href="https://sendwend.com/docs" className="link" style={styles.link}>
          {words.docs}
        </Link>
        {'  ·  '}
        <Link href="https://github.com/sendwend/sendwend" className="link" style={styles.link}>
          GitHub
        </Link>
        {unsubscribeUrl !== undefined && (
          <>
            {'  ·  '}
            <Link href={unsubscribeUrl} className="link" style={styles.link}>
              {words.unsubscribe}
            </Link>
          </>
        )}
      </Text>
      <Text className="muted" style={styles.why}>
        {unsubscribeUrl === undefined ? words.whyAccount : words.whyTips}
        <br />© 2026 Sendwend
      </Text>
    </Section>
  );
}

export interface EmailProps {
  /** The language of the header and footer, for a template that has its own copy in it. */
  locale?: Locale;
  /** The inbox preview line, after the subject. */
  preview: string;
  heading: string;
  children: ReactNode;
  cta?: { label: string; href: string };
}

export function Email({ locale = LOCALES[0], preview, heading, children, cta }: EmailProps) {
  return (
    <Html lang={locale}>
      <Head>
        <meta name="color-scheme" content="light dark" />
        <meta name="supported-color-schemes" content="light dark" />
        {/* As HTML: React would escape the selectors' `>`. */}
        <style dangerouslySetInnerHTML={{ __html: DARK }} />
      </Head>
      <Preview>{preview}</Preview>
      <Body className="page" style={styles.body}>
        <Container style={styles.frame}>
          <Header locale={locale} />
          <Section className="card" style={styles.card}>
            <Heading as="h1" className="heading" style={styles.heading}>
              {heading}
            </Heading>
            {children}
            {cta !== undefined && (
              <Section style={{ marginTop: 10 }}>
                <Button href={cta.href} style={styles.button}>
                  {cta.label}
                </Button>
              </Section>
            )}
          </Section>
          <Footer locale={locale} />
        </Container>
      </Body>
    </Html>
  );
}

/** A paragraph of the email's copy. */
export function P({ children }: { children: ReactNode }) {
  return (
    <Text className="text" style={styles.text}>
      {children}
    </Text>
  );
}
