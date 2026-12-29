import { describe, expect, it, vi } from 'vitest';
import { createChronicleReader, chronicleRequest, entityHistory, readChronicle } from '../../../multihog/chronicle-reader.js';

vi.mock('../../../multihog/studio-assistant.js', () => ({ askStudio: vi.fn() }));

describe('Chronicle reader', () => {
    it('writes the latest account on opt-in and shares it across polling redraws', async () => {
        const { askStudio } = await import('../../../multihog/studio-assistant.js');
        askStudio.mockResolvedValue(JSON.stringify({ places: [{ key: 'p0', prose: 'The gate held.', sources: [1],
            beats: [{ sources: [1], title: 'The gate held', caption: 'The gate held through the storm.' }] }] }));
        const reader = createChronicleReader();
        const event = { id: 'step/1', kind: 'changed', name: 'Gate', subject: 'gate', site: { id: 'port' } };
        const ticks = [{ id: 'step', activity: { events: [event] } }];
        function element() {
            return { children: [], setAttribute() {}, append(...nodes) { this.children.push(...nodes); } };
        }
        vi.stubGlobal('document', { createElement: element });
        try {
            const draw = () => {
                const root = element();
                reader.history(root, ticks, () => {}, () => '');
                const paragraph = element();
                reader.story(root, new Map([['site/port', { label: 'Port', events: [{ event, index: 0 }] }]]),
                    'step', null, [paragraph], [[]], ticks[0].activity);
                return { root, paragraph };
            };
            const toggle = draw().root.children[0].children[0];
            expect(askStudio).not.toHaveBeenCalled();
            toggle.checked = true;
            toggle.onchange();
            const first = draw(), refreshed = draw();
            expect(reader.cues('step', ticks[0].activity)).toEqual([]);
            await vi.waitFor(() => expect(refreshed.paragraph.textContent).toBe('The gate held.'));
            expect(first.paragraph.textContent).toBe('The gate held.');
            expect(askStudio).toHaveBeenCalledOnce();
            expect(reader.cues('step', ticks[0].activity)).toMatchObject([{ eventIds: ['step/1'], title: 'The gate held' }]);
            expect(reader.cues('step', { events: [{ ...event, name: 'Edited gate' }] })).toEqual([]);
            reader.history(element(), [], () => {}, () => '');
            expect(reader.cues('step', ticks[0].activity)).toEqual([]);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('shows a merged log for just the checked identities and returns to the Chronicle', () => {
        const reader = createChronicleReader();
        const ticks = [{ id: 'step', activity: { events: ['A', 'B', 'C'].map(name => ({ name, entityId: name })) } }];
        function element() {
            return { children: [], setAttribute() {}, append(...nodes) { this.children.push(...nodes); } };
        }
        vi.stubGlobal('document', { createElement: element });
        try {
            const draw = () => {
                const root = element();
                const history = reader.history(root, ticks, () => {}, event => event.name);
                return { root, history };
            };
            const first = draw();
            expect(first.history).toBe(false);
            const choices = first.root.children[1].children[2].children;
            for (const label of choices.slice(0, 2)) {
                label.children[0].checked = true;
                label.children[0].onchange();
            }
            const result = draw();
            expect(result.history).toBe(true);
            expect(result.root.children.at(-1).children.map(item => item.textContent)).toEqual(['A', 'B']);
            result.root.children[1].onclick();
            expect(draw().history).toBe(false);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('links trips to renamed people and records a shared encounter once', () => {
        const departure = { kind: 'departure', journeyId: 'trip', entityId: 'a', name: 'Scout', at: 1 };
        const leg = { ...departure, from: 1, to: 5 };
        const meeting = { kind: 'encounter', at: 5, parties: [{ journeyId: 'trip', name: 'Scout' }, { journeyId: 'other', name: 'Scout' }] };
        const arrival = { ...departure, kind: 'arrival', name: 'Guide', at: 8, localCarrierId: 'new', to: { id: 'port' } };
        const change = { kind: 'changed', site: arrival.to, name: 'Guide', subject: 'new' };
        const { subjects, rows } = entityHistory([
            { id: '2', activity: { events: [arrival, change] } },
            { id: '1', activity: { events: [departure, meeting], legs: [leg] } },
        ]);
        expect(subjects.size).toBe(2);
        expect(rows.map(row => row.keys)).toEqual([['entity/a'], ['entity/a', 'trip/other'], ['entity/a'], ['entity/a'], ['entity/a']]);
        expect(rows.map(row => row.event.kind)).toEqual(['departure', 'encounter', 'travel', 'arrival', 'changed']);
        expect(subjects.get('entity/a').name).toBe('Guide');
    });

    it('separates local IDs across sites and after removal', () => {
        const event = { subject: 'a', name: 'Guard', kind: 'removed', site: { id: 'port' } };
        const { subjects } = entityHistory([
            { id: '2', activity: { events: [{ ...event, kind: 'added' }] } },
            { id: '1', activity: { events: [event, { ...event, site: { id: 'hamlet' } }] } },
        ]);
        expect(subjects.size).toBe(3);
    });

    it('limits background to the same site and rejects unrelated sources or lists', () => {
        const event = { name: 'Crew', site: { id: 'port' }, kind: 'changed' };
        const request = chronicleRequest(new Map([['site/port', { label: 'Port', events: [{ event, index: 1 }] }]]),
            { events: [event, { ...event, site: { id: 'hamlet' } }] });
        expect(request.places[0].prior).toHaveLength(1);
        const account = (ref, prose) => readChronicle(JSON.stringify({ places: [{ key: 'p0', prose, sources: [ref] }] }), request);
        expect(account(2, 'The crew returned.')[0].prose).toBe('The crew returned.');
        expect(() => account(1, 'Wrong site.')).toThrow();
        expect(() => account(2, '- Crew changed')).toThrow();
    });

    it('keeps valid beats and prose when a sibling is missing or cites a different place or minute', () => {
        const request = { places: [
            { key: 'p0', current: [{ ref: 1, minute: 0 }, { ref: 2 }] },
            { key: 'p1', current: [{ ref: 3 }] },
        ] };
        const beat = { title: 'The gate held', caption: 'Repairs held through the storm.', sources: [1] };
        const account = readChronicle(JSON.stringify({ places: [{ key: 'p0', prose: 'The repairs held.', sources: [1],
            beats: [{ ...beat, sources: [3] }, { ...beat, sources: [1, 2] }, { ...beat, title: '<b>Gate</b>' },
                { ...beat, sources: [1, 1], icon: 'crossed-swords', x: 900 }, beat] }] }), request);
        expect(account[1]).toBeNull();
        expect(account[0].beats).toEqual([{ ...beat, icon: 'neutral', effect: 'badge', prominence: 'normal' }]);
    });

    it('hydrates saved accounts with zero requests, prefers complete account when filtered, and skips saved ticks in auto mode', async () => {
        const { askStudio } = await import('../../../multihog/studio-assistant.js');
        askStudio.mockReset();
        const reader = createChronicleReader();
        const event = { id: 'tick-1/1', kind: 'changed', name: 'Gate', subject: 'gate', site: { id: 'port', label: 'Salt Port' } };
        const saved = {
            id: 'acc-1',
            tickId: 'tick-1',
            selectionKey: '',
            isComplete: true,
            revision: 1,
            payload: {
                places: [{ key: 'p0', placeKey: 'site/port', location: 'Salt Port', prose: 'Saved from SQLite.', sources: [1], sourceEventIds: ['tick-1/1'] }],
                cues: [{ sources: [1], eventIds: ['tick-1/1'], title: 'Saved cue', caption: 'Hydrated caption.', icon: 'hammer', effect: 'pulse', prominence: 'normal' }],
                omittedGroups: [{ placeKey: 'site/hamlet', reason: 'EXCEEDS_INPUT_BUDGET' }],
            },
        };
        const ticks = [{ id: 'tick-1', activity: { events: [event] }, chronicles: [saved] }];
        function element() {
            return {
                children: [],
                classList: { toggle(cls, on) { this[cls] = on; } },
                setAttribute() {},
                append(...nodes) { this.children.push(...nodes); },
            };
        }
        vi.stubGlobal('document', { createElement: element });
        try {
            const root = element();
            reader.history(root, ticks, () => {}, () => '');
            const toggle = root.children[0].children[0];
            toggle.checked = true;
            toggle.onchange();

            const filteredBar = element();
            const filteredParagraph = element();
            const filteredDisclosure = element();
            reader.story(
                filteredBar,
                new Map([['site/port', { label: 'Salt Port', events: [{ event, index: 0 }] }]]),
                'tick-1',
                null,
                [filteredParagraph],
                [[{ el: filteredDisclosure, ref: 1, eventId: 'tick-1/1' }]],
                ticks[0].activity,
                { siteId: 'port', chronicleTarget: { ownerKind: 'world', ownerId: '00000000-0000-0000-0000-000000000001', tickId: 'tick-1' } },
            );
            expect(filteredParagraph.textContent).toBe('Saved from SQLite.');
            expect(filteredDisclosure.classList['is-cited']).toBe(true);
            expect(filteredBar.children[0].hidden).toBe(true);
            expect(filteredBar.children[1].textContent).toContain('Some oversized event groups remain in Recorded events.');
            expect(reader.cues('tick-1', ticks[0].activity)).toMatchObject([{ title: 'Saved cue', eventIds: ['tick-1/1'] }]);
            expect(askStudio).not.toHaveBeenCalled();

            const bar = element();
            const paragraph = element();
            const disclosureEl = element();
            reader.story(
                bar,
                new Map([['site/port', { label: 'Salt Port', events: [{ event, index: 0 }] }]]),
                'tick-1',
                null,
                [paragraph],
                [[{ el: disclosureEl, ref: 1, eventId: 'tick-1/1' }]],
                ticks[0].activity,
                { chronicleTarget: { ownerKind: 'world', ownerId: '00000000-0000-0000-0000-000000000001', tickId: 'tick-1' } },
            );
            expect(bar.children[0].textContent).toBe('Regenerate');
            expect(bar.children[0].hidden).toBeFalsy();

            // Failed explicit regeneration preserves previous account.
            askStudio.mockRejectedValueOnce(new Error('Provider offline'));
            bar.children[0].onclick();
            await vi.waitFor(() => expect(bar.children[1].textContent).toBe('Regeneration unavailable. Previous account preserved.'));
            expect(paragraph.textContent).toBe('Saved from SQLite.');
            expect(reader.cues('tick-1', ticks[0].activity)).toMatchObject([{ title: 'Saved cue' }]);

            // Successful regeneration updates prose and cues.
            askStudio.mockResolvedValueOnce(JSON.stringify({
                places: [{ key: 'p0', placeKey: 'site/port', prose: 'Rewritten account.', sources: [1], sourceEventIds: ['tick-1/1'] }],
                cues: [{ sources: [1], eventIds: ['tick-1/1'], title: 'Updated cue', caption: 'New caption.' }],
                revision: 2,
                selectionKey: '',
                isComplete: true,
            }));
            bar.children[0].onclick();
            await vi.waitFor(() => expect(paragraph.textContent).toBe('Rewritten account.'));
            expect(reader.cues('tick-1', ticks[0].activity)).toMatchObject([{ title: 'Updated cue' }]);
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
