import { expect, it, vi } from 'vitest';
import { createMutationEnvelopeStore, isDefinitiveMutationError } from '../../../multihog/mutation-envelope.js';

it('retains the exact mutation envelope after an uncertain response', () => {
    const id = vi.fn(() => `mutation-${id.mock.calls.length}`);
    const store = createMutationEnvelopeStore({ id });
    const first = store.get('world', () => ({ expectedRevision: 1, value: 'original' }));
    const retry = store.get('world', () => ({ expectedRevision: 2, value: 'changed' }));
    expect(retry).toBe(first);
    expect(retry).toEqual({ expectedRevision: 1, value: 'original', mutationId: 'mutation-1' });
    expect(id).toHaveBeenCalledTimes(1);
    store.fail('world', { status: 0 });
    expect(store.has('world')).toBe(true);
    store.fail('world', { status: 500 });
    expect(store.has('world')).toBe(true);
    store.fail('world', { status: 408 });
    expect(store.has('world')).toBe(true);
    expect(isDefinitiveMutationError({ status: 408 })).toBe(false);
    store.acknowledge('world');
    expect(store.has('world')).toBe(false);
});

it('releases envelopes after acknowledgment or a definitive rejection', () => {
    const store = createMutationEnvelopeStore({ id: () => 'mutation' });
    store.get('rename', () => ({ expectedRevision: 1 }));
    store.fail('rename', { status: 409, code: 'REVISION_CONFLICT' });
    expect(store.has('rename')).toBe(false);
    store.get('delete', () => ({ expectedRevision: 1 }));
    store.fail('delete', { status: 400 });
    expect(store.has('delete')).toBe(false);
    expect(isDefinitiveMutationError({ code: 'REVISION_CONFLICT' })).toBe(true);
    expect(isDefinitiveMutationError(new Error('response lost'))).toBe(false);
});
