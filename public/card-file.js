// Both upload forms and the server read the same card when a PNG contains several metadata chunks.
const PlazaCardFile = (() => {
    const utf8 = new TextDecoder();
    const TEXT_CHUNK = 0x74455874; // tEXt
    const INTERNATIONAL_TEXT_CHUNK = 0x69545874; // iTXt

    function readCardPng(bytes) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        if (bytes.length < 8 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a) {
            throw new Error('文件不是有效的 PNG 图片');
        }

        const entries = Object.create(null);
        for (let offset = 8; offset + 12 <= bytes.length;) {
            const length = view.getUint32(offset);
            const type = view.getUint32(offset + 4);
            const start = offset + 8;
            offset += length + 12;
            if (offset > bytes.length) break;
            if (type !== TEXT_CHUNK && type !== INTERNATIONAL_TEXT_CHUNK) continue;

            const chunk = bytes.subarray(start, start + length);
            const keywordEnd = chunk.indexOf(0);
            if (keywordEnd < 0) continue;
            let textStart = keywordEnd + 1;
            if (type === INTERNATIONAL_TEXT_CHUNK) {
                if (chunk[textStart] !== 0) continue; // Only uncompressed iTXt is supported.
                const languageEnd = chunk.indexOf(0, textStart + 2);
                if (languageEnd < 0) continue;
                const translationEnd = chunk.indexOf(0, languageEnd + 1);
                if (translationEnd < 0 || translationEnd + 1 === chunk.length) continue;
                textStart = translationEnd + 1;
            }
            entries[utf8.decode(chunk.subarray(0, keywordEnd))] = chunk.subarray(textStart);
        }

        let text = entries.chara && utf8.decode(entries.chara);
        if (!text) {
            for (const entry of Object.values(entries)) {
                const value = utf8.decode(entry);
                if (value.length > 100 && /^(?:ey|\{)/.test(value.trimStart())) {
                    text = value;
                    break;
                }
            }
        }
        if (!text) throw new Error('PNG 中未找到角色卡数据');
        try {
            if (!text.trimStart().startsWith('{')) {
                try {
                    const binary = atob(text);
                    const decoded = new Uint8Array(binary.length);
                    for (let i = 0; i < decoded.length; i++) decoded[i] = binary.charCodeAt(i);
                    return JSON.parse(utf8.decode(decoded));
                } catch { /* Older PNGs may contain raw JSON. */ }
            }
            return JSON.parse(text);
        } catch {
            throw new Error('PNG 中的角色卡数据不是有效的 JSON');
        }
    }

    return { readCardPng };
})();

if (typeof module === 'object' && module.exports) module.exports = PlazaCardFile;
