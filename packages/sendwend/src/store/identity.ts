/**
 * Who an instance belongs to now. A journey an anonymous subject started moves to the user when
 * they sign in as an existing one, with its entry: read per use, because a wait can outlast the
 * sign-in.
 */
export async function instanceOwner(
  store: { entryOwner(instanceId: string): Promise<string | undefined> },
  instanceId: string,
  startedAs: string
): Promise<string> {
  return (await store.entryOwner(instanceId)) ?? startedAs;
}
