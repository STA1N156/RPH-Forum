const { isDeepStrictEqual } = require('node:util');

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
    let crc = 0xFFFFFFFF;
    for (const value of buffer) {
        crc = (crc >>> 8) ^ crc32Table[(crc ^ value) & 0xFF];
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
}

function buildCardMetadataChunk(cardData) {
    const payload = Buffer.from(JSON.stringify(cardData ?? null), 'utf8').toString('base64');
    const chunkData = Buffer.concat([
        Buffer.from('chara\0', 'latin1'),
        Buffer.from(payload, 'utf8')
    ]);
    const chunkType = Buffer.from('tEXt', 'ascii');
    const chunkLength = Buffer.alloc(4);
    chunkLength.writeUInt32BE(chunkData.length, 0);
    const chunkCrc = Buffer.alloc(4);
    chunkCrc.writeUInt32BE(crc32(Buffer.concat([chunkType, chunkData])), 0);
    return Buffer.concat([chunkLength, chunkType, chunkData, chunkCrc]);
}

const CARD_METADATA_CHUNK_KEYS = new Set([
    'chara',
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
    let offset = PNG_SIGNATURE.length;
    while (offset + 8 <= source.length) {
        const length = source.readUInt32BE(offset);
        const type = source.toString('ascii', offset + 4, offset + 8);
        const end = offset + 12 + length;
        if (end > source.length) throw new Error('PNG 文件结构不完整');

        const data = source.subarray(offset + 8, end - 4);
        const keyword = getPngTextChunkKeyword(type, data);
        const chunk = source.subarray(offset, end);
        const replaceOnExport = CARD_METADATA_CHUNK_KEYS.has(keyword?.trim().toLowerCase());
        if (type === 'tEXt' && (keyword === 'chara' || keyword === 'RoleplayHubCard')) {
            if (candidate) canReuse = false;
            candidate = { keyword, chunk };
        } else if (keyword !== null) {
            // Unknown keys can also hold a card. RP-Hub tries JSON/Base64-looking text as a fallback.
            if (replaceOnExport || type !== 'tEXt' || !keyword || /^\s*(?:\{|ey)/.test(data.toString('utf8', keyword.length + 1))) {
                canReuse = false;
            }
        }
        if (!replaceOnExport) parts.push(chunk);
        if (type === 'IEND') {
            if (canReuse && candidate && end === source.length && matchesPublishedCard(candidate, cardData)) {
                return source;
            }
            break;
        }
        offset = end;
    }

    const image = Buffer.concat(parts);
    if (image.length < PNG_IHDR_END_OFFSET) throw new Error('下载图片不是有效的 PNG 文件');
    return Buffer.concat([
        image.subarray(0, PNG_IHDR_END_OFFSET),
        buildCardMetadataChunk(cardData),
        image.subarray(PNG_IHDR_END_OFFSET)
    ]);
}

module.exports = { PNG_SIGNATURE, buildCardPng };
