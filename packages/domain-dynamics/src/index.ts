/** Public API of the rigid-body dynamics package: the plugin the composition root installs. */

// rigid-body dynamics plugin
export { dynamicsPlugin } from './plugin';

// simulation report, load overlay and reaction views for the UI
export { type LoadLayer, bodyCentres, dynamicsLoads, type LoadItem, LOAD_LAYERS, formatQuantity } from './sim/dynamicsLoads';
export { type SimulationData } from './sim/simulationReport';
export { reactionsOf, type ReactionsView } from './sim/reactionsView';

// torque-speed limit lines of a datasheet motor (Drives panel chart)
export { torqueSpeedEnvelope } from './sim/actuators/envelope';
export { type XySeries } from './sim/driveCharts';

// ArduPilot JSON SITL bridge: lock-step vehicle session over the flight laws (the UDP loop is the server's)
export { compileSitlVehicle, hoverPwm, type SitlVehicle, type SitlVehicleOptions } from './flight/sitl/sitlVehicle';
export { isCalm } from './flight/wind';
export { DEFAULT_GROUND_FRICTION, DEFAULT_ROLLING_RESISTANCE } from './flight/sitl/groundContact';
export { createSitlSession, type SitlSession, type SitlSessionOptions } from './flight/sitl/sitlSession';
