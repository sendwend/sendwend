# @sendwend/core

The part of [Sendwend](https://github.com/sendwend/sendwend) an api needs to send events: the
contract (`defineContract`), the template factories, and `JourneyClient` (over HTTP, Cloudflare
Queues or AWS SQS). It has no dependencies, and `zod` is its only peer, so the service that emits
events does not pull in React, a database driver or the engine.

```bash
pnpm add @sendwend/core zod
```

```ts
import { defineContract } from '@sendwend/core';
import { JourneyClient } from '@sendwend/core/client';
import { looseObject, optional, email, strictObject, string } from 'zod/mini';

export const contract = defineContract({
  events: { sign_up: looseObject({ method: string() }) },
  profile: strictObject({ email: optional(email()), name: string() }),
});

const journeys = new JourneyClient({
  contract,
  origin: 'https://workflow.acme.test',
  token: process.env.WORKFLOW_API_TOKEN,
});

await journeys.ingest({
  userId: user.id,
  profile: { email: user.email, name: user.name },
  events: [{ event: 'sign_up', payload: { method: 'google' }, id: `sign_up-${user.id}` }],
});
```

The `sendwend` package re-exports all of this, so a project that already depends on it imports
from there. See [Sending events](https://sendwend.com/docs/integrations/sending-events) and
[Monorepo](https://sendwend.com/docs/integrations/monorepo).
