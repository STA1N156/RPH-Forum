const { isDeepStrictEqual } = require('node:util');
const { crc32: nativeCrc32 } = require('node:zlib');

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const PNG_IHDR_END_OFFSET = 33;
const crc32Table = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
    let current = i;
    for (let bit = 0; bit < 8; bit++) {
        current = (current & 1) ? (0xEDB88320 ^ (current >>> 1)) : (current >>> 1);
    }
    crc32Table[i] = current >>> 0;
}

function crc32(buffer) {
    if (nativeCrc32) return nativeCrc32(buffer);
    let crc = 0xFFFFFFFF;
    for (const value of buffer) {
        crc = (crc >>> 8) ^ crc32Table[(crc ^ value) & 0xFF];
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
}

// The RP-Hub protection writer uses ASCII JSON with \uXXXX escapes. Encode
// directly into the chunk instead of allocating millions of replacement strings.
function writeNativeJson(chunk, offset, json) {
    const hex = '0123456789abcdef';
    for (let i = 0; i < json.length; i++) {
        const code = json.charCodeAt(i);
        if (code < 0x7f) {
            chunk[offset++] = code;
        } else {
            chunk[offset++] = 0x5c; // backslash
            chunk[offset++] = 0x75; // u
            for (let shift = 12; shift >= 0; shift -= 4) {
                chunk[offset++] = hex.charCodeAt((code >>> shift) & 15);
            }
        }
    }
}

function buildCardMetadataChunk(cardData, useNative) {
    const json = JSON.stringify(cardData ?? null);
    const header = useNative ? 'tEXtRoleplayHubCard\0' : 'tEXtchara\0';
    let payloadLength = json.length;
    if (useNative) {
        for (let i = 0; i < json.length; i++) {
            if (json.charCodeAt(i) >= 0x7f) payloadLength += 5;
        }
    } else {
        payloadLength = Math.ceil(Buffer.byteLength(json) / 3) * 4;
    }
    const chunk = Buffer.alloc(8 + header.length + payloadLength);
    chunk.writeUInt32BE(chunk.length - 12, 0);
    chunk.write(header, 4, 'ascii');
    const start = 4 + header.length;
    if (useNative) writeNativeJson(chunk, start, json);
    else chunk.write(Buffer.from(json).toString('base64'), start, 'ascii');
    chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
    return chunk;
}

const CARD_METADATA_CHUNK_KEYS = new Set([
    'chara',
    'roleplayhubcard',
    'rp_hub_card',
    'ccv2',
    'ccv3',
    'character',
    'character_card',
    'character-card'
]);

function getPngTextChunkKeyword(type, chunkData) {
    if (!['tEXt', 'zTXt', 'iTXt'].includes(type)) return null;
    const splitIndex = chunkData.indexOf(0);
    if (splitIndex < 0) return '';
    return chunkData.toString('latin1', 0, splitIndex);
}

function getFallbackText(type, data, start) {
    if (type === 'iTXt') {
        if (data[start] !== 0) return ''; // The importer skips compressed text.
        const languageEnd = data.indexOf(0, start + 2);
        if (languageEnd < 0) return '';
        const translationEnd = data.indexOf(0, languageEnd + 1);
        if (translationEnd < 0) return '';
        start = translationEnd + 1;
    } else if (type !== 'tEXt') return '';
    return data.toString('utf8', start).trimStart();
}

// The importer also accepts cards under vendor keys. Do not mistake arbitrary
// JSON (e.g. image settings or an attribution record) for a character payload.
function isLegacyCardText(text) {
    try {
        const raw = JSON.parse(text.startsWith('{') ? text : Buffer.from(text, 'base64').toString('utf8'));
        const data = raw?.data ?? raw;
        return data?.extensions?.rp_hub_watermark === 'rp-hub' ||
            (typeof data?.name === 'string' && ('first_mes' in data || 'character_book' in data || 'creator_notes' in data));
    } catch {
        return false;
    }
}

// Only pass through encodings the RP-Hub importer can read directly.
function matchesPublishedCard(candidate, cardData) {
    if (!cardData || typeof cardData !== 'object') return false;
    try {
        const { chunk, keyword } = candidate;
        if (crc32(chunk.subarray(4, -4)) !== chunk.readUInt32BE(chunk.length - 4)) return false;
        const text = chunk.toString('utf8', 8 + keyword.length + 1, chunk.length - 4).trim();
        // RP-Hub discovers native chunks through its JSON/Base64 fallback.
        if (keyword === 'RoleplayHubCard' && (text.length <= 50 || !/^(?:\{|ey)/.test(text))) return false;
        const json = text.startsWith('{') ? text : Buffer.from(atob(text), 'latin1').toString('utf8');
        return isDeepStrictEqual(JSON.parse(json), cardData);
    } catch {
        return false;
    }
}

function buildCardPng(source, cardData) {
    if (source.length < PNG_IHDR_END_OFFSET || !source.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
        throw new Error('下载图片不是有效的 PNG 文件');
    }

    const parts = [source.subarray(0, PNG_SIGNATURE.length)];
    let candidate;
    let canReuse = true;
    let hasNative = false, hasFingerprint = false, complete = false;
    let offset = PNG_SIGNATURE.length;
    while (offset + 8 <= source.length) {
        const length = source.readUInt32BE(offset);
        const type = source.toString('ascii', offset + 4, offset + 8);
        const end = offset + 12 + length;
        if (end > source.length) throw new Error('PNG 文件结构不完整');

        const data = source.subarray(offset + 8, end - 4);
        const keyword = getPngTextChunkKeyword(type, data);
        const chunk = source.subarray(offset, end);
        const key = keyword?.trim().toLowerCase();
        let replaceOnExport = CARD_METADATA_CHUNK_KEYS.has(key);
        if (key === 'roleplayhubcard') hasNative = true;
        if (key === 'rp_hub_fingerprint') hasFingerprint = true;
        if (type === 'tEXt' && (keyword === 'chara' || keyword === 'RoleplayHubCard')) {
            if (candidate) canReuse = false;
            candidate = { keyword, chunk };
        } else if (keyword !== null) {
            if (replaceOnExport || type !== 'tEXt' || !keyword) canReuse = false;
            const text = replaceOnExport ? '' : getFallbackText(type, data, keyword.length + 1);
            if (text.length > 50 && /^(?:\{|ey)/.test(text)) {
                canReuse = false;
                if (!key.startsWith('rp_hub_')) replaceOnExport = isLegacyCardText(text);
            }
        }
        if (!replaceOnExport) parts.push(chunk);
        if (type === 'IEND') {
            complete = end === source.length;
            break;
        }
        offset = end;
    }

    // A standard chara would take precedence over the protected native payload.
    // Keep the original credit, source fingerprint and watermarked image bytes.
    const useNative = (hasNative && hasFingerprint) || [cardData, cardData?.data].some(value =>
        value?.extensions?.rp_hub_protection?.locked === true || value?.rp_hub_protection?.locked === true);
    if (complete && canReuse && candidate && (!useNative || candidate.keyword === 'RoleplayHubCard')
        && matchesPublishedCard(candidate, cardData)) {
        return source;
    }
    const image = Buffer.concat(parts);
    if (image.length < PNG_IHDR_END_OFFSET) throw new Error('下载图片不是有效的 PNG 文件');
    return Buffer.concat([
        image.subarray(0, PNG_IHDR_END_OFFSET),
        buildCardMetadataChunk(cardData, useNative),
        image.subarray(PNG_IHDR_END_OFFSET)
    ]);
}

module.exports = { PNG_SIGNATURE, buildCardPng };
