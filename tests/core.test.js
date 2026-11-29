import assert from 'node:assert/strict';
import test from 'node:test';
import { isAssistant, parseThink, ThinkUnpackController } from '../core.js';

for (const [name, source, expected] of [
    ['missing reasoning', undefined, { status: 'no_reasoning' }],
    ['non-text reasoning', {}, { status: 'no_reasoning' }],
    ['empty reasoning', '', { status: 'no_reasoning' }],
    ['plain reasoning', 'just thoughts', { status: 'no_tags' }],
    ['uppercase tags', '<THINK>A</THINK>B', { status: 'no_tags' }],
    ['HTML-escaped tags', '&lt;think&gt;A&lt;/think&gt;B', { status: 'no_tags' }],
    ['backslash-escaped tags', String.raw`\<think>A\</think>B`, { status: 'no_tags' }],
    ['unclosed tag', '<think>A', { status: 'invalid_tags' }],
    ['unopened tag', 'A</think>B', { status: 'invalid_tags' }],
    ['reversed tags', '</think>A<think>B', { status: 'invalid_tags' }],
    ['multiple blocks', '<think>A</think>B<think>C</think>D', { status: 'invalid_tags' }],
    ['nested blocks', '<think>A<think>B</think>C</think>D', { status: 'invalid_tags' }],
    ['extra opening tag', '<think>A</think>B<think>', { status: 'invalid_tags' }],
    ['extra closing tag', '<think>A</think>B</think>', { status: 'invalid_tags' }],
    ['empty outside', '<think>A</think>', { status: 'empty_content' }],
    ['whitespace outside', '\n\t<think>A</think> \r\n', { status: 'empty_content' }],
    ['normal response', '<think>A</think>B', { status: 'ok', reasoning: 'A', content: 'B' }],
    ['both sides', 'before<think>A</think>after', { status: 'ok', reasoning: 'A', content: 'beforeafter' }],
    ['empty inside', '<think></think>B', { status: 'ok', reasoning: '', content: 'B' }],
    ['preserve whitespace', ' \n<think>\t A\r\n</think>\n B ', { status: 'ok', reasoning: '\t A\r\n', content: ' \n\n B ' }],
    ['literal tags in code', '```xml\n<think>A</think>\n```', { status: 'ok', reasoning: 'A', content: '```xml\n\n```' }],
    ['escaped nested example', String.raw`<think>\<think>A\</think></think>B`, { status: 'ok', reasoning: String.raw`\<think>A\</think>`, content: 'B' }],
    ['escaped backslash before real tag', String.raw`\\<think>A</think>B`, { status: 'ok', reasoning: 'A', content: String.raw`\\B` }],
    ['do not expand macros or HTML', '<think>{{user}} <b>A</b></think>{{char}} <script>x</script>', { status: 'ok', reasoning: '{{user}} <b>A</b>', content: '{{char}} <script>x</script>' }],
]) {
    test(`parse: ${name}`, () => assert.deepEqual(parseThink(source), expected));
}

function assistant(overrides = {}) {
    return {
        name: 'Character', is_user: false, is_system: false, mes: 'Old answer',
        extra: { reasoning: 'Intro<think>Thoughts</think>Answer', reasoning_type: 'model', reasoning_duration: 1234, unrelated: 'keep' },
        ...overrides,
    };
}

function withSwipes(message = assistant()) {
    message.swipe_id = 0;
    message.swipes = [message.mes, 'Other answer'];
    message.swipe_info = [
        { send_date: 'first', extra: structuredClone(message.extra) },
        { send_date: 'second', extra: { reasoning: '<think>Other thought</think>Other answer', unrelated: 'other' } },
    ];
    return message;
}

function setup(messages = [assistant()]) {
    const calls = { sync: [], render: [], save: 0, events: [] };
    let blocked = null;
    let save = async () => {};
    let chatId = 'test-chat';
    let syncFailure = false;
    const eventTypes = { MESSAGE_EDITED: 'message_edited', MESSAGE_REASONING_EDITED: 'message_reasoning_edited', MESSAGE_UPDATED: 'message_updated' };
    const context = {
        chat: messages,
        getCurrentChatId: () => chatId,
        updateMessageBlock: (id, message) => calls.render.push({ id, message }),
        saveChat: async () => { calls.save++; await save(); },
        eventTypes,
        eventSource: { emit: async (type, id) => calls.events.push({ type, id }) },
    };
    const controller = new ThinkUnpackController({
        getContext: () => context,
        getBlockReason: () => blocked,
        syncMesToSwipe: id => {
            calls.sync.push(id);
            if (syncFailure) return false;
            const message = context.chat[id];
            // Match ST's exception for an untainted single-message greeting.
            if (context.chat.length > 1) message.swipes[message.swipe_id] = message.mes;
            message.swipe_info[message.swipe_id].extra = structuredClone(message.extra);
            return true;
        },
    });
    return {
        controller, context, calls,
        block: value => { blocked = value; },
        saveWith: fn => { save = fn; },
        setChatId: value => { chatId = value; },
        failSync: () => { syncFailure = true; },
    };
}

function selectSwipe(message, id) {
    message.swipe_id = id;
    message.mes = message.swipes[id];
    message.extra = structuredClone(message.swipe_info[id].extra);
}

test('replaces existing answer, preserves other metadata, persists, and notifies without auto-parse', async () => {
    const h = setup();
    const message = h.context.chat[0];
    assert.deepEqual(await h.controller.run(0), { status: 'ok', action: 'unpack' });
    assert.equal(message.mes, 'IntroAnswer');
    assert.deepEqual(message.extra, { reasoning: 'Thoughts', reasoning_type: 'edited', reasoning_duration: 1234, unrelated: 'keep' });
    assert.equal(h.calls.save, 1);
    assert.equal(h.calls.render[0].id, 0);
    assert.deepEqual(h.calls.events, [{ type: 'message_edited', id: 0 }, { type: 'message_reasoning_edited', id: 0 }]);
    assert.equal(h.controller.canUndo(message), true);
});

test('signed reasoning and display cache are cleared and restored exactly by undo', async () => {
    const message = assistant();
    message.extra.reasoning_signature = 'opaque-provider-signature';
    message.extra.display_text = 'Translated answer';
    const original = structuredClone(message);
    const h = setup([message]);
    await h.controller.run(0);
    assert.equal(Object.hasOwn(message.extra, 'reasoning_signature'), false);
    assert.equal(Object.hasOwn(message.extra, 'display_text'), false);
    assert.equal((await h.controller.run(0, 'undo')).status, 'ok');
    assert.deepEqual(message, original);
    assert.equal(h.controller.canUndo(message), false);
    assert.equal(h.calls.save, 2);
});

test('undo restores absent metadata fields rather than adding undefined properties', async () => {
    const message = assistant({ extra: { reasoning: '<think>A</think>B' } });
    const original = structuredClone(message);
    const h = setup([message]);
    await h.controller.run(0);
    await h.controller.run(0, 'undo');
    assert.deepEqual(message, original);
});

test('empty reasoning is allowed and undo restores the original', async () => {
    const message = assistant({ extra: { reasoning: '<think></think>Answer' } });
    const original = structuredClone(message);
    const h = setup([message]);
    await h.controller.run(0);
    assert.equal(message.extra.reasoning, '');
    await h.controller.run(0, 'undo');
    assert.deepEqual(message, original);
    assert.equal(h.calls.events.some(event => event.type === 'message_updated'), false);
});

test('repeat click does not overwrite the original undo snapshot', async () => {
    const h = setup();
    const original = structuredClone(h.context.chat[0]);
    await h.controller.run(0);
    assert.equal((await h.controller.run(0)).status, 'no_tags');
    assert.equal(h.calls.save, 1);
    await h.controller.run(0, 'undo');
    assert.deepEqual(h.context.chat[0], original);
});

test('invalid input never mutates, renders, saves, or creates undo', async () => {
    for (const source of ['<think>A', '<think>A</think> ', '<think>A</think><think>B</think>C']) {
        const message = assistant({ extra: { reasoning: source } });
        const original = structuredClone(message);
        const h = setup([message]);
        assert.notEqual((await h.controller.run(0)).status, 'ok');
        assert.deepEqual(message, original);
        assert.equal(h.calls.save, 0);
        assert.deepEqual(h.calls.render, []);
        assert.equal(h.controller.canUndo(message), false);
    }
});

test('only assistant messages and valid IDs are accepted', async () => {
    const h = setup([assistant({ is_user: true }), assistant({ is_system: true }), null]);
    for (const id of [0, 1, 2, -1, 3, NaN, 0.5, '0']) {
        assert.equal((await h.controller.run(id)).status, 'not_assistant');
    }
    assert.equal(isAssistant(undefined), false);
    assert.equal(h.calls.save, 0);
});

test('missing or malformed extra is left untouched', async () => {
    for (const extra of [undefined, null, [], 'text']) {
        const h = setup([assistant({ extra })]);
        assert.equal((await h.controller.run(0)).status, 'no_reasoning');
        assert.equal(h.calls.save, 0);
    }
});

test('generation, swipe transitions, and editors block unpack and undo', async () => {
    const h = setup();
    const original = structuredClone(h.context.chat[0]);
    for (const status of ['generating', 'swiping', 'editing']) {
        h.block(status);
        assert.equal((await h.controller.run(0)).status, status);
        assert.deepEqual(h.context.chat[0], original);
    }
    h.block(null);
    await h.controller.run(0);
    const after = structuredClone(h.context.chat[0]);
    h.block('editing');
    assert.equal((await h.controller.run(0, 'undo')).status, 'editing');
    assert.deepEqual(h.context.chat[0], after);
});

test('updates the selected old message and swipe, leaving all other variants intact', async () => {
    const message = withSwipes();
    const other = structuredClone(message.swipe_info[1]);
    const last = assistant({ mes: 'Last answer' });
    const h = setup([message, last]);
    const lastBefore = structuredClone(last);
    await h.controller.run(0);
    assert.deepEqual(h.calls.sync, [0]);
    assert.equal(message.swipes[0], 'IntroAnswer');
    assert.equal(message.swipe_info[0].extra.reasoning, 'Thoughts');
    assert.deepEqual(message.swipe_info[1], other);
    assert.deepEqual(last, lastBefore);
    selectSwipe(message, 1);
    assert.equal(h.controller.canUndo(message), false);
    selectSwipe(message, 0);
    assert.equal(h.controller.canUndo(message), true);
    await h.controller.run(0, 'undo');
    assert.equal(message.swipes[0], 'Old answer');
    assert.deepEqual(message.swipe_info[1], other);
});

test('single-message greeting text also persists in its swipe', async () => {
    const message = withSwipes();
    const h = setup([message]);
    await h.controller.run(0);
    selectSwipe(message, 1);
    selectSwipe(message, 0);
    assert.equal(message.mes, 'IntroAnswer');
    assert.equal(message.extra.reasoning, 'Thoughts');
});

test('greeting rendering cannot expand macros in the stored extracted text', async () => {
    const message = withSwipes(assistant({ extra: { reasoning: '<think>{{user}}</think>{{char}} answers' } }));
    const h = setup([message]);
    h.context.updateMessageBlock = (_id, target) => { target.mes = target.mes.replace('{{char}}', 'Character'); };
    await h.controller.run(0);
    assert.equal(message.mes, '{{char}} answers');
    assert.equal(message.swipes[0], '{{char}} answers');
    assert.equal(message.extra.reasoning, '{{user}}');
    assert.equal(h.controller.canUndo(message), true);
});

test('each swipe has its own undo snapshot', async () => {
    const message = withSwipes();
    const h = setup([message]);
    await h.controller.run(0);
    selectSwipe(message, 1);
    await h.controller.run(0);
    await h.controller.run(0, 'undo');
    assert.equal(message.extra.reasoning, '<think>Other thought</think>Other answer');
    selectSwipe(message, 0);
    await h.controller.run(0, 'undo');
    assert.equal(message.extra.reasoning, 'Intro<think>Thoughts</think>Answer');
});

test('undo follows an original message when ST initializes its swipes lazily', async () => {
    const message = assistant();
    const h = setup([message]);
    const original = structuredClone(message);
    await h.controller.run(0);
    withSwipes(message);
    selectSwipe(message, 1);
    assert.equal(h.controller.canUndo(message), false);
    selectSwipe(message, 0);
    assert.equal((await h.controller.run(0, 'undo')).status, 'ok');
    assert.equal(message.mes, original.mes);
    assert.deepEqual(message.extra, original.extra);
    assert.equal(message.swipes[0], original.mes);
    assert.equal(h.controller.canUndo(message), false);
});

test('malformed swipe records are rejected before mutation', async () => {
    for (const corrupt of [
        m => { delete m.swipe_info; }, m => { m.swipe_id = -1; },
        m => { m.swipe_info[0] = null; }, m => { m.swipe_id = '0'; },
        m => { m.swipes[0] = undefined; }, m => { delete m.swipe_id; },
    ]) {
        const message = withSwipes();
        corrupt(message);
        const original = structuredClone(message);
        const h = setup([message]);
        assert.equal((await h.controller.run(0)).status, 'invalid_swipe');
        assert.deepEqual(message, original);
        assert.equal(h.calls.save, 0);
    }
});

test('undo cannot target a new swipe that reused a deleted index', async () => {
    const message = withSwipes();
    const h = setup([message]);
    await h.controller.run(0);
    message.swipe_info[0] = structuredClone(message.swipe_info[0]);
    assert.equal(h.controller.canUndo(message), false);
    assert.equal((await h.controller.run(0, 'undo')).status, 'no_undo');
});

for (const field of ['mes', 'reasoning', 'reasoning_type', 'reasoning_signature', 'display_text']) {
    test(`undo refuses subsequent edits to ${field}`, async () => {
        const h = setup();
        const message = h.context.chat[0];
        await h.controller.run(0);
        if (field === 'mes') message.mes = 'User edit';
        else message.extra[field] = 'User edit';
        const modified = structuredClone(message);
        assert.equal(h.controller.canUndo(message), false);
        assert.equal((await h.controller.run(0, 'undo')).status, 'undo_changed');
        assert.deepEqual(message, modified);
    });
}

test('undo leaves unrelated metadata added after unpack intact', async () => {
    const h = setup();
    const message = h.context.chat[0];
    await h.controller.run(0);
    message.extra.unrelated = 'Updated by another extension';
    await h.controller.run(0, 'undo');
    assert.equal(message.extra.unrelated, 'Updated by another extension');
});

test('snapshot reset and a new controller lose undo without altering persisted content', async () => {
    const h = setup();
    await h.controller.run(0);
    const after = structuredClone(h.context.chat[0]);
    const fresh = setup([structuredClone(after)]);
    assert.equal(fresh.controller.canUndo(fresh.context.chat[0]), false);
    h.controller.reset();
    assert.equal((await h.controller.run(0, 'undo')).status, 'no_undo');
    assert.deepEqual(h.context.chat[0], after);
});

test('double click while saving cannot run another action', async () => {
    const h = setup();
    let release;
    h.saveWith(() => new Promise(resolve => { release = resolve; }));
    const pending = h.controller.run(0);
    assert.equal(h.controller.busy, true);
    assert.equal((await h.controller.run(0, 'undo')).status, 'busy');
    assert.equal(h.calls.save, 1);
    release();
    await pending;
    assert.equal(h.controller.busy, false);
});

test('switching chat during save never emits edits for the new chat', async () => {
    const h = setup();
    h.saveWith(async () => { h.setChatId('other-chat'); });
    assert.equal((await h.controller.run(0)).status, 'ok');
    assert.deepEqual(h.calls.events, []);
});

test('moving a message during save uses its new ID for notifications', async () => {
    const h = setup([assistant(), assistant()]);
    h.saveWith(async () => { h.context.chat.reverse(); });
    await h.controller.run(0);
    assert.deepEqual(h.calls.events, [{ type: 'message_edited', id: 1 }, { type: 'message_reasoning_edited', id: 1 }]);
});

test('rejected saves roll back both fields and swipe data', async () => {
    const message = withSwipes();
    const h = setup([message]);
    const original = structuredClone(message);
    h.saveWith(async () => { throw new Error('offline'); });
    assert.equal((await h.controller.run(0)).status, 'failed');
    assert.deepEqual(message, original);
    assert.equal(h.controller.canUndo(message), false);
    assert.equal(h.controller.busy, false);
});

test('a rejected undo save restores the unpacked state and retains undo', async () => {
    const h = setup();
    await h.controller.run(0);
    const after = structuredClone(h.context.chat[0]);
    h.saveWith(async () => { throw new Error('offline'); });
    assert.equal((await h.controller.run(0, 'undo')).status, 'failed');
    assert.deepEqual(h.context.chat[0], after);
    assert.equal(h.controller.canUndo(h.context.chat[0]), true);
});

test('failed notifications do not revert a saved edit', async () => {
    const h = setup();
    h.context.eventSource.emit = async () => { throw new Error('Other extension failed'); };
    assert.equal((await h.controller.run(0)).status, 'notification_failed');
    assert.equal(h.context.chat[0].mes, 'IntroAnswer');
    assert.equal(h.controller.canUndo(h.context.chat[0]), true);
});

test('failed swipe synchronization restores fields and releases the action lock', async () => {
    const message = withSwipes();
    const original = structuredClone(message);
    const h = setup([message]);
    h.failSync();
    assert.equal((await h.controller.run(0)).status, 'failed');
    assert.deepEqual(message, original);
    assert.equal(h.calls.save, 0);
    assert.equal(h.controller.busy, false);
});

test('save failure never overwrites concurrent external edits', async () => {
    const h = setup();
    h.saveWith(async () => {
        h.context.chat[0].mes = 'External edit';
        throw new Error('offline');
    });
    assert.equal((await h.controller.run(0)).status, 'failed');
    assert.equal(h.context.chat[0].mes, 'External edit');
    assert.equal(h.controller.canUndo(h.context.chat[0]), false);
});
