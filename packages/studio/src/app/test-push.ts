/**
 * This browser as a device for a test push: a service worker of the studio's own, on a scope that
 * controls no page, and a subscription with the browser's push service.
 */

const WORKER = '/__studio/test-send/push-worker.js';
/** How long a push service that does not answer is waited for: some networks reach none. */
const TIMEOUT_MS = 10_000;

/** What a notification shows, as the template's `content` gives it. */
export interface LocalPush {
  title: string;
  body: string;
  image?: string | undefined;
  url?: string | undefined;
}

/** This browser cannot be pushed to here, for a reason the message gives. */
export class PushUnavailableError extends Error {}

/** The browser's push service was not reached: a subscription it could not make, or did not in time. */
export class PushServiceError extends Error {}

/** Ask to show notifications, and register the worker that shows them. */
export async function registerPush(): Promise<ServiceWorkerRegistration> {
  if (!('serviceWorker' in navigator) || !('Notification' in window)) {
    throw new PushUnavailableError('this browser shows no notifications on this page');
  }
  if ((await Notification.requestPermission()) !== 'granted') {
    throw new PushUnavailableError(
      'notifications are blocked for this page: allow them in the browser’s site settings'
    );
  }
  const registration = await navigator.serviceWorker.register(WORKER);
  await within(TIMEOUT_MS, 'the service worker did not start', active(registration));
  return registration;
}

/** Not `serviceWorker.ready`: that waits for a worker that controls this page, and none does. */
function active(registration: ServiceWorkerRegistration): Promise<void> {
  const worker = registration.installing ?? registration.waiting;
  if (registration.active !== null || worker === null) return Promise.resolve();
  return new Promise((resolve, reject) => {
    worker.addEventListener('statechange', () => {
      if (worker.state === 'activated') resolve();
      if (worker.state === 'redundant') {
        reject(new PushUnavailableError('the service worker did not install'));
      }
    });
  });
}

/** The browser's subscription for this key: the one it has, or a new one (`renew`: always). */
export async function subscribe(
  registration: ServiceWorkerRegistration,
  publicKey: string,
  renew = false
): Promise<PushSubscription> {
  if (!('pushManager' in registration)) {
    throw new PushServiceError('this browser has no push service');
  }
  const key = bytesOf(publicKey);
  if (key === undefined) {
    throw new PushUnavailableError('VAPID_PUBLIC_KEY is not a VAPID public key');
  }
  const current = await registration.pushManager.getSubscription();
  if (current !== null) {
    if (!renew && sameBytes(current.options.applicationServerKey, key)) return current;
    /* Made with another key (another project's): the service would refuse this one's pushes. */
    await current.unsubscribe();
  }
  return within(
    TIMEOUT_MS,
    'the browser’s push service did not answer',
    registration.pushManager
      .subscribe({ userVisibleOnly: true, applicationServerKey: key })
      .catch((error: unknown) => {
        /* AbortError is the service; anything else (a key that is not one) is the project's. */
        if (error instanceof DOMException && error.name === 'AbortError') {
          throw new PushServiceError(error.message);
        }
        throw error;
      })
  );
}

function within<T>(ms: number, late: string, work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new PushServiceError(late)), ms);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** An uncompressed P-256 point, or undefined when the text is not one. */
function bytesOf(base64url: string): Uint8Array<ArrayBuffer> | undefined {
  try {
    const text = atob(base64url.replaceAll('-', '+').replaceAll('_', '/'));
    const bytes = Uint8Array.from(text, (character) => character.charCodeAt(0));
    return bytes.length === 65 && bytes[0] === 4 ? bytes : undefined;
  } catch {
    return undefined;
  }
}

function sameBytes(a: ArrayBuffer | null, b: Uint8Array): boolean {
  if (a === null || a.byteLength !== b.byteLength) return false;
  return new Uint8Array(a).every((byte, index) => byte === b[index]);
}

/** The same notification, without a push service in between. */
export async function showLocally(
  registration: ServiceWorkerRegistration,
  { title, body, image, url }: LocalPush
): Promise<void> {
  await registration.showNotification(title, {
    body,
    data: { url },
    ...(image === undefined ? {} : { image }),
  });
}
