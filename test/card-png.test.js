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
        assert.deepEqual(readExport(buildCardPng(png, revised)), revised);
    }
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
