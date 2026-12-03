/** Size limits of the probabilistic model (PRB-DIM-CAP): they bound the work of FORM / SORM, which evaluates g 4 n² times. */

/** Most random variables a model holds: the FORM / SORM u space has this many dimensions at most (n = 100 runs SORM in about 2 s). */
export const MAX_RANDOM_VARIABLES = 100;

/** Longest limit-state expression (characters): one evaluation parses it, so the SORM cost grows with its length. */
export const MAX_EXPRESSION_LENGTH = 4_000;

/** Most limit states a model holds: check_probabilistic runs FORM on every one of them. */
export const MAX_LIMIT_STATES = 20;
