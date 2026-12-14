import { Route as rootRoute } from './__root';
import { designSystemEntryRoute, designSystemIndexRoute, designSystemRoute } from './design-system';
import { emailRoute, emailsIndexRoute } from './emails';
import { homeRoute } from './home';
import { workflowMetricsRoute } from './metrics';
import { peopleRoute } from './people';
import { personRoute } from './person';
import { segmentOverviewRoute } from './segment-overview';
import { segmentDetailRoute, segmentsRoute } from './segments';
import { settingsRoute } from './settings';
import { workflowCanvasRoute, workflowDetailRoute, workflowsIndexRoute } from './workflows';

export const routeTree = rootRoute.addChildren([
  homeRoute,
  workflowsIndexRoute,
  workflowDetailRoute.addChildren([workflowCanvasRoute, workflowMetricsRoute]),
  peopleRoute,
  personRoute,
  segmentsRoute,
  segmentDetailRoute.addChildren([segmentOverviewRoute]),
  emailsIndexRoute,
  emailRoute,
  settingsRoute,
  designSystemRoute.addChildren([designSystemIndexRoute, designSystemEntryRoute]),
]);
