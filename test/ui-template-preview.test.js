const test = require('node:test');
const assert = require('node:assert/strict');
const { render, initialState, stripCodeFence } = require('../public/ui-template-preview');

test('renders native scalar, JSON and bracket paths without invented values', () => {
    const state = { 'stats.hp': 0, stats: { hp: 8, '当前 等级': false }, items: ['A', 'B'] };
    assert.equal(render('{{stats.hp}}|{{stats["当前 等级"]}}|{{items[1]}}|{{unset}}', state), '0|false|B|');
    assert.equal(render('{{items}}', state), '[\n  &quot;A&quot;,\n  &quot;B&quot;\n]');
    assert.equal(render('raw text and <b>HTML</b>'), 'raw text and <b>HTML</b>');
});

test('expands arrays with an alias and dictionary entries with their native key and position', () => {
    const state = { party: [{ name: '星野' }], stats: { hp: 7, mp: 3 } };
    assert.equal(render('{{#each party as hero}}{{hero.name}}{{else}}空队伍{{/each}}', state), '星野');
    assert.equal(render('{{#each stats}}{{@index}}/{{@number}} {{@key}}={{this}} {{@first}}:{{@last}};{{/each}}', state),
        '0/1 hp=7 true:false;1/2 mp=3 false:true;');
});

test('nested loops expand innermost first, matching RP-Hub 9124647', () => {
    const markup = '{{#each teams as team}}{{team.name}}:{{#each team.party as hero}}' +
        '{{hero.name}}/{{../team.name}}/{{root.zone}}{{else}}空队伍{{/each}};{{else}}无队伍{{/each}}';
    assert.equal(render(markup, { zone: '西区', teams: [{ name: 'A', party: [{ name: '林' }] }, { name: 'B', party: [] }] }),
        'A:空队伍;B:空队伍;');
    assert.equal(render(markup, { teams: [] }), '无队伍');
});

test('escapes interpolated values once and only reads own properties', () => {
    const state = { raw: '<p>"\'&{{hidden}}</p>', hidden: '替换', nested: {} };
    assert.equal(render('{{raw}}|{{nested.toString}}|{{nested.constructor}}', state),
        '&lt;p&gt;&quot;&#39;&amp;{{hidden}}&lt;/p&gt;||');
});

test('loop output goes through the parent interpolation pass', () => {
    const state = { user: '小林', entries: ['{{user}}', '<span>'] };
    assert.equal(render('{{#each entries}}{{this}} {{/each}}', state), '小林 &lt;span&gt; ');
    assert.equal(render('{{user}} {{char}}', {}), ' ');
});

test('uses a fresh import’s initial template data without borrowing saved sessions', () => {
    const template = { initialVariableState: {}, variables: { hp: 5 }, variableState: { hp: 7 },
        changeLog: [{ changes: { hp: { from: 4 } } }], runtimeByCharacter: { previous: { hp: 2 } } };
    assert.deepEqual(initialState(template), {});
    delete template.initialVariableState;
    assert.deepEqual(initialState(template), { hp: 5 });
    delete template.variables;
    assert.deepEqual(initialState(template), { hp: 7 });
    assert.deepEqual(initialState({ initialVariables: { hp: 3 } }), { hp: 3 });
});

test('strips only complete wrapping code fences like the RP-Hub editor', () => {
    assert.equal(stripCodeFence('   <p>test</p>   '), '<p>test</p>');
    assert.equal(stripCodeFence('```html\n<p>A</p>\n```'), '<p>A</p>');
    assert.equal(stripCodeFence('```html\n<p>A</p>'), '```html\n<p>A</p>');
});

test('an embedded card selects the native template field even when the first list is empty', () => {
    const { extractEmbedded } = require('../public/ui-template-preview');
    const template = { htmlTemplate: '<p>test</p>' };
    assert.deepEqual(extractEmbedded({ data: { uiTemplates: [], extensions: { ui_templates: [template] } } }), []);
    const cards = extractEmbedded({ data: { extensions: { rp_hub_ui_templates: [template] } } });
    assert.equal(cards.length, 1);
    assert.equal(cards[0].htmlTemplate, template.htmlTemplate);
});

test('templates in one file keep their own defaults, stable order and distinct preview IDs', () => {
    const { extractItems } = require('../public/ui-template-preview');
    const templates = extractItems({ templates: [
        { id: 'same', htmlTemplate: '{{name}}', initialVariableState: { name: '凌' }, order: 8 },
        { id: 'same', htmlTemplate: '{{name}}', order: 8 },
        { id: 'pinned', htmlTemplate: 'top', order: 20 }
    ] });
    assert.deepEqual(templates.map(t => render(t.htmlTemplate, t.initialVariableState)), ['top', '凌', '']);
    assert.equal(new Set(templates.map(t => t.id)).size, 3);
});
