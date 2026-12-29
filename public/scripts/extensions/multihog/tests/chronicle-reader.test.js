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
            const toggle = draw().root.children[1].children[0];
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
            const choices = first.root.children[0].children[2].children;
            for (const label of choices.slice(0, 2)) {
                label.children[0].checked = true;
                label.children[0].onchange();
            }
            const result = draw();
            expect(result.history).toBe(true);
            expect(result.root.children.at(-1).className).toContain('rt-entity-history-list');
            expect(result.root.children.at(-1).children.map(item => item.textContent)).toEqual(['A', 'B']);
            result.root.children[1].onclick();
            const afterBack = draw();
            expect(afterBack.history).toBe(false);
            expect(afterBack.root.children[0].open).toBe(false);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('keeps the entity history drawer open, preserves search and scroll when unchecking the last entity', () => {
        const reader = createChronicleReader();
        const ticks = [{ id: 'step', activity: { events: ['Alpha', 'Beta'].map(name => ({ name, entityId: name })) } }];
        function element() {
            const el = {
                children: [],
                _text: '',
                setAttribute() {},
                append(...nodes) { this.children.push(...nodes); },
                get textContent() { return this._text || this.children.map(child => child.textContent).join(''); },
                set textContent(value) { this._text = value; },
            };
            return el;
        }
        vi.stubGlobal('document', { createElement: element });
        try {
            const draw = () => {
                const root = element();
                const history = reader.history(root, ticks, () => {}, event => event.name);
                return { root, history };
            };
            const first = draw();
            const picker = first.root.children[0];
            expect(picker.open).toBe(false);
            const search = picker.children[1];
            const choices = picker.children[2];
            search.value = 'a';
            search.oninput();
            choices.scrollTop = 42;
            choices.onscroll();
            const alphaCheck = choices.children[0].children[0];
            alphaCheck.checked = true;
            alphaCheck.onchange();

            const selectedView = draw();
            expect(selectedView.history).toBe(true);
            const selectedPicker = selectedView.root.children[0];
            expect(selectedPicker.open).toBe(true);
            expect(selectedPicker.children[1].value).toBe('a');
            expect(selectedPicker.children[2].scrollTop).toBe(42);

            // Unchecking the last selected entity keeps the drawer open and the history layout stable.
            const alphaCheckSelected = selectedPicker.children[2].children[0].children[0];
            alphaCheckSelected.checked = false;
            alphaCheckSelected.onchange();

            const afterUncheck = draw();
            expect(afterUncheck.history).toBe(true);
            const afterPicker = afterUncheck.root.children[0];
            expect(afterPicker.open).toBe(true);
            expect(afterPicker.children[1].value).toBe('a');
            expect(afterPicker.children[2].scrollTop).toBe(42);
            expect(afterUncheck.root.children.at(-1).className).toContain('rt-entity-history-list');
            expect(afterUncheck.root.children.at(-1).children.map(item => item.textContent)).toEqual(['No entities selected.']);

            // Back to Chronicle explicitly closes the drawer and restores the Chronicle view.
            afterUncheck.root.children[1].onclick();
            const afterBack = draw();
            expect(afterBack.history).toBe(false);
            expect(afterBack.root.children[0].open).toBe(false);

            // reset() clears drawer open state, search query, and scroll position.
            const reopen = draw().root.children[0];
            reopen.open = true;
            reopen.ontoggle();
            reader.reset();
            const afterReset = draw().root.children[0];
            expect(afterReset.open).toBe(false);
            expect(afterReset.children[1].value).toBe('');
            expect(afterReset.children[2].scrollTop).toBeUndefined();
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
            const toggle = root.children[1].children[0];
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

    it('validates routineSources strictly, rejects conflicts with valid/rejected/overflow beats, and protects transit/encounters', () => {
        const request = { places: [
            { key: 'p0', current: [
                { ref: 1, kind: 'changed', name: 'Harbor Watch' },
                { ref: 2, kind: 'changed', name: 'Gate Repair' },
                { ref: 3, kind: 'changed', name: 'Rejected Beat Item' },
                { ref: 4, kind: 'changed', name: 'Overflow A' },
                { ref: 5, kind: 'changed', name: 'Overflow B' },
                { ref: 6, kind: 'changed', name: 'Overflow C' },
                { ref: 7, kind: 'changed', name: 'Overflow 4th' },
                { ref: 8, kind: 'arrival', name: 'Scout' },
                { ref: 9, kind: 'departure', name: 'Courier' },
                { ref: 10, kind: 'encounter', name: 'Road' },
                { ref: 11, kind: 'changed', name: 'Journey Linked', journeyId: 'j-1' },
                { ref: 12, kind: 'changed', name: 'Ambiguous' },
                { ref: 12, kind: 'changed', name: 'Ambiguous Duplicate' },
            ] },
            { key: 'p1', current: [{ ref: 99, kind: 'changed', name: 'Other Place' }] },
        ] };
        // Empty beats without routineSources authorizes zero suppression.
        const emptyBeats = readChronicle(JSON.stringify({
            places: [{ key: 'p0', prose: 'Quiet round.', sources: [1], beats: [] }],
        }), request);
        expect(emptyBeats[0].routineSources).toEqual([]);

        const beat = (ref, title = 'Valid Beat') => ({ sources: [ref], title, caption: 'A consequential event.' });
        const validated = readChronicle(JSON.stringify({
            places: [{
                key: 'p0',
                prose: 'Routine rounds passed while three repairs demanded attention.',
                sources: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
                beats: [
                    beat(2, 'Gate Repair'),
                    beat(3, '<b>Rejected</b>'), // rejected beat still blocks routineSources
                    beat(4, 'Overflow A'),
                    beat(5, 'Overflow B'),
                    beat(6, 'Overflow C'),
                    beat(7, 'Overflow 4th'), // overflow 4th beat still blocks routineSources
                ],
                routineSources: [1, 1, 2, 3, 7, 8, 9, 10, 11, 12, 99, 1.5, '1', null],
            }],
        }), request);
        expect(validated[0].beats.map(item => item.sources)).toEqual([[2], [4], [5]]);
        // Only ref 1 survives (ref 2 valid beat, ref 3 rejected beat, ref 7 overflow beat, 8-11 protected, 12 ambiguous, 99 foreign, 1.5/'1'/null non-int).
        expect(validated[0].routineSources).toEqual([1]);

        // Malformed non-array routineSources is ignored without discarding prose or valid beats.
        const malformed = readChronicle(JSON.stringify({
            places: [{ key: 'p0', prose: 'Malformed routine ignored.', sources: [1, 2], beats: [beat(2)], routineSources: 'all' }],
        }), request);
        expect(malformed[0].prose).toBe('Malformed routine ignored.');
        expect(malformed[0].beats).toHaveLength(1);
        expect(malformed[0].routineSources).toEqual([]);

        // Empty sources with routineSources must fail with an explicit actionable error; citing the ref in sources passes.
        expect(() => readChronicle(JSON.stringify({
            places: [{ key: 'p0', prose: 'Quiet watch round.', sources: [], beats: [], routineSources: [1] }],
        }), request)).toThrow(/places\[\]\.sources/i);
        const routineWithSource = readChronicle(JSON.stringify({
            places: [{ key: 'p0', prose: 'Quiet watch round.', sources: [1], beats: [], routineSources: [1] }],
        }), request);
        expect(routineWithSource[0].sources).toEqual([1]);
        expect(routineWithSource[0].routineSources).toEqual([1]);
        expect(routineWithSource[0].beats).toEqual([]);
    });

    it('hydrates routineEventIds with complete-account precedence, preserves on failed regen, and keeps entityHistory intact', async () => {
        const { askStudio } = await import('../../../multihog/studio-assistant.js');
        askStudio.mockReset();
        const reader = createChronicleReader();
        const watch = { id: 't1/1', kind: 'changed', name: 'Harbor Watch', entityId: 'watch', site: { id: 'port', label: 'Salt Port' } };
        const gate = { id: 't1/2', kind: 'changed', name: 'Gate', entityId: 'gate', site: { id: 'port', label: 'Salt Port' } };
        const mill = { id: 't1/3', kind: 'changed', name: 'Mill', entityId: 'mill', site: { id: 'hamlet', label: 'Hamlet' } };
        const shed = { id: 't1/4', kind: 'changed', name: 'Shed', entityId: 'shed', site: { id: 'cove', label: 'Cove' } };
        const activity = { events: [watch, gate, mill, shed] };

        const complete = {
            id: 'acc-complete', tickId: 't1', selectionKey: '', isComplete: true, revision: 1,
            payload: {
                places: [
                    { key: 'p0', placeKey: 'site/port', location: 'Salt Port', prose: 'Routine watch; gate repaired.', sources: [1, 2], sourceEventIds: ['t1/1', 't1/2'], routineEventIds: ['t1/1'] },
                    { key: 'p1', placeKey: 'site/hamlet', location: 'Hamlet', prose: 'Mill noted without cue or suppression.', sources: [3], sourceEventIds: ['t1/3'] },
                ],
                cues: [{ sources: [2], eventIds: ['t1/2'], title: 'Gate cue', caption: 'Complete gate cue.' }],
                routineEventIds: ['t1/1'],
            },
        };
        const filteredPort = {
            id: 'acc-port', tickId: 't1', selectionKey: 'site:port', isComplete: false, revision: 1,
            payload: {
                places: [{ key: 'p0', placeKey: 'site/port', prose: 'Filtered port.', sources: [1, 2], sourceEventIds: ['t1/1', 't1/2'], routineEventIds: ['t1/2'] }],
                cues: [{ sources: [1], eventIds: ['t1/1'], title: 'Filtered watch cue', caption: 'Should lose to complete routine.' }],
                routineEventIds: ['t1/2'],
            },
        };
        const filteredHamlet = {
            id: 'acc-hamlet', tickId: 't1', selectionKey: 'site:hamlet', isComplete: false, revision: 1,
            payload: {
                places: [{ key: 'p0', placeKey: 'site/hamlet', prose: 'Filtered hamlet.', sources: [3], sourceEventIds: ['t1/3'], routineEventIds: ['t1/3'] }],
                cues: [],
                routineEventIds: ['t1/3'],
            },
        };
        const filteredCove = {
            id: 'acc-cove', tickId: 't1', selectionKey: 'site:cove', isComplete: false, revision: 1,
            payload: {
                places: [{ key: 'p0', placeKey: 'site/cove', prose: 'Omitted site routine.', sources: [4], sourceEventIds: ['t1/4'], routineEventIds: ['t1/4'] }],
                cues: [],
                routineEventIds: ['t1/4'],
            },
        };
        const ticks = [{ id: 't1', activity, chronicles: [complete, filteredPort, filteredHamlet, filteredCove] }];
        function element() {
            return { children: [], classList: { toggle(cls, on) { this[cls] = on; } }, setAttribute() {}, append(...nodes) { this.children.push(...nodes); } };
        }
        vi.stubGlobal('document', { createElement: element });
        try {
            reader.history(element(), ticks, () => {}, () => '');
            // Complete routine beats filtered watch cue; complete cue beats filtered gate routine;
            // complete factual fallback on t1/3 blocks filtered routine; omitted site t1/4 accepts filtered routine.
            const resolved = reader.interpretation('t1', activity);
            expect(resolved.beats.map(item => item.title)).toEqual(['Gate cue']);
            expect(resolved.routineEventIds).toEqual(['t1/1', 't1/4']);

            // Entity history retains routine watch event intact.
            const { rows } = entityHistory(ticks);
            expect(rows.map(row => row.event.id)).toContain('t1/1');

            // Failed regeneration preserves routine decision; successful regeneration updates it.
            const bar = element();
            const paragraph = element();
            reader.story(
                bar,
                new Map([['site/port', { label: 'Salt Port', events: [{ event: watch, index: 0 }, { event: gate, index: 1 }] }]]),
                't1',
                null,
                [paragraph],
                [[]],
                activity,
                { chronicleTarget: { ownerKind: 'world', ownerId: '00000000-0000-0000-0000-000000000001', tickId: 't1' } },
            );
            askStudio.mockRejectedValueOnce(new Error('offline'));
            bar.children[0].onclick();
            await vi.waitFor(() => expect(bar.children[1].textContent).toBe('Regeneration unavailable. Previous account preserved.'));
            expect(reader.interpretation('t1', activity).routineEventIds).toEqual(['t1/1', 't1/4']);

            askStudio.mockResolvedValueOnce(JSON.stringify({
                places: [
                    { key: 'p0', placeKey: 'site/port', prose: 'Updated quiet.', sources: [1, 2], sourceEventIds: ['t1/1', 't1/2'], routineEventIds: ['t1/1', 't1/2'] },
                    { key: 'p1', placeKey: 'site/hamlet', location: 'Hamlet', prose: 'Mill noted without cue or suppression.', sources: [3], sourceEventIds: ['t1/3'] },
                ],
                cues: [],
                routineEventIds: ['t1/1', 't1/2'],
                revision: 2,
                selectionKey: '',
                isComplete: true,
            }));
            bar.children[0].onclick();
            await vi.waitFor(() => expect(paragraph.textContent).toBe('Updated quiet.'));
            expect(reader.interpretation('t1', activity).routineEventIds).toEqual(['t1/1', 't1/2', 't1/4']);

            // Legacy v1 account without routineEventIds keeps factual fallback (empty routineEventIds).
            const legacyReader = createChronicleReader();
            const legacyTicks = [{ id: 't1', activity: { events: [watch] }, chronicles: [{
                id: 'acc-legacy', tickId: 't1', selectionKey: '', isComplete: true, revision: 1,
                payload: { places: [{ key: 'p0', placeKey: 'site/port', prose: 'Old v1 prose.', sources: [1], sourceEventIds: ['t1/1'] }], cues: [] },
            }] }];
            legacyReader.history(element(), legacyTicks, () => {}, () => '');
            expect(legacyReader.interpretation('t1', { events: [watch] })).toEqual({ beats: [], routineEventIds: [] });
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
