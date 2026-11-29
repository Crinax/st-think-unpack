const OPEN = '<think>';
const CLOSE = '</think>';
const EXTRA_FIELDS = ['reasoning', 'reasoning_type', 'reasoning_signature', 'display_text'];

/** Parse only one literal, correctly ordered pair; never normalize the user's text. */
export function parseThink(source) {
    if (typeof source !== 'string' || source.length === 0) {
        return { status: 'no_reasoning' };
    }

    const tags = [];
    for (const match of source.matchAll(/<\/?think>/g)) {
        let slash = match.index - 1;
        while (slash >= 0 && source[slash] === '\\') slash--;
        // Markdown backslash escapes count too; an even number means the slash itself is escaped.
        if ((match.index - slash - 1) % 2 === 0) tags.push(match);
    }
    if (tags.length === 0) return { status: 'no_tags' };
    if (tags.length !== 2 || tags[0][0] !== OPEN || tags[1][0] !== CLOSE) {
        return { status: 'invalid_tags' };
    }
    const open = tags[0].index;
    const close = tags[1].index;

    const content = source.slice(0, open) + source.slice(close + CLOSE.length);
    if (content.trim().length === 0) return { status: 'empty_content' };

    return {
        status: 'ok',
        reasoning: source.slice(open + OPEN.length, close),
        content,
    };
}

export function isAssistant(message) {
    return Boolean(message && !message.is_user && !message.is_system);
}

/** Use the swipe record's identity, so deletion/reordering cannot redirect an undo. */
function getSwipe(message) {
    const index = message.swipe_id;
    if (index == null && message.swipes == null && message.swipe_info == null) {
        return { key: null, index: null };
    }
    if (!Number.isInteger(index) || index < 0
        || !Array.isArray(message.swipes) || !Array.isArray(message.swipe_info)
        || typeof message.swipes[index] !== 'string'
        || !message.swipe_info[index] || typeof message.swipe_info[index] !== 'object'
        || Array.isArray(message.swipe_info[index])) {
        return null;
    }
    return { key: message.swipe_info[index], index };
}

function capture(message) {
    return {
        mes: message.mes,
        fields: EXTRA_FIELDS.map(key => ({
            key,
            exists: Object.hasOwn(message.extra, key),
            value: structuredClone(message.extra[key]),
        })),
    };
}

function matches(message, state) {
    return message.mes === state.mes && message.extra && state.fields.every(field =>
        Object.hasOwn(message.extra, field.key) === field.exists
        && JSON.stringify(message.extra[field.key]) === JSON.stringify(field.value));
}

function restore(message, state) {
    message.mes = state.mes;
    for (const field of state.fields) {
        if (field.exists) message.extra[field.key] = structuredClone(field.value);
        else delete message.extra[field.key];
    }
}

/**
 * The host adapter supplies SillyTavern APIs; the controller never runs on render events.
 * Undo snapshots live only in this instance, keyed by message and swipe identities.
 */
export class ThinkUnpackController {
    #host;
    #history = new WeakMap();
    #busy = false;

    constructor(host) {
        this.#host = host;
    }

    get busy() { return this.#busy; }

    reset() {
        this.#history = new WeakMap();
    }

    canUndo(message) {
        const swipe = message && getSwipe(message);
        const snapshot = swipe && this.#snapshot(message, swipe);
        return Boolean(snapshot && matches(message, snapshot.after));
    }

    #snapshot(message, swipe) {
        const history = this.#history.get(message);
        let snapshot = history?.get(swipe.key);
        // ST can create the first swipe lazily, after an older message was processed.
        // Adopt only index zero with the exact expected fields, then retain its identity.
        if (!snapshot && swipe.index === 0) {
            const original = history?.get(null);
            if (original && matches(message, original.after)) {
                history.delete(null);
                history.set(swipe.key, original);
                snapshot = original;
            }
        }
        return snapshot;
    }

    async run(messageId, action = 'unpack') {
        if (this.#busy) return { status: 'busy' };
        if (action !== 'unpack' && action !== 'undo') return { status: 'invalid_action' };

        const context = this.#host.getContext();
        const message = Number.isInteger(messageId) && context.chat[messageId];
        if (!isAssistant(message)) return { status: 'not_assistant' };
        const blocked = this.#host.getBlockReason();
        if (blocked) return { status: blocked };
        if (!message.extra || typeof message.extra !== 'object' || Array.isArray(message.extra)) {
            return { status: 'no_reasoning' };
        }
        const swipe = getSwipe(message);
        if (!swipe) return { status: 'invalid_swipe' };

        const history = this.#history.get(message) ?? new Map();
        const previous = this.#snapshot(message, swipe);
        if (action === 'undo' && !this.canUndo(message)) {
            return { status: previous ? 'undo_changed' : 'no_undo' };
        }

        const parsed = action === 'unpack' ? parseThink(message.extra.reasoning) : null;
        if (parsed && parsed.status !== 'ok') return parsed;

        const before = capture(message);
        const chatId = context.getCurrentChatId();
        // A message can be moved or the user can leave the chat while saving/listeners await.
        const currentId = () => {
            const current = this.#host.getContext();
            if (current.chat !== context.chat || current.getCurrentChatId() !== chatId) return -1;
            const id = current.chat.indexOf(message);
            return id !== -1 && getSwipe(message)?.key === swipe.key ? id : -1;
        };

        this.#busy = true;
        let after;
        let saved = false;
        try {
            if (action === 'undo') {
                restore(message, previous.before);
            } else {
                message.mes = parsed.content;
                message.extra.reasoning = parsed.reasoning;
                message.extra.reasoning_type = 'edited';
                // Neither a translated display cache nor a provider signature matches the new text.
                delete message.extra.display_text;
                delete message.extra.reasoning_signature;
            }
            after = capture(message);
            this.#sync(messageId, message, swipe);
            this.#render(context, messageId, message);

            if (action === 'unpack') {
                history.set(swipe.key, { before, after });
                this.#history.set(message, history);
            } else {
                history.delete(swipe.key);
            }

            // Invoke immediately, before yielding; the host selects the current chat here.
            await context.saveChat();
            saved = true;
            const id = currentId();
            if (id !== -1) {
                // MESSAGE_UPDATED would trigger ST's automatic reasoning parser, notably on undo.
                await context.eventSource.emit(context.eventTypes.MESSAGE_EDITED, id);
                if (currentId() !== -1) {
                    await context.eventSource.emit(context.eventTypes.MESSAGE_REASONING_EDITED, currentId());
                }
            }
            return { status: 'ok', action };
        } catch (error) {
            // A notification failure does not mean the already saved edit should be reverted.
            if (saved) return { status: 'notification_failed', action, error };
            if (after && matches(message, after)) {
                restore(message, before);
                if (previous) history.set(swipe.key, previous);
                else history.delete(swipe.key);
                this.#history.set(message, history);
                const id = currentId();
                if (id !== -1) {
                    try {
                        this.#sync(id, message, swipe);
                        this.#render(context, id, message);
                    } catch (rollbackError) {
                        return { status: 'failed', error: new AggregateError([error, rollbackError], 'The host rejected the edit and its refresh.') };
                    }
                }
            }
            return { status: 'failed', error };
        } finally {
            this.#busy = false;
        }
    }

    #sync(messageId, message, swipe) {
        if (swipe.index === null) return;
        if (!this.#host.syncMesToSwipe(messageId)) {
            throw new Error('SillyTavern could not synchronize the selected swipe.');
        }
        // ST intentionally skips the text of an untainted, single-message greeting.
        // This explicit user edit must persist for that swipe as well.
        message.swipes[message.swipe_id] = message.mes;
    }

    #render(context, messageId, message) {
        const text = message.mes;
        try {
            context.updateMessageBlock(messageId, message);
        } finally {
            // ST's formatter substitutes greeting macros and writes back to mes at ID 0.
            // Keep the extracted source intact; its display still follows ST formatting.
            message.mes = text;
        }
    }
}
