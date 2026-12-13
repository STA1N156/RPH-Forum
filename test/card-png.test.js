const assert = require('node:assert/strict');
const test = require('node:test');
const { buildCardPng } = require('../card-png');
const { readCardPng } = require('../public/card-file');

const cover = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg==', 'base64');
const published = { data: { name: 'Test', creator_notes: 'First edition', extensions: { custom: [1, 2] } } };

function textChunk(key, text, type = 'tEXt') {
    const body = Buffer.from(type + key + '\0' + text);
    const chunk = Buffer.alloc(body.length + 8);
    chunk.writeUInt32BE(body.length - 4);
    body.copy(chunk, 4);
    let crc = 0xffffffff;
    for (const byte of body) {
        crc ^= byte;
        for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    chunk.writeUInt32BE((~crc) >>> 0, chunk.length - 4);
    return chunk;
}

function insertChunks(...chunks) {
    return Buffer.concat([cover.subarray(0, 33), ...chunks, cover.subarray(33)]);
}

function readExport(png) {
    const length = png.readUInt32BE(33);
    assert.equal(png.toString('latin1', 37, 47), 'tEXtchara\0');
    return JSON.parse(Buffer.from(png.toString('ascii', 47, 41 + length), 'base64'));
}

const native = textChunk('RoleplayHubCard', JSON.stringify(published, null, 2));
const credit = textChunk('rp_hub_credit', 'author credit');
const fingerprint = textChunk('rp_hub_fingerprint', 'author fingerprint');
const regular = textChunk('chara', Buffer.from(JSON.stringify(published)).toString('base64'));

test('reading a PNG keeps legacy native, base64 and international text cards compatible', () => {
    const json = JSON.stringify(published, null, 2);
    for (const chunk of [native, regular, textChunk('other', json), textChunk('chara', '\0\0\0\0' + json, 'iTXt')]) {
        const png = insertChunks(credit, chunk, fingerprint);
        const pooled = Buffer.concat([Buffer.alloc(5), png]).subarray(5);
        assert.deepEqual(readCardPng(pooled), published);
    }
    assert.throws(() => readCardPng(cover));
});

test('chara takes priority and repeated keywords retain the last value', () => {
    const other = { data: { name: '另一版本', creator_notes: '另一位作者的备注'.repeat(12) } };
    const otherNative = textChunk('RoleplayHubCard', JSON.stringify(other));
    assert.deepEqual(readCardPng(insertChunks(otherNative, regular)), published);
    assert.deepEqual(readCardPng(insertChunks(regular, otherNative)), published);
    assert.deepEqual(readCardPng(insertChunks(textChunk('chara', JSON.stringify(other)), regular)), published);
});

test('single current payloads retain their exact PNG bytes and provenance', () => {
    const reordered = { data: { extensions: { custom: [1, 2] }, creator_notes: 'First edition', name: 'Test' } };
    const encodedNative = textChunk('RoleplayHubCard', Buffer.from(JSON.stringify(published)).toString('base64'));
    for (const png of [insertChunks(regular), insertChunks(encodedNative), insertChunks(textChunk('Artist', 'Studio'), native, credit, fingerprint)]) {
        assert.equal(buildCardPng(png, reordered), png);
    }
});

test('edited cards export the published data; plain covers receive a readable card', () => {
    const revised = structuredClone(published);
    revised.data.creator_notes = 'Revised edition';
    for (const png of [cover, insertChunks(regular), insertChunks(native, credit)]) {
        const output = buildCardPng(png, revised);
        assert.deepEqual(readExport(output), revised);
        assert.equal(output.includes(native), false);
    }
});

// Match the protection writer independently, including escaped UTF-16 surrogate pairs.
function protectedChunk(card) {
    const json = JSON.stringify(card).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    return textChunk('RoleplayHubCard', json);
}

test('edited protected cards keep one native payload, original artwork, credit and fingerprint', () => {
    const protection = { locked: true, mode: 'rphub-parser-compat-v1', code: 'RP-TEST', sourceFingerprint: 'fixture' };
    const original = {
        data: {
            name: '黎明 🌅', creator_notes: '7000+世界书',
            extensions: { rp_hub_watermark: 'rp-hub', rp_hub_protection: protection }
        },
        extensions: { rp_hub_protection: protection }
    };
    const revised = structuredClone(original);
    revised.data.creator_notes = '8000+世界书';
    const old = protectedChunk(original);
    const extra = textChunk('Artist', '绘师');
    const source = insertChunks(old, credit, fingerprint, extra);
    assert.equal(buildCardPng(source, original), source);
    const legacy = textChunk('chara', Buffer.from(JSON.stringify(revised)).toString('base64'));
    const expected = insertChunks(protectedChunk(revised), credit, fingerprint, extra);
    for (const input of [source, insertChunks(legacy, old, credit, fingerprint, extra),
        insertChunks(old, old, legacy, credit, fingerprint, extra)]) {
        const output = buildCardPng(input, revised);
        assert.deepEqual(output, expected);
        assert.deepEqual(readCardPng(output), revised);
        assert.equal(buildCardPng(output, revised), output);
    }
});

test('locked data still uses native format after replacing the cover or importing a standard copy', () => {
    for (const target of ['root', 'data']) {
        const card = structuredClone(published);
        (target === 'root' ? card : card.data).extensions = { rp_hub_protection: { locked: true } };
        const standard = textChunk('chara', Buffer.from(JSON.stringify(card)).toString('base64'));
        for (const input of [cover, insertChunks(standard)]) {
            assert.deepEqual(buildCardPng(input, card), insertChunks(protectedChunk(card)));
        }
    }
});

test('a fingerprinted native source stays native even without a separate lock flag', () => {
    const revised = structuredClone(published);
    revised.data.creator_notes = '新版';
    const output = buildCardPng(insertChunks(native, credit, fingerprint), revised);
    assert.deepEqual(output, insertChunks(protectedChunk(revised), credit, fingerprint));
});

test('repack removes stale formats regardless of chunk type and leaves unrelated metadata intact', () => {
    const other = textChunk('ImageSettings', JSON.stringify({ version: 1, name: 'Untitled', contrast: 0.3, description: 'Artwork' }));
    const stale = ['RoleplayHubCard', ' ROLEPLAYHUBCARD ', 'chara', 'ccv2', 'ccv3', 'character', 'character_card', 'character-card', 'rp_hub_card'];
    const input = insertChunks(...stale.flatMap(key => ['tEXt', 'zTXt', 'iTXt'].map(type => textChunk(key, 'stale', type))), other);
    assert.deepEqual(buildCardPng(input, published), insertChunks(regular, other));
});

test('legacy vendor-key payloads are replaced while JSON provenance is retained', () => {
    const legacy = JSON.stringify({ data: { name: 'Earlier edition', first_mes: 'An older opening'.repeat(20) } });
    const authorData = textChunk('rp_hub_credit', JSON.stringify({ name: 'Author', creator_notes: '保留作者署名'.repeat(20) }));
    const png = insertChunks(textChunk('other', legacy), textChunk('custom', Buffer.from(legacy).toString('base64')),
        textChunk('vendor', '\0\0en\0title\0' + legacy, 'iTXt'), authorData);
    assert.deepEqual(buildCardPng(png, published), insertChunks(regular, authorData));
});

test('ambiguous, unrecognized and invalid metadata take the existing export path', () => {
    const damaged = Buffer.from(native);
    damaged[damaged.length - 1] ^= 1;
    for (const chunks of [
        [native, regular], [regular, regular], [damaged], [textChunk('custom', JSON.stringify(published))],
        [native, textChunk('vendor', JSON.stringify(published))],
        [textChunk('chara', 'invalid JSON')], [native, textChunk('ccv3', 'other representation')]
    ]) {
        const png = insertChunks(...chunks);
        const output = buildCardPng(png, published);
        assert.notEqual(output, png);
        assert.deepEqual(readExport(output), published);
    }
});

test('a field removed during storage prevents passthrough of the original chara payload', () => {
    const original = structuredClone(published);
    original.data.avatar = 'data:image/png;base64,abc';
    const png = insertChunks(textChunk('chara', Buffer.from(JSON.stringify(original)).toString('base64')));
    const output = buildCardPng(png, published);
    assert.deepEqual(readExport(output), published);
    assert.equal(output.includes(Buffer.from(JSON.stringify(original)).toString('base64')), false);
});
