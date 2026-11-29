/** Run against the actual extension module loaded into the isolated browser host. */
export async function runSmoke() {
    const h = window.harness;
    const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    let checks = 0;
    const assert = (value, message) => {
        if (!value) throw new Error(message);
        checks++;
    };
    const button = (id, action) => document.querySelector(`#chat .mes[mesid="${id}"] [data-think-unpack="${action}"]`);
    const open = id => document.querySelector(`#chat .mes[mesid="${id}"] .extraMesButtonsHint`).click();
    await frame();

    assert(h.calls.save === 0, 'No automatic processing');
    assert(document.querySelectorAll('#message_template [data-think-unpack]').length === 2, 'Template contains both actions');
    assert(!button(0, 'unpack').hidden, 'Assistant action visible');
    assert(!button(1, 'unpack') && !button(2, 'unpack'), 'No actions on initial user and system messages');
    open(0);
    button(0, 'unpack').click();
    await frame();
    assert(h.context.chat[0].mes === 'Вступление\n\nНовый ответ', 'Main content replaced');
    assert(h.context.chat[0].extra.reasoning === 'Мысли', 'Reasoning extracted');
    assert(!('reasoning_signature' in h.context.chat[0].extra), 'Stale signature removed');
    assert(!('display_text' in h.context.chat[0].extra), 'Display cache removed');
    assert(document.querySelector('#chat .mes[mesid="0"] .mes_text').textContent === 'Вступление\n\nНовый ответ', 'DOM updated');
    assert(!button(0, 'undo').hidden, 'Undo visible');
    assert(h.calls.save === 1, 'Saved once');
    button(0, 'unpack').click();
    await frame();
    assert(h.calls.save === 1, 'Repeated click does not save');

    await h.selectSwipe(0, 1);
    await frame();
    assert(button(0, 'undo').hidden, 'Other swipe has no undo');
    await h.selectSwipe(0, 0);
    await frame();
    assert(!button(0, 'undo').hidden, 'Original swipe retains undo');
    button(0, 'undo').click();
    await frame();
    assert(h.context.chat[0].mes === 'Старый ответ', 'Undo restores original main content');
    assert(h.context.chat[0].extra.reasoning_signature === 'test-signature', 'Undo restores signature');
    assert(h.context.chat[0].extra.display_text === 'Старый перевод', 'Undo restores display cache');
    assert(button(0, 'undo').hidden, 'Undo consumed');
    assert(!h.calls.events.some(([name]) => name === 'message_updated'), 'No event that invokes the automatic reasoning parser');

    open(3);
    button(3, 'unpack').click();
    await frame();
    assert(h.calls.save === 2, 'Malformed source not saved');
    assert(h.calls.notices.at(-1).text.includes('&lt;think&gt;'), 'Tags escaped in notifications');

    await h.setGenerating(true);
    await frame();
    assert(button(0, 'unpack').disabled, 'Generation disables action');
    button(0, 'unpack').click();
    assert(h.calls.save === 2, 'Generation click cannot save');
    await h.setGenerating(false);
    await frame();
    assert(!button(0, 'unpack').disabled, 'Generation end enables action');

    for (const type of ['reasoning', 'main']) {
        const editor = document.createElement('textarea');
        if (type === 'reasoning') editor.className = 'reasoning_edit_textarea';
        else editor.id = 'curEditTextarea';
        document.querySelector('#chat .mes[mesid="0"]').append(editor);
        await frame();
        assert(button(0, 'unpack').disabled, `${type} editor disables action`);
        editor.remove();
        await frame();
        assert(!button(0, 'unpack').disabled, `${type} editor close enables action`);
    }
    h.setSwipeState('swiping');
    button(0, 'unpack').click();
    await frame();
    assert(h.calls.save === 2, 'Swipe transition blocks mutation');
    await h.context.eventSource.emit(h.context.eventTypes.MESSAGE_SWIPED, 0);
    await frame();
    assert(button(0, 'unpack').disabled, 'Swipe event during animation keeps actions disabled');
    h.setSwipeState('none');
    await new Promise(resolve => setTimeout(resolve, 180));
    await frame();
    assert(!button(0, 'unpack').disabled, 'Actions re-enable after animation without another event');

    h.render();
    await frame();
    assert(document.querySelectorAll('#chat .mes[mesid="0"] [data-think-unpack]').length === 2, 'Rerender does not duplicate actions');
    assert(button(1, 'unpack').hidden && button(2, 'unpack').hidden, 'User and system actions inherited from template are hidden');
    open(4);
    button(4, 'unpack').click();
    await frame();
    assert(h.context.chat[4].mes === 'Ответ без думалки' && h.context.chat[4].extra.reasoning === '', 'Empty reasoning is supported');
    h.context.chat[4].mes = 'Ручная правка';
    await h.context.eventSource.emit(h.context.eventTypes.MESSAGE_EDITED, 4);
    await frame();
    assert(button(4, 'undo').hidden, 'Undo hidden after manual edit');

    const added = { name: 'Group member', is_user: false, is_system: false, mes: 'Old', extra: { reasoning: '<think>Group thoughts</think>Group answer' } };
    h.context.chat.push(added);
    h.render();
    await h.context.eventSource.emit(h.context.eventTypes.MORE_MESSAGES_LOADED);
    await frame();
    assert(!button(5, 'unpack').hidden, 'Dynamically loaded group response has action');
    assert(added.extra.reasoning.includes('<think>'), 'History loading does not parse');
    open(5);
    button(5, 'unpack').click();
    await frame();
    assert(added.mes === 'Group answer', 'Group response unpacked');
    assert(h.calls.save === 4, 'Group response saved');
    assert(button(5, 'unpack').getAttribute('aria-label') === 'Разобрать think', 'Accessible action label');
    assert(document.documentElement.scrollWidth <= window.innerWidth, 'No horizontal overflow');
    return { checks, saves: h.calls.save, viewport: window.innerWidth };
}
