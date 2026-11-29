import { isGenerating, swipeState, syncMesToSwipe } from '../../../../script.js';
import { SWIPE_STATE } from '../../../../scripts/constants.js';
import { isAssistant, ThinkUnpackController } from './core.js';

const BUTTON = 'think-unpack-action';
const getContext = () => SillyTavern.getContext();
const getBlockReason = () => {
    if (isGenerating() || document.body.dataset.generating === 'true') return 'generating';
    if (swipeState !== SWIPE_STATE.NONE) return 'swiping';
    if (document.querySelector('#chat #curEditTextarea, #chat .reasoning_edit_textarea')) return 'editing';
    return null;
};
const controller = new ThinkUnpackController({ getContext, getBlockReason, syncMesToSwipe });
let swipeRefreshTimer;

const notices = {
    no_reasoning: 'У этого сообщения нет текстовой думалки.',
    no_tags: 'В думалке нет точных тегов <think> и </think>.',
    invalid_tags: 'Нужна ровно одна корректная пара <think>…</think>, без вложенных или лишних тегов.',
    empty_content: 'Вне тегов нет текста. Сообщение оставлено без изменений.',
    not_assistant: 'Выберите сообщение ассистента.',
    invalid_swipe: 'Не удалось определить выбранный вариант ответа. Сообщение не изменено.',
    generating: 'Дождитесь завершения генерации.',
    swiping: 'Завершите переключение или редактирование варианта ответа.',
    editing: 'Сначала завершите редактирование сообщения и думалки.',
    busy: 'Дождитесь завершения предыдущего действия.',
    no_undo: 'Для этого варианта ответа нет сохранённой отмены.',
    undo_changed: 'После разбора сообщение изменилось. Отмена не будет перезаписывать изменения.',
    failed: 'Не удалось применить действие. Проверьте сообщение и соединение с SillyTavern.',
    notification_failed: 'Действие применено, но другое расширение не смогло обработать уведомление об изменении.',
};

function makeButton(action, title, icon) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `mes_button ${BUTTON} fa-solid ${icon}`;
    button.dataset.thinkUnpack = action;
    button.title = title;
    button.setAttribute('aria-label', title);
    button.hidden = action === 'undo';
    return button;
}

function ensureButtons(container) {
    if (!container.querySelector('[data-think-unpack="unpack"]')) {
        container.append(makeButton('unpack', 'Разобрать think', 'fa-box-open'));
    }
    if (!container.querySelector('[data-think-unpack="undo"]')) {
        container.append(makeButton('undo', 'Отменить разбор think', 'fa-rotate-left'));
    }
}

function refreshButtons() {
    clearTimeout(swipeRefreshTimer);
    // ST emits MESSAGE_SWIPED before its animation ends, without a separate completion event.
    if (swipeState === SWIPE_STATE.SWIPING) {
        swipeRefreshTimer = setTimeout(scheduleRefresh, 100);
    }
    // Future messages inherit buttons from ST's own template, including paginated history.
    const template = document.querySelector('#message_template .extraMesButtons');
    if (template) ensureButtons(template);

    const context = getContext();
    const blocked = Boolean(getBlockReason()) || controller.busy;
    document.querySelectorAll('#chat .mes[mesid]').forEach(block => {
        const rawId = block.getAttribute('mesid');
        const message = /^\d+$/.test(rawId) ? context.chat[Number(rawId)] : null;
        const container = block.querySelector('.extraMesButtons');
        if (!container) return;
        if (isAssistant(message)) ensureButtons(container);
        container.querySelectorAll(`.${BUTTON}`).forEach(button => {
            const visible = isAssistant(message)
                && (button.dataset.thinkUnpack !== 'undo' || controller.canUndo(message));
            button.hidden = !visible;
            button.disabled = blocked || !visible;
        });
    });
}

let refreshQueued = false;
function scheduleRefresh() {
    if (refreshQueued) return;
    refreshQueued = true;
    requestAnimationFrame(() => {
        refreshQueued = false;
        refreshButtons();
    });
}

async function onAction(event) {
    const button = event.target.closest?.(`button.${BUTTON}`);
    if (!button?.closest('#chat')) return;
    event.preventDefault();
    event.stopPropagation();
    if (button.disabled) return;
    const block = button.closest('.mes');
    const rawId = block?.getAttribute('mesid');
    if (!rawId || !/^\d+$/.test(rawId)) return;

    try {
        const pending = controller.run(Number(rawId), button.dataset.thinkUnpack);
        refreshButtons();
        const result = await pending;
        if (result.error) console.error('[Think Unpack]', result.error);
        if (result.status === 'ok') {
            toastr.success(result.action === 'undo' ? 'Исходное сообщение восстановлено.' : 'Думалка и текст сообщения разделены.', 'Think Unpack');
        } else {
            // Toastr treats HTML specially; escape literal tags in our fixed explanatory strings.
            const text = (notices[result.status] ?? 'Действие недоступно.')
                .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
            toastr[result.status === 'failed' ? 'error' : 'info'](text, 'Think Unpack');
        }
    } catch (error) {
        console.error('[Think Unpack]', error);
        toastr.error(notices.failed, 'Think Unpack');
    } finally {
        refreshButtons();
    }
}

function initialize() {
    const context = getContext();
    document.addEventListener('click', onAction);
    context.eventSource.on(context.eventTypes.CHAT_CHANGED, () => {
        // ST reloads message objects when switching chats; discard their session-only snapshots.
        controller.reset();
        scheduleRefresh();
    });
    // A removed swipe record must never retain a usable undo after an index is reused.
    context.eventSource.on(context.eventTypes.MESSAGE_SWIPE_DELETED, () => {
        controller.reset();
        scheduleRefresh();
    });
    for (const name of [
        'CHARACTER_MESSAGE_RENDERED', 'USER_MESSAGE_RENDERED', 'MESSAGE_SWIPED',
        'MESSAGE_UPDATED', 'MESSAGE_EDITED', 'MESSAGE_REASONING_EDITED',
        'MESSAGE_REASONING_DELETED', 'MORE_MESSAGES_LOADED', 'MESSAGE_DELETED',
        'GENERATION_STARTED', 'GENERATION_ENDED', 'GENERATION_STOPPED', 'APP_READY',
    ]) {
        if (context.eventTypes[name]) context.eventSource.on(context.eventTypes[name], scheduleRefresh);
    }

    // Covers editors and third-party rerenders that don't emit ST events. Child-list only:
    // changing our buttons' hidden/disabled attributes must not create an observer loop.
    const chat = document.getElementById('chat');
    if (chat) new MutationObserver(scheduleRefresh).observe(chat, { childList: true, subtree: true });
    new MutationObserver(scheduleRefresh).observe(document.body, {
        attributes: true, attributeFilter: ['data-generating', 'data-swiping'],
    });
    refreshButtons();
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize, { once: true });
} else {
    initialize();
}
