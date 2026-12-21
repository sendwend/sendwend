import { Route as rootRoute } from './__root';
import { designSystemEntryRoute, designSystemIndexRoute, designSystemRoute } from './design-system';
import { emailRoute, emailsIndexRoute } from './emails';
import { homeRoute, settingsRedirect } from './home';
import { messageRoute, messagesRoute } from './messages';
import { workflowMetricsRoute } from './metrics';
import { peopleRoute } from './people';
import { personRoute } from './person';
import { segmentOverviewRoute } from './segment-overview';
import { segmentDetailRoute, segmentsRoute } from './segments';
import { workflowCanvasRoute, workflowDetailRoute, workflowsIndexRoute } from './workflows';

export const routeTree = rootRoute.addChildren([
  homeRoute,
  settingsRedirect,
  workflowsIndexRoute,
  workflowDetailRoute.addChildren([workflowCanvasRoute, workflowMetricsRoute]),
  peopleRoute,
  personRoute,
  messagesRoute,
  messageRoute,
  segmentsRoute,
  segmentDetailRoute.addChildren([segmentOverviewRoute]),
  emailsIndexRoute,
  emailRoute,
  designSystemRoute.addChildren([designSystemIndexRoute, designSystemEntryRoute]),
]);
