// The questionnaire is only needed on a player's first card submission.
export default {
    props: {
        endpoint: { type: String, required: true },
        authHeaders: { type: Function, required: true },
        paused: Boolean
    },
    emits: ['certified', 'next', 'back'],
    setup(props, { emit }) {
        const { ref, computed, nextTick, onMounted, onBeforeUnmount } = Vue;
        const questions = ref([]);
        const answers = ref({});
        const results = ref([]);
        const editingMisses = ref(false);
        const missed = computed(() => results.value.filter(row => !row.correct));
        const formQuestions = computed(() => editingMisses.value ? missed.value : questions.value);
        const scoreHeading = ref(null);
        const busy = ref(false);
        const error = ref('');
        const form = ref(null);
        let controller;
        let retryTimer;
        const retryAt = ref(0);

        async function request(submit = false) {
            if (busy.value || retryAt.value || props.paused) return;
            busy.value = true;
            error.value = '';
            controller = new AbortController();
            const { signal } = controller;
            try {
                const response = await fetch(props.endpoint, {
                    method: submit ? 'POST' : 'GET',
                    headers: props.authHeaders(), signal, cache: 'no-store',
                    ...(submit ? { body: JSON.stringify({ answers: answers.value }) } : {})
                });
                const data = await response.json();
                if (signal.aborted) return;
                if (submit && (response.ok || response.status === 422)) {
                    const grades = new Map((data.results || []).map(row => [row.id, row]));
                    if (grades.size !== questions.value.length) throw new Error('题目已更新，请返回须知后重新进入答题。');
                    const rows = questions.value.map(question => {
                        const grade = grades.get(question.id);
                        if (!grade || typeof grade.correct !== 'boolean' || !question.options[grade.correctAnswer]) {
                            throw new Error('题目已更新，请返回须知后重新进入答题。');
                        }
                        return { ...question, correct: grade.correct, correctAnswer: grade.correctAnswer, selected: answers.value[question.id] };
                    });
                    results.value = rows;
                    editingMisses.value = false;
                    if (data.certified) emit('certified');
                    await nextTick();
                    scoreHeading.value?.focus();
                    scoreHeading.value?.scrollIntoView({ block: 'nearest' });
                    return;
                }
                if (!response.ok) {
                    if (response.status === 429) {
                        const seconds = Number(response.headers.get('Retry-After')) || 60;
                        retryAt.value = Date.now() + seconds * 1000;
                        retryTimer = setTimeout(() => { retryAt.value = 0; }, seconds * 1000);
                    }
                    throw new Error(data.error || '暂时无法读取认证结果，请重试。');
                }
                if (data.certified === true) { emit('certified'); emit('next'); return; }
                if (submit || !Array.isArray(data.questions) || !data.questions.length) throw new Error('暂时无法获取认证题目，请重试。');
                questions.value = data.questions.map((question, index) => ({ ...question, number: index + 1 }));
            } catch (e) {
                if (!signal.aborted) error.value = e instanceof TypeError || e instanceof SyntaxError ? '网络或服务暂不可用，请重试。' : e.message;
            } finally {
                if (!signal.aborted) busy.value = false;
            }
        }

        onMounted(() => request());
        onBeforeUnmount(() => { controller?.abort(); clearTimeout(retryTimer); });
        async function editMisses() {
            editingMisses.value = true;
            await nextTick();
            form.value?.querySelector('fieldset input:checked')?.focus();
        }

        return { questions, answers, results, missed, formQuestions, editingMisses, scoreHeading, busy, error, retryAt, form, request, editMisses };
    },
    template: `
        <section v-if="results.length && !editingMisses" class="author-quiz-review" aria-labelledby="quiz-score">
            <h3 id="quiz-score" ref="scoreHeading" tabindex="-1">答对 {{ results.length - missed.length }} / {{ results.length }} 题</h3>
            <ol class="author-quiz-results">
                <li v-for="row in results" :key="row.id">
                    <div class="author-result-title">
                        <strong>{{ row.number }}. {{ row.prompt }}</strong>
                        <span class="author-result-mark" :class="{ 'is-wrong': !row.correct }">{{ row.correct ? '✓ 答对' : '× 答错' }}</span>
                    </div>
                    <div v-if="!row.correct" class="author-result-answers">
                        <p>你选的：<strong>{{ row.options[row.selected] }}</strong></p>
                        <p>正确答案：<strong>{{ row.options[row.correctAnswer] }}</strong></p>
                    </div>
                    <p v-else class="author-result-selection">你选的：{{ row.options[row.selected] }}</p>
                    <p class="author-result-hint">{{ row.hint }}</p>
                </li>
            </ol>
            <div class="author-upload-actions">
                <button v-if="missed.length" type="button" class="btn-primary" @click="editMisses">修改 {{ missed.length }} 道错题</button>
                <button v-else type="button" class="btn-primary" :disabled="paused" @click="$emit('next')">下一步：上传角色卡</button>
            </div>
        </section>
        <form v-else ref="form" class="author-quiz" @submit.prevent="request(true)" :aria-busy="busy">
            <p v-if="busy && !questions.length" role="status">正在读取题目…</p>
            <template v-if="questions.length">
                <p v-if="editingMisses" class="author-quiz-intro">修改 {{ missed.length }} 道错题后，再次提交。</p>
                <p v-else class="author-quiz-intro">共 {{ questions.length }} 题，每题选一项。</p>
                <details class="author-quiz-guide">
                    <summary>查看投稿与制卡要点</summary>
                    <dl>
                        <template v-for="question in questions" :key="question.id">
                            <dt>{{ question.topic }}</dt>
                            <dd>{{ question.hint }}</dd>
                        </template>
                    </dl>
                </details>
            </template>
            <p v-if="error" role="alert" class="author-quiz-error">{{ error }}</p>
            <fieldset v-for="question in formQuestions" :key="question.id" :disabled="paused || busy">
                <legend>{{ question.number }}. {{ question.prompt }}</legend>
                <label v-for="(option, index) in question.options" :key="index">
                    <input type="radio" v-model="answers[question.id]" :name="'cert-' + question.id" :value="index" required><span>{{ option }}</span>
                </label>
            </fieldset>
            <div class="author-upload-actions">
                <button type="button" @click="$emit('back')">返回须知</button>
                <button v-if="questions.length" class="btn-primary" type="submit" :disabled="busy || paused || retryAt">{{ busy ? '正在验证…' : '提交答案' }}</button>
                <button v-else-if="error" type="button" class="btn-primary" :disabled="busy || paused || retryAt" @click="request()">重试</button>
            </div>
        </form>`
};
