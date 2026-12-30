/** Browser preference for World Map display and Narrator distance presentation. Internal storage is always km. */
export const DISTANCE_UNITS_KEY = 'multihog.distanceUnits';
const KM_PER_MILE = 1.609344;

export function getDistanceUnits() {
    try {
        return globalThis.localStorage?.getItem(DISTANCE_UNITS_KEY) === 'imperial' ? 'imperial' : 'metric';
    } catch {
        return 'metric';
    }
}

export function setDistanceUnits(mode) {
    const next = mode === 'imperial' ? 'imperial' : 'metric';
    try {
        globalThis.localStorage?.setItem(DISTANCE_UNITS_KEY, next);
    } catch {
        // Ignore storage errors in restricted contexts.
    }
    return next;
}

export function defaultDistanceUnit(mode = getDistanceUnits()) {
    return mode === 'imperial' ? 'mi' : 'km';
}

export function distanceUnitChoices(mode = getDistanceUnits()) {
    return mode === 'imperial' ? ['mi', 'ft', 'km', 'm'] : ['km', 'm', 'mi', 'ft'];
}

export function convertFromKm(km, mode = getDistanceUnits()) {
    return mode === 'imperial' ? km / KM_PER_MILE : km;
}

export function formatDistance(km, { mode = getDistanceUnits(), decimals, precision } = {}) {
    const value = convertFromKm(km, mode);
    const label = mode === 'imperial' ? 'mi' : 'km';
    const text = precision !== undefined
        ? String(Number(value.toPrecision(precision)))
        : decimals !== undefined
            ? value.toFixed(decimals)
            : String(Number(value.toFixed(2)));
    return `${text} ${label}`;
}
