import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { type PushTemplate, pushTemplate } from 'sendwend';
import { afterEach, expect, test } from 'vitest';
import * as z from 'zod/mini';
import { TemplatesPage } from '../src/components/templates-page';
import { localeName, localePropOf } from '../src/utils/locale-prop';
import type { Props } from '../src/utils/template-content';

afterEach(cleanup);

const LOCALES = ['en-US', 'zh-CN'] as const;
const nudge = pushTemplate({
  id: 'nudge',
  transactional: true,
  title: 'Nudge',
  props: z.strictObject({ name: z.string(), locale: z.optional(z.enum(LOCALES)) }),
  preview: { name: 'Ada', locale: 'en-US' },
  content: ({ name, locale = 'en-US' }) => ({
    title: locale === 'zh-CN' ? `${name}，回来看看` : `Come back, ${name}`,
    body: '…',
  }),
});
const plain = pushTemplate({
  id: 'plain',
  transactional: true,
  title: 'Plain',
  props: z.strictObject({ locale: z.string() }),
  preview: { locale: 'en-US' },
  content: () => ({ title: 'Hi', body: '…' }),
});

function Page({ template }: { template: PushTemplate }) {
  const [props, setProps] = useState<Props | undefined>();
  return (
    <TemplatesPage
      refs={[{ key: template.id, channel: 'push', usages: [] }]}
      emails={{}}
      pushes={{ [template.id]: template }}
      selected={template.id}
      selectedChannel="push"
      previewProps={props}
      onPreviewPropsChange={setProps}
      preview={{ loading: false }}
    />
  );
}
const editor = () => screen.getByLabelText<HTMLTextAreaElement>('Preview props');
const pick = async (name: string) => {
  await userEvent.click(screen.getByRole('combobox', { name: 'Language' }));
  await userEvent.click(await screen.findByRole('option', { name }));
};

test('the schema says which languages a template has', () => {
  expect(localePropOf(nudge)).toEqual({ values: [...LOCALES], optional: true });
  // Any string will do: nothing to choose from
  expect(localePropOf(plain)).toBeUndefined();
});

test('a language reads in its own words, whichever way its tag is written', () => {
  expect(localeName('zh-CN')).toBe(localeName('zh_CN'));
  expect(localeName('zh-CN')).toContain('中文');
  expect(localeName('not a tag')).toBe('not a tag');
});

test('picking a language writes the prop and shows its copy, and keeps the other props', async () => {
  render(<Page template={nudge} />);
  await userEvent.clear(editor());
  await userEvent.type(editor(), '{{"name":"Bo","locale":"en-US"}');

  await pick(localeName('zh-CN'));
  expect(JSON.parse(editor().value)).toEqual({ name: 'Bo', locale: 'zh-CN' });
  expect(screen.getAllByText('Bo，回来看看').length).toBeGreaterThan(0);

  await pick('Not set');
  expect(JSON.parse(editor().value)).toEqual({ name: 'Bo' });
  expect(screen.getAllByText('Come back, Bo').length).toBeGreaterThan(0);
});

test('the choice keeps the prop where it was, and one it lacks is named', async () => {
  render(<Page template={nudge} />);
  await userEvent.clear(editor());
  await userEvent.type(editor(), '{{"locale":"fr","name":"Bo"}');
  expect(screen.getByRole('combobox', { name: 'Language' }).textContent).toBe('fr');

  await pick(localeName('zh-CN'));
  expect(Object.keys(JSON.parse(editor().value) as object)).toEqual(['locale', 'name']);
});

test('a template without languages has no language to pick', () => {
  render(<Page template={plain} />);
  expect(screen.queryByRole('combobox')).toBeNull();
});
