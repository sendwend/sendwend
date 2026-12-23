import { broadcast } from 'sendwend';
import { email } from '../email';
import { push } from '../push';
import { activeSubscriber } from '../workflows/segments';

/** A send someone launches: every active subscriber, one shared coupon code fixed in the code. */
export const newYearSale = broadcast({
  id: 'new_year_sale',
  name: 'New Year Sale',
  description: 'One coupon for every active subscriber, launched when marketing is ready.',
  audience: activeSubscriber,
})
  .push(push.christmasPromo, { coupon: 'NEWYEAR26' })
  .email(email.limitedTimeOffer, { coupon: 'NEWYEAR26', expiresIn: '72 hours' });
