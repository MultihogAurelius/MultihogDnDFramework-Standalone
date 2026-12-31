// A Pilot submission reloads the chat, invalidating any outstanding summary.
const pending = new Set();

export function beginSummaryCheck(chatId) {
    const { promise, resolve } = Promise.withResolvers();
    const check = { chatId, promise };
    pending.add(check);
    return () => {
        pending.delete(check);
        resolve();
    };
}

export async function waitForSummaryChecks(chatId) {
    for (const check of pending) {
        if (check.chatId === chatId) await check.promise;
    }
}
