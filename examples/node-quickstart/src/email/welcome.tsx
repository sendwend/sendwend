import { enum as oneOf, optional, strictObject, string } from 'zod/mini';
import { emailTemplate } from '../contract';
import { Email, P } from './layout';
import { LOCALES, type Locale } from './locales';

/**
 * The email in each language, subject included. `locale` is a prop like any other: the workflow
 * fills it from the profile, and the Studio's preview props switch it (`"locale": "zh-CN"`).
 */
const COPY: Record<
  Locale,
  {
    subject: (name: string) => string;
    preview: string;
    heading: (name: string) => string;
    body: string[];
    cta: string;
  }
> = {
  'en-US': {
    subject: (name) => `Welcome aboard, ${name}`,
    preview: 'Welcome to Sendwend',
    heading: (name) => `Welcome aboard, ${name}`,
    body: [
      `You're in. Sendwend runs your customer journeys from code: one workflow file, every email, push and chat message it sends.`,
      `Start with your first workflow: it takes about a minute, and the Studio shows it as a canvas the moment you save.`,
    ],
    cta: 'Write your first workflow',
  },
  'zh-CN': {
    subject: (name) => `${name}，欢迎加入 Sendwend`,
    preview: '欢迎使用 Sendwend',
    heading: (name) => `${name}，欢迎加入`,
    body: [
      '注册成功！在 Sendwend，客户旅程用代码来写：一个 workflow 文件，管好它发出的每一封邮件、每一条推送和聊天消息。',
      '先写第一个 workflow 吧，大约一分钟。保存之后，Studio 里马上就能看到它的流程图。',
    ],
    cta: '写第一个 workflow',
  },
};

export default emailTemplate({
  id: 'welcome',
  transactional: true,
  from: { email: 'hello@sendwend.com', name: 'Sendwend' },
  title: 'Welcome',
  description: 'In English and Chinese, by the profile’s locale.',
  props: strictObject({ name: string(), locale: optional(oneOf(LOCALES)) }),
  subject: ({ name, locale = LOCALES[0] }) => COPY[locale].subject(name),
  preview: { name: 'Ada', locale: 'en-US' },
  component: ({ name, locale = LOCALES[0] }) => {
    const copy = COPY[locale];
    return (
      <Email
        locale={locale}
        preview={copy.preview}
        heading={copy.heading(name)}
        cta={{ label: copy.cta, href: 'https://sendwend.com/projects/new' }}
      >
        {copy.body.map((paragraph) => (
          <P key={paragraph}>{paragraph}</P>
        ))}
      </Email>
    );
  },
});
