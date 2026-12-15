import { discord } from './discord';
import { email } from './email';
import { push } from './push';
import { slack } from './slack';

/** Every channel's templates, as the config registers them. */
export const templates = { email, push, slack, discord };
