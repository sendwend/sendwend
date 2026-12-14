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

/*
 * The quickstart's emails in Sendwend's brand, shared by every template:
 *
 * - header: Sendwend's logo (mark and name) above the card, with "Customer journeys" on the right;
 * - card: white on a soft gray page, one heading, the copy and a lime button (lime-300 under lime-950 text: the Studio's accent);
 * - footer: the mark alone, the tagline, links (docs, GitHub, and the unsubscribe link when the
 *   template has one: `useEmailContext` gives the URL the engine resolved), and why they got it.
 *
 * Inline styles only, so it renders the same in every mail client.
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

const font = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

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

/**
 * Sendwend's logo files as sendwend.com serves them : `logo.svg`
 * the mark and the name, `icon.svg` the mark alone. Referenced, not inlined, so every email
 * carries the same file; `alt` stands in for it where a client shows no images.
 */
const BRAND = 'https://sendwend.com/brand';

function Header() {
  return (
    <Section style={styles.header}>
      <Row>
        <Column>
          <Img src={`${BRAND}/logo.svg`} alt="Sendwend" width={123} height={24} />
        </Column>
        <Column align="right">
          <Text style={styles.headerNote}>Customer journeys</Text>
        </Column>
      </Row>
    </Section>
  );
}

function Footer() {
  const { unsubscribeUrl } = useEmailContext();
  return (
    <Section style={styles.footer}>
      <Img
        src={`${BRAND}/icon.svg`}
        alt="Sendwend"
        width={24}
        height={24}
        style={{ margin: '0 auto 6px', opacity: 0.6 }}
      />
      <Text style={styles.tagline}>Customer journeys from code. Open source.</Text>
      <Text style={styles.links}>
        <Link href="https://sendwend.com/docs" style={styles.link}>
          Docs
        </Link>
        {'  ·  '}
        <Link href="https://github.com/sendwend/sendwend" style={styles.link}>
          GitHub
        </Link>
        {unsubscribeUrl !== undefined && (
          <>
            {'  ·  '}
            <Link href={unsubscribeUrl} style={styles.link}>
              Unsubscribe
            </Link>
          </>
        )}
      </Text>
      <Text style={styles.why}>
        {unsubscribeUrl === undefined
          ? 'You received this because you created a Sendwend account.'
          : 'You received these tips because you have a Sendwend account.'}
        <br />© 2026 Sendwend
      </Text>
    </Section>
  );
}

export interface EmailProps {
  /** The inbox preview line, after the subject. */
  preview: string;
  heading: string;
  children: ReactNode;
  cta?: { label: string; href: string };
}

export function Email({ preview, heading, children, cta }: EmailProps) {
  return (
    <Html>
      <Head />
      <Preview>{preview}</Preview>
      <Body style={styles.body}>
        <Container style={styles.frame}>
          <Header />
          <Section style={styles.card}>
            <Heading as="h1" style={styles.heading}>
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
          <Footer />
        </Container>
      </Body>
    </Html>
  );
}

/** A paragraph of the email's copy. */
export function P({ children }: { children: ReactNode }) {
  return <Text style={styles.text}>{children}</Text>;
}
