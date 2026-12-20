// @vitest-environment node
import { resolve } from 'node:path';
import { PREVIEW_MESSAGE_ID } from 'sendwend';
import type { EmailMessage } from 'sendwend/transports';
import type { ViteDevServer } from 'vite';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { startStudio } from '../src/server';
import { projectRenderer, sendTestEmail } from '../src/server/test-send';

/* A test send of a real project, evaluated by the dev server apart from the studio's own imports. */

const cwd = resolve(import.meta.dirname, 'fixtures/email-context');
const configPath = resolve(cwd, 'workflow.config.ts');
let server: ViteDevServer;

beforeAll(async () => {
  server = await startStudio({ cwd, port: 4398 });
}, 30_000);

afterAll(async () => {
  await server.close();
});

async function send(props?: Record<string, unknown>): Promise<EmailMessage[]> {
  const sent: EmailMessage[] = [];
  const mod = await server.ssrLoadModule(configPath);
  await sendTestEmail({
    config: mod.default,
    renderer: await projectRenderer(server, configPath),
    env: { RESEND_API_KEY: 're_x' },
    request: {
      key: 'tips',
      to: 'me@example.com',
      provider: 'resend',
      ...(props === undefined ? {} : { props }),
    },
    transport: () => ({
      send: (message) => {
        sent.push(message);
        return Promise.resolve({});
      },
    }),
  });
  return sent;
}

test("a layout's useEmailContext() renders, with the links the preview shows", async () => {
  const [message] = await send();
  expect(message.html).toContain('Hi Ada');
  expect(message.html).toContain(
    `https://acme.test/unsubscribe https://acme.test/preferences?m=${PREVIEW_MESSAGE_ID}`
  );
});

test("the project's own sendwend refusing a prop is still a 422 with its field", async () => {
  await expect(send({ name: 1 })).rejects.toMatchObject({
    status: 422,
    issues: [{ path: 'name' }],
  });
});
