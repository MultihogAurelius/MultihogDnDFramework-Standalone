import { convertFromKm } from './distance-units.js';

const FEET_PER_MILE = 5280;
const LOCAL_DISTANCE_MI = 0.1;

function imperialDistance(km, local = false) {
    const miles = convertFromKm(km, 'imperial');
    return local && miles < LOCAL_DISTANCE_MI
        ? { value: Number((miles * FEET_PER_MILE).toPrecision(6)), unit: 'ft' }
        : { value: Number(miles.toPrecision(6)), unit: 'mi' };
}

const travelDistances = {
    directKm: ['directDistance', true],
    closestKm: ['closestDistance', true],
    coveredKm: ['coveredDistance'],
    alongKm: ['alongDistance'],
    remainingKm: ['remainingDistance'],
    distanceCoveredKm: ['distanceCovered'],
    km: ['distance'],
};

function travelFields(value) {
    return Object.fromEntries(Object.entries(value).map(([key, field]) => {
        if (Object.hasOwn(travelDistances, key)) {
            const [name, local] = travelDistances[key];
            return [name, imperialDistance(field, local)];
        }
        switch (key) {
            case 'speedKmh':
                return ['speed', { value: imperialDistance(field).value, unit: 'mph' }];
            case 'bendsKmFromOrigin':
                return ['bendsFromOrigin', field.map(km => imperialDistance(km))];
            case 'roads':
                return [key, roadDistances(field, 3)];
            case 'nearby':
            case 'nearbyTraffic':
            case 'roadAccess':
            case 'roadAhead':
            case 'sites':
                return [key, field.map(travelFields)];
            case 'departure':
                return [key, travelFields(field)];
            default:
                return [key, field];
        }
    }));
}

function distanceText({ value, unit }) {
    return value + ' ' + unit;
}

export function presentTravelDistances(report, mode) {
    if (mode !== 'imperial' || !report || typeof report !== 'object') return report;
    const displayed = travelFields(report);
    if (report.finalStretch) {
        const segment = displayed.roadAhead.at(-1);
        displayed.finalStretch = 'All bends are behind you. Follow the road straight '
            + segment.bearing + ' for ' + distanceText(segment.distance) + ' to ' + displayed.headingTo + '.';
    }
    if (report.completedApproach) {
        displayed.completedApproach = 'Traveled ' + distanceText(displayed.distanceCovered)
            + (displayed.displacementBearing ? ' ' + displayed.displacementBearing : '')
            + ' across country to ' + displayed.onRoad
            + '. Stopped ' + distanceText(displayed.coveredDistance) + ' along the road from '
            + displayed.from + '. No distance along the road this turn.';
    }
    return displayed;
}

function roadDistances(roads, index) {
    return roads.map(road => road.map((value, i) => i === index ? imperialDistance(value) : value));
}

function siteDistances(sites) {
    return sites.map(([name, bearing, km]) => km === undefined
        ? [name] : [name, bearing, imperialDistance(km, true)]);
}

function territoryDistances({ radiusKm, centerKm, ...territory }) {
    return {
        ...territory,
        radius: imperialDistance(radiusKm),
        ...(centerKm !== undefined ? { centerDistance: imperialDistance(centerKm, true) } : {}),
    };
}

export function presentSpatialScene(scene, mode) {
    if (mode !== 'imperial') return scene;
    const { nearbyKm, sitesInTerritoryKm, roads, onward, territories, territoryAnchor, travel, ...context } = scene;
    return {
        ...context,
        distanceUnit: 'mi',
        ...(nearbyKm ? { nearby: siteDistances(nearbyKm) } : {}),
        ...(sitesInTerritoryKm ? { sitesInTerritory: siteDistances(sitesInTerritoryKm) } : {}),
        ...(roads ? { roads: roadDistances(roads, typeof roads[0]?.[2] === 'number' ? 2 : 3) } : {}),
        ...(onward ? { onward: roadDistances(onward, 3) } : {}),
        ...(territories ? { territories: territories.map(territoryDistances) } : {}),
        ...(territoryAnchor ? { territoryAnchor: territoryDistances(territoryAnchor) } : {}),
        ...(travel ? { travel: presentTravelDistances(travel, mode) } : {}),
    };
}
