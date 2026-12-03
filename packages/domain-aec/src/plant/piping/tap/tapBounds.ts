/** Bounds of a tap shared by add_pipe_tap and the load validation (S3P-M11, FR-S3P-21). */

export const TAP_PURPOSES = ['drain', 'vent', 'instrument'] as const;
export const DEFAULT_TAP_STUB_MM = 100;
export const MAX_TAP_STUB_MM = 5000;
export const MAX_TAP_ID_LENGTH = 512;
export const MAX_TAP_OFFSET_MM = 1e7;
