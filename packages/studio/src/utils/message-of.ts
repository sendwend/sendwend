/** The message of anything thrown, as a person reads it. */
export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
