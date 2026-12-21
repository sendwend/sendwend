import type { MessageContent } from './engine/ports';
import type { ScalarIR } from './ir';
import {
  type PushContent,
  type PushTemplate,
  indexTemplates,
  lookupTemplate,
  renderPushContent,
} from './templates';

/**
 * `sendwend/push` — push-notification content. A push is data, not a
 * component: a title and a body the OS renders in its own chrome, built by a
 * `pushTemplate`'s `content(parsedProps)` — final text, never placeholder-
 * expanded, so braces in user data survive. Transport is a separate concern
 * (`sendwend/apns`, `sendwend/fcm`).
 */

export type RenderedPush = PushContent;

export type PushRenderer = (
  template: string,
  props: Record<string, ScalarIR | undefined>
) => Promise<RenderedPush>;

/** A renderer over the registry, by template id; a TemplateValidationError means nothing may be sent. */
export function registryPushRenderer(pushes: Readonly<Record<string, PushTemplate>>): PushRenderer {
  const index = indexTemplates('push', pushes);
  return async (id, props) => renderPushContent(lookupTemplate(index, 'push', id), props);
}

/**
 * What a push copy said, for `MessageTracking.commit`: the notification as rendered, and the
 * device it went to (`recipient`: a token, or a web subscription's endpoint, never its keys).
 */
export function pushContent(recipient: string, push: RenderedPush): MessageContent {
  return {
    channel: 'push',
    recipient,
    title: push.title,
    body: push.body,
    ...(push.image === undefined ? {} : { image: push.image }),
    ...(push.url === undefined ? {} : { url: push.url }),
  };
}
