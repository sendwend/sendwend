/** Where a user stands with erasure: see `JourneyStore.erasureState`. */
export type ErasureState = 'none' | 'erasing' | 'erased';

/**
 * The user has an erasure tombstone — requested and under way, or carried out — so nothing may
 * be written about them: a write that got through would come back after the erase, or bring an
 * erased user back. Thrown by the store from the conditional write itself (the gate), and by the
 * entry points that check first for a fast answer; the HTTP surface answers 410.
 */
export class UserErasedError extends Error {
  override readonly name = 'UserErasedError';
  /** The tombstone is permanent: a retry meets it again. */
  readonly retryable = false;
  constructor(readonly subject: string) {
    super(`user ${subject} is erased`);
  }
}

/**
 * The subject was merged into a user's while this write was on its way (a visitor signed in as
 * someone already known): what is written about it now would belong to nobody. Nothing was
 * written; resolving the ids again finds the user, so a retry of the whole call succeeds.
 */
export class SubjectMergedError extends Error {
  override readonly name = 'SubjectMergedError';
  readonly retryable = true;
  constructor(readonly subject: string) {
    super(`subject ${subject} was merged into another; resolve the ids again`);
  }
}
