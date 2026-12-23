/**
 * Client for the studio's dev-server endpoints. The studio views source and
 * never writes it — edits happen in the editor and reach the page through
 * Vite. The one POST sends a test copy of a template to a real inbox.
 */

/** Query params in, JSON out. Used to resolve a node's captured position to a line on disk. */
export async function studioGet<T>(path: string, params: Record<string, unknown>): Promise<T> {
  const query = new URLSearchParams(
    Object.entries(params).map(([key, value]) => [key, String(value)])
  );
  const response = await fetch(`${path}?${query.toString()}`);
  const payload = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(payload.error ?? `${response.status} ${response.statusText}`);
  return payload;
}

/** Thrown by `studioPost` with the server's reason and, for a refused prop, its field paths. */
export class StudioRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly issues?: { path: string; message: string }[]
  ) {
    super(message);
  }
}

/**
 * JSON in, JSON out, for the one endpoint with an effect outside the project: a test send.
 * Nothing it posts writes source — the studio still never changes the project.
 */
export async function studioPost<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = (await response.json()) as T & {
    error?: string;
    issues?: { path: string; message: string }[];
  };
  if (!response.ok) {
    throw new StudioRequestError(
      payload.error ?? `${response.status} ${response.statusText}`,
      response.status,
      payload.issues
    );
  }
  return payload;
}
