/**
 * How old an observation may be and still count as the charger's current state.
 * Kept in its own dependency-neutral module so both the transports and the charging rules can use it.
 */
export const FRESHNESS_LIMIT_SECONDS = 10;
