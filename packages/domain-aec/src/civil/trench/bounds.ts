/** Bounds of a trench shared by the command schema and the load validation (one source: a loaded file passes exactly what the commands accept). */

/** Most points of intersection of a trench path. */
export const MAX_TRENCH_POINTS = 10000;
/** Most ids a trench may list as placed in it. */
export const MAX_TRENCH_CONTAINS = 1000;
/** Longest id in `contains`. */
export const MAX_TRENCH_ID_LENGTH = 512;
/** Largest side slope accepted (horizontal per 1 vertical). */
export const MAX_SIDE_SLOPE = 10;
