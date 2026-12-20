import { defineConfig } from 'sendwend';
import { contract } from './src/contract';
import { templates } from './src/templates';
import {
  activated,
  checkoutRecovery,
  inactive7d,
  postPurchase,
  proUsers,
  purchasers,
  reengagement,
  trialEnding,
  welcome,
  winback,
} from './src/workflows';

export default defineConfig({
  title: 'Workflow Studio · Node quickstart',
  contract,
  workflows: [welcome, checkoutRecovery, reengagement, trialEnding, winback, postPurchase],
  segments: [activated, proUsers, inactive7d, purchasers],
  templates,
  email: { unsubscribeUrl: 'https://sendwend.com/email-preferences' },
  // One day of journey time takes 10 seconds locally: the 3-day delay passes in 30 seconds
  runtime: { development: { timeScale: 8640, logMessages: true } },
});
