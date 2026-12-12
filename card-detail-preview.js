const CardOpeningPreview = require('./public/card-opening-preview');
const UiTemplatePreview = require('./public/ui-template-preview');

const CARD_DETAIL_PREVIEW_VERSION = 2;

function parseStoredCardData(data) {
    if (!data) return null;
    if (typeof data === 'object') return data;
    try {
        return JSON.parse(data);
    } catch {
        return null;
    }
}

const characterFields = [
    'first_mes', 'personality', 'scenario', 'char_name', 'char_persona', 'mes_example',
    'alternate_greetings', 'character_book', 'character_version', 'creator_notes',
    'system_prompt', 'post_history_instructions', 'uiTemplates', 'ui_templates', 'regex_scripts'
];
const characterExtensions = ['rp_hub_watermark', 'regex_scripts', 'rp_hub_ui_templates', 'ui_templates', 'uiTemplates'];

function parseCardPreviewSource(value) {
    const raw = parseStoredCardData(value);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const content = Object.hasOwn(raw, 'data') ? raw.data : raw;
    if (!content || typeof content !== 'object' || Array.isArray(content)) return null;
    // Catalog rows and their public projections share some card fields, but contain no original rules.
    if (Object.hasOwn(content, '_display') || Object.hasOwn(content, 'detail_ready')) return null;
    if (characterFields.some(key => Object.hasOwn(content, key))) return raw;
    const hasCardExtension = group => group && characterExtensions.some(key => Object.hasOwn(group, key));
    if (Object.keys(content).length && [content.extensions, raw.extensions].some(hasCardExtension)) return raw;
    // A minimal V2/V3 export can contain only a title or description. The format identifies it.
    if (['chara_card_v2', 'chara_card_v3'].includes(raw.spec)
        && (Object.hasOwn(content, 'name') || Object.hasOwn(content, 'description'))) return raw;
    return null;
}

function clonePlainObject(value) {
    if (!value || typeof value !== 'object') return {};
    try {
        return JSON.parse(JSON.stringify(value));
    } catch {
        return { ...value };
    }
}

function stripTemplateCodeFence(value) {
    const text = String(value || '').trim();
    if (!text.startsWith('```')) return String(value || '');
    return text
        .replace(/^```[a-zA-Z0-9_-]*\s*\n?/, '')
        .replace(/\n?```\s*$/, '')
        .trim();
}

function getCharacterDisplayName(content = {}) {
    return content.name || content.char_name || 'Character';
}

function applyCardDisplayMacros(text, content = {}) {
    if (!text) return '';
    return String(text).replace(/\{\{char\}\}/gi, getCharacterDisplayName(content));
}

function buildCardDetailPreview(rawData, fallback = {}, renderedOpening) {
    const raw = parseStoredCardData(rawData) || {};
    const content = raw.data || raw || {};
    const sourceDescription = fallback.description || content.description || content.char_persona || '';
    return {
        version: CARD_DETAIL_PREVIEW_VERSION,
        detail_ready: true,
        name: fallback.name || content.name || content.char_name || '',
        description: applyCardDisplayMacros(sourceDescription, content),
        personality: applyCardDisplayMacros(content.personality || '', content),
        first_mes: renderedOpening ?? CardOpeningPreview.render(raw),
        uiTemplates: UiTemplatePreview.extractEmbedded(raw)
    };
}

function buildCardDetailPreviewJson(rawData, fallback = {}, previousPreview = null, renderedOpening) {
    const source = parseCardPreviewSource(rawData);
    // A placeholder is not a replacement for the only surviving copy of an old opening.
    if (!source && previousPreview) return null;
    try {
        return JSON.stringify(buildCardDetailPreview(source ?? rawData, fallback, renderedOpening));
    } catch (err) {
        console.warn('[CardDetailPreview] build failed:', err.message);
        if (previousPreview) return null;
        return JSON.stringify({
            version: CARD_DETAIL_PREVIEW_VERSION,
            detail_ready: true,
            name: fallback.name || '',
            description: fallback.description || '',
            personality: '',
            first_mes: '',
            uiTemplates: []
        });
    }
}

function parseCardDetailPreview(value) {
    const parsed = parseStoredCardData(value);
    if (!parsed || typeof parsed !== 'object') return null;
    return {
        version: Number(parsed.version || 1),
        detail_ready: true,
        name: parsed.name || '',
        description: parsed.description || '',
        personality: parsed.personality || '',
        first_mes: parsed.first_mes || '',
        uiTemplates: Array.isArray(parsed.uiTemplates) ? parsed.uiTemplates : []
    };
}


module.exports = {
    CARD_DETAIL_PREVIEW_VERSION, buildCardDetailPreview, buildCardDetailPreviewJson, parseCardDetailPreview,
    clonePlainObject, parseCardPreviewSource, parseStoredCardData, stripTemplateCodeFence
};

// Project one local database row to public display fields, without starting a server.
if (require.main === module) {
    try {
        const row = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
        const raw = parseCardPreviewSource(row.data);
        if (!raw) throw new Error('Expected a card row with a data object');
        process.stdout.write(JSON.stringify(buildCardDetailPreview(raw, row)));
    } catch {
        process.stderr.write('Invalid card projection input\n');
        process.exitCode = 1;
    }
}
