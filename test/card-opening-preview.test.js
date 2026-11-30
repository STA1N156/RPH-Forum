const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const { render } = require('../public/card-opening-preview');
const { buildCardDetailPreview, parseCardDetailPreview, CARD_DETAIL_PREVIEW_VERSION } = require('../card-detail-preview');

const opening = (first_mes, regex_scripts, options) => render({ data: { first_mes, extensions: { regex_scripts } } }, options);
const rule = (name, options) => ({ findRegex: 'token', replaceString: name, ...options });

test('initial assistant display honors flags, depth zero, role and rule order', () => {
    const skipped = [
        rule('disabled', { enabled: false }),
        rule('disabled', { disabled: true, enabled: true }),
        rule('user only', { placement: [1] }),
        rule('no role', { placement: [] }),
        rule('prompt only', { promptOnly: true }),
        rule('below minimum', { minDepth: 1 }),
        rule('above maximum', { maxDepth: -1 }),
        rule('reserved global rule', { scriptName: 'NAI画图正则' })
    ];
    const applied = rule('first', { disabled: false, enabled: false, markdownOnly: true, promptOnly: true, minDepth: 0, maxDepth: 0, placement: [2] });
    assert.equal(opening('token', [...skipped, applied, { regex: 'first', replacement: 'done' }]), 'done');
    assert.equal(opening('token', skipped), 'token');
});

test('imports regex aliases, flags, capture replacements and malformed legacy entries', () => {
    const scripts = {
        broken: { regex: '[' },
        swap: { findRegex: '/(?i)(ab)(c)/g', replacement: '', replaceString: '$2-$1' },
        final: { regex: 'c-aB', flags: 'i', replacement: 'ok' }
    };
    assert.equal(render({ data: { first_mes: 'ABC ABC' }, regex_scripts: scripts }), 'ok C-AB');
    assert.equal(opening('a\nb', [{ regex: '(?s)a.b', replacement: 'ok' }]), 'ok');
});

test('removes reasoning and the trailing update but leaves their literal examples in protected markup', () => {
    const fenced = '```json\n<ui_template_updates>example</ui_template_updates>\n```';
    const code = '<script>const tag = "<think>example</think>";</script>';
    const html = '<div data-note="a > b">shown</div>';
    assert.equal(opening('  <think>aa<cot>bb</cot></think>intro\n' + fenced + code + html + '\n<ui_template_updates>{"x":2}</ui_template_updates>', []),
        'intro\n' + fenced + code + html);
    assert.equal(opening('visible<thinking>unfinished', []), 'visible');
});

test('ordinary rules protect markup and code, anchored fragments and whole-body wrappers both work', () => {
    const text = 'token <i title="token">token</i> `token` <!-- token --> <script>token</script>';
    assert.equal(opening(text, [rule('ok')]), 'ok <i title="token">ok</i> `token` <!-- token --> <script>token</script>');
    assert.equal(opening('<b>token</b>', [{ regex: '^token$', replacement: 'ok' }]), '<b>ok</b>');
    assert.equal(opening('start <b>middle</b> end', [{ regex: '^[\\s\\S]+$', replacement: '<p>$&</p>' }]), '<p>start <b>middle</b> end</p>');
    assert.equal(opening('<!doctype html><html><body><tag>ok</tag></body></html>', [
        { regex: '<tag>(.*?)</tag>', replacement: '<h1>$1</h1>' }
    ]), '<!doctype html><html><body><h1>ok</h1></body></html>');
});

test('player substitution precedes card regex and does not rewrite newly inserted markup, character macros or citations', () => {
    const text = '{{ USER }} {{char}} [M123] [test]';
    const scripts = [{ regex: '玩家', replacement: '{{user}}' }, { regex: '\\[([^\\]]+)\\]', replacement: '($1)' }];
    assert.equal(opening(text, scripts), '{{user}} {{char}} [M123] (test)');
    assert.equal(opening('{{user}}', [], { playerName: '$&' }), '$&');
});

test('CLI computes a versioned public projection from one input row without echoing hidden card fields', () => {
    const raw = { data: { name: 'internal', first_mes: 'token', extensions: { regex_scripts: [rule('visible')] }, character_book: { entries: ['private lore'] } } };
    const row = { name: 'public', description: 'listing', data: JSON.stringify(raw) };
    const expected = buildCardDetailPreview(raw, row);
    const result = spawnSync(process.execPath, [require.resolve('../card-detail-preview')], { input: JSON.stringify(row), encoding: 'utf8' });
    assert.equal(result.status, 0);
    assert.deepEqual(JSON.parse(result.stdout), expected);
    assert.equal(expected.version, CARD_DETAIL_PREVIEW_VERSION);
    assert.equal(expected.first_mes, 'visible');
    assert.equal(expected.name, 'public');
    assert.ok(!result.stdout.includes('private lore'));
    assert.equal(parseCardDetailPreview({ first_mes: 'old' }).version, 1);
});

test('rebuilding preserves an existing projection for placeholder data and honors an explicitly cleared opening', () => {
    const { buildCardDetailPreviewJson } = require('../card-detail-preview');
    const listing = { name: 'listing', description: 'public summary' };
    const previous = { version: 1, first_mes: 'surviving opening' };
    for (const data of [{}, [], { data: {} }, { data: null }, listing,
        { ...listing, creator_notes: 'public', _display: previous }, { ...previous, detail_ready: true }, { unexpected: 1 }]) {
        assert.equal(buildCardDetailPreviewJson(JSON.stringify(data), listing, previous), null);
    }
    const invalid = spawnSync(process.execPath, [require.resolve('../card-detail-preview')], {
        input: JSON.stringify({ ...listing, data: { data: {} } }), encoding: 'utf8'
    });
    assert.equal(invalid.status, 1);
    assert.equal(invalid.stdout, '');
    const rebuilt = JSON.parse(buildCardDetailPreviewJson({ data: { first_mes: '' } }, listing, previous));
    assert.equal(rebuilt.version, CARD_DETAIL_PREVIEW_VERSION);
    assert.equal(rebuilt.first_mes, '');
});
