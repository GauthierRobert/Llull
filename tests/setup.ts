import '@testing-library/jest-dom/vitest';
import { installDefaultPlugins } from '@app/plugins';
import { setGeometryKernel } from '@core/geometry/kernel';
import { setGeometryQueryEngine } from '@core/geometry/geometryQueries';
import { setSpatialIndex } from '@core/geometry/spatialIndex';
import { setMeshProcessingEngine } from '@core/geometry/mesh/engine';
import { setFieldEngine } from '@core/geometry/field/engine';
import { setPhysicsEngine, setReferencePhysicsEngine } from '@core/dynamics/physicsEngine';
import { setMaterialLibraryProvider } from '@core/commands/libraryPort';
import { setFontProvider } from '@core/commands/fontPort';
import { setMediaPort } from '@core/commands/mediaPort';
import { setTimeSeriesPort } from '@core/geometry/timeSeries';
import { setPipingLibraryProvider } from '@aec/plant/catalog/libraryPort';

installDefaultPlugins();
// The `node` project shares modules across files: start every file from the same process defaults as a fresh import.
setGeometryKernel(null);
setPhysicsEngine(null);
setReferencePhysicsEngine(null);
setGeometryQueryEngine(null);
setSpatialIndex(null);
setMeshProcessingEngine(null);
setFieldEngine(null);
setMaterialLibraryProvider(null);
setFontProvider(null);
setMediaPort(null);
setTimeSeriesPort(null);
setPipingLibraryProvider(null);
