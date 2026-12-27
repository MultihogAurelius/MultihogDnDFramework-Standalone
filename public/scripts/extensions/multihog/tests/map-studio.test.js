import { describe, expect, it } from 'vitest';
import { createMapStudio, exportMapTemplate, importMapTemplate } from '../map-studio.js';
import { buildDungeonMapGraph, renderDungeonMapGraphSvg } from '../dungeon-map-graph.js';
import { projectDungeonMapForPlayer, preserveMapObservations } from '../dungeon-reality.js';

function hamlet() {
    return { version: 3, site: 'Hamlet', kind: 'SETTLEMENT', areas: [
        { id: 'square', name: 'Square', knowledge: 'VISITED', geometry: ['Cobblestones'], connections: [] },
    ], assets: [{ id: 'bell', name: 'Bell', kind: 'OBJECT', location: 'square', knowledge: 'KNOWN', state: 'ACTIVE' }] };
}

describe('map studio', () => {
    it('attaches an independent wing with remapped locks, containers, patrols and positions', () => {
        const draft = createMapStudio(hamlet());
        draft.add('Dock');
        draft.move('dock', { x: 10, y: 25 });
        draft.passage('square', { state: 'LOCKED', detail: 'Keep the gate key.' });
        const authored = draft.validate();
        authored.playerMemory = { areaOrder: ['square', 'dock'] };
        authored.assets.push({ id: 'sentry', name: 'Sentry', kind: 'CREATURE', state: 'ACTIVE', knowledge: 'UNREVEALED',
            location: 'dock', route: ['dock', 'square'], entity_id: 'runtime-sentry', cause: 'Prior patrol' });
        authored.assets[0].location = 'sentry';
        const template = exportMapTemplate(authored);
        expect(template.document.playerMemory).toBeUndefined();
        expect(template.document.assets[1].entity_id).toBeUndefined();
        expect(template.document.assets[1].cause).toBeUndefined();
        expect(importMapTemplate(template)).toEqual(template.document);

        const host = hamlet();
        host.areas[0].name = 'Market';
        const editor = createMapStudio(host);
        const copy = structuredClone(template);
        copy.document.areas[0].name = 'Warehouse';
        const preview = editor.previewTemplate(copy);
        expect(preview.assets.find(asset => asset.id === 'bell-2')?.location).toBe('sentry');
        expect(preview.assets.find(asset => asset.id === 'sentry')?.route).toEqual(['dock', 'square-2']);
        expect(preview.roomPositions.dock).toEqual({ x: 10, y: 25 });
        expect(preview.areas.find(area => area.id === 'dock').connections).toEqual([
            { to: 'square-2', state: 'LOCKED', detail: 'Keep the gate key.' },
        ]);
        editor.accept(preview);
        editor.select('square-2');
        editor.edit({ name: 'New Warehouse' });
        expect(copy.document.areas[0].name).toBe('Warehouse');
        expect(host.areas[0].name).toBe('Market');
        editor.undo();
        editor.undo();
        expect(editor.map).toEqual(host);
    });

    it('rejects template references that normalization could otherwise silently change', () => {
        const template = exportMapTemplate(hamlet());
        const missing = structuredClone(template);
        missing.document.assets[0].last_location = 'bell';
        expect(() => importMapTemplate(missing)).toThrow(/template location/);
        const duplicate = structuredClone(template);
        duplicate.document.areas.push({ ...duplicate.document.areas[0] });
        expect(() => importMapTemplate(duplicate)).toThrow(/Duplicate/);
        const position = structuredClone(template);
        position.document.roomPositions = { 'missing-room': { x: 1, y: 2 } };
        expect(() => importMapTemplate(position)).toThrow(/Room positions/);
    });
    it('changes only the default arrival, preserving selection, observations and fog order', () => {
        const seed = createMapStudio(hamlet());
        seed.setEntrance();
        expect(seed.dirty).toBe(false);
        seed.add('Provisioner');
        seed.edit({ knowledge: 'VISITED' });
        seed.select('square');
        seed.add('Gatehouse');
        const original = seed.validate();
        const draft = createMapStudio(original, 'Hamlet :: Provisioner');
        expect(draft.room.id).toBe('provisioner');
        draft.select('gatehouse');
        draft.setEntrance();
        draft.setEntrance();
        expect(() => draft.remove()).toThrow(/Set Entrance/);
        draft.undo();
        expect(draft.dirty).toBe(false);
        expect(draft.room.id).toBe('gatehouse');
        draft.redo();
        expect(draft.room.id).toBe('gatehouse');
        const edited = draft.validate();
        expect(edited.areas).toEqual([original.areas[2], ...original.areas.slice(0, 2)]);
        const saved = preserveMapObservations(original, edited);
        expect(projectDungeonMapForPlayer(saved)).toEqual(projectDungeonMapForPlayer(original));
        const svg = map => renderDungeonMapGraphSvg(buildDungeonMapGraph(map));
        expect(svg(saved)).toEqual(svg(original));
        expect(svg(saved)).toContain('data-fog');
        expect(svg(saved)).not.toMatch(/gatehouse|entrance|⚑/i);
        expect(renderDungeonMapGraphSvg(buildDungeonMapGraph(saved, { playerFacing: false }))).toContain('Gatehouse (entrance)');
        draft.edit({ name: 'West Gate' });
        expect(draft.validate().areas[0]).toMatchObject({ id: 'gatehouse', name: 'West Gate' });
        expect(createMapStudio(original).map.areas[0].id).toBe('square');
    });

    it('copies geometry only, preserves identity and keeps edits out of player observations', () => {
        const original = hamlet();
        const draft = createMapStudio(original);
        draft.add('Fish market', true);
        draft.edit({ name: 'Quay', knowledge: 'DISCOVERED' });
        draft.passage('square', { state: 'LOCKED', detail: 'Gate key' });
        const saved = draft.validate();
        expect(saved.areas[1]).toMatchObject({ id: 'fish-market', name: 'Quay', geometry: ['Cobblestones'] });
        expect(saved.assets).toHaveLength(1);
        expect(saved.areas[0].connections).toEqual([{ to: 'fish-market', state: 'LOCKED', detail: 'Gate key' }]);
        expect(saved.areas[1].connections).toEqual([{ to: 'square', state: 'LOCKED', detail: 'Gate key' }]);
        expect(original).toEqual(hamlet());
        expect(projectDungeonMapForPlayer(preserveMapObservations(original, saved)).areas).toEqual(original.areas);
    });

    it('commits one move at a time and keeps positions tied to stable room IDs', () => {
        const original = hamlet();
        const draft = createMapStudio(original);
        const point = { x: 340, y: 150 };
        draft.move('square', point);
        draft.move('square', point);
        draft.undo();
        expect(draft.dirty).toBe(false);
        draft.redo();
        draft.add('Dock', true);
        expect(draft.validate().roomPositions).toEqual({ square: point });
        draft.move('dock', { x: 1, y: 2 });
        draft.edit({ name: 'Quay' });
        const saved = draft.validate();
        expect(saved.roomPositions.dock).toEqual({ x: 1, y: 2 });
        const reopened = createMapStudio(saved);
        reopened.resetLayout();
        expect(reopened.validate().roomPositions).toBeUndefined();
        reopened.undo();
        expect(reopened.validate()).toEqual(saved);
        reopened.select('dock');
        reopened.remove();
        expect(reopened.validate().roomPositions).toEqual({ square: point });
        expect(createMapStudio(saved).map.roomPositions.dock).toEqual({ x: 1, y: 2 });
        expect(original).toEqual(hamlet());
    });

    it('groups keystrokes, restores selection and drops redo after a new change', () => {
        const draft = createMapStudio(hamlet());
        draft.add('Docks');
        const input = {};
        draft.edit({ name: 'P' }, input);
        draft.edit({ name: 'Pier' }, input);
        draft.undo();
        expect(draft.room.name).toBe('Docks');
        draft.undo();
        expect(draft.room.id).toBe('square');
        expect(draft.dirty).toBe(false);
        draft.redo();
        expect(draft.room.id).toBe('docks');
        draft.remove();
        expect(draft.canRedo).toBe(false);
        expect(draft.room.connections).toEqual([]);
    });

    it('blocks orphaned rooms, ambiguous names, invalid visibility and asset references', () => {
        const draft = createMapStudio(hamlet());
        expect(() => draft.remove()).toThrow(/at least one/);
        draft.add('Docks');
        draft.passage('square', null);
        expect(() => draft.validate()).toThrow(/Docks/);
        draft.undo();
        draft.edit({ name: 'The Square' });
        expect(() => draft.validate()).toThrow(/distinct/);
        draft.undo();
        draft.select('square');
        expect(() => draft.remove()).toThrow(/Bell/);
        draft.edit({ knowledge: 'UNREVEALED' });
        expect(() => draft.validate()).toThrow(/visibility/);
    });

    it('reserves remembered IDs and protects the occupied room and patrol routes', () => {
        const map = hamlet();
        map.playerMemory = { areas: [{ id: 'harbor', record: null }] };
        const draft = createMapStudio(map, 'Hamlet :: Square');
        expect(() => draft.remove()).toThrow(/party/);
        draft.add('Harbor');
        expect(draft.room.id).toBe('harbor-2');
        const saved = draft.validate();
        saved.assets[0].route = ['harbor-2'];
        const reopened = createMapStudio(saved);
        reopened.select('harbor-2');
        expect(() => reopened.remove()).toThrow(/Bell/);
    });
});
