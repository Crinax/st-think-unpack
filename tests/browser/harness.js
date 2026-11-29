import { calls, context, render, selectSwipe, setGenerating, setSwipeState } from '/script.js';

const message = (source, flags = {}) => ({
    name: 'Character', is_user: false, is_system: false, mes: 'Старый ответ',
    extra: { reasoning: source, reasoning_type: 'model' }, ...flags,
});
const first = message('Вступление\n<think>Мысли</think>\nНовый ответ');
first.extra.reasoning_signature = 'test-signature';
first.extra.display_text = 'Старый перевод';
first.swipe_id = 0;
first.swipes = [first.mes, 'Другой ответ'];
first.swipe_info = [
    { extra: structuredClone(first.extra) },
    { extra: { reasoning: '<think>Другие мысли</think>Другой ответ' } },
];

const smoke = new URLSearchParams(location.search).has('smoke');
if (smoke) localStorage.removeItem('think-unpack-harness-chat');
context.chat = JSON.parse(localStorage.getItem('think-unpack-harness-chat') ?? 'null') ?? [
    first,
    message('Текст пользователя', { is_user: true }),
    message('Системный текст', { is_system: true }),
    message('<think>Оборванные мысли'),
    message('<think></think>Ответ без думалки'),
];
window.SillyTavern = { getContext: () => context };
window.toastr = Object.fromEntries(['success', 'info', 'error'].map(level => [level, (text, title) => {
    calls.notices.push({ level, text, title });
    const notice = document.getElementById('notices');
    notice.textContent = `${title}: ${text}`;
}]));
window.harness = { calls, context, render, selectSwipe, setGenerating, setSwipeState };

document.addEventListener('click', event => {
    if (event.target.closest('.extraMesButtonsHint')) {
        event.target.closest('.mes').classList.toggle('actions-open');
    }
});
render();
await import('/scripts/extensions/third-party/st-think-unpack/index.js');
window.harness.ready = true;
if (smoke) {
    try {
        const { runSmoke } = await import('/smoke.js');
        window.harness.smokeResult = await runSmoke();
        document.getElementById('notices').textContent = `PASS: ${window.harness.smokeResult.checks} browser checks`;
    } catch (error) {
        window.harness.smokeResult = { error: error.message };
        document.getElementById('notices').textContent = `FAIL: ${error.message}`;
        console.error(error);
    }
}
