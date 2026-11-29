export let swipeState = 'none';
let generating = false;
export const isGenerating = () => generating;

export const calls = { sync: [], save: 0, events: [], notices: [], autoParse: 0 };
const listeners = new Map();
const names = [
    'CHAT_CHANGED', 'MESSAGE_SWIPE_DELETED', 'CHARACTER_MESSAGE_RENDERED',
    'USER_MESSAGE_RENDERED', 'MESSAGE_SWIPED', 'MESSAGE_UPDATED', 'MESSAGE_EDITED',
    'MESSAGE_REASONING_EDITED', 'MESSAGE_REASONING_DELETED', 'MORE_MESSAGES_LOADED',
    'MESSAGE_DELETED', 'GENERATION_STARTED', 'GENERATION_ENDED', 'GENERATION_STOPPED', 'APP_READY',
];
export const context = {
    chat: [],
    getCurrentChatId: () => 'browser-test',
    eventTypes: Object.fromEntries(names.map(name => [name, name.toLowerCase()])),
    eventSource: {
        on(name, callback) {
            if (!listeners.has(name)) listeners.set(name, []);
            listeners.get(name).push(callback);
        },
        async emit(name, ...args) {
            calls.events.push([name, ...args]);
            for (const callback of listeners.get(name) ?? []) await callback(...args);
        },
    },
    updateMessageBlock(id, message) {
        const block = document.querySelector(`#chat .mes[mesid="${id}"]`);
        if (!block) return;
        block.querySelector('.mes_text').textContent = message.extra?.display_text ?? message.mes;
        block.querySelector('.mes_reasoning').textContent = message.extra?.reasoning ?? '';
    },
    async saveChat() {
        calls.save++;
        localStorage.setItem('think-unpack-harness-chat', JSON.stringify(context.chat));
    },
};

export function syncMesToSwipe(id) {
    calls.sync.push(id);
    const message = context.chat[id];
    if (!message.swipe_info?.[message.swipe_id]) return false;
    if (context.chat.length > 1) message.swipes[message.swipe_id] = message.mes;
    const info = message.swipe_info[message.swipe_id];
    info.extra = structuredClone(message.extra);
    for (const key of ['send_date', 'gen_started', 'gen_finished']) info[key] = message[key];
    return true;
}

export function render() {
    const chat = document.getElementById('chat');
    chat.replaceChildren();
    for (const [id, message] of context.chat.entries()) {
        const block = document.querySelector('#message_template .mes').cloneNode(true);
        block.setAttribute('mesid', id);
        block.setAttribute('is_user', String(Boolean(message.is_user)));
        block.setAttribute('is_system', String(Boolean(message.is_system)));
        chat.append(block);
        context.updateMessageBlock(id, message);
    }
}

export async function setGenerating(value) {
    generating = value;
    document.body.dataset.generating = String(value);
    await context.eventSource.emit(value ? context.eventTypes.GENERATION_STARTED : context.eventTypes.GENERATION_ENDED);
}

export function setSwipeState(value) { swipeState = value; }

export async function selectSwipe(id, swipeId) {
    const message = context.chat[id];
    message.swipe_id = swipeId;
    message.mes = message.swipes[swipeId];
    message.extra = structuredClone(message.swipe_info[swipeId].extra);
    context.updateMessageBlock(id, message);
    await context.eventSource.emit(context.eventTypes.MESSAGE_SWIPED, id);
}
