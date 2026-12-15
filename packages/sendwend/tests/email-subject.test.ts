import { createElement } from 'react';
import { describe, expect, expectTypeOf, test } from 'vitest';
import { z } from 'zod';
import {
  TemplateValidationError,
  defineContract,
  emailTemplate,
  registryValidator,
  renderEmailSubject,
  trigger,
  workflow,
} from '../src/index';
import { registryRenderer } from '../src/react-email';

/**
 * A subject is a string, or a function of the parsed props — the same props the component
 * renders with — so it follows a `locale` prop (mapped from the profile) the way the body does.
 */

const props = z.strictObject({ name: z.string(), locale: z.enum(['en-US', 'zh-CN']) });

const welcome = emailTemplate({
  id: 'welcome',
  transactional: true,
  from: 'noreply@acme.test',
  title: 'Welcome',
  props,
  subject: ({ name, locale }) => (locale === 'zh-CN' ? `${name}，欢迎加入` : `Welcome, ${name}`),
  preview: { name: 'Ada', locale: 'en-US' },
  component: ({ name, locale }) =>
    createElement('p', null, locale === 'zh-CN' ? `你好 ${name}` : `Hi ${name}`),
});

describe('subject(props)', () => {
  test('the renderer calls it with the parsed props', async () => {
    const render = registryRenderer({ welcome });
    const zh = await render('welcome', { name: '小明', locale: 'zh-CN' });
    expect(zh.subject).toBe('小明，欢迎加入');
    expect(zh.html).toContain('你好 小明');
    expect((await render('welcome', { name: 'Ada', locale: 'en-US' })).subject).toBe(
      'Welcome, Ada'
    );
  });

  test('a string subject is sent as written', async () => {
    const plain = emailTemplate({
      id: 'plain',
      transactional: true,
      from: 'noreply@acme.test',
      title: 'Plain',
      props: z.strictObject({}),
      subject: 'Hello',
      preview: {},
      component: () => null,
    });
    expect((await registryRenderer({ plain })('plain', {})).subject).toBe('Hello');
  });

  test('its props are typed from the schema', () => {
    emailTemplate({
      id: 'typed',
      transactional: true,
      from: 'noreply@acme.test',
      title: 'Typed',
      props,
      subject: (p) => {
        expectTypeOf(p.locale).toEqualTypeOf<'en-US' | 'zh-CN'>();
        return p.name;
      },
      preview: { name: 'Ada', locale: 'en-US' },
      component: () => null,
    });
  });

  test('a profile locale reaches the subject through the props mapping', () => {
    const contract = defineContract({
      events: { login: z.strictObject({}) },
      profile: z.strictObject({ name: z.string(), locale: z.enum(['en-US', 'zh-CN']) }),
    });
    const { events: e, user: u } = contract;
    const ir = workflow({ id: 'w', reentry: { mode: 'never' }, trigger: trigger.event(e.login) })
      .email(welcome, { name: u.name, locale: u.locale })
      .toIR();
    expect(ir.flow).toHaveLength(1);
  });

  test('the declaration checks it against the preview props', () => {
    const declare = (subject: (p: { name: string }) => string) =>
      emailTemplate({
        id: 'bad',
        transactional: true,
        from: 'noreply@acme.test',
        title: 'Bad',
        props: z.strictObject({ name: z.string() }),
        subject,
        preview: { name: 'Ada' },
        component: () => null,
      });
    expect(() => declare(() => '')).toThrow(TemplateValidationError);
    expect(() => declare(() => 42 as unknown as string)).toThrow(/must return a string/);
    expect(() =>
      declare(() => {
        throw new Error('boom');
      })
    ).toThrow('boom');
  });

  test('an empty string subject is refused', () => {
    expect(() =>
      emailTemplate({
        id: 'empty',
        transactional: true,
        from: 'noreply@acme.test',
        title: 'Empty',
        props: z.strictObject({}),
        subject: '  ',
        preview: {},
        component: () => null,
      })
    ).toThrow(/'subject' must be a non-empty string/);
  });

  test('renderEmailSubject and the validator refuse a subject the props make empty', () => {
    const maybe = emailTemplate({
      id: 'maybe',
      transactional: true,
      from: 'noreply@acme.test',
      title: 'Maybe',
      props: z.strictObject({ title: z.string() }),
      subject: ({ title }) => title,
      preview: { title: 'Hi' },
      component: () => null,
    });
    expect(() => renderEmailSubject(maybe, { title: '' })).toThrow(TemplateValidationError);
    const validator = registryValidator({ email: { maybe } });
    expect(() =>
      validator.validate({ channel: 'email', template: 'maybe', props: { title: '' } })
    ).toThrow(/subject\(\) returned an empty string/);
    expect(
      validator.validate({ channel: 'email', template: 'maybe', props: { title: 'x' } })
    ).toEqual({ title: 'x' });
  });
});
