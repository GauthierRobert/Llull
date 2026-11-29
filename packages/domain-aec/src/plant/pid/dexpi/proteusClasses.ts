/** DEXPI classes llull maps (the class list the symbol library of M5 covers); any other class is imported as `Custom` (DEXPI_UNMAPPED_CLASS). */

export const KNOWN_EQUIPMENT_CLASSES: ReadonlySet<string> = new Set([
  'CentrifugalPump',
  'ReciprocatingPump',
  'RotaryPump',
  'Tank',
  'PressureVessel',
  'ProcessColumn',
  'ColumnSection',
  'ColumnPackingsArrangement',
  'PlateHeatExchanger',
  'TubularHeatExchanger',
  'Compressor',
  'Blower',
  'Fan',
  'Filter',
  'Agitator',
  'Mixer',
  'Chamber',
  'Impeller',
  'Displacer',
  'TubeBundle',
  'Vessel',
  'Separator',
  'Centrifuge',
  'FilteringCentrifuge',
  'SedimentalCentrifuge',
  'Boiler',
  'SteamGenerator',
  'Turbine',
  'SteamTurbine',
  'GasTurbine',
  'Silo',
  'Dryer',
  'ConvectionDryer',
  'Crusher',
  'Mill',
  'Conveyor',
]);

/**
 * DEXPI classes that exist only INSIDE an equipment (`Equipment/Equipment` in Proteus 1.3, a composition in 2.0). A tagged top-level equipment of
 * one of these classes is not valid DEXPI: authoring refuses them (PID_CLASS_SUBEQUIPMENT) and the exporter writes a stored one as `CustomEquipment`.
 */
export const SUB_EQUIPMENT_CLASSES: ReadonlySet<string> = new Set([
  'Chamber',
  'Impeller',
  'Displacer',
  'TubeBundle',
  'ColumnPackingsArrangement',
]);

/** Top-level equipment classes a sub-equipment class is usually mistaken for, offered by the refusal. */
export const TOP_LEVEL_EQUIPMENT_HINT =
  'Vessel, PressureVessel, Tank, Silo, Centrifuge, FilteringCentrifuge, Boiler, SteamTurbine, Separator';

export const KNOWN_PIPING_CLASSES: ReadonlySet<string> = new Set([
  'BallValve',
  'GlobeValve',
  'GateValve',
  'ButterflyValve',
  'PlugValve',
  'NeedleValve',
  'DiaphragmValve',
  'SwingCheckValve',
  'SpringLoadedGlobeSafetyValve',
  'OperatedValve',
  'PipeTee',
  'PipeReducer',
  'PipeFitting',
  'BlindFlange',
  'Flange',
  'RestrictionOrifice',
]);

/** Units of measure (DEXPI `Units`) read as quantities; any other unit keeps the value as text flagged unverified (DEXPI_ATTRIBUTE_UNIT). */
export const KNOWN_UNITS: ReadonlySet<string> = new Set([
  'Millimetre',
  'Centimetre',
  'Metre',
  'Bar',
  'Pascal',
  'KiloPascal',
  'MegaPascal',
  'DegreeCelsius',
  'Kelvin',
  'Percent',
  'Watt',
  'Kilowatt',
  'Kilogram',
  'SquareMetre',
  'CubicMetre',
  'Litre',
  'CubicMetrePerHour',
  'KilowattPerSquareMetreKelvin',
  'MetreSquared',
  'MetreCubed',
  'MetreCubedPerHour',
  'ReciprocalMinute',
  'MetrePerSecond',
  'Hertz',
  'Joule',
  'Kilojoule',
  'Newton',
  'Second',
  'Minute',
  'Hour',
]);

/** Drawing unit (PlantInformation `Units`) -> millimetres. */
export const DRAWING_UNIT_TO_MM: Readonly<Record<string, number>> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
