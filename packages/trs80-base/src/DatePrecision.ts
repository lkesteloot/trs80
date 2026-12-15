import {assertNever} from "z80-base";

/**
 * How much of a Date is meaningful. File systems record dates at different precisions, and a JavaScript Date
 * can't say which one it came from.
 *
 * For every precision but MOMENT, the meaningful fields are the Date's local fields (getFullYear(), getMonth(),
 * and so on), and the less significant ones are the start of the period (the first of the month, midnight).
 */
export enum DatePrecision {
    /**
     * An exact instant, as host file times and Unix time stamps are.
     */
    MOMENT,

    /**
     * A wall-clock date and time to the minute with no time zone, as LDOS 5.3 or CP/M 3 time stamps are.
     */
    MINUTE,

    /**
     * A calendar day only.
     */
    DAY,

    /**
     * A month and year only, as TRSDOS 1.3 records.
     */
    MONTH,

    /**
     * A year only.
     */
    YEAR,
}

/**
 * A name for the precision, for display.
 */
export function datePrecisionToString(precision: DatePrecision): string {
    switch (precision) {
        case DatePrecision.MOMENT:
            return "moment";
        case DatePrecision.MINUTE:
            return "minute";
        case DatePrecision.DAY:
            return "day";
        case DatePrecision.MONTH:
            return "month";
        case DatePrecision.YEAR:
            return "year";
        default:
            assertNever(precision);
    }
}
