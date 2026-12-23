import { Route as rootRoute } from './__root';
import {
  broadcastDetailRoute,
  broadcastFlowRoute,
  broadcastMetricsRoute,
  broadcastOverviewRoute,
  broadcastsIndexRoute,
} from './broadcasts';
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
  broadcastsIndexRoute,
  broadcastDetailRoute.addChildren([
    broadcastOverviewRoute,
    broadcastFlowRoute,
    broadcastMetricsRoute,
  ]),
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
