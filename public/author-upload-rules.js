// 只把须知作为文字渲染，不把审核人员输入的内容拼入 Vue 模板。
const defaults = {
    intro: '请标明学习参考。本平台为开源角色卡平台。如果使用了他人的技术或世界书骨架，请在投稿时写明参考了谁的哪部作品。搬运他人作品还需获得授权。',
    title: '角色卡审核标准',
    rules: [
        '世界书触发失控，拒绝。一次常规触发就带出几十万字，或大量使用泛用的二字关键词，导致无关条目频繁误触，均属不合理结构。',
        '明显缺少人工校对或注水凑字，拒绝。包括残留 AI 生成提示、前后设定矛盾、美化或变量无法正常运行，以及靠堆砌资料、放入大量触发不到的条目凑出几十万字。',
        '只靠 R18 描写支撑作品，拒绝。如果移除后，人物塑造或世界书基本失去内容，角色对情境没有反应、只剩性行为描写，属于此类。',
        '同质题材且内容单薄，拒绝。与广场近期作品高度相似，世界书又只写了人物、场景和体位，属于此类。',
        '常见题材也可以通过。事件、人物、地点、背景和玩法都扎实，或具备完整的剧情玩法，即使题材常见也可通过。剧情卡要给玩家参与的空间，纯粹供人按章阅读的小说不能作为角色卡投稿。可参考广场精选中「炸单」这类高可玩性作品。',
        '机制新颖或整体扎实，可以通过。前提是世界书和逻辑完整过关。作品较简单，但题材或机制明显新颖，可以通过。同类题材整体扎实，只有不影响游玩的小瑕疵，也可以通过。',
        '批量换皮投稿，一律拒绝。此条适用于所有题材，包括同质化换皮、流水线洗稿，以及使用多个小号连续投稿。',
        '全站角色卡至少 4 万有效字。不足 4 万有效字的稿件拒绝，几千字的半成品也在此列。重复和注水内容不计入有效字数，也不能把整章小说原文贴进卡里凑字数。',
        '禁止涉及真实人物、涉政或 R18G，一经发现直接封号。标签必须与实际内容相符。世界书含 R18 或 R18G 却漏标、伪装成普通卡的，给予警告，重复两次直接封号。标注标签也不豁免 R18G 禁令。',
        '扶她和 NTR 题材按精品卡标准审核。须具备完整的人物塑造、合理的剧情逻辑与严谨的世界书。'
    ].join('\n')
};
const same = (a, b) => Object.keys(defaults).every(k => a[k] === b[k]);
function line(text) {
    const end = text.search(/[。！？]/) + 1;
    return { lead: text.slice(0, end), body: text.slice(end) };
}

export default {
    props: { canEdit: Boolean, authHeaders: { type: Function, required: true } },
    setup(props, { expose }) {
        const { ref, computed, onMounted, onBeforeUnmount, watch, nextTick } = Vue;
        const published = ref(null);
        const draft = ref(null);
        const editing = computed(() => props.canEdit && !!draft.value);
        const preview = ref(false);
        const error = ref('');
        const notice = ref('');
        const busy = ref(false);
        const discard = ref(false);
        const panel = ref(null);
        const ready = computed(() => !!published.value && !editing.value);
        const current = computed(() => published.value?.content || defaults);
        const shown = computed(() => editing.value ? draft.value : current.value);
        const intro = computed(() => line(shown.value.intro));
        const items = computed(() => shown.value.rules.split(/\r?\n/).map(s => s.trim()).filter(Boolean).map(line));
        const changed = computed(() => editing.value && !same(draft.value, current.value));
        const valid = computed(() => Object.values(shown.value).every(s => s.trim().length));
        let controller;
        let reload = false;
        const toTop = () => nextTick(() => panel.value?.scrollIntoView({ block: 'start' }));

        async function request(save = false) {
            if (busy.value || (save && (!changed.value || !valid.value))) return;
            error.value = notice.value = '';
            busy.value = true;
            controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 12000);
            try {
                const response = await fetch(save ? '/api/moderation/author-upload-rules' : '/api/author-upload-rules', {
                    signal: controller.signal, cache: 'no-store',
                    ...(save ? {
                        method: 'PUT', headers: props.authHeaders(), body: JSON.stringify({
                            revision: published.value.revision,
                            content: same(draft.value, defaults) ? null : draft.value
                        })
                    } : {})
                });
                const data = await response.json();
                if (!response.ok) {
                    reload = response.status === 409;
                    error.value = data.error || '操作失败，请重试';
                    return;
                }
                published.value = data;
                reload = false;
                if (save) {
                    draft.value = null;
                    notice.value = '须知已发布';
                    toTop();
                }
            } catch {
                error.value = save ? '保存失败，草稿已保留，请重试。' : '投稿须知加载失败';
            } finally {
                clearTimeout(timeout);
                busy.value = false;
            }
        }
        function begin() {
            notice.value = '';
            preview.value = discard.value = false;
            draft.value = { ...current.value };
        }
        function cancelEdit() {
            if (busy.value) return;
            if (changed.value && !discard.value) {
                discard.value = true;
                toTop();
                return;
            }
            draft.value = null;
            error.value = '';
            if (reload) {
                published.value = null;
                request();
            }
            toTop();
        }
        onMounted(() => request());
        onBeforeUnmount(() => controller?.abort());
        watch(() => props.canEdit, allowed => { if (!allowed) draft.value = null; });
        expose({ ready, editing, cancelEdit });
        return { panel, intro, items, shown, busy, error, notice, draft, editing, discard, preview, valid, changed, published,
            request, begin, cancelEdit, restore() { draft.value = { ...defaults }; preview.value = true; error.value = ''; } };
    },
    template: `
        <section ref="panel" class="author-upload-rules" aria-label="角色卡上传须知">
            <p v-if="!published" class="author-module-status" role="status">
                {{ error || '正在读取投稿须知…' }}
                <button v-if="!busy" type="button" @click="request()">重试</button>
            </p>
            <template v-else>
                <div v-if="canEdit" class="rules-editor-actions">
                    <template v-if="!editing">
                        <span role="status">{{ notice }}</span>
                        <button type="button" @click="begin">编辑须知</button>
                    </template>
                    <template v-else-if="discard">
                        <strong>放弃未保存的修改？</strong>
                        <button type="button" @click="cancelEdit">放弃修改</button>
                        <button type="button" class="btn-primary" @click="discard=false">继续编辑</button>
                    </template>
                    <template v-else>
                        <button type="button" :disabled="busy" @click="cancelEdit">取消编辑</button>
                        <button type="button" :disabled="busy" @click="restore">恢复默认</button>
                        <button type="button" :disabled="busy || !valid" @click="preview=!preview">{{preview ? '返回编辑' : '预览'}}</button>
                        <button type="button" class="btn-primary" :disabled="busy || !valid || !changed" @click="request(true)">
                            {{busy ? '保存中…' : '保存并发布'}}
                        </button>
                    </template>
                </div>
                <p v-if="error" class="author-quiz-error" role="alert">{{ error }}</p>
                <div v-if="editing && !preview" class="rules-editor">
                    <label>投稿提醒<textarea v-model="draft.intro" rows="3" maxlength="1000" :disabled="busy || discard"></textarea></label>
                    <label>审核标准标题<input v-model="draft.title" maxlength="80" :disabled="busy || discard"></label>
                    <label>审核条目
                        <span>每行一条，自动编号并加粗首句。保存后所有投稿人都能看到。</span>
                        <textarea v-model="draft.rules" rows="12" maxlength="12000" :disabled="busy || discard"></textarea>
                    </label>
                    <small v-if="!valid" role="status">三项内容都要填写。</small>
                </div>
                <template v-else>
                    <p v-if="editing" role="status" class="rules-draft-note">预览中，尚未发布</p>
                    <p class="author-attribution"><strong v-if="intro.lead">{{intro.lead}}</strong>{{intro.body}}</p>
                    <h3>{{shown.title}}</h3>
                    <ol>
                        <li v-for="(item,i) in items" :key="i"><strong v-if="item.lead">{{item.lead}}</strong>{{item.body}}</li>
                    </ol>
                </template>
            </template>
        </section>`
};
