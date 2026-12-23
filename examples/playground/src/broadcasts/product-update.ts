import { broadcast } from 'sendwend';
import { email } from '../email';
import { purchaser } from '../workflows/segments';

/** The monthly product update: launched once a month, each launch reaching every purchaser. */
export const productUpdate = broadcast({
  id: 'product_update',
  name: 'Monthly Product Update',
  description: 'What shipped this month, to everyone who has bought.',
  audience: purchaser,
}).email(email.reengageProductHighlights);
