---
'@sendwend/core': minor
'sendwend': minor
---

`JourneyClient.queue()` takes an array of batches as well as one. Every batch is validated before any is sent, then they go out with Cloudflare Queues `sendBatch` (100 messages / 256 KB per call) or SQS `SendMessageBatch` (10 entries / 256 KiB per call), split automatically; custom transports are called once per batch. A send that fails part way throws `JourneyQueueError` with the batches that were not queued.
