// Original forum business handlers and API contracts. StudioShell owns workspace routing.
const { createApp, ref, computed, onMounted, onUnmounted, reactive, watch, nextTick, provide, inject } = Vue;

// Toast icons name the action the message reports, so call sites only pass a status (as in RP-Hub).
const TOAST_ICONS = {
    success: '<path d="M20 6 9 17l-5-5"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
    warning: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
    error: '<circle cx="12" cy="12" r="9"/><path d="m15 9-6 6M9 9l6 6"/>',
    wait: '<path d="M5 22h14M5 2h14M17 22v-4.2a2 2 0 0 0-.6-1.4L12 12l-4.4 4.4a2 2 0 0 0-.6 1.4V22M7 2v4.2a2 2 0 0 0 .6 1.4L12 12l4.4-4.4a2 2 0 0 0 .6-1.4V2"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    trash: '<path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6m5 5v6m4-6v6"/>',
    download: '<path d="M12 3v12m-5-5 5 5 5-5M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>',
    upload: '<path d="M12 15V3M7 8l5-5 5 5M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>',
    starOff: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-2.9-5.6 2.9 1.1-6.2L3 9.6l6.2-.9z"/>',
    star: '<path fill="currentColor" d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-2.9-5.6 2.9 1.1-6.2L3 9.6l6.2-.9z"/>',
    gift: '<path d="M12 8v13m0-13V6a2 2 0 112 2h-2zm0 0V5.5A2.5 2.5 0 109.5 8H12zm-7 4h14M5 12a2 2 0 110-4h14a2 2 0 110 4M5 12v7a2 2 0 002 2h10a2 2 0 002-2v-7"/>',
    follow: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM19 8v6M22 11h-6"/>',
    unfollow: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 11h-6"/>',
    mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/>',
    save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M17 21v-8H7v8M7 3v5h8"/>'
};
// First match wins, so the more specific wording comes first.
const TOAST_ICON_RULES = [
    [/正在|稍后|等待/, 'wait'],
    [/复制/, 'copy'],
    [/删除|清空|清除/, 'trash'],
    [/打赏/, 'gift'],
    [/取消关注/, 'unfollow'],
    [/关注/, 'follow'],
    [/取消精选/, 'starOff'],
    [/精选/, 'star'],
    [/下载|提现/, 'download'],
    [/上传|发布/, 'upload'],
    [/邮箱|邮件|验证码/, 'mail'],
    [/保存|更换|修改/, 'save']
];
const getToastIcon = (message, type = 'info') => {
    // A failure or caution should read as such, whatever the action was.
    if (type === 'error') return TOAST_ICONS.error;
    const icon = TOAST_ICON_RULES.find(([pattern]) => pattern.test(String(message)))?.[1];
    if (type === 'warning') return TOAST_ICONS[icon === 'wait' ? 'wait' : 'warning'];
    return TOAST_ICONS[icon] || TOAST_ICONS[type] || TOAST_ICONS.info;
};

// API Configuration (local backend)
const API_BASE = '';  // Same origin
const THUMBNAIL_ASSET_VERSION = 'thumb800-v5';
const PREVIEW_IMAGE_ASSET_VERSION = 'preview800-v4';

const getCardAssetVersion = (card) => card?.updated_at || card?.created_at || '';

// The catalog uses smaller covers; the detail keeps the full thumbnail.
const sizedThumbnailUrl = (url, width) => (url && url.includes('/thumbnail?') ? `${url}&w=${width}` : url);

const buildCardAssetUrl = (cardId, type, extraVersion = '') => {
    const version = type === 'thumbnail' ? THUMBNAIL_ASSET_VERSION : PREVIEW_IMAGE_ASSET_VERSION;
    const params = new URLSearchParams({ v: version });
    if (extraVersion) params.set('t', String(extraVersion));
    return API_BASE + '/api/cards/' + encodeURIComponent(cardId) + '/' + type + '?' + params.toString();
};

const CommentComposer = {
    props: {
        modelValue: { type: String, default: '' },
        isLoggedIn: { type: Boolean, default: false },
                replyName: { type: String, default: '' },
                inline: { type: Boolean, default: false },
                earnsCredits: { type: Boolean, default: true }
    },
    emits: ['update:modelValue', 'submit', 'cancel', 'login'],
    mounted() {
        if (this.inline) {
            this.$nextTick(() => {
                const input = this.$refs.input;
                if (input && input.offsetParent !== null) input.focus();
            });
        }
    },
    template: `
        <div class="comment-composer" :class="inline ? 'mt-3' : 'mb-6'">
            <div class="flex flex-col gap-3">
                <div v-if="replyName" class="flex items-center gap-2 text-xs text-primary-600 bg-primary-50 px-3 py-1.5 rounded-lg">
                    <span>回复 <b>{{ replyName }}</b></span>
                    <button type="button" @click="$emit('cancel')" class="text-gray-400 hover:text-gray-600 ml-auto">&times;</button>
                </div>
                <textarea ref="input" :value="modelValue" @input="$emit('update:modelValue', $event.target.value)" @keydown.ctrl.enter.prevent="$emit('submit')" rows="3" :placeholder="replyName ? '写下你的回复...' : (isLoggedIn ? '写下你的评论（至少5个字）...' : '请先登录后再评论...')" class="text-sm outline-none resize-none" :disabled="!isLoggedIn"></textarea>
                <div class="flex items-center justify-between gap-3">
                    <span v-if="!isLoggedIn" class="min-w-0 flex-1 text-xs text-gray-400"><button type="button" @click="$emit('login')" class="text-primary-600 font-bold hover:underline">登录</button> 后即可评论</span>
            <span v-else class="min-w-0 flex-1 text-xs leading-relaxed text-gray-400">{{ replyName ? 'Ctrl + Enter 快速回复' : (earnsCredits ? '每条评论（≥5字）可获得 2 次下载机会（每日限 3 次）' : '无收益区的评论不奖励下载次数') }}</span>
                    <button type="button" @click="$emit('submit')" :disabled="!isLoggedIn" class="btn-primary flex-shrink-0 whitespace-nowrap text-sm disabled:opacity-50">{{ replyName ? '回复' : '发布' }}</button>
                </div>
            </div>
        </div>
    `
};

// Safe localStorage wrapper (handles Tracking Prevention blocking)
const safeStorage = {
    getItem(key) { try { return localStorage.getItem(key); } catch(e) { return null; } },
    setItem(key, val) { try { localStorage.setItem(key, val); return true; } catch(e) { return false; } },
    removeItem(key) { try { localStorage.removeItem(key); } catch(e) {} }
};
try { localStorage.removeItem('admin_token'); } catch(e) {}
try { sessionStorage.removeItem('admin_token'); } catch(e) {}
const userTokenStorage = safeStorage;
// 只在登录状态实际变更时通知其他页面。标记不含账号信息，也不用于鉴权。
function storeLoginChange(value, viewerId) {
    if (value) {
        if (userTokenStorage.setItem('user_token', value) === false) return false;
    } else userTokenStorage.removeItem('user_token');
    const change = Date.now() + '-' + Math.random();
    if (value && viewerId) userTokenStorage.setItem('wanxiang-viewer-v1', JSON.stringify({ change, id: viewerId }));
    else userTokenStorage.removeItem('wanxiang-viewer-v1');
    userTokenStorage.setItem('plaza-account-change-v1', change);
    return true;
}

const CardTransferProgress = CardImport.meter;

// One comment section shared by the card detail (mobile and desktop) and the UI template detail.
// Each user has a colour (from their id) shared by their initial avatar and their author page.
const authorHueStyle = (userId) => ({ '--author-hue': (Number(userId) * 47) % 360 });

// A user's avatar: their uploaded picture, or the first letter of their name on their colour.
const UserAvatar = {
    props: { userId: [Number, String], name: String, avatarAt: String, src: String },
    setup(props) {
        const imageUrl = computed(() => props.src
            || (props.avatarAt ? `${API_BASE}/api/users/${props.userId}/avatar?v=${encodeURIComponent(props.avatarAt)}` : ''));
        const initial = computed(() => (Array.from(String(props.name || '').trim())[0] || '').toUpperCase());
        const hueStyle = computed(() => authorHueStyle(props.userId));
        return { imageUrl, initial, hueStyle };
    },
    template: `<span class="user-avatar-img" :style="hueStyle" aria-hidden="true"><img v-if="imageUrl" :src="imageUrl" alt="" decoding="async"><template v-else>{{ initial }}</template></span>`
};

// Follow toggle next to an author; once followed, hovering offers to unfollow.
const FollowButton = {
    props: { following: Boolean, busy: Boolean },
    emits: ['toggle'],
    template: `
        <button type="button" class="follow-button" :class="{ 'is-following': following }" :disabled="busy" @click="$emit('toggle')">
            <svg v-if="following" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>
            <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path stroke-linecap="round" d="M12 5v14M5 12h14"/></svg>
            <span class="follow-label">{{ following ? '已关注' : '关注' }}</span>
            <span v-if="following" class="follow-label-hover">取消关注</span>
        </button>`
};

// The featured mark, the same on tiles and in the card detail.
const isR18Tag = tag => /^r18$/i.test(tag);
const isR18Card = card => card?.is_r18 === true || card?.is_r18 === 1 || (Array.isArray(card?.tags) && card.tags.some(isR18Tag));

const WorkTags = {
    props: { card: { type: Object, required: true }, full: Boolean, mobile: Boolean, keyword: String },
    data: () => ({ expanded: false }),
    computed: {
        tags() {
            const authored = this.card.tags ?? this.card.list_copy?.tags ?? [];
            const values = this.full ? [this.card.discovery_genre, ...authored] : (this.card.list_copy?.tags ?? authored);
            const tags = values.filter(tag => typeof tag === 'string' && tag.trim()).map(tag => tag.trim());
            const term = this.keyword?.trim().replace(/^#(?=\S)/, '').toLowerCase();
            if (term) {
                const match = tags.find(tag => tag.toLowerCase() === term)
                    || tags.find(tag => tag.toLowerCase().includes(term));
                if (match) tags.unshift(match);
            }
            if (isR18Card(this.card)) tags.unshift('R18');
            const unique = [...new Set(tags.map(tag => isR18Tag(tag) ? 'R18' : tag))];
            return this.full ? unique : unique.slice(0, 3);
        },
        limit() {
            return this.mobile ? 8 : 16;
        }
    },
    template: `<span v-if="tags.length" class="work-tags" :title="tags.join(' · ')">
        <span v-for="tag in tags.slice(0, limit)" :key="tag" class="work-tag" :class="{ 'work-tag-rating': tag === 'R18' }">{{ tag }}</span>
        <button v-if="tags.length > limit" class="work-tag-more" type="button" :aria-expanded="expanded"
                @click="expanded = !expanded">{{ expanded ? '收起标签' : '还有 ' + (tags.length - limit) + ' 个标签' }}</button>
        <template v-if="expanded">
            <span v-for="tag in tags.slice(limit)" :key="tag" class="work-tag">{{ tag }}</span>
        </template>
    </span>`
};

const WorkCoverCounts = {
    props: { card: { type: Object, required: true }, inline: Boolean },
    computed: {
        hasVariables() {
            return this.card.ui_template_variable_count != null
                && (this.card.ui_template_count > 0 || this.card.ui_template_variable_count > 0);
        },
        details() {
            return [
                this.card.worldbook_entry_count > 0 && `世界书 ${this.card.worldbook_entry_count} 条`,
                this.hasVariables && `${this.card.ui_template_variable_count} 个变量`
            ].filter(Boolean);
        },
        label() { return this.details.join('，'); }
    },
    template: `<span v-if="inline && details.length" class="work-count-summary">
        <span v-for="detail in details" :key="detail">{{ detail }}</span>
    </span>
    <span v-else-if="label" class="work-cover-counts" role="img" :aria-label="label" :title="label">
        <b v-if="card.worldbook_entry_count > 0">{{ card.worldbook_entry_count }}<small>世界书</small></b>
        <b v-if="hasVariables">{{ card.ui_template_variable_count }}<small>变量</small></b>
    </span>`
};

const FeaturedBadge = {
    props: { label: { type: String, default: '精选' } },
    template: `<span class="featured-badge"><i class="featured-badge__gem" aria-hidden="true"></i><span class="featured-badge__text">{{ label }}</span></span>`
};

// State and actions come from the app through provide('commentSection').
const CommentSection = {
    components: { CommentComposer },
    props: {
        authorId: { type: [Number, String], default: null },
        readOnly: Boolean,
        earnsCredits: { type: Boolean, default: true }
    },
    setup() {
        return inject('commentSection');
    },
    template: `
        <div class="comment-section">
            <h4 class="detail-heading">
                <span class="w-8 h-0.5 bg-primary-200 rounded-full"></span>
                评论 ({{ commentTotal }})
                <span class="w-8 h-0.5 bg-primary-200 rounded-full"></span>
            </h4>
            <p v-if="readOnly" class="reader-comment-closed">作品未公开，暂时无法评论。</p>
            <comment-composer v-else-if="!newComment.reply_to_id" v-model="newComment.content" :is-logged-in="isLoggedIn" :earns-credits="earnsCredits" @submit="submitComment" @login="openLogin"></comment-composer>
            <div v-if="loadingComments" class="flex justify-center py-4">
                <div class="animate-spin rounded-full h-6 w-6 border-2 border-primary-500 border-t-transparent"></div>
            </div>
            <div v-else-if="comments.length === 0" class="text-center py-8 text-gray-400 text-sm">{{ readOnly ? '暂无评论' : '暂无评论，快来抢沙发吧~' }}</div>
            <div v-else class="space-y-4">
                <div v-for="root in commentTree" :key="root.id" class="comment-item">
                    <div class="flex justify-between items-start mb-1">
                        <div class="flex items-center gap-2 flex-wrap">
                            <button v-if="root.user_id" type="button" class="comment-author is-link" @click="openAuthor(root.user_id)">{{ root.author_name || root.nickname }}</button>
                            <span v-else class="comment-author">{{ root.author_name || root.nickname }}</span>
                            <span v-if="root.user_id && root.user_id === authorId" class="text-[10px] font-bold text-white bg-primary-500 px-1.5 py-0.5 rounded-md">作者</span>
                            <span v-if="root.featured_at" class="comment-feature-label">作者精选</span>
                            <span class="text-[10px] text-gray-400">{{ formatDate(root.created_at) }}</span>
                        </div>
                        <button v-if="!readOnly && canDeleteComment(root)" @click="deleteComment(root.id)" class="comment-delete text-xs">删除</button>
                    </div>
                    <p class="text-gray-600 text-sm leading-relaxed whitespace-pre-wrap mt-1"><span v-if="root.featured_at && root.reply_to_name" class="text-gray-400">回复 {{ root.reply_to_name }}：</span>{{ root.content }}</p>
                    <div v-if="!readOnly" class="flex items-center gap-3 mt-2">
                        <button @click="likeComment(root)" class="flex items-center gap-1 text-xs transition-all active:scale-95" :class="root.user_liked ? 'text-pink-500' : 'text-gray-400 hover:text-pink-400'">
                            <svg class="w-4 h-4" :fill="root.user_liked ? 'currentColor' : 'none'" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z"></path></svg>
                            {{ root.likes_count || 0 }}
                        </button>
                        <button v-if="root.card_id && isSelf(authorId)" type="button" class="text-xs text-gray-400 hover:text-primary-500" :disabled="featureBusy" @click="setCommentFeatured(root)">{{ root.featured_at ? '取消精选' : '精选' }}</button>
                        <button @click="replyToComment(root)" class="flex items-center gap-1 text-xs text-gray-400 hover:text-primary-500 transition-all active:scale-95">
                            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 10h10a8 8 0 018 8v2M3 10l6 6m-6-6l6-6"></path></svg>
                            回复
                        </button>
                    </div>
                    <comment-composer v-if="!readOnly && newComment.reply_to_id === root.id" v-model="newComment.content" :is-logged-in="isLoggedIn" :reply-name="newComment.reply_to_name" inline @submit="submitComment" @cancel="cancelReply"></comment-composer>
                    <div v-if="root.replies.length > 0" class="mt-3 border-t border-gray-100 pt-3">
                        <div class="comment-thread space-y-2 pl-3 border-l-2">
                            <div v-for="reply in (expandedComments.has(root.id) ? root.replies : root.replies.slice(0, 2))" :key="reply.id" class="comment-reply">
                                <div class="flex justify-between items-start mb-1">
                                    <div class="flex items-center gap-1.5 flex-wrap">
                                        <button v-if="reply.user_id" type="button" class="comment-author is-link" @click="openAuthor(reply.user_id)">{{ reply.author_name || reply.nickname }}</button>
                                        <span v-else class="comment-author">{{ reply.author_name || reply.nickname }}</span>
                                        <span v-if="reply.user_id && reply.user_id === authorId" class="text-[10px] font-bold text-white bg-primary-500 px-1.5 py-0.5 rounded-md">作者</span>
                                        <span v-if="reply.reply_to_name" class="text-[10px] text-gray-400">回复 <span class="font-bold text-primary-500">{{ reply.reply_to_name }}</span></span>
                                        <span class="text-[10px] text-gray-400">{{ formatDate(reply.created_at) }}</span>
                                    </div>
                                    <button v-if="!readOnly && canDeleteComment(reply)" @click="deleteComment(reply.id)" class="comment-delete text-xs">删除</button>
                                </div>
                                <p class="text-gray-600 text-sm leading-relaxed whitespace-pre-wrap mt-1">{{ reply.content }}</p>
                                <div v-if="!readOnly" class="flex items-center gap-3 mt-1.5">
                                    <button @click="likeComment(reply)" class="flex items-center gap-1 text-xs transition-all active:scale-95" :class="reply.user_liked ? 'text-pink-500' : 'text-gray-400 hover:text-pink-400'">
                                        <svg class="w-3.5 h-3.5" :fill="reply.user_liked ? 'currentColor' : 'none'" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z"></path></svg>
                                        {{ reply.likes_count || 0 }}
                                    </button>
                                    <button v-if="reply.card_id && isSelf(authorId)" type="button" class="text-xs text-gray-400 hover:text-primary-500" :disabled="featureBusy" @click="setCommentFeatured(reply)">{{ reply.featured_at ? '取消精选' : '精选' }}</button>
                        <button @click="replyToComment(reply)" class="flex items-center gap-1 text-xs text-gray-400 hover:text-primary-500 transition-all active:scale-95">
                                        <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 10h10a8 8 0 018 8v2M3 10l6 6m-6-6l6-6"></path></svg>
                                        回复
                                    </button>
                                </div>
                                <comment-composer v-if="!readOnly && newComment.reply_to_id === reply.id" v-model="newComment.content" :is-logged-in="isLoggedIn" :reply-name="newComment.reply_to_name" inline @submit="submitComment" @cancel="cancelReply"></comment-composer>
                            </div>
                        </div>
                        <button v-if="root.replies.length > 2" @click="toggleReplies(root.id)" class="text-xs text-primary-500 font-bold mt-2 flex items-center gap-1 hover:text-primary-600 transition-colors pl-3">
                            <svg class="w-3 h-3 transition-transform" :class="expandedComments.has(root.id) ? 'rotate-180' : ''" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path></svg>
                            {{ expandedComments.has(root.id) ? '收起回复' : '展开更多 ' + (root.replies.length - 2) + ' 条回复' }}
                        </button>
                    </div>
                </div>
                <div v-if="commentsHasMore" :ref="setCommentsSentinel" class="min-h-12 flex items-center justify-center py-3 text-sm text-gray-400">
                    <span v-if="loadingMoreComments" class="flex items-center gap-2"><span class="w-4 h-4 rounded-full border-2 border-primary-500 border-t-transparent animate-spin"></span>正在加载更多评论</span>
                </div>
            </div>
        </div>
    `
};

const FavoriteAction = {
    setup() { return inject('cardDetail'); },
    template: `
        <button v-if="selectedCard.review_status === 'approved' && !isPrivateCard(selectedCard)" type="button" class="favorite-action"
                :aria-pressed="favoriteActive" :aria-label="(favoriteActive ? '取消收藏' : '收藏并接收更新提醒') + '，' + selectedCard.favorite_count + ' 人收藏'"
                :disabled="favoriteBusy" @click="toggleFavorite">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.8 5.7 6.3.9-4.55 4.45 1.08 6.28L12 17.37l-5.63 2.96 1.08-6.28L2.9 9.6l6.3-.9z"/></svg>
            <span>{{ favoriteActive ? '已收藏' : '收藏' }} {{ selectedCard.favorite_count }}</span>
        </button>`
};

// 目录单独更新，滚动时不重新渲染正文、开场白和模板。
const CardDetailChapters = {
    props: { mobile: Boolean },
    setup(props) {
        const { selectedCard, personalityExpanded } = inject('cardDetail');
        const nav = ref(null);
        const current = ref('');
        const chapters = computed(() => {
            const card = selectedCard.value;
            const data = card?._display;
            if (!card) return [];
            return [
                ('description' in card || data?.description) && ['.reader-summary', '简介'],
                data?.first_mes && ['.st-opening', '开场白'],
                !props.mobile && data?.personality && ['.st-settings-section', '设定'],
                data?.uiTemplates?.length && ['.st-template', 'UI 模板'],
                ['.comment-section', '评论'],
            ].filter(Boolean);
        });
        let scroller, observer, frame = 0;
        let targets = [];
        let jump = null;
        const destination = section => Math.max(0, Math.min(
            scroller.scrollHeight - scroller.clientHeight,
            section.getBoundingClientRect().top - scroller.getBoundingClientRect().top
                + scroller.scrollTop - nav.value.offsetHeight - 12
        ));
        const update = () => {
            frame = 0;
            if (!scroller || !nav.value || !targets.length) return;
            // 模板进入视窗才会量出完整高度。只在抵达刚点击的位置时校正，用户滚走后不再跟随。
            // 短模板加载后页面会缩短，原定落点可能已经超出新的滚动范围。
            const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
            if (jump && Math.abs(scroller.scrollTop - Math.min(jump.top, maxTop)) < 2) {
                jump.reached = true;
                if (Date.now() < jump.until) {
                    const next = destination(jump.section);
                    if (Math.abs(jump.top - next) > 2) {
                        jump.top = next;
                        scroller.scrollTo({ top: next, behavior: 'instant' });
                    }
                }
                current.value = jump.selector;
                return;
            }
            if (jump?.reached || (jump && Date.now() >= jump.until)) jump = null;
            const line = scroller.getBoundingClientRect().top + nav.value.offsetHeight + 20;
            let visible = targets[0];
            for (const target of targets) {
                if (target.element.getBoundingClientRect().top > line) break;
                visible = target;
            }
            const atEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
            if (atEnd && scroller.scrollTop > 0) visible = targets.at(-1);
            current.value = visible.selector;
        };
        const schedule = () => {
            if (!frame) frame = requestAnimationFrame(update);
        };
        const collect = () => {
            if (!scroller || !nav.value) return;
            targets = chapters.value.map(([selector]) => ({
                selector, element: nav.value.parentElement.querySelector(selector)
            })).filter(target => target.element);
            if (jump && !targets.some(target => target.element === jump.section)) jump = null;
            schedule();
        };
        onMounted(() => {
            scroller = nav.value.closest(props.mobile ? '.reader-scroll' : '.st-reader-scroll');
            if (!scroller) return;
            collect();
            scroller.addEventListener('scroll', schedule, { passive: true });
            if (window.ResizeObserver) {
                observer = new ResizeObserver(schedule);
                observer.observe(nav.value.parentElement);
                observer.observe(scroller);
            }
        });
        watch(chapters, collect, { flush: 'post' });
        onUnmounted(() => {
            scroller?.removeEventListener('scroll', schedule);
            observer?.disconnect();
            cancelAnimationFrame(frame);
        });
        const jumpTo = async selector => {
            if (selector === '.st-settings-section') {
                personalityExpanded.value = true;
                await nextTick();
            }
            const section = nav.value?.parentElement.querySelector(selector);
            if (!section) return;
            const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
            if (!scroller) return section.scrollIntoView({ block: 'start', behavior });
            const top = destination(section);
            jump = { selector, section, top, until: Date.now() + 1500 };
            scroller.scrollTo({ top, behavior });
            schedule();
        };
        return { nav, chapters, current, jumpTo };
    },
    template: `
        <nav ref="nav" class="st-chapters" aria-label="跳转到作品章节">
            <button v-for="[selector, label] in chapters" :key="selector" type="button"
                    :aria-current="current === selector ? 'location' : null" @click="jumpTo(selector)">{{ label }}</button>
        </nav>`
};

// Shared by the mobile sheet and the desktop panel. State comes from provide('cardDetail').
const CardDetailBody = {
    props: { mobile: Boolean },
    components: { CardDetailChapters, CommentSection, UserAvatar, FollowButton, FeaturedBadge, WorkCoverCounts, WorkTags },
    setup() {
        return { ...inject('cardDetail'), coverExpanded: ref(false) };
    },
    computed: {
        introBlocks() {
            const description = this.selectedCard?._display?.description;
            if (!description || this.selectedCardDetailLoading || this.selectedCardDetailError) return null;
            return window.SquareFrame?.descriptionBlocks(description);
        }
    },
    template: `
        <div class="character-reader-body">
            <div class="reader-heading">
                <div class="reader-title-group">
                    <h2 :class="mobile ? 'reader-card-title' : 'detail-title'">{{ selectedCard.name }}</h2>
                    <work-metrics v-if="!mobile && !selectedCardDetailLoading && !selectedCardDetailError"
                                  :card="selectedCard" :heat="shelfHeat(selectedCard)" :editable-heat="isAdmin"
                                  @edit-heat="openHeatEdit(selectedCard)"></work-metrics>
                    <div v-if="(selectedCard.is_featured && selectedCard.review_status !== 'unreviewed') || selectedCard.discovery_genre || selectedCard.tags?.length || selectedCard.is_r18" class="detail-meta">
                        <featured-badge v-if="selectedCard.is_featured && selectedCard.review_status !== 'unreviewed'"></featured-badge>
                        <work-tags full :key="selectedCard.id" :mobile="mobile" :card="selectedCard"></work-tags>
                    </div>
                    <work-cover-counts v-if="mobile" class="reader-counts" :card="selectedCard"></work-cover-counts>
                </div>
                <div v-if="selectedCard.uploader_username" class="detail-byline" :style="authorHueStyle(selectedCard.uploader_user_id)">
                    <button type="button" class="detail-author" @click="openAuthor(selectedCard.uploader_user_id)">
                        <user-avatar class="detail-author-avatar" :user-id="selectedCard.uploader_user_id" :name="selectedCard.uploader_username" :avatar-at="selectedCard.uploader_avatar_at"></user-avatar>
                        <span class="detail-author-text">
                            <span class="detail-author-name">
                                <span>{{ selectedCard.uploader_username }}</span>
                                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg>
                            </span>
                            <span class="detail-author-hint">{{ selectedCard.uploader_follower_count || 0 }} 位关注者</span>
                        </span>
                    </button>
                    <follow-button v-if="!isSelf(selectedCard.uploader_user_id)" :following="Boolean(selectedCard.uploader_followed)" :busy="followBusy" @toggle="toggleFollow(selectedCard.uploader_user_id, selectedCard.uploader_followed)"></follow-button>
                </div>
            </div>
            <section v-if="!selectedCardDetailLoading && !selectedCardDetailError && (isPublishedCard(selectedCard) || (ownerReviewCard && selectedCard.author_hidden)) && (ownerReviewCard || canModerate)"
                     class="reader-visibility" :class="{ 'is-private': isPrivateCard(selectedCard) }" aria-label="作品可见性">
                <template v-if="selectedCard.moderation_state">
                    <strong>{{ holdLabel(selectedCard) }}</strong>
                    <p class="rejection-reason">下架原因：{{ selectedCard.moderation_reason }}</p>
                    <div class="rejection-attribution">
                        <span>下架于 {{ formatDate(selectedCard.moderated_at) }}</span>
                        <span v-if="selectedCard.revised_at">修改于 {{ formatDate(selectedCard.revised_at) }}</span>
                    </div>
                    <p v-if="ownerReviewCard">{{ selectedCard.moderation_state === 'revised' ? '作品正在等待复核，暂未公开。' : '请根据下架原因修改作品。保存修改后，审核员会复核新版本。' }}</p>
                </template>
                <p v-if="selectedCard.author_hidden">{{ ownerReviewCard ? '你已隐藏这张卡。' : '作者已隐藏这张卡。' }}{{ selectedCard.moderation_state ? '解除下架后也不会自动公开。' : '其他玩家看不到这张卡。' }}</p>
                <button v-if="mobile && canModerate && !ownerReviewCard && selectedCard.moderation_state && !detailCover.failed"
                        type="button" class="hold-cover" :aria-expanded="coverExpanded" @click="coverExpanded = !coverExpanded">
                    <img :key="selectedCard.thumbnail_url" v-lazy-card-image="coverBinding(selectedCard)" alt="当前封面"
                         decoding="async" @error="useCoverFallback($event.currentTarget)">
                    <span>{{ coverExpanded ? '收起封面' : '放大查看当前封面' }}</span>
                </button>
                <div class="visibility-actions">
                    <template v-if="ownerReviewCard">
                        <button v-if="mobile || selectedCard.moderation_state" type="button" @click="startEditCard(selectedCard)">修改作品</button>
                        <button type="button" @click="openVisibility(selectedCard, selectedCard.author_hidden ? 'show' : 'hide')">{{ selectedCard.author_hidden ? '取消隐藏' : '隐藏作品' }}</button>
                    </template>
                    <template v-else-if="canModerate">
                        <button v-if="!selectedCard.moderation_state || selectedCard.moderation_state === 'revised'" type="button"
                            @click="openVisibility(selectedCard, 'hold')">{{ selectedCard.moderation_state ? '要求再次修改' : '下架并通知作者' }}</button>
                        <button v-if="selectedCard.moderation_state" class="visibility-primary" type="button" :disabled="!selectedCard.visibility_version"
                            @click="openVisibility(selectedCard, 'restore')">{{ selectedCard.moderation_state === 'revised' ? '复核通过' : '撤销下架' }}</button>
                    </template>
                </div>
            </section>
            <scan-report v-if="canModerate && !ownerReviewCard && !selectedCardDetailLoading && !selectedCardDetailError" :key="selectedCard.id"
                         :load="() => studio.readScan(selectedCard.id)" :open="selectedCard.review_status === 'pending' || selectedCard.pending_revision?.status === 'pending' || selectedCard.moderation_state === 'revised'"></scan-report>
            <section v-if="ownerReviewCard && (approvalNotes.length || approvalNotesFailed)" class="reader-review-notes" aria-label="审核建议">
                <header><strong>审核建议</strong><span>仅自己可见</span></header>
                <p v-if="approvalNotesFailed">暂时无法加载审核建议。<button type="button" @click="approvalNotesRetry++">重试</button></p>
                <ol v-else>
                    <li v-for="(note, index) in (showEarlierNotes ? approvalNotes : approvalNotes.slice(0, 1))" :key="index">
                        <p>{{ note.approval_note }}</p>
                        <time :datetime="note.created_at">{{ formatDate(note.created_at) }}</time>
                    </li>
                </ol>
                <button v-if="approvalNotes.length > 1" type="button" :aria-expanded="showEarlierNotes" @click="showEarlierNotes = !showEarlierNotes">{{ showEarlierNotes ? '收起历史建议' : '查看更早的建议（' + (approvalNotes.length - 1) + '）' }}</button>
            </section>
            <p v-if="detailCover.failed" class="mt-4 text-sm text-gray-500">封面暂时无法加载。</p>
            <aside v-if="selectedCard.clean_notes" class="detail-notes">
                <strong>作者备注</strong>{{ selectedCard.clean_notes }}
            </aside>
            <card-detail-chapters :mobile="mobile"></card-detail-chapters>

                <section v-if="'description' in selectedCard || selectedCard._display?.description" class="reader-summary">
                    <h4 v-if="!introBlocks" class="detail-heading">
                        <span class="w-8 h-0.5 bg-primary-200 rounded-full"></span>
                        作品简介
                        <span class="w-8 h-0.5 bg-primary-200 rounded-full"></span>
                    </h4>
                    <square-frame v-if="introBlocks" :key="selectedCard.id + '-intro'" :intro="introBlocks" @escape="closeSelectedCard"></square-frame>
                    <div v-else class="text-gray-700 prose prose-lg max-w-none leading-[2] tracking-wide break-words" v-html="renderMarkdown(selectedCard._display?.description || selectedCard.description || '暂无描述')"></div>
                </section>

            <div class="reader-rest space-y-10">
                <section v-if="selectedCardDetailLoading" class="rounded-3xl border border-primary-100 bg-primary-50/70 p-5">
                    <div class="flex items-center gap-3 text-primary-700">
                        <div class="h-5 w-5 rounded-full border-2 border-primary-500 border-t-transparent animate-spin flex-shrink-0"></div>
                        <div>
                            <div class="text-sm font-black">正在加载完整角色卡</div>
                            <div class="text-xs text-primary-500 mt-1">设定、开场白和模板内容马上出来</div>
                        </div>
                    </div>
                </section>

                <section v-else-if="selectedCardDetailError" class="rounded-3xl border border-amber-200 bg-amber-50 p-5 text-sm font-bold text-amber-700">
                    {{ selectedCardDetailError }}
                </section>

                <template v-for="part in (mobile ? ['settings', 'opening'] : ['opening', 'settings'])" :key="part">
                    <section class="st-opening" v-if="part === 'opening' && selectedCard._display.first_mes">
                        <square-frame :key="selectedCard.id + '-opening'" :display="selectedCard._display"
                                      mode="opening" @escape="closeSelectedCard"></square-frame>
                    </section>

                    <section class="st-settings-section" v-if="part === 'settings' && selectedCard._display.personality">
                        <div class="detail-heading-row flex items-center">
                            <span class="w-8 h-0.5 bg-primary-200 rounded-full"></span>
                            <h4 class="text-base font-black uppercase tracking-[0.2em] text-gray-400">设定</h4>
                            <span class="w-8 h-0.5 bg-primary-200 rounded-full"></span>
                            <button type="button" @click="personalityExpanded = !personalityExpanded" :aria-expanded="personalityExpanded" :aria-label="personalityExpanded ? '收起设定' : '展开设定'" class="flex h-8 w-8 items-center justify-center text-gray-400 transition-colors hover:text-gray-600 active:scale-95">
                                <svg class="w-5 h-5 transition-transform duration-200" :class="personalityExpanded ? 'rotate-180' : ''" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.25" d="M19 9l-7 7-7-7"/></svg>
                            </button>
                        </div>
                        <transition name="fade">
                            <div v-show="personalityExpanded" class="text-gray-700 prose prose-lg max-w-none leading-[2] tracking-wide break-words" v-html="renderMarkdown(selectedCard._display.personality)"></div>
                        </transition>
                    </section>
                </template>

                <section class="st-template" v-if="selectedCard._display.uiTemplates && selectedCard._display.uiTemplates.length">
                    <h4 class="detail-heading">
                        <span class="w-8 h-0.5 bg-primary-200 rounded-full"></span>
                        UI 模板
                        <span class="w-8 h-0.5 bg-primary-200 rounded-full"></span>
                    </h4>
                    <div class="space-y-6">
                        <div v-for="template in selectedCard._display.uiTemplates" :key="selectedCard.id + '-ui-template-' + template.id" class="ui-preview p-3 overflow-hidden">
                            <div v-if="template.name" class="px-1 pb-3 text-xs font-black text-gray-400 uppercase tracking-[0.18em]">{{ template.name }}</div>
                            <div class="text-gray-700 prose prose-lg max-w-none leading-relaxed tracking-normal break-words" v-html="renderUiTemplatePreview(template)"></div>
                        </div>
                    </div>
                </section>

                <section>
                    <comment-section :author-id="selectedCard.uploader_user_id" :read-only="isPrivateCard(selectedCard)" :earns-credits="!isPrivateCard(selectedCard) && selectedCard.review_status !== 'unreviewed'"></comment-section>
                </section>
            </div>
        </div>
    `
};

const isPrivateCard = card => Boolean(card?.author_hidden || card?.moderation_state);
const isPublishedCard = card => ['approved', 'unreviewed'].includes(card?.review_status);
const holdLabel = card => card.moderation_state === 'revised' ? '已修改，待复核' : '已下架，待修改';

const CardHolds = {
    props: {
        authHeaders: { type: Function, required: true },
        formatDate: { type: Function, required: true },
        coverBinding: { type: Function, required: true }
    },
    emits: ['open-card', 'delete-card'],
    setup(props) {
        const panel = ref(null), report = ref(null), busy = ref(false), error = ref('');
        const filters = { '': '全部', needs_changes: '待修改', revised: '已修改', rejected: '已退回', zone: '原无审核区' };
        // 每张卡是哪一类：被下架的看下架状态；退回的分审核员退回和关闭无审核区时的系统下架。
        const kindOf = row => row.moderation_state ? 'hold' : (row.zone_closed ? 'zone' : 'rejected');
        const badge = row => ({ hold: holdLabel(row), zone: '系统下架', rejected: '已退回' })[kindOf(row)];
        const badgeClass = row => row.moderation_state === 'revised' ? 'bg-amber-500' : (kindOf(row) === 'zone' ? 'bg-gray-500' : 'bg-red-500');
        const reasonOf = row => (kindOf(row) === 'hold' ? row.moderation_reason : row.rejection_reason) || '没有记录原因';
        const dateLine = row => kindOf(row) === 'hold'
            ? '下架于 ' + props.formatDate(row.moderated_at) + (row.revised_at ? ' · 修改于 ' + props.formatDate(row.revised_at) : '')
            : (kindOf(row) === 'zone' ? '无审核区关闭时下架' : '退回于 ' + props.formatDate(row.reviewed_at || row.updated_at));
        const state = ref(''), page = ref(1);
        let request;
        async function load(next = 1, filter = state.value) {
            request?.abort();
            const controller = request = new AbortController();
            state.value = filter;
            page.value = next;
            busy.value = true;
            error.value = '';
            report.value = null;
            try {
                const params = new URLSearchParams({ page: next, limit: 20 });
                if (filter) params.set('state', filter);
                const res = await fetch(API_BASE + '/api/moderation/card-holds?' + params, {
                    headers: props.authHeaders(), signal: controller.signal, cache: 'no-store'
                });
                if (!res.ok) throw Error([401, 403].includes(res.status) ? '请使用审核员账号登录。' : '读取下架记录失败。');
                const data = await res.json();
                if (controller.signal.aborted) return;
                if (next > 1 && !data.rows.length) return load(1);
                report.value = data;
                StudioShell.studio.reviewCounts.revised = data.counts.revised;
            } catch (err) {
                if (!controller.signal.aborted) error.value = err.name === 'Error' ? err.message : '读取下架记录失败。';
            } finally {
                if (request === controller) busy.value = false;
            }
        }
        // 有改好等复核的就先看它们，不用在几百张里找；没有就看全部。还不知道有没有时先当作有，取回来是空的再换。
        onMounted(async () => {
            await load(1, StudioShell.studio.reviewCounts.revised === 0 ? '' : 'revised');
            if (state.value === 'revised' && report.value?.counts.revised === 0) load(1, '');
        });
        onUnmounted(() => request?.abort());
        const refresh = () => {
            if (panel.value?.open) return load(page.value);
            request?.abort();
            report.value = null;
        };
        return { panel, report, busy, error, state, page, filters, load, refresh, holdLabel, kindOf, badge, badgeClass, reasonOf, dateLine };
    },
    template: `
        <details ref="panel" class="rejection-history card-holds" open>
            <summary @click.prevent>
                <svg class="rejection-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M9 9v6m6-6v6"/></svg>
                <strong>下架管理</strong>
                <span v-if="report" class="rejection-count">{{ state ? filters[state] + ' ' : '' }}{{ report.total }} 张</span>
                <svg class="rejection-chevron" aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><path d="m5 8 5 5 5-5"/></svg>
            </summary>
            <div class="rejection-toolbar">
                <div class="rejection-days" role="group" aria-label="下架状态">
                    <button v-for="(label, key) in filters" :key="key" type="button"
                        :aria-pressed="state === key" @click="load(1, key)">{{ label }}<small v-if="report?.counts" class="hold-filter-count">{{ key ? report.counts[key] : report.counts.total }}</small></button>
                </div>
                <button type="button" :disabled="busy" @click="refresh">刷新</button>
                <template v-if="report && report.total > report.limit">
                    <button type="button" :disabled="page <= 1" @click="load(page - 1)">上一页</button>
                    <span>{{ page }} / {{ Math.ceil(report.total / report.limit) }}</span>
                    <button type="button" :disabled="page * report.limit >= report.total" @click="load(page + 1)">下一页</button>
                </template>
            </div>
            <p v-if="busy" class="rejection-message" role="status">正在读取下架记录…</p>
            <p v-else-if="error" class="rejection-message" role="alert">{{ error }} <button type="button" @click="refresh">重试</button></p>
            <p v-else-if="report && !report.total" class="rejection-message" role="status">暂无{{ state ? filters[state] + '的' : '下架或退回的' }}作品。</p>
            <!-- 和待审作品一样按卡面排：点卡面看详情，卡面底部直接删除。 -->
            <div v-else-if="report" class="forum-card-list character-card-list mod-list hold-cards" data-byline-shelf="card-holds">
                <div v-for="row in report.rows" :key="row.id" class="catalog-cell">
                    <div tabindex="0" :aria-label="row.name || '未命名角色卡'" @click="$emit('open-card', row.id)" @keydown.enter.self.prevent="$emit('open-card', row.id)"
                         class="content-card group relative flex bg-white rounded-3xl border border-gray-100 shadow-sm hover:shadow-lg hover:shadow-primary-500/5 transition-all duration-300 cursor-pointer hover:border-primary-100 min-h-[12rem] sm:min-h-[16rem]">
                        <div class="absolute top-2.5 left-2.5 z-10">
                            <span class="card-badge inline-flex items-center text-white" :class="badgeClass(row)">{{ badge(row) }}</span>
                        </div>
                        <div class="card-cover relative flex-shrink-0">
                            <img alt="" v-lazy-card-image="coverBinding(row, 480)" :data-card-id="row.id" decoding="async" class="absolute inset-0 w-full h-full object-cover transition-opacity duration-300"
                                 @load="$event.target.style.opacity = 1">
                        </div>
                        <div class="card-body flex-1 flex flex-col min-w-0">
                            <div class="flex flex-col gap-2">
                                <h3 class="font-bold text-lg sm:text-xl text-gray-900 group-hover:text-primary-600 transition-colors line-clamp-2 leading-tight break-words">{{ row.name || '未命名角色卡' }}</h3>
                                <p class="mod-wait">{{ row.uploader_name || '未知作者' }} · {{ dateLine(row) }}</p>
                                <p v-if="row.author_hidden" class="mod-wait">作者已隐藏</p>
                                <p class="hold-reason text-xs sm:text-sm text-gray-500 leading-relaxed break-words line-clamp-3">{{ reasonOf(row) }}</p>
                            </div>
                            <div class="mod-actions" @click.stop>
                                <button type="button" class="mod-ghost" @click="$emit('open-card', row.id)"><st-icon name="Eye"></st-icon>{{ row.moderation_state === 'revised' ? '看修改并复核' : '查看' }}</button>
                                <button type="button" class="mod-reject" @click="$emit('delete-card', row)"><st-icon name="Trash2"></st-icon>删除</button>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </details>`
};

const PreviewTimeouts = {
    props: { authHeaders: { type: Function, required: true } },
    emits: ['open-card'],
    setup(props) {
        const report = ref(null), busy = ref(false), error = ref(''), offset = ref(0);
        const labels = { edit: '编辑保存', create: '新投稿', detail: '详情补算', backfill: '启动补算', unknown: '其他' };
        const date = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit' });
        const time = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
        let request;
        async function load(start = 0) {
            request?.abort();
            const controller = request = new AbortController();
            busy.value = true;
            error.value = '';
            try {
                const res = await fetch('/api/moderation/preview-timeouts?offset=' + start, {
                    headers: props.authHeaders(), signal: controller.signal, cache: 'no-store'
                });
                if (!res.ok) throw Error([401, 403].includes(res.status) ? '请使用审核员账号登录。' : '读取超时记录失败。');
                const data = await res.json();
                if (controller.signal.aborted) return;
                if (start && !data.rows.length) return load(0);
                offset.value = start;
                report.value = data;
            } catch (err) {
                if (!controller.signal.aborted) {
                    report.value = null;
                    error.value = err.name === 'Error' ? err.message : '读取超时记录失败。';
                }
            } finally {
                if (request === controller) busy.value = false;
            }
        }
        onMounted(() => load());
        onUnmounted(() => request?.abort());
        return { report, busy, error, offset, labels, load,
            dateOf: value => date.format(new Date(value)), timeOf: value => time.format(new Date(value)) };
    },
    template: `
        <details class="rejection-history preview-timeouts" open>
            <summary @click.prevent>
                <svg class="rejection-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="14" r="8"/><path d="M10 2h4m-2 0v4m6 2 2-2m-8 8 3-4"/></svg>
                <strong>开场白超时</strong><span v-if="report" class="rejection-count">{{ report.total }} 次</span>
                <svg class="rejection-chevron" aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><path d="m5 8 5 5 5-5"/></svg>
            </summary>
            <div class="rejection-toolbar">
                <small class="rejection-date">近 90 天 · 北京时间 · 仅统计预览超过 1.5 秒的记录</small>
                <button type="button" :disabled="busy" @click="load()">刷新</button>
                <template v-if="report && report.total > 20">
                    <button type="button" :disabled="busy || !offset" @click="load(offset - 20)">上一页</button>
                    <span>{{ offset / 20 + 1 }} / {{ Math.ceil(report.total / 20) }}</span>
                    <button type="button" :disabled="busy || offset + 20 >= report.total" @click="load(offset + 20)">下一页</button>
                </template>
            </div>
            <p v-if="busy" class="rejection-message" role="status">正在读取超时记录…</p>
            <p v-else-if="error" class="rejection-message" role="alert">{{ error }} <button type="button" @click="load()">重试</button></p>
            <p v-else-if="report && !report.total" class="rejection-message" role="status">暂无开场白预览超时记录。</p>
            <template v-else-if="report">
                <article v-for="row in report.rows" :key="row.id">
                    <time :datetime="row.created_at">{{ timeOf(row.created_at) }}<small>{{ dateOf(row.created_at) }}</small></time>
                    <div class="rejection-entry">
                        <div class="rejection-heading">
                            <a v-if="row.name != null" :href="'/card/' + encodeURIComponent(row.card_id)"
                                @click.exact.prevent="$emit('open-card', row.card_id)">{{ row.name || '未命名角色卡' }}</a>
                            <strong v-else>卡片已移除或未保存</strong>
                            <span class="rejection-status">{{ labels[row.operation] }}</span>
                        </div>
                        <div class="rejection-attribution">卡片 ID {{ row.card_id }}</div>
                    </div>
                </article>
            </template>
        </details>`
};

// 退回原因：分行照审核员写的显示。长的先收起来，免得把作品卡片撑得很高。
const ReviewReason = {
    props: { label: { type: String, default: '' }, text: { type: String, default: '' } },
    setup(props) {
        const open = ref(false);
        const long = computed(() => props.text.length > 150 || props.text.split('\n').length > 6);
        return { open, long };
    },
    template: `<div><p class="review-reason" :class="{ 'is-folded': long && !open }">{{ label }}{{ text }}</p>
        <button v-if="long" type="button" class="review-reason-more" :aria-expanded="String(open)" @click.stop="open = !open">{{ open ? '收起' : '看全部' }}</button></div>`
};

// 正在冷静期的作者：谁、因为哪次退回、还剩多久。到期自动恢复，也可以提前解除。
const SubmissionPauses = {
    components: { ReviewReason },
    props: { authHeaders: { type: Function, required: true }, ownId: { type: Number, default: 0 } },
    emits: ['open-card', 'open-author', 'notify'],
    setup(props, { emit }) {
        const rows = ref(null), now = ref(Date.now()), busy = ref(false), error = ref(''), lifting = ref('');
        const date = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
        const formatDate = value => date.format(new Date(value));
        const keyOf = row => row.scope + row.user_id;
        const left = row => {
            const minutes = Math.max(1, Math.ceil((row.until_ms - now.value) / 60000));
            const days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60);
            return days ? `${days} 天` + (hours ? ` ${hours} 小时` : '') : hours ? `${hours} 小时` : `${minutes} 分钟`;
        };
        let request;
        async function load() {
            request?.abort();
            const controller = request = new AbortController();
            busy.value = true;
            error.value = '';
            try {
                const res = await fetch(API_BASE + '/api/moderation/submission-pauses', {
                    headers: props.authHeaders(), signal: controller.signal, cache: 'no-store'
                });
                if (!res.ok) throw Error([401, 403].includes(res.status) ? '请使用审核员账号登录。' : '冷静期名单没有读取成功。');
                const data = await res.json();
                if (controller.signal.aborted) return;
                rows.value = data.rows;
                now.value = data.now;
            } catch (err) {
                if (!controller.signal.aborted) error.value = err.name === 'Error' ? err.message : '冷静期名单没有读取成功。';
            } finally {
                if (request === controller) busy.value = false;
            }
        }
        async function lift(row) {
            if (lifting.value || !await askToLiftPause(row.username, row.scope)) return;
            lifting.value = keyOf(row);
            try {
                const res = await fetch(API_BASE + '/api/moderation/submission-pauses/' + row.user_id + '/' + row.scope, {
                    method: 'DELETE', headers: props.authHeaders()
                });
                const data = await res.json().catch(() => ({}));
                // 别的审核员先解除了，也当作已经不在名单里。
                if (!res.ok && res.status !== 404) throw Error(data.error || '没有解除成功，请重试');
                rows.value = rows.value.filter(item => item !== row);
                emit('notify', res.ok ? '已解除，' + row.username + (row.scope === 'upload' ? ' 现在可以投稿了' : ' 现在可以申请补档了') : data.error, res.ok ? 'success' : 'info');
            } catch (err) {
                emit('notify', err.message || '没有解除成功，请重试', 'error');
            } finally {
                lifting.value = '';
            }
        }
        onMounted(load);
        onUnmounted(() => request?.abort());
        return { rows, busy, error, lifting, load, lift, left, keyOf, formatDate };
    },
    template: `
        <details class="rejection-history pause-list" open>
            <summary @click.prevent>
                <svg class="rejection-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 22h14M5 2h14m-2 20v-4.2a2 2 0 0 0-.6-1.4L12 12l-4.4 4.4a2 2 0 0 0-.6 1.4V22M7 2v4.2a2 2 0 0 0 .6 1.4L12 12l4.4-4.4a2 2 0 0 0 .6-1.4V2"/></svg>
                <strong>冷静期</strong><span v-if="rows" class="rejection-count">{{ rows.length }} 条</span>
            </summary>
            <div class="mod-panel-head">
                <p>退回时被暂停投稿或补档的作者都在这里。到期自动恢复，也可以提前解除。</p>
                <button type="button" class="mod-ghost" @click="load" :disabled="busy"><st-icon name="RefreshCw"></st-icon>刷新</button>
            </div>
            <p v-if="error" class="mod-message" role="alert">{{ error }}</p>
            <p v-else-if="!rows" class="mod-message" role="status">正在读取…</p>
            <div v-else-if="!rows.length" class="mod-empty"><st-icon name="Hourglass"></st-icon><b>现在没有作者在冷静期</b></div>
            <article v-for="row in error ? [] : rows" :key="keyOf(row)" class="mod-row">
                <div class="mod-row-main">
                    <a class="pause-author" :href="'/author/' + row.user_id" @click.exact.prevent="$emit('open-author', row.user_id)">{{ row.username }}</a>
                    <span class="mod-chip">{{ row.scope === 'upload' ? '暂停投稿' : '暂停补档申请' }}</span>
                    <span class="pause-left">还剩 {{ left(row) }}，{{ formatDate(row.until_ms) }} 恢复</span>
                    <p v-if="row.created_at" class="pause-origin">{{ row.reviewer || '审核员' }} {{ formatDate(row.created_at) }} 退回<template v-if="row.scope === 'request'">补档申请</template><template
                        v-else>「<a v-if="row.card_id" :href="'/card/' + encodeURIComponent(row.card_id)" @click.exact.prevent="$emit('open-card', row.card_id)">{{ row.card_name || '未命名角色卡' }}</a><template v-else>{{ row.card_name || '未命名角色卡' }}</template>」</template>时设了 {{ row.hours }} 小时<template v-if="row.scope === 'upload' && !row.card_id">，这张卡已经删除</template></p>
                    <p v-else class="pause-origin">没有找到当时的退回记录</p>
                    <review-reason v-if="row.reason" class="pause-reason" label="退回原因：" :text="row.reason"></review-reason>
                </div>
                <span v-if="row.user_id === ownId" class="mod-chip">自己的由其他审核员解除</span>
                <div v-else class="mod-row-actions"><button type="button" class="mod-ghost" @click="lift(row)" :disabled="lifting === keyOf(row)">{{ lifting === keyOf(row) ? '正在解除…' : '解除' }}</button></div>
            </article>
        </details>`
};

const RejectionHistory = {
    components: { ReviewReason },
    props: { authHeaders: { type: Function, required: true } },
    emits: ['open-card', 'open-pauses'],
    setup(props) {
        const open = ref(false), day = ref('today'), report = ref(null), error = ref('');
        const onlyPending = ref(false);
        const rows = computed(() => (report.value?.rows || []).filter(row => !onlyPending.value || row.current_status === 'pending'));
        const timeZone = 'Asia/Shanghai';
        const reviewDate = new Intl.DateTimeFormat('zh-CN', { timeZone, month: 'long', day: 'numeric' });
        const reviewTime = new Intl.DateTimeFormat('zh-CN', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
        const formatTime = value => reviewTime.format(new Date(value));
        const statusLabel = { rejected: '已退回', pending: '已重新送审', approved: '已过审', unreviewed: '已过审' };
        let controller, timer;
        function cancel() {
            clearTimeout(timer);
            controller?.abort();
        }
        async function refresh() {
            cancel();
            if (document.hidden || !open.value) return;
            const request = new AbortController();
            controller = request;
            let delay = 30000;
            try {
                const range = day.value;
                const res = await fetch('/api/moderation/card-rejections?day=' + range, {
                    headers: props.authHeaders(), signal: request.signal, cache: 'no-store'
                });
                if (!res.ok) throw Error('读取退回记录失败');
                const data = await res.json();
                if (request.signal.aborted) return;
                if (day.value === 'previous' && report.value && data.todayStart !== report.value.todayStart) {
                    day.value = 'today';
                    return;
                }
                report.value = data;
                error.value = '';
                delay = Math.min(delay, data.resetInMs + 100);
            } catch (err) {
                if (!request.signal.aborted) error.value = '读取退回记录失败，请重试';
            } finally {
                if (!request.signal.aborted) timer = setTimeout(refresh, delay);
            }
        }
        watch([day, open], () => { report.value = null; error.value = ''; refresh(); });
        onMounted(() => document.addEventListener('visibilitychange', refresh));
        onUnmounted(() => { cancel(); document.removeEventListener('visibilitychange', refresh); });
        return { open, day, report, error, rows, onlyPending, formatTime, formatDate: reviewDate.format, statusLabel, refresh };
    },
    template: `
        <details class="rejection-history" @toggle="open = $event.currentTarget.open">
            <summary>
                <svg class="rejection-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10a9 9 0 1 1 2.5 8M3 5v5h5m4-4v6l4 2"/></svg>
                <strong>今日退回</strong><span v-if="report" class="rejection-count">{{ report.todayCount }}</span>
                <svg class="rejection-chevron" aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><path d="m5 8 5 5 5-5"/></svg>
            </summary>
            <div class="rejection-toolbar">
                <div class="rejection-days sliding-select" v-active-underline="day" role="group" aria-label="审核日">
                    <button type="button" :aria-pressed="day === 'today'" @click="day = 'today'">今天</button>
                    <button type="button" :aria-pressed="day === 'previous'" @click="day = 'previous'">上一天</button>
                </div>
                <small class="rejection-date"><template v-if="report">{{ formatDate(report.start) }} · </template>北京时间 04:00 换日</small>
                <label><input type="checkbox" v-model="onlyPending">只看重新送审</label>
            </div>
            <p v-if="error" class="rejection-message" role="alert">{{ error }} <button type="button" @click="refresh">重试</button></p>
            <p v-else-if="!report" class="rejection-message" role="status">正在读取退回记录…</p>
            <p v-else-if="!rows.length" class="rejection-message" role="status">{{ onlyPending && report.rows.length ? '这一天退回的卡中，暂无重新送审的作品。' : '这个审核日没有退回记录。' }}</p>
            <article v-for="row in rows" :key="row.id">
                <time :datetime="row.created_at" :title="formatDate(new Date(row.created_at))">{{ formatTime(row.created_at) }}<small v-if="formatDate(new Date(row.created_at)) !== formatDate(report.start)">次日</small></time>
                <div class="rejection-entry">
                    <div class="rejection-heading">
                        <a v-if="row.current_status" :href="'/card/' + encodeURIComponent(row.card_id)"
                            @click.exact.prevent="$emit('open-card', row.card_id)">{{ row.name || '未命名角色卡' }}</a>
                        <strong v-else>{{ row.name || '未命名角色卡' }}</strong>
                        <span class="rejection-status" :class="{ 'is-pending': row.current_status === 'pending' }">{{ statusLabel[row.current_status] || '作品已移除' }}</span>
                    </div>
                    <review-reason class="rejection-reason" :text="row.reason || '未记录退回原因'"></review-reason>
                    <div class="rejection-attribution"><span>{{ row.reviewer || '审核员' }} 退回</span><span v-if="row.pause_hours">当时设置投稿冷静期 {{ row.pause_hours }} 小时</span><button v-if="row.pause_hours && row.paused" type="button" class="review-reason-more" @click="$emit('open-pauses')">还没到期，去解除</button></div>
                </div>
            </article>
        </details>`
};

const authorNames = DiscoveryFront.createAuthorNames(async id => {
    const response = await fetch(API_BASE + '/api/authors/' + encodeURIComponent(id), { credentials: 'omit' });
    return response.ok ? (await response.json()).username : '';
});

const WorkByline = {
    props: ['card'],
    emits: ['open'],
    setup(props) {
        const link = ref(null);
        const resolved = ref('');
        watch([link, () => props.card.uploader_user_id, () => props.card.uploader_username], ([element, id, name], _, onCleanup) => {
            resolved.value = '';
            if (!element || !id || name) return;
            let unsubscribe;
            let observer;
            const read = () => {
                observer?.disconnect();
                unsubscribe = authorNames(id, value => { resolved.value = value; });
            };
            if ('IntersectionObserver' in window) {
                observer = new IntersectionObserver(entries => {
                    if (entries.some(entry => entry.isIntersecting)) read();
                });
                observer.observe(element);
            } else read();
            onCleanup(() => { observer?.disconnect(); unsubscribe?.(); });
        }, { flush: 'post' });
        return { link, resolved };
    },
    template: `<a v-if="card.uploader_user_id" ref="link" class="work-byline" :data-byline-card="card.id"
        :href="'/author/' + encodeURIComponent(card.uploader_user_id)" @click.stop.exact.prevent="$emit('open', card.uploader_user_id, $event.currentTarget)">
        <svg aria-hidden="true" viewBox="0 0 20 20"><circle cx="10" cy="6" r="3"/><path d="M3.6 16c.5-3.1 2.7-4.7 6.4-4.7s5.9 1.6 6.4 4.7"/></svg>
        <span><span class="sr-only">作者 </span>{{ card.uploader_username || resolved || '作者主页' }}</span></a>`
};

const WorkMetrics = {
    props: { card: Object, heat: Number, editableHeat: Boolean },
    emits: ['edit-heat'],
    methods: {
        editHeat(event) {
            if (!this.editableHeat) return;
            event.stopPropagation();
            this.$emit('edit-heat');
        }
    },
    template: `<div class="work-metrics">
        <component v-if="heat != null" :is="editableHeat ? 'button' : 'span'" :type="editableHeat ? 'button' : null" :title="editableHeat ? '调整热度' : null" @click="editHeat" class="work-stat work-heat"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2c1 4 5.5 6.4 6.7 10.2 1.4 4.6-1.5 9-6.5 9-4.7 0-7.8-3-7.8-7 0-2.4 1.4-4.7 3.1-6.2.2 2.2 1.2 3.7 2.3 4.1C9.5 8.7 10.1 5.1 12 2Z"/></svg><span class="metric-label">热度</span>{{ heat }}</component>
        <span v-if="card.review_status === 'approved' && card.favorite_count != null" class="work-stat work-favorite"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.8 5.7 6.3.9-4.55 4.45 1.08 6.28L12 17.37l-5.63 2.96 1.08-6.28L2.9 9.6l6.3-.9z"/></svg><span class="metric-label">收藏</span>{{ card.favorite_count }}</span>
        <span v-if="card.comment_count != null" class="work-stat work-comment"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-5l-5 5z"/></svg><span class="metric-label">评论</span>{{ card.comment_count }}</span>
    </div>`
};

function uploadComponent(src) {
    let attempt = 0;
    const state = reactive({ ready: false, retry: null });
    const component = Vue.defineAsyncComponent({
        async loader() {
            const url = new URL(src, location.href);
            // Browsers remember failed module loads by URL, including transient network failures.
            if (attempt++) url.searchParams.set('retry', String(attempt));
            const { default: component } = await import(url.href);
            state.ready = true;
            return component;
        },
        delay: 0,
        loadingComponent: {
            setup: () => ({ state }),
            template: `<p role="status" class="author-module-status">
                <template v-if="state.retry">暂时无法加载。<button type="button" @click="state.retry()">重试</button></template>
                <template v-else>正在加载…</template>
            </p>`
        },
        onError(error, retry) {
            state.retry = () => { state.retry = null; retry(); };
        }
    });
    return { state, component };
}
const authorRules = uploadComponent('/author-upload-rules.js');
const app = createApp({
    components: {
        AuthorUploadRules: authorRules.component,
        AuthorUploadGate: uploadComponent('/author-upload-gate.js').component,
        WorkByline, WorkMetrics, WorkTags, WorkCoverCounts, ReviewReason, RejectionHistory, SubmissionPauses, PreviewTimeouts, CardHolds, CommentComposer, CardTransferProgress, CommentSection, CardDetailBody, FavoriteAction, UserAvatar, FollowButton, FeaturedBadge },
    setup() {
        const defaultAvatar = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMDAgMTAwIj48cmVjdCB3aWR0aD0iMTAwIiBoZWlnaHQ9IjEwMCIgZmlsbD0iI2U1ZTdlYiIvPjwvc3ZnPg==';

        const cards = ref([]);
        const editionRanked = ref([]);
        const uiTemplates = ref([]);
        const cardSectionCounts = reactive({ reviewed: 0, unreviewed: 0, uiTemplates: 0 });
        const cardCatalogTotal = ref(0);
        const uiTemplatesTotal = ref(0);
        const cardPageLoading = ref(false);
        const showSortDropdown = ref(false);
        const loading = ref(true);
        const reviewListError = ref('');
        const reviewListRetried = ref(false);
        const reviewFailedPage = ref(1);
        let pausedReviewPage = 0;
        const loadReviewPage = page => {
            const fetchPage = contentSection.value === 'uitemplates' ? fetchUiTemplates : fetchCards;
            return fetchPage({ page, force: true });
        };
        const retryReviewList = () => {
            if (!isReviewQueue.value || loading.value || !reviewListError.value) return;
            return loadReviewPage(reviewFailedPage.value);
        };
        const setReviewVisibility = (active, visible) => {
            if (!active) pausedReviewPage = 0;
            if (active && visible) {
                if (pausedReviewPage) return loadReviewPage(pausedReviewPage);
                return;
            }
            const request = cardRequestController?.reviewKey ? cardRequestController : uiTemplatesRequestController;
            if (!request?.reviewKey || request.signal.aborted) return;
            if (active) pausedReviewPage = pendingCardPage.value || currentPage.value;
            request.abort();
            pendingCardPage.value = null;
            cardPageLoading.value = loading.value = false;
            reviewListRetried.value = false;
        };
        const currentTab = ref('all');
        const contentSection = ref('all');
        const isDiscoveryList = computed(() => currentTab.value === 'all' && contentSection.value === 'all');
        // Boards are period charts only, matching the plaza: today, this week, this month.
        const popularSorts = [
            { value: 'daily', label: '今日' }, { value: 'weekly', label: '本周' }, { value: 'monthly', label: '本月' },
            { value: 'featured', label: '精选' }
        ];
        const publicSorts = ['random', 'latest', 'newest', 'updated', ...popularSorts.map(sort => sort.value)];
        const publicSortFromAddress = () => {
            const value = new URLSearchParams(location.search).get('sort');
            return publicSorts.includes(value) ? value : 'latest';
        };
        const discoverySort = ref(StudioShell.path() === '/' ? publicSortFromAddress() : 'latest');
        const otherSort = ref('latest');
        const cardSort = computed({
            get: () => isDiscoveryList.value ? discoverySort.value : otherSort.value,
            set: sort => { (isDiscoveryList.value ? discoverySort : otherSort).value = sort; }
        });
        const discoveryGenres = ['', '东幻', '西幻', '未来', '现代', '古代'];
        const discoveryGenre = ref('');
        const newSeed = () => Math.floor(Math.random() * 2147483647);
        const discoverySeed = ref(newSeed());
        let discoveryHistoryQuery = discoveryHistory.snapshot();
        const shuffleDiscovery = () => {
            discoveryHistoryQuery = discoveryHistory.snapshot(cards.value);
            discoverySeed.value = (discoverySeed.value + 1 + newSeed()) % 2147483647;
        };
        const blockRules = [
            { tag: 'R18', detail: '作品已有 R18 分级，可能涉及性、暴力或黑暗内容。' },
        ];
        const blockStorageKey = 'plaza-blocked-tags-v1';
        const readBlocks = () => {
            try {
                const saved = JSON.parse(safeStorage.getItem(blockStorageKey));
                return Array.isArray(saved) ? saved.filter(tag => typeof tag === 'string' && tag.trim() && tag.trim().replace(/^#/, '') !== '肉卡') : [];
            } catch { return []; }
        };
        const blockedTags = ref(readBlocks());
        const authorBlockKey = 'plaza-blocked-authors-v1';
        const readBlockedAuthors = () => {
            try {
                const saved = JSON.parse(safeStorage.getItem(authorBlockKey));
                return Array.isArray(saved) ? saved.filter(a => a && Number.isSafeInteger(a.id) && a.id > 0 && typeof a.username === 'string') : [];
            } catch { return []; }
        };
        const blockedAuthors = ref(readBlockedAuthors());
        const titleStorageKey = 'plaza-blocked-titles-v1';
        const readTitleWords = () => {
            try {
                const saved = JSON.parse(safeStorage.getItem(titleStorageKey));
                return Array.isArray(saved) ? saved.filter(word => typeof word === 'string' && word.trim()) : [];
            } catch { return []; }
        };
        const titleWords = ref(readTitleWords());
        const titleDraft = ref('');
        const addTitleWord = () => {
            const word = titleDraft.value.trim();
            if (!word) return;
            if (!titleWords.value.some(existing => existing.toLowerCase() === word.toLowerCase())) {
                titleWords.value = [...titleWords.value, word];
            }
            titleDraft.value = '';
        };
        const removeTitleWord = word => { titleWords.value = titleWords.value.filter(item => item !== word); };
        watch(titleWords, words => safeStorage.setItem(titleStorageKey, JSON.stringify(words)));
        const authorQuery = ref('');
        function createAuthorLookup(scope) {
            const result = reactive({ items: [], state: 'idle' });
            let active;
            function reset() {
                active?.abort();
                active = null;
                result.items = [];
                result.state = 'idle';
            }
            async function find(term) {
                reset();
                if (!term) return;
                const controller = new AbortController();
                active = controller;
                result.state = 'loading';
                const params = new URLSearchParams({ q: term });
                if (scope === 'public') {
                    params.set('scope', scope);
                    if (getCatalogScope() === 'guest') params.set('exclude_r18', '1');
                }
                try {
                    const response = await fetch(API_BASE + '/api/authors/search?' + params, {
                        headers: getCardRequestHeaders(), signal: controller.signal
                    });
                    if (!response.ok) throw Error();
                    const items = await response.json();
                    if (controller.signal.aborted) return;
                    result.items = items;
                    result.state = 'done';
                } catch {
                    if (!controller.signal.aborted) result.state = 'error';
                } finally {
                    if (active === controller) active = null;
                }
            }
            return { result, find, reset };
        }
        const blockAuthorLookup = createAuthorLookup('blocks');
        const resetAuthorResults = blockAuthorLookup.reset;
        const searchBlockAuthors = () => blockAuthorLookup.find(authorQuery.value.trim());
        const blockCount = computed(() => blockedTags.value.length + blockedAuthors.value.length + titleWords.value.length);
        const isBlockedAuthor = id => blockedAuthors.value.some(a => a.id === id);
        const toggleAuthorBlock = ({ id, username }) => {
            if (!Number.isSafeInteger(id) || id <= 0) return;
            const removing = isBlockedAuthor(id);
            blockedAuthors.value = removing ? blockedAuthors.value.filter(a => a.id !== id) : [...blockedAuthors.value, { id, username }];
            safeStorage.setItem(authorBlockKey, JSON.stringify(blockedAuthors.value));
            showToast(removing ? '已取消屏蔽' : '已在广场隐藏该作者的角色卡', 'success');
        };
        const blockEntry = ref('');
        const blockDialog = ref(null);
        const blockSection = ref('tags');
        const mailDraft = ref('');
        const mailMessage = ref('');
        const mailState = ref('idle');
        let mailRequest = 0;
        const updateMailKeywords = async (save) => {
            if (!userToken.value || (save && mailState.value !== 'ready')) return;
            const request = ++mailRequest;
            const token = userToken.value;
            mailState.value = save ? 'saving' : 'loading';
            mailMessage.value = save ? '' : '正在读取…';
            try {
                const response = await fetch(API_BASE + '/api/user/comment-email-keywords', {
                    method: save ? 'PUT' : 'GET',
                    headers: userAuthHeaders(),
                    body: save ? JSON.stringify({ keywords: mailDraft.value }) : undefined
                });
                const data = await response.json();
                if (!response.ok) throw new Error(data.error || '请重试');
                if (request !== mailRequest || token !== userToken.value) return;
                mailDraft.value = data.keywords;
                mailState.value = 'ready';
                mailMessage.value = save ? '已保存到当前账号' : '';
                if (save) refreshOpenComments();
            } catch (error) {
                if (request !== mailRequest || token !== userToken.value) return;
                mailState.value = save ? 'ready' : 'error';
                mailMessage.value = error.message || '请重试';
            }
        };
        const selectBlockSection = section => {
            blockSection.value = section;
            if (section === 'mail' && mailState.value === 'idle') updateMailKeywords(false);
        };
        const resetMailForm = () => {
            ++mailRequest;
            mailDraft.value = '';
            mailState.value = 'idle';
            mailMessage.value = '';
        };
        const openBlockSettings = (section = 'tags') => {
            blockEntry.value = '';
            titleDraft.value = '';
            authorQuery.value = '';
            resetAuthorResults();
            const options = blockDialog.value?.querySelector('.block-author-options');
            if (options) options.open = false;
            resetMailForm();
            selectBlockSection(section);
            blockDialog.value?.showModal();
        };
        const customBlockedTags = computed(() => blockedTags.value.filter(tag => !blockRules.some(rule => rule.tag === tag)));
        const toggleBlockedTag = tag => {
            blockedTags.value = blockedTags.value.includes(tag)
                ? blockedTags.value.filter(value => value !== tag) : [...blockedTags.value, tag];
        };
        const addCustomBlock = () => {
            const entry = blockEntry.value.trim().replace(/^#/, '').trim();
            if (!entry) return;
            if (entry === '肉卡') { showToast('肉向分类正在复核，暂不提供屏蔽。'); return; }
            const canonical = blockRules.find(rule => rule.tag.toLowerCase() === entry.toLowerCase())?.tag || entry;
            if (!blockedTags.value.some(tag => tag.toLowerCase() === canonical.toLowerCase())) toggleBlockedTag(canonical);
            blockEntry.value = '';
        };
        watch(blockedTags, tags => safeStorage.setItem(blockStorageKey, JSON.stringify(tags)));
        const applyDiscoveryFilters = params => {
            if (discoveryGenre.value) params.set('genre', discoveryGenre.value);
            if (blockedTags.value.length) params.set('blocked', JSON.stringify(blockedTags.value));
            if (titleWords.value.length) params.set('blocked_titles', JSON.stringify(titleWords.value));
            if (blockedAuthors.value.length) params.set('blocked_authors', JSON.stringify(blockedAuthors.value.map(a => a.id)));
            return params;
        };
        // An author page lists one uploader's public works; this is the profile shown above them.
        const viewingAuthor = ref(null);
        const filterKey = computed(() => [currentTab.value, currentTab.value === 'author' ? viewingAuthor.value?.id : '', contentSection.value].join('/'));
        const sectionSearchQueries = reactive({});
        const searchQuery = computed({
            get: () => sectionSearchQueries[filterKey.value] || '',
            set: (value) => { sectionSearchQueries[filterKey.value] = value; }
        });
        const sectionSelectedTags = reactive({});
        const selectedTag = computed({
            get: () => sectionSelectedTags[filterKey.value] || '',
            set: (value) => {
                if (contentSection.value !== 'uitemplates') sectionSelectedTags[filterKey.value] = value || '';
            }
        });
        const currentPage = ref(1);
        const catalogSelection = computed(() => JSON.stringify([
            filterKey.value, cardSort.value, searchQuery.value, selectedTag.value,
            isDiscoveryList.value ? applyDiscoveryFilters(new URLSearchParams()).toString() : ''
        ]));
        const motionKeyForPage = page => catalogSelection.value + '/' + page;
        const catalogMotionView = computed(() => motionKeyForPage(currentPage.value));
        const revealCatalogTab = DiscoveryFront.useTabMotion(catalogMotionView);
        const cardApiSort = computed(() => {
            if (isDiscoveryList.value && cardSort.value === 'random' && (searchQuery.value || selectedTag.value)) return 'latest';
            if (isDiscoveryList.value && cardSort.value === 'updated') return 'releases';
            return cardSort.value;
        });
        const myUploadedIds = ref(JSON.parse(safeStorage.getItem('my_uploaded_ids') || '[]'));
        const configuredPopularTags = ref([]);
        const configuredTagLibrary = ref([]);
        const hiddenPopularTags = ref([]);
        const hiddenTagLibrary = ref([]);
        const TAG_LIBRARY_PAGE_SIZE = 200;
        const tagLibraryVisibleCount = ref(TAG_LIBRARY_PAGE_SIZE);
        const tagLibraryLoadSentinel = ref(null);
        const databaseTags = ref([]);
        const tagLibraryTotal = ref(0);
        const tagLibraryLoading = ref(false);
        let tagLibraryLoadObserver = null;
        const ANNOUNCEMENT_SEEN_KEY = 'rph_announcement_seen_version';
        const announcement = reactive({
            enabled: false,
            title: '网站公告',
            content: '',
            version: ''
        });
        const showAnnouncementModal = ref(false);
        const announcementConfirmCountdown = ref(0);
        let announcementPollTimer = null;
        let announcementConfirmTimer = null;
        let announcementCountdownVersion = '';
        const downloadCredits = computed(() => currentUser.value ? currentUser.value.download_credits : parseInt(safeStorage.getItem('download_credits') || '0'));
        const showUploadModal = ref(false);
        // 投稿类型只属于弹窗。打开或取消投稿不切换底下的作品列表。
        const uploadSection = ref('all');
        // 小R explains the upload steps or the review console when someone asks (never by herself).
        const guide = id => window.SquareOnboard?.run(id);
        const uploadDialog = ref(null);
        const rulesPanel = ref(null);
        const uploadTitle = ref(null);
        const uploadStep = ref('rules');
        // 投到哪个区、写给谁看。先选好这两样，再看须知、选文件。
        const uploadPlace = reactive({ zone: '', audience: '' });
        const uploadDragging = ref(false);
        let uploadOrigin;
        let resumeCardAfterLogin = false;
        const showEditModal = ref(false);
        const showSearchModal = ref(false);
        const searchInput = ref(null);
        const searchTrigger = ref(null);
        const searchDraft = ref('');
        const searchMode = ref('works');
        const authorLookup = createAuthorLookup('public');
        const searchPlaceholder = computed(() => {
            if (searchMode.value === 'authors') return '输入作者昵称';
            return contentSection.value === 'uitemplates' ? '输入模板名称、简介或文件名' : '搜索作品标题、标签或简介';
        });
        const setSearchMode = mode => {
            searchMode.value = mode;
            searchInput.value?.focus();
        };
        watch([searchDraft, searchMode, showSearchModal], authorLookup.reset, { flush: 'sync' });
        const openSearch = async () => {
            searchMode.value = 'works';
            searchDraft.value = searchQuery.value;
            showSearchModal.value = true;
            await nextTick();
            searchInput.value?.focus({ preventScroll: true });
        };
        const closeSearch = async () => {
            showSearchModal.value = false;
            await nextTick();
            searchTrigger.value?.focus({ preventScroll: true });
        };
        const showUserMenu = ref(false);
        const uploadingCard = ref(null);
        const uploadingTemplate = ref(null);
        const isUploading = ref(false);
        const isUploadingTemplate = ref(false);
        const selectedTemplate = ref(null);
        const selectedTemplateLoading = ref(false);
        const editingTemplate = ref(null);
        const showTemplateEditModal = ref(false);
        const isTemplateEditSaving = ref(false);
        const selectedCard = ref(null);
        const personalityExpanded = ref(false);
        const selectedCardDetailLoading = ref(false);
        const selectedCardDetailError = ref('');
        const selectedCardDetailCardId = ref('');
        const previewOpening = ref('');
        const previewCancel = ref(null);
        watch(previewOpening, label => {
            if (label) previewCancel.value?.focus({ preventScroll: true });
        }, { flush: 'post' });
        const cardReader = ref(null);
        const detailCover = reactive({ tile: '', failed: false });
        let cardOpener = null;
        let detailRequest = null;
        const preparingCardIds = reactive(new Set());
        let overlappingCardRequests = false;
        let creditSnapshotVersion = 0;
        const rphubImportOrigin = ref(null);
        const cardTransferProgress = reactive({ cardId: '', phase: '', loaded: 0, total: 0 });
        const isSelectedCardImporting = computed(() => Boolean(cardTransferProgress.cardId) && cardTransferProgress.cardId === selectedCard.value?.id);
        let cardDoneTimer;
        let cardImportController = null;
        let pendingCardImport = null;
        const toasts = ref([]);
        let toastIdSeed = 0;

        // R18 Content Control
        const confirmedViewer = ref(safeStorage.getItem('r18_confirmed'));
        const r18Confirmed = computed(() => !!currentUser.value && confirmedViewer.value === String(currentUser.value.id));
        const rememberR18Confirmation = id => {
            confirmedViewer.value = String(id);
            safeStorage.setItem('r18_confirmed', confirmedViewer.value);
        };
        const showR18Modal = ref(false);
        const canBrowseR18 = computed(() => isLoggedIn.value || isAdmin.value);
        const showR18Disclaimer = () => {
            if (!isLoggedIn.value) {
                showUserAuthModal.value = true;
                userAuthMode.value = 'register';
                return;
            }
            showR18Modal.value = true;
        };
        const confirmR18 = () => {
            if (!currentUser.value) return;
            rememberR18Confirmation(currentUser.value.id);
            showR18Modal.value = false;
        };
        let pendingR18Card = null;
        const windowWidth = ref(window.innerWidth);
        let previewOpenRequestId = 0;
        const handleWindowResize = () => {
            windowWidth.value = window.innerWidth;
        };

        // 从预览框切回工作台可能连续收到 focus 和 visibilitychange。仅合并自动刷新。
        let lastAutoRefresh = Date.now();
        const handleWindowFocus = () => {
            const now = Date.now();
            if (document.hidden || now - lastAutoRefresh < 5000) return;
            lastAutoRefresh = now;
            loadPublicSettings();
            if (!notificationsLoading.value) loadNotifications();
        };

        // Comments Logic
        const comments = ref([]);
        const loadingComments = ref(false);
        const loadingMoreComments = ref(false);
        const commentTotal = ref(0);
        const commentsHasMore = ref(false);
        const commentTarget = reactive({ id: '', type: 'card', nextOffset: 0 });
        const commentsLoadSentinel = ref(null);
        const COMMENT_PAGE_SIZE = 20;
        let commentsRequestId = 0;
        let commentsLoadObserver = null;
        const newComment = reactive({
            content: '',
            reply_to_id: null,
            reply_to_name: ''
        });
        const expandedComments = ref(new Set());

        const commentTree = computed(() => {
            const all = comments.value;
            const byId = {};
            all.forEach(c => byId[c.id] = c);
            // Find root ancestor of a comment
            function findRoot(c, visited) {
                if (c.featured_at || !c.reply_to_id) return c.id;
                if (visited.has(c.id)) return c.id;
                visited.add(c.id);
                const parent = byId[c.reply_to_id];
                if (!parent) return c.id;
                return findRoot(parent, visited);
            }
            const roots = [];
            const repliesMap = {};
            all.forEach(c => {
                if (c.featured_at || !c.reply_to_id) {
                    roots.push(c);
                    if (!repliesMap[c.id]) repliesMap[c.id] = [];
                } else {
                    const rootId = findRoot(c, new Set());
                    if (!repliesMap[rootId]) repliesMap[rootId] = [];
                    repliesMap[rootId].push(c);
                }
            });
            roots.sort((a, b) => (b.featured_at || 0) - (a.featured_at || 0));
            return roots.map(r => ({
                ...r,
                replies: (repliesMap[r.id] || []).sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
            }));
        });

        const toggleReplies = (commentId) => {
            const s = new Set(expandedComments.value);
            if (s.has(commentId)) s.delete(commentId);
            else s.add(commentId);
            expandedComments.value = s;
        };

        // Admin Logic - JWT-based authentication
        const isAdmin = ref(false);
        const adminClickCount = ref(0);
        const lastClickTime = ref(0);
        const showAdminLogin = ref(false);
        const adminLoginForm = reactive({ password: '' });
        const adminLoginError = ref('');

        // User Auth (regular users, separate from admin)
        const userToken = ref(firstSession.initial());
        const currentUser = ref(null);
        const isLoggedIn = computed(() => !!currentUser.value);
        const canModerate = computed(() => isAdmin.value || Boolean(currentUser.value?.is_moderator));
        const personalMine = ref(false);
        const viewingOwnCards = computed(() => currentTab.value === 'mine' && (!canModerate.value || personalMine.value));
        const isReviewQueue = computed(() => currentTab.value === 'mine' && !viewingOwnCards.value);
        const openMine = owned => {
            showUserMenu.value = false;
            personalMine.value = owned && canModerate.value && isLoggedIn.value;
            contentSection.value = 'all';
            currentTab.value = 'mine';
        };
        const isCertifiedAuthor = computed(() => Boolean(currentUser.value?.is_certified_author));
        const needsCertification = computed(() => isLoggedIn.value && !isCertifiedAuthor.value);
        const requiresEmailBinding = computed(() => Boolean(currentUser.value?.requires_email_binding));
        const showUserAuthModal = ref(false);
        const userAuthMode = ref('login'); // 'login', 'register', or 'forgot'
        const userAuthForm = reactive({ username: '', email: '', password: '', emailCode: '' });
        // 找回密码分两步：先核对邮箱验证码（verify），对上了再设置新密码（password）。
        const forgotStep = ref('verify');
        const forgotVerifiedEmail = ref('');
        const forgotConfirm = ref('');
        const forgotChecking = ref(false);
        let forgotCheckedCode = '';
        const userAuthError = ref('');
        const emailCodeSending = ref(false);
        const emailCodeCooldown = ref(0);
        const emailCodeMessage = ref('');
        const showEmailBindModal = ref(false);
        // 更换密码一律走邮箱验证（借用找回密码的两步）。forced：登录后被要求更换，改好前不建立登录，和访客一样。
        // bindToken：还没绑邮箱的账号先用这次登录绑定邮箱，只用于绑定，不保存。
        const passwordRenewal = reactive({ active: false, forced: false, username: '', bindToken: '', byPassword: false, emailJustBound: false });
        // 收不到邮件时，用当前密码换新密码；后台关掉后这条路就不显示。
        const renewForm = reactive({ currentPassword: '', newPassword: '', confirm: '' });
        const oldPasswordRenewalOpen = ref(true);
        const bindEmailForm = reactive({ email: '', emailCode: '', currentPassword: '' });
        const bindEmailError = ref('');
        const bindEmailMessage = ref('');
        const bindEmailSending = ref(false);
        const bindEmailCooldown = ref(0);
        const showNewApiModal = ref(false);
        const newApiRewardLoading = ref(false);
        const rewardError = ref('');
        const tipsError = ref(false);
        const tipsLoading = ref(false);
        let rewardRequest = 0, tipsRequest = 0;
        const newApiSaving = ref(false);
        const newApiUnbinding = ref(false);
        const newApiRedeeming = ref(false);
        const newApiReward = reactive({
            newapi_user_id: '',
            card_heat: 0,
            template_heat: 0,
            total_heat: 0,
            total_cookies: 0,
            redeemed_cookies: 0,
            available_cookies: 0,
            available_quota: 0,
            heat_per_cookie: 5,
            quota_per_cookie: 50000,
            min_redeem_cookies: 1,
            newapi_configured: false,
            heat_cookies: 0,
            tip_cookies: 0,
            available_tip_cookies: 0,
            available_heat_cookies: 0
        });
        const newApiForm = reactive({ userId: '', cookies: 1 });
        const showUserSettingsModal = ref(false);
        const userSettingsSaving = ref(false);
        const userSettingsForm = reactive({ comment_email_notifications: false, username: '', usernameLockedUntil: '', avatarImage: '', removeAvatar: false });
        const floorToTwoDecimals = (value) => {
            const number = Number(value || 0);
            if (!Number.isFinite(number)) return 0;
            return Math.floor(number * 100 + 1e-8) / 100;
        };
        const formatCookieAmount = (value) => floorToTwoDecimals(value).toFixed(2);
        const clampCookieAmount = (value, available) => {
            const max = floorToTwoDecimals(available || 0);
            if (max < 1) return max;
            const amount = floorToTwoDecimals(value || 1);
            return Math.max(1, Math.min(amount, max));
        };
        const cooldownTimers = new Map();
        const authTitle = computed(() => {
            if (userAuthMode.value === 'register') return '注册账号';
            if (userAuthMode.value === 'forgot' && passwordRenewal.active) return !passwordRenewal.byPassword && forgotStep.value === 'password' ? '设置新密码' : '更换密码';
            if (userAuthMode.value === 'forgot') return forgotStep.value === 'password' ? '设置新密码' : '找回密码';
            return '登录';
        });
        const authSubtitle = computed(() => {
            if (userAuthMode.value === 'register') return '用邮箱验证码完成注册，注册即送 2 次下载机会';
            if (userAuthMode.value === 'forgot' && passwordRenewal.active) return passwordRenewal.byPassword ? '收不到邮件时，输入当前密码换一个新密码' : '为了广场安全，请更换新密码';
            if (userAuthMode.value === 'forgot') {
                return forgotStep.value === 'password'
                    ? '验证码对上了，设置一个新密码吧'
                    : '先验证绑定的 QQ 邮箱，再设置新密码';
            }
            return '登录后评论可获取下载次数';
        });

        // Cloudflare Turnstile state
        const authTurnstileRef = ref(null);
        const bindTurnstileRef = ref(null);
        const turnstileSiteKey = ref('');
        const turnstileState = reactive({
            token: '',
            verified: false,
            loading: false,
            error: ''
        });
        let turnstileWidgetId = null;
        let turnstileScriptPromise = null;
        let turnstileRenderVersion = 0;

        const loadTurnstileScript = () => {
            if (window.turnstile) return Promise.resolve(window.turnstile);
            if (turnstileScriptPromise) return turnstileScriptPromise;
            turnstileScriptPromise = new Promise((resolve, reject) => {
                const script = document.createElement('script');
                script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
                script.async = true;
                script.defer = true;
                const timeout = setTimeout(() => {
                    script.remove();
                    turnstileScriptPromise = null;
                    reject(new Error('安全验证加载超时，请点击重新加载'));
                }, 15000);
                script.onload = () => {
                    clearTimeout(timeout);
                    resolve(window.turnstile);
                };
                script.onerror = () => {
                    clearTimeout(timeout);
                    script.remove();
                    turnstileScriptPromise = null;
                    reject(new Error('安全验证组件加载失败，请刷新重试'));
                };
                document.head.appendChild(script);
            });
            return turnstileScriptPromise;
        };

        const resetTurnstile = async () => {
            const renderVersion = ++turnstileRenderVersion;
            turnstileState.token = '';
            turnstileState.verified = false;
            turnstileState.loading = false;
            turnstileState.error = '';
            if (turnstileWidgetId !== null && window.turnstile) {
                try { window.turnstile.remove(turnstileWidgetId); } catch {}
            }
            turnstileWidgetId = null;
            await nextTick();
            const container = showEmailBindModal.value ? bindTurnstileRef.value : authTurnstileRef.value;
            if (!container) return;
            if (!turnstileSiteKey.value) {
                turnstileState.error = '安全验证尚未配置，请联系管理员';
                return;
            }
            turnstileState.loading = true;
            try {
                const turnstile = await loadTurnstileScript();
                if (!turnstile || renderVersion !== turnstileRenderVersion) return;
                turnstileWidgetId = turnstile.render(container, {
                    sitekey: turnstileSiteKey.value,
                    action: 'email_code',
                    theme: 'auto',
                    size: 'flexible',
                    retry: 'auto',
                    'retry-interval': 3000,
                    callback: (token) => {
                        if (renderVersion !== turnstileRenderVersion) return;
                        turnstileState.token = token;
                        turnstileState.verified = true;
                        turnstileState.loading = false;
                        turnstileState.error = '';
                    },
                    'expired-callback': () => resetTurnstile(),
                    'error-callback': (errorCode) => {
                        turnstileState.token = '';
                        turnstileState.verified = false;
                        turnstileState.loading = false;
                        const code = String(errorCode || '').trim();
                        turnstileState.error = `安全验证失败${code ? `（错误码 ${code}）` : ''}，请重新加载后重试`;
                        console.warn('Turnstile error:', code || 'unknown');
                    }
                });
                turnstileState.loading = false;
            } catch (error) {
                if (renderVersion === turnstileRenderVersion) {
                    turnstileState.loading = false;
                    turnstileState.error = error.message || '安全验证组件加载失败，请刷新重试';
                }
            }
        };

        // Check existing token on load
        const checkAdminToken = async () => {
            try {
                const resp = await firstSession.admin;
                if (resp?.ok) {
                    isAdmin.value = true;
                } else {
                    isAdmin.value = false;
                }
            } catch (e) {
                isAdmin.value = false;
            }
        };

        const adminAuthHeaders = () => ({
            'Content-Type': 'application/json'
        });

        const handleAdminLogin = async () => {
            adminLoginError.value = '';
            try {
                const resp = await fetch(API_BASE + '/api/auth/login', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ password: adminLoginForm.password })
                });
                const data = await resp.json();
                if (!resp.ok) {
                    adminLoginError.value = data.error || '登录失败';
                    return;
                }
                isAdmin.value = true;
                showAdminLogin.value = false;
                adminLoginForm.password = '';
                showToast('已进入管理员模式', 'success');
                personalMine.value = false;
                currentTab.value = 'mine';
                if (contentSection.value === 'uitemplates') fetchUiTemplates();
                else fetchCards();
            } catch (e) {
                adminLoginError.value = '网络错误';
            }
        };

        const handleAdminLogout = async () => {
            try { await fetch(API_BASE + '/api/auth/logout', { method: 'POST' }); } catch {}
            isAdmin.value = false;
            currentTab.value = 'all';
            clearCardListCaches();
            if (contentSection.value === 'uitemplates') fetchUiTemplates();
            else fetchCards();
            showToast('已退出管理员模式', 'info');
        };

        const tagLibraryPane = ref(null);
        let pendingTagRestore = null;
        const handleLogoClick = () => {
            pendingTagRestore = null;
            tagLibraryVisibleCount.value = TAG_LIBRARY_PAGE_SIZE;
            showTagLibrary.value = true;
            if (tagLibraryPane.value) tagLibraryPane.value.scrollTop = 0;
            if (databaseTags.value.length === 0 && !tagLibraryLoading.value) fetchCardTags({ reset: true });
        };
        const tagButton = (pane, tag) => Array.from(pane.querySelectorAll('[data-studio-tag]'))
            .find(button => button.dataset.studioTag === tag);
        // 入场动画会缩放整个弹层。offsetTop 使用布局值，不跟随动画改变。
        const layoutTop = element => {
            let top = 0;
            for (; element; element = element.offsetParent) top += element.offsetTop;
            return top;
        };
        const tagPosition = tag => {
            const pane = tagLibraryPane.value;
            if (!pane) return;
            const button = tagButton(pane, tag);
            return {
                tag, top: pane.scrollTop,
                count: tagLibraryVisibleCount.value,
                loaded: databaseTags.value.length,
                offset: button ? layoutTop(button) - layoutTop(pane) : null
            };
        };
        const restoreTagLibrary = async position => {
            const token = pendingTagRestore = {};
            const current = () => pendingTagRestore === token && showTagLibrary.value;
            showTagLibrary.value = true;
            try {
                // 恢复之前展开的分页。命中浏览器页面缓存时已有的数据可直接复用。
                if (!databaseTags.value.length || tagLibraryLoading.value) await fetchCardTags({ reset: true });
                while (current() && databaseTags.value.length < Math.min(position.loaded, tagLibraryTotal.value)) {
                    const before = databaseTags.value.length;
                    await fetchCardTags();
                    if (databaseTags.value.length <= before) break;
                }
                if (!current()) return;
                tagLibraryVisibleCount.value = Math.max(TAG_LIBRARY_PAGE_SIZE, position.count);
                await nextTick();
                const pane = tagLibraryPane.value;
                if (!current() || !pane) return;
                pane.scrollTop = position.top;
                const button = tagButton(pane, position.tag);
                if (!button) return;
                // 标签计数和排序可能已更新，尽量让原标签仍出现在原来的视口位置。
                if (Number.isFinite(position.offset))
                    pane.scrollTop += layoutTop(button) - layoutTop(pane) - position.offset;
                button.focus({ preventScroll: true });
            } finally {
                if (pendingTagRestore === token) pendingTagRestore = null;
            }
        };

        // User Auth Functions
        const checkUserToken = async () => {
            const token = userToken.value;
            if (!token) return;
            try {
                const resp = await firstSession.user(token);
                if (!resp || token !== userToken.value) return;
                if (resp.ok) {
                    const data = await resp.json();
                    if (token !== userToken.value) return;
                    currentUser.value = data.user;
                    // Migrate the previous device-wide flag only when restoring its existing login.
                    if (confirmedViewer.value === 'true') rememberR18Confirmation(data.user.id);
                    if (data.user?.requires_email_binding) showEmailBindModal.value = true;
                    return;
                }
                const { code } = await resp.json().catch(() => ({}));
                // 账号被封禁：换到说明页。登录信息先留着，浏览器不让存记号时还认得出来。
                if (code === 'USER_BANNED') return location.replace('/banned');
                if (token !== userToken.value) return;
                if (code === 'PASSWORD_CHANGE_REQUIRED') {
                    userToken.value = '';
                    currentUser.value = null;
                    storeLoginChange('');
                    userAuthMode.value = 'login';
                    showUserAuthModal.value = true;
                    nextTick(() => { emailCodeMessage.value = '为了广场安全，请重新登录并更换新密码'; });
                } else if ([401, 403, 404].includes(resp.status)) {
                    userToken.value = '';
                    currentUser.value = null;
                    storeLoginChange('');
                }
            } catch (e) {
                console.warn('Restore login failed:', e);
            }
        };

        watch(userToken, () => {
            resetMailForm();
            if (blockDialog.value?.open && blockSection.value === 'mail') updateMailKeywords(false);
        });

        const userAuthHeaders = () => ({
            'Authorization': 'Bearer ' + userToken.value,
            'Content-Type': 'application/json'
        });

        const moderationAuthHeaders = () => isAdmin.value ? adminAuthHeaders() : userAuthHeaders();

        const startEmailCooldown = (targetRef, seconds = 30) => {
            targetRef.value = Math.max(1, parseInt(seconds || 30));
            const oldTimer = cooldownTimers.get(targetRef);
            if (oldTimer) clearInterval(oldTimer);
            const timer = setInterval(() => {
                targetRef.value = Math.max(0, targetRef.value - 1);
                if (targetRef.value <= 0) {
                    clearInterval(timer);
                    cooldownTimers.delete(targetRef);
                }
            }, 1000);
            cooldownTimers.set(targetRef, timer);
        };

        const sendEmailCode = async ({ purpose, email, username, authed = false }) => {
            if (!turnstileState.verified || !turnstileState.token) throw new Error('请先完成安全验证');
            const normalizedEmail = String(email || '').trim().toLowerCase();
            if (!/^[^\s@]+@qq\.com$/.test(normalizedEmail)) {
                throw new Error('目前仅支持 QQ 邮箱（@qq.com）');
            }
            const headers = { 'Content-Type': 'application/json' };
            if (authed) headers.Authorization = 'Bearer ' + (passwordRenewal.bindToken || userToken.value);
            try {
                const resp = await fetch(API_BASE + '/api/email/send-code', {
                    method: 'POST',
                    headers,
                    body: JSON.stringify({
                        purpose,
                        email,
                        username: username || '',
                        turnstileToken: turnstileState.token
                    })
                });
                const data = await resp.json().catch(() => ({}));
                if (!resp.ok) {
                    const err = new Error(data.error || '验证码发送失败');
                    err.cooldown_seconds = data.cooldown_seconds || data.retry_after_seconds || 0;
                    throw err;
                }
                return data;
            } finally {
                await resetTurnstile();
            }
        };

        const sendAuthEmailCode = async () => {
            userAuthError.value = '';
            emailCodeMessage.value = '';
            emailCodeSending.value = true;
            try {
                const purpose = userAuthMode.value === 'forgot' ? 'reset_password' : 'register';
                const data = await sendEmailCode({
                    purpose,
                    email: userAuthForm.email,
                    username: userAuthForm.username
                });
                startEmailCooldown(emailCodeCooldown, data.cooldown_seconds || 30);
                emailCodeMessage.value = data.message || '验证码已发送';
            } catch (err) {
                if (err.cooldown_seconds) startEmailCooldown(emailCodeCooldown, err.cooldown_seconds);
                userAuthError.value = err.message || '验证码发送失败';
            } finally {
                emailCodeSending.value = false;
            }
        };

        const sendBindEmailCode = async () => {
            bindEmailError.value = '';
            bindEmailMessage.value = '';
            bindEmailSending.value = true;
            try {
                const data = await sendEmailCode({
                    purpose: 'bind',
                    email: bindEmailForm.email,
                    authed: true
                });
                startEmailCooldown(bindEmailCooldown, data.cooldown_seconds || 30);
                bindEmailMessage.value = data.message || '验证码已发送';
            } catch (err) {
                if (err.cooldown_seconds) startEmailCooldown(bindEmailCooldown, err.cooldown_seconds);
                bindEmailError.value = err.message || '验证码发送失败';
            } finally {
                bindEmailSending.value = false;
            }
        };

        // 找回密码第一步：核对验证码（不用掉），对上了就进入设置新密码。
        const verifyForgotCode = async () => {
            if (forgotChecking.value) return;
            const code = String(userAuthForm.emailCode || '').trim();
            userAuthError.value = '';
            if (!userAuthForm.email) return (userAuthError.value = '请先填写绑定的 QQ 邮箱');
            if (!/^\d{6}$/.test(code)) return (userAuthError.value = '请输入邮件里的 6 位验证码');
            forgotChecking.value = true;
            forgotCheckedCode = code;
            try {
                const resp = await fetch(API_BASE + '/api/user/forgot-password/verify', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email: userAuthForm.email, emailCode: code })
                });
                const data = await resp.json().catch(() => ({}));
                if (!resp.ok) {
                    userAuthError.value = data.error || '验证码核对失败';
                    return;
                }
                emailCodeMessage.value = '';
                forgotVerifiedEmail.value = data.email || userAuthForm.email;
                userAuthForm.password = '';
                forgotConfirm.value = '';
                forgotStep.value = 'password';
            } catch {
                userAuthError.value = '网络错误';
            } finally {
                forgotChecking.value = false;
            }
        };
        // 验证码一输满 6 位就自动核对，不用再找按钮。
        watch(() => [userAuthForm.emailCode, userAuthForm.email], ([code]) => {
            const value = String(code || '').trim();
            if (userAuthMode.value !== 'forgot' || forgotStep.value !== 'verify' || !/^\d{6}$/.test(value)) return;
            if (value === forgotCheckedCode || !userAuthForm.email) return;
            verifyForgotCode();
        });
        // 两步之间的滑动结束后再收尾：
        // 进入「设置新密码」就把光标放进新密码框；改好密码回到登录，就放进密码框；
        // 从「设置新密码」退回第一步时，安全验证的位置是新建的，要重新放一个进去。
        let focusAfterStep = '';
        const authStepEntered = () => {
            const form = document.querySelector('.st-access form');
            if (userAuthMode.value === 'forgot' && passwordRenewal.byPassword) {
                form?.querySelector('#st-current-password')?.focus();
                return;
            }
            if (userAuthMode.value === 'forgot' && forgotStep.value === 'password') {
                form?.querySelector('#st-new-password')?.focus();
                return;
            }
            if (focusAfterStep) form?.querySelector(focusAfterStep)?.focus();
            focusAfterStep = '';
            if (showUserAuthModal.value && userAuthMode.value !== 'login') resetTurnstile();
        };
        const backToForgotVerify = () => {
            forgotStep.value = 'verify';
            forgotCheckedCode = '';
            userAuthForm.emailCode = '';
            userAuthForm.password = '';
            forgotConfirm.value = '';
            userAuthError.value = '';
        };

        const handleUserAuth = async () => {
            userAuthError.value = '';
            emailCodeMessage.value = '';
            if (userAuthMode.value === 'forgot' && passwordRenewal.active && passwordRenewal.byPassword) return renewWithCurrentPassword();
            const isRegister = userAuthMode.value === 'register';
            const isForgot = userAuthMode.value === 'forgot';
            if (isForgot && forgotStep.value === 'verify') return verifyForgotCode();
            if (isForgot) {
                if (String(userAuthForm.password || '').length < 6) return (userAuthError.value = '新密码至少 6 位');
                if (userAuthForm.password !== forgotConfirm.value) return (userAuthError.value = '两次输入的新密码不一样');
            }
            const url = isRegister ? '/api/user/register' : (isForgot ? '/api/user/forgot-password/reset' : '/api/user/login');
            const body = isForgot
                ? { email: userAuthForm.email, emailCode: userAuthForm.emailCode, newPassword: userAuthForm.password }
                : { username: userAuthForm.username, password: userAuthForm.password };
            if (isRegister) {
                body.email = userAuthForm.email;
                body.emailCode = userAuthForm.emailCode;
            }
            try {
                const resp = await fetch(API_BASE + url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body)
                });
                const data = await resp.json();
                if (data.code === 'USER_BANNED') return location.replace('/banned');
                if (!resp.ok) {
                    // 验证码过期或用过了：回到第一步重新发（先切回去，再显示原因）。
                    if (isForgot && /验证码/.test(data.error || '')) backToForgotVerify();
                    userAuthError.value = data.error || '操作失败';
                    return;
                }
                if (isForgot && passwordRenewal.active) {
                    const username = passwordRenewal.username || userAuthForm.email;
                    const newPassword = userAuthForm.password;
                    Object.assign(passwordRenewal, { active: false, forced: false, username: '', bindToken: '', byPassword: false, emailJustBound: false });
                    userAuthMode.value = 'login';
                    Object.assign(userAuthForm, { username, password: newPassword, email: '', emailCode: '' });
                    forgotConfirm.value = '';
                    await nextTick();
                    return handleUserAuth();
                }
                if (isForgot) {
                    const email = userAuthForm.email;
                    userAuthMode.value = 'login';
                    userAuthForm.username = email;
                    userAuthForm.password = '';
                    userAuthForm.emailCode = '';
                    forgotConfirm.value = '';
                    focusAfterStep = 'input[name="password"]';
                    nextTick(() => {
                        emailCodeMessage.value = '密码已改好。账号已帮你填上，输入新密码登录。';
                    });
                    return;
                }
                if (!isRegister && data.must_change_password) {
                    // 先不建立登录（和访客一样）：用绑定邮箱的验证码换好新密码，再用新密码登录。
                    const username = userAuthForm.username;
                    if (data.user?.email && !data.user?.requires_email_binding) {
                        startPasswordRenewal({ email: data.user.email, username, forced: true });
                    } else {
                        // 没绑邮箱：先用这次登录绑定邮箱，绑好再换密码。
                        Object.assign(passwordRenewal, { active: true, forced: true, username, bindToken: data.token, byPassword: false, emailJustBound: false });
                        userAuthForm.password = '';
                        showUserAuthModal.value = false;
                        Object.assign(bindEmailForm, { email: '', emailCode: '', currentPassword: '' });
                        showEmailBindModal.value = true;
                    }
                    return;
                }
                userToken.value = data.token;
                currentUser.value = data.user;
                StudioShell.studio.loginStored = storeLoginChange(data.token, data.user.id);
                showUserAuthModal.value = false;
                userAuthForm.username = '';
                userAuthForm.email = '';
                userAuthForm.password = '';
                userAuthForm.emailCode = '';
                if (data.user?.requires_email_binding) {
                    showEmailBindModal.value = true;
                    showToast('请先绑定邮箱后再进入广场', 'warning');
                    return;
                }
                if (userAuthMode.value === 'register') {
                    showToast('注册成功！赠送 2 次下载机会', 'success');
                    turnstileState.verified = false;
                } else {
                    showToast('登录成功', 'success');
                }
                if (contentSection.value === 'uitemplates') fetchUiTemplates();
                else fetchCards();
            } catch (e) {
                userAuthError.value = '网络错误';
            }
        };

        const handleUserLogout = async () => {
            if (passwordRenewal.bindToken) {
                // 更换密码途中还没真正登录：放弃就回到访客。
                Object.assign(passwordRenewal, { active: false, forced: false, username: '', bindToken: '', byPassword: false, emailJustBound: false });
                showEmailBindModal.value = false;
                return;
            }
            try {
                const resp = await fetch(API_BASE + '/api/user/logout', { method: 'POST' });
                if (!resp.ok) throw new Error();
            } catch {
                showToast('退出失败，请重试', 'error');
                return;
            }
            userToken.value = '';
            currentUser.value = null;
            storeLoginChange('');
            clearCardListCaches();
            confirmedViewer.value = null;
            safeStorage.removeItem('r18_confirmed');
            showEmailBindModal.value = false;
            showNewApiModal.value = false;
            showUserSettingsModal.value = false;
            if (contentSection.value === 'uitemplates') fetchUiTemplates();
            else fetchCards();
            showToast('已退出登录', 'info');
        };

        // Personal settings reuse the bind dialog to replace the login e-mail.
        const emailChangeMode = ref(false);
        const openEmailChange = () => {
            Object.assign(bindEmailForm, { email: '', emailCode: '', currentPassword: '' });
            bindEmailError.value = '';
            bindEmailMessage.value = '';
            emailChangeMode.value = true;
            showEmailBindModal.value = true;
        };

        // 12 月 21 日关闭无审核区时由系统统一下架，不是审核员的退回。
        const isSystemRejection = reason => /^无审核区已关闭/.test(String(reason || ''));
        const startPasswordRenewal = ({ email, username, forced }) => {
            Object.assign(passwordRenewal, { active: true, forced, username: username || email, bindToken: '', byPassword: false, emailJustBound: false });
            userAuthMode.value = 'forgot';
            Object.assign(userAuthForm, { username: '', email, password: '', emailCode: '' });
            forgotConfirm.value = '';
            showUserAuthModal.value = true;
        };
        // 个人设置里的「修改密码」：验证码发到绑定邮箱，改好后自动用新密码登录。
        const openPasswordChange = () => {
            if (!currentUser.value?.email) {
                showToast('请先绑定邮箱，再修改密码', 'warning');
                return;
            }
            showUserSettingsModal.value = false;
            startPasswordRenewal({ email: currentUser.value.email, username: currentUser.value.username, forced: false });
        };

        // 收不到邮件：输入当前密码换新密码。审核员、事件期间换过邮箱或密码的账号，服务器会拒绝并说明原因。
        const canRenewByPassword = computed(() => passwordRenewal.active && passwordRenewal.forced
            && !passwordRenewal.emailJustBound && oldPasswordRenewalOpen.value);
        const useCurrentPasswordRenewal = () => {
            Object.assign(renewForm, { currentPassword: '', newPassword: '', confirm: '' });
            userAuthError.value = '';
            emailCodeMessage.value = '';
            passwordRenewal.byPassword = true;
        };
        const useEmailRenewal = () => {
            userAuthError.value = '';
            passwordRenewal.byPassword = false;
        };
        const renewWithCurrentPassword = async () => {
            const { currentPassword, newPassword, confirm } = renewForm;
            if (!currentPassword) return (userAuthError.value = '请输入当前密码');
            if (newPassword.length < 6) return (userAuthError.value = '新密码至少 6 位');
            if (newPassword !== confirm) return (userAuthError.value = '两次输入的新密码不一样');
            if (newPassword === currentPassword) return (userAuthError.value = '新密码不能和旧密码一样');
            try {
                const resp = await fetch(API_BASE + '/api/user/password-renewal', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ username: passwordRenewal.username, currentPassword, newPassword })
                });
                const data = await resp.json().catch(() => ({}));
                if (!resp.ok) {
                    if (data.code === 'OLD_PASSWORD_RENEWAL_OFF') oldPasswordRenewalOpen.value = false;
                    userAuthError.value = data.error || '更换失败';
                    return;
                }
                // 换好了：和邮箱换密码一样，直接用新密码登录。
                const { username } = passwordRenewal;
                Object.assign(passwordRenewal, { active: false, forced: false, username: '', bindToken: '', byPassword: false, emailJustBound: false });
                Object.assign(renewForm, { currentPassword: '', newPassword: '', confirm: '' });
                userAuthMode.value = 'login';
                Object.assign(userAuthForm, { username, password: newPassword, email: '', emailCode: '' });
                await nextTick();
                return handleUserAuth();
            } catch {
                userAuthError.value = '网络错误';
            }
        };

        const bindHeaders = () => passwordRenewal.bindToken
            ? { 'Content-Type': 'application/json', Authorization: 'Bearer ' + passwordRenewal.bindToken }
            : userAuthHeaders();
        const handleBindEmail = async () => {
            bindEmailError.value = '';
            bindEmailMessage.value = '';
            try {
                const resp = await fetch(API_BASE + '/api/user/bind-email', {
                    method: 'POST',
                    headers: bindHeaders(),
                    body: JSON.stringify({
                        email: bindEmailForm.email,
                        emailCode: bindEmailForm.emailCode,
                        ...(emailChangeMode.value ? { currentPassword: bindEmailForm.currentPassword } : {})
                    })
                });
                const data = await resp.json().catch(() => ({}));
                if (!resp.ok) throw new Error(data.error || '绑定失败');
                if (passwordRenewal.bindToken) {
                    // 邮箱绑好了，接着用它的验证码更换密码；这次登录不保存。
                    const { username } = passwordRenewal;
                    showEmailBindModal.value = false;
                    startPasswordRenewal({ email: data.user?.email || bindEmailForm.email, username, forced: true });
                    // 刚收到过绑定验证码，说明邮箱收得到；服务器也不让这次换绑过的账号用旧密码。
                    passwordRenewal.emailJustBound = true;
                    return;
                }
                userToken.value = data.token;
                currentUser.value = data.user;
                StudioShell.studio.loginStored = storeLoginChange(data.token, data.user.id);
                bindEmailForm.email = '';
                bindEmailForm.emailCode = '';
                showToast(emailChangeMode.value ? '邮箱已更换，旧邮箱不能再用于登录' : '邮箱绑定成功', 'success');
                showEmailBindModal.value = false;
                if (contentSection.value === 'uitemplates') fetchUiTemplates();
                else fetchCards();
            } catch (err) {
                bindEmailError.value = err.message || '绑定失败';
            }
        };

        const openUserSettingsModal = () => {
            showUserMenu.value = false;
            if (!isLoggedIn.value) {
                showUserAuthModal.value = true;
                userAuthMode.value = 'login';
                return;
            }
            userSettingsForm.comment_email_notifications = Boolean(currentUser.value?.comment_email_notifications);
            userSettingsForm.username = currentUser.value.username;
            // Renames are allowed once every seven days.
            const unlockAt = Date.parse(currentUser.value.username_changed_at || '') + 7 * 24 * 60 * 60 * 1000;
            userSettingsForm.usernameLockedUntil = unlockAt > Date.now()
                ? new Date(unlockAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
                : '';
            userSettingsForm.avatarImage = '';
            userSettingsForm.removeAvatar = false;
            showUserSettingsModal.value = true;
        };

        // The chosen picture is cropped to a centred square and shrunk to 256px before upload.
        const pickAvatar = (event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file) return;
            const url = URL.createObjectURL(file);
            const image = new Image();
            image.onload = () => {
                const side = Math.min(image.naturalWidth, image.naturalHeight);
                const canvas = document.createElement('canvas');
                canvas.width = canvas.height = 256;
                const context = canvas.getContext('2d');
                context.fillStyle = '#fff';
                context.fillRect(0, 0, 256, 256);
                context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, 256, 256);
                URL.revokeObjectURL(url);
                userSettingsForm.avatarImage = canvas.toDataURL('image/jpeg', 0.88);
                userSettingsForm.removeAvatar = false;
            };
            image.onerror = () => {
                URL.revokeObjectURL(url);
                showToast('无法读取这张图片', 'error');
            };
            image.src = url;
        };

        const saveUserSettings = async () => {
            if (!isLoggedIn.value) return;
            userSettingsSaving.value = true;
            const send = async (path, method, body) => {
                const resp = await fetch(API_BASE + path, { method, headers: userAuthHeaders(), body: body && JSON.stringify(body) });
                const data = await resp.json().catch(() => ({}));
                if (!resp.ok) throw new Error(data.error || '保存失败');
                return data;
            };
            try {
                const preferences = await send('/api/user/preferences', 'PUT', {
                    comment_email_notifications: Boolean(userSettingsForm.comment_email_notifications)
                });
                currentUser.value = { ...currentUser.value, ...preferences.user };
                const nextUsername = userSettingsForm.username.trim();
                if (nextUsername !== currentUser.value.username) {
                    const renamed = await send('/api/user/username', 'PUT', { username: nextUsername });
                    // The login token names the user, so a rename comes with a fresh one.
                    userToken.value = renamed.token;
                    currentUser.value = { ...currentUser.value, ...renamed.user };
                    StudioShell.studio.loginStored = storeLoginChange(renamed.token, currentUser.value.id);
                }
                if (userSettingsForm.avatarImage || userSettingsForm.removeAvatar) {
                    const avatar = userSettingsForm.avatarImage
                        ? await send('/api/user/avatar', 'PUT', { image: userSettingsForm.avatarImage })
                        : await send('/api/user/avatar', 'DELETE');
                    currentUser.value = { ...currentUser.value, avatar_updated_at: avatar.avatar_updated_at };
                }
                showUserSettingsModal.value = false;
                if (StudioShell.studio.embedded) return StudioShell.finishEmbedded('saved');
                showToast('个人设置已保存', 'success');
            } catch (err) {
                showToast(err.message || '保存失败', 'error');
            } finally {
                userSettingsSaving.value = false;
            }
        };

        const refreshUserCredits = async () => {
            const token = userToken.value;
            if (!token) return;
            const version = ++creditSnapshotVersion;
            try {
                const resp = await fetch(API_BASE + '/api/user/me', {
                    headers: { 'Authorization': 'Bearer ' + token }, cache: 'no-store'
                });
                if (resp.ok) {
                    const data = await resp.json();
                    if (version === creditSnapshotVersion && token === userToken.value) {
                        currentUser.value = { ...currentUser.value, ...data.user };
                    }
                }
            } catch (e) { /* ignore */ }
        };

        const loadNewApiReward = async () => {
            if (!userToken.value) return;
            const seq = ++rewardRequest, account = currentUser.value?.id;
            newApiRewardLoading.value = true;
            rewardError.value = '';
            try {
                const resp = await fetch(API_BASE + '/api/user/newapi/reward', {
                    headers: userAuthHeaders(), cache: 'no-store'
                });
                const data = await resp.json().catch(() => ({}));
                if (seq !== rewardRequest || currentUser.value?.id !== account) return;
                if (!resp.ok || !Number.isFinite(data?.available_cookies))
                    throw new Error(data?.error || '收益暂时没能加载，请重试');
                Object.assign(newApiReward, data);
                newApiForm.userId = data.newapi_user_id || currentUser.value?.newapi_user_id || '';
                newApiForm.cookies = clampCookieAmount(newApiForm.cookies, data.available_cookies);
            } catch (err) {
                if (seq === rewardRequest && currentUser.value?.id === account)
                    rewardError.value = err.message || '收益暂时没能加载，请重试';
            } finally {
                if (seq === rewardRequest) newApiRewardLoading.value = false;
            }
        };

        const receivedTips = ref([]);
        const loadReceivedTips = async () => {
            const seq = ++tipsRequest, account = currentUser.value?.id;
            receivedTips.value = [];
            tipsLoading.value = true;
            tipsError.value = false;
            try {
                const resp = await fetch(API_BASE + '/api/user/tips', { headers: userAuthHeaders(), cache: 'no-store' });
                const data = await resp.json();
                if (!resp.ok || !Array.isArray(data?.items)) throw new Error();
                if (seq === tipsRequest && currentUser.value?.id === account) receivedTips.value = data.items;
            } catch {
                if (seq === tipsRequest && currentUser.value?.id === account) tipsError.value = true;
            } finally {
                if (seq === tipsRequest) tipsLoading.value = false;
            }
        };

        const openNewApiModal = async () => {
            showUserMenu.value = false;
            if (!isLoggedIn.value) {
                showUserAuthModal.value = true;
                userAuthMode.value = 'login';
                return;
            }
            showNewApiModal.value = true;
            await Promise.all([loadNewApiReward(), loadReceivedTips()]);
        };

        const bindNewApiUser = async () => {
            const id = String(newApiForm.userId || '').trim();
            if (!/^\d{1,18}$/.test(id)) {
                showToast('请输入有效的 STA1N API 用户 ID', 'warning');
                return;
            }
            newApiSaving.value = true;
            try {
                const resp = await fetch(API_BASE + '/api/user/newapi/bind', {
                    method: 'PUT',
                    headers: userAuthHeaders(),
                    body: JSON.stringify({ newapi_user_id: id })
                });
                const data = await resp.json().catch(() => ({}));
                if (!resp.ok) throw new Error(data.error || '绑定失败');
                currentUser.value = { ...currentUser.value, ...data.user };
                Object.assign(newApiReward, data.reward || {});
                newApiForm.userId = data.user?.newapi_user_id || data.reward?.newapi_user_id || id;
                showToast('STA1N API 用户 ID 已绑定', 'success');
            } catch (err) {
                showToast(err.message || '绑定失败', 'error');
            } finally {
                newApiSaving.value = false;
            }
        };

        const unbindNewApiUser = async () => {
            if (!newApiReward.newapi_user_id) return;
            newApiUnbinding.value = true;
            try {
                const resp = await fetch(API_BASE + '/api/user/newapi/bind', {
                    method: 'DELETE',
                    headers: userAuthHeaders()
                });
                const data = await resp.json().catch(() => ({}));
                if (!resp.ok) throw new Error(data.error || '解绑失败');
                currentUser.value = { ...currentUser.value, ...data.user };
                Object.assign(newApiReward, data.reward || {});
                newApiForm.userId = '';
                showToast('STA1N API 用户 ID 已解绑', 'success');
            } catch (err) {
                showToast(err.message || '解绑失败', 'error');
            } finally {
                newApiUnbinding.value = false;
            }
        };

        const redeemNewApiQuota = async () => {
            const cookies = floorToTwoDecimals(newApiForm.cookies);
            if (String(newApiForm.cookies).includes('.') && !/^\d+(?:\.\d{1,2})?$/.test(String(newApiForm.cookies))) {
                showToast('提现数量最多支持 2 位小数', 'warning');
                return;
            }
            if (cookies < 1) {
                showToast('最少提现 1🍪', 'warning');
                return;
            }
            newApiRedeeming.value = true;
            try {
                const resp = await fetch(API_BASE + '/api/user/newapi/redeem', {
                    method: 'POST',
                    headers: userAuthHeaders(),
                    body: JSON.stringify({ cookies })
                });
                const data = await resp.json().catch(() => ({}));
                if (!resp.ok) throw new Error(data.error || '提现失败');
                Object.assign(newApiReward, data.reward || {});
                newApiForm.cookies = clampCookieAmount(1, newApiReward.available_cookies);
                showToast(`提现成功：${formatCookieAmount(data.cookies)}🍪`, 'success');
            } catch (err) {
                showToast(err.message || '提现失败', 'error');
                await loadNewApiReward();
            } finally {
                newApiRedeeming.value = false;
            }
        };

        const saveMyCardId = (id) => {
            if (!myUploadedIds.value.includes(id)) {
                myUploadedIds.value.push(id);
                safeStorage.setItem('my_uploaded_ids', JSON.stringify(myUploadedIds.value));
            }
        };

        const updateLocalCredits = (amount) => {
            // For non-logged-in users, fallback to localStorage
            const cur = parseInt(safeStorage.getItem('download_credits') || '0');
            safeStorage.setItem('download_credits', Math.max(0, cur + amount).toString());
        };

        const parseTagSetting = (value) => {
            if (!value) return [];
            if (Array.isArray(value)) {
                return [...new Set(value.map(item => String(item).trim()).filter(Boolean))];
            }
            const raw = String(value).trim();
            if (!raw) return [];
            try {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) {
                    return [...new Set(parsed.map(item => String(item).trim()).filter(Boolean))];
                }
            } catch (e) { /* ignore non-JSON input */ }
            return [...new Set(raw.split(/[\n,，]/).map(item => item.trim()).filter(Boolean))];
        };

        const clearAnnouncementConfirmDelay = () => {
            if (announcementConfirmTimer) {
                clearInterval(announcementConfirmTimer);
                announcementConfirmTimer = null;
            }
            announcementConfirmCountdown.value = 0;
            announcementCountdownVersion = '';
        };

        const startAnnouncementConfirmDelay = (version) => {
            if (announcementConfirmTimer) clearInterval(announcementConfirmTimer);
            announcementCountdownVersion = version || '';
            announcementConfirmCountdown.value = 3;
            announcementConfirmTimer = setInterval(() => {
                announcementConfirmCountdown.value = Math.max(0, announcementConfirmCountdown.value - 1);
                if (announcementConfirmCountdown.value <= 0) {
                    clearInterval(announcementConfirmTimer);
                    announcementConfirmTimer = null;
                }
            }, 100);
        };

        const releaseSeenKey = 'rph_release_notice_seen_version';
        let activeSeenKey = ANNOUNCEMENT_SEEN_KEY;
        const acknowledgedHere = new Map();
        const applyAnnouncementSettings = (settings = {}) => {
            const release = settings.release_notice;
            activeSeenKey = release ? releaseSeenKey : ANNOUNCEMENT_SEEN_KEY;
            announcement.enabled = release ? true : settings.announcement_enabled === 'true';
            announcement.title = release?.title || settings.announcement_title || '网站公告';
            announcement.content = release?.content || settings.announcement_content || '';
            announcement.version = release?.version || settings.announcement_version || '';
            const { enabled, content, version } = announcement;
            // Deep links should open just one panel. The announcement remains
            // available from the rail; only its confirmation marks it as read.
            if (StudioShell.studio.intent !== 'overview') return;

            if (!enabled || !content || !version || acknowledgedHere.get(activeSeenKey) === version || safeStorage.getItem(activeSeenKey) === version) {
                showAnnouncementModal.value = false;
                clearAnnouncementConfirmDelay();
                return;
            }

            if (!showAnnouncementModal.value || announcementCountdownVersion !== version) {
                startAnnouncementConfirmDelay(version);
            }
            showAnnouncementModal.value = true;
        };

        const closeAnnouncement = () => {
            if (announcementConfirmCountdown.value > 0) return;
            if (announcement.version) {
                safeStorage.setItem(activeSeenKey, announcement.version);
                acknowledgedHere.set(activeSeenKey, announcement.version);
            }
            showAnnouncementModal.value = false;
            clearAnnouncementConfirmDelay();
        };

        const applyPublicSettings = (settings) => {
            configuredPopularTags.value = parseTagSetting(settings.popular_tags);
            configuredTagLibrary.value = parseTagSetting(settings.tag_library);
            hiddenPopularTags.value = parseTagSetting(settings.hidden_popular_tags);
            hiddenTagLibrary.value = parseTagSetting(settings.hidden_tag_library);
            tipsEnabled.value = Boolean(settings.tips_enabled);
            oldPasswordRenewalOpen.value = settings.old_password_renewal !== 'false';
            const nextTurnstileSiteKey = String(settings.turnstile_site_key || '').trim();
            const turnstileKeyChanged = nextTurnstileSiteKey !== turnstileSiteKey.value;
            turnstileSiteKey.value = nextTurnstileSiteKey;
            if (turnstileKeyChanged && (showEmailBindModal.value || (showUserAuthModal.value && userAuthMode.value !== 'login'))) {
                resetTurnstile();
            }
            if (!StudioShell.studio.embedded) applyAnnouncementSettings(settings || {});
        };

        const loadPublicSettings = async () => {
            try {
                const resp = await fetch(API_BASE + '/api/settings');
                if (!resp.ok) return;
                const data = await resp.json();
                applyPublicSettings(data || {});
            } catch (err) {
                console.error('Load public settings error:', err);
            }
        };

        const isCardOwnedByCurrentUser = (card) => {
            if (!card) return false;
            if (isLoggedIn.value && currentUser.value && card.uploader_user_id === currentUser.value.id) {
                return true;
            }
            return myUploadedIds.value.includes(card.id);
        };

        const isTemplateOwnedByCurrentUser = (template) => {
            return Boolean(template && isLoggedIn.value && currentUser.value && template.uploader_user_id === currentUser.value.id);
        };

        const canViewTemplateDownloads = (template) => {
            return Boolean(template && (isAdmin.value || isTemplateOwnedByCurrentUser(template) || template.can_view_downloads));
        };

        const visibleTag = tag => canBrowseR18.value || !isR18Tag(tag);
        const popularTags = computed(() => {
            const hiddenSet = new Set(hiddenPopularTags.value);
            if (configuredPopularTags.value.length > 0) {
                return configuredPopularTags.value.filter(tag => !hiddenSet.has(tag) && visibleTag(tag));
            }
            return databaseTags.value
                .filter(item => !hiddenSet.has(item.tag) && visibleTag(item.tag))
                .slice(0, 60)
                .map(item => item.tag);
        });

        const collapsedPopularTagCount = computed(() => {
            if (windowWidth.value < 640) return 3;
            if (windowWidth.value < 1024) return 5;
            return 8;
        });

        const visiblePopularTags = computed(() => {
            return popularTags.value;
        });

        const showPopularTagsToggle = computed(() => {
            return popularTags.value.length > collapsedPopularTagCount.value;
        });

        const SEARCH_TAG_BATCH_SIZE = 8;
        const searchTagPool = computed(() => {
            const blocked = new Set(blockedTags.value.map(tag => tag.toLowerCase()));
            return popularTags.value.filter(tag => !blocked.has(tag.toLowerCase()));
        });
        const shuffledSearchTags = ref([]);
        const modalPopularTags = computed(() => {
            const remaining = new Set(searchTagPool.value);
            const available = shuffledSearchTags.value.filter(tag => remaining.delete(tag));
            return [...available, ...remaining].slice(0, SEARCH_TAG_BATCH_SIZE);
        });
        const refreshSearchTags = () => {
            shuffledSearchTags.value = DiscoveryFront.nextSearchTags(searchTagPool.value, modalPopularTags.value, SEARCH_TAG_BATCH_SIZE);
        };

        const allTags = computed(() => {
            const hiddenSet = new Set(hiddenTagLibrary.value);
            const ranked = databaseTags.value.filter(item => !hiddenSet.has(item.tag) && visibleTag(item.tag));
            if (configuredTagLibrary.value.length === 0) {
                return ranked;
            }
            const visibleConfiguredTags = configuredTagLibrary.value.filter(tag => !hiddenSet.has(tag) && visibleTag(tag));
            const configuredSet = new Set(visibleConfiguredTags.map(tag => tag.toLowerCase()));
            const tagCounts = new Map(ranked.map(item => [item.tag.toLowerCase(), item.count]));
            return [
                ...visibleConfiguredTags.map(tag => ({ tag, count: tagCounts.get(tag.toLowerCase()) || 0 })),
                ...ranked.filter(item => !configuredSet.has(item.tag.toLowerCase()))
            ];
        });
        const tagLibraryDisplayTotal = computed(() => Math.max(allTags.value.length, tagLibraryTotal.value));
        const visibleTagLibrary = computed(() => allTags.value.slice(0, tagLibraryVisibleCount.value));
        const loadMoreTags = async () => {
            if (tagLibraryLoading.value || pendingTagRestore || !showTagLibrary.value) return;
            if (databaseTags.value.length < tagLibraryTotal.value) await fetchCardTags();
            if (!showTagLibrary.value || pendingTagRestore) return;
            tagLibraryVisibleCount.value = Math.min(
                tagLibraryVisibleCount.value + TAG_LIBRARY_PAGE_SIZE,
                tagLibraryDisplayTotal.value
            );
        };

        watch(tagLibraryLoadSentinel, (element) => {
            if (tagLibraryLoadObserver) tagLibraryLoadObserver.disconnect();
            tagLibraryLoadObserver = null;
            if (!element || !('IntersectionObserver' in window)) return;
            tagLibraryLoadObserver = new IntersectionObserver((entries) => {
                if (entries.some(entry => entry.isIntersecting)) loadMoreTags();
            }, { rootMargin: '200px 0px' });
            tagLibraryLoadObserver.observe(element);
        }, { flush: 'post' });

        const searchTag = (tag) => {
            if (contentSection.value === 'uitemplates') return;
            selectedTag.value = selectedTag.value === tag ? '' : tag;
        };

        const clearCardFilters = () => {
            searchQuery.value = '';
            selectedTag.value = '';
        };

        const submitWorkSearch = (tag = '') => {
            const query = tag ? '' : searchDraft.value.trim();
            closeSearch();
            if (StudioShell.studio.searchWorks(query, tag)) return;
            const targetTag = tag && tag !== selectedTag.value ? tag : '';
            const changed = query !== searchQuery.value || targetTag !== selectedTag.value;
            searchQuery.value = query;
            selectedTag.value = targetTag;
            if (!changed && currentPage.value !== 1) goToPage(1);
        };
        const submitSearch = () => {
            if (searchMode.value === 'works') return submitWorkSearch();
            if (authorLookup.result.state !== 'loading') authorLookup.find(searchDraft.value.trim());
        };
        const onSearchEnter = event => {
            if (event.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            submitSearch();
        };

        const isUiTemplateCard = (card) => {
            if (!card) return false;
            if (card.has_ui_templates || Number(card.ui_template_count || 0) > 0) return true;
            const normalizedTags = Array.isArray(card.tags)
                ? card.tags.map(tag => String(tag).trim().toLowerCase().replace(/[\s_-]/g, ''))
                : [];
            return normalizedTags.some(tag => ['ui模板', '模板ui', 'uitemplate', 'uitemplates'].includes(tag));
        };

        const uiTemplateCardsCount = computed(() => {
            return cardSectionCounts.uiTemplates;
        });
        const emptyStateTitle = computed(() => {
            if (isDiscoveryList.value && cardSort.value === 'featured') return '当前范围没有精选作品';
            if (currentTab.value === 'author' && !searchQuery.value) {
                return { all: '还没有公开的角色卡', unreviewed: '无收益区里还没有 TA 的作品', uitemplates: '还没有公开的 UI 模板' }[contentSection.value];
            }
            if (cardSort.value === 'following' && !searchQuery.value && !selectedTag.value) return '关注的作者还没有作品';
            if (contentSection.value === 'uitemplates') {
                if (currentTab.value === 'mine' && canModerate.value) return '没有待审核的 UI 模板';
                if (currentTab.value === 'mine') return '你还没有上传 UI 模板';
                return searchQuery.value ? '没有找到匹配的 UI 模板' : 'UI 模板还没有作品';
            }
            if (contentSection.value === 'unreviewed') {
                if (currentTab.value === 'mine') return '你还没有上传无收益角色卡';
                return (searchQuery.value || selectedTag.value) ? '没有找到匹配的角色卡' : '无收益区还没有作品';
            }
            if (currentTab.value === 'mine' && !searchQuery.value && !selectedTag.value)
                return isReviewQueue.value ? '都审完啦' : '你还没有上传角色卡';
            return '没有找到匹配的角色卡';
        });

        const emptyStateDescription = computed(() => {
            if (isDiscoveryList.value && cardSort.value === 'featured') return '可以调整筛选条件，或切换到其他榜单。';
            if (currentTab.value === 'author' && !searchQuery.value) return '看看 TA 的其他分区，或者回到广场逛逛。';
            if (cardSort.value === 'following' && !searchQuery.value && !selectedTag.value) return '在作者主页点「关注」，TA 的作品就会出现在这里。';
            if (contentSection.value === 'uitemplates') {
                if (currentTab.value === 'mine' && canModerate.value) return '新的模板投稿会出现在这里。';
                if (currentTab.value === 'mine') return '上传一个独立模板文件，就能在这里管理它。';
                return searchQuery.value
                    ? '换个关键词试试，或清空搜索看看全部模板。'
                    : '上传独立的 UI 模板文件后，会显示在这个专属分区。';
            }
            if (currentTab.value === 'mine' && !searchQuery.value && !selectedTag.value)
                return isReviewQueue.value ? '待审的角色卡都处理完了，新的投稿来了会在这里等你。今天辛苦了！' : '上传作品后，可以在这里查看状态和审核反馈。';
            if (isDiscoveryList.value && (discoveryGenre.value || blockCount.value)) return '可以换个题材，或在「屏蔽设置」里调整偏好。';
            return '换个关键词试试，或上传您的第一张角色卡！';
        });

        const emptyStateActionLabel = computed(() => {
            if (searchQuery.value || selectedTag.value) return '清除搜索条件';
            if (contentSection.value === 'uitemplates') return canModerate.value && currentTab.value === 'mine' ? '返回广场' : '上传';
            return '上传角色卡';
        });

        const showEmptyStateAction = computed(() => {
            if (searchQuery.value || selectedTag.value) return true;
            return currentTab.value === 'mine' && (canModerate.value ? contentSection.value === 'uitemplates' : isLoggedIn.value);
        });

        const uploadButtonLabel = computed(() => {
            return '上传';
        });

        const formatTemplateVariableBadge = (template) => {
            return `${Number(template?.variable_count || 0)}个变量`;
        };

        const getCommentHeatCount = (item) => Number(item?.comment_heat_count ?? item?.comment_count ?? 0);

        const calculateTemplateHeatFromCounts = (template) => {
            if (!template) return 0;
            return Math.round((template.views_count || 0) * 1.0 + getCommentHeatCount(template) * 2 + (template.downloads_count || 0) * 2.5);
        };

        const computeTemplateHeat = (template) => {
            if (!template) return 0;
            if (Number.isFinite(Number(template.heat_score))) return Number(template.heat_score);
            return calculateTemplateHeatFromCounts(template);
        };

        const pagedCards = computed(() => canBrowseR18.value ? cards.value : cards.value.filter(card => !isR18Card(card)));

        const showToast = (message, type = 'info', duration = 3000) => {
            const id = `${Date.now()}-${toastIdSeed++}`;
            toasts.value.push({ id, message, type, icon: getToastIcon(message, type) });
            setTimeout(() => {
                toasts.value = toasts.value.filter(t => t.id !== id);
            }, duration);
        };

        const parseCreatorNotes = card => {
            const { tags, text } = CardListCopy.detailNotes(card);
            // 公开摘要给列表用，完整详情只呈现当前版本，不能把待审稿写回公开摘要。
            if (!card.list_copy) card.list_copy = { ...CardListCopy.read(card), tags };
            if ('creator_notes' in card || !card.tags) card.tags = tags;
            card.clean_notes = text;
        };

        let cardsRequestId = 0;
        let cardCountsRequestId = 0;
        let uiTemplatesRequestId = 0;
        let cardTagsRequestId = 0;
        let cardRequestController = null;
        let uiTemplatesRequestController = null;
        let cardTagsRequestController = null;
        const cardPageCache = new Map();
        const uiTemplatePageCache = new Map();
        const viewportPageSize = computed(() => windowWidth.value >= 1800 ? 15 : 12);
        const catalogPageSize = computed(() => isDiscoveryList.value ? viewportPageSize.value : 12);
        const CATALOG_PAGE_CACHE_TTL_MS = 60000;

        const cacheCatalogPage = (cache, key, page, value) => {
            if (!cache.has(key) && cache.size >= 12) cache.delete(cache.keys().next().value);
            if (!cache.has(key)) cache.set(key, new Map());
            cache.get(key).set(page, { ...value, cachedAt: Date.now() });
        };

        const getFreshCatalogPage = (cache, key, page) => {
            const cached = cache.get(key)?.get(page);
            if (!cached || Date.now() - cached.cachedAt > CATALOG_PAGE_CACHE_TTL_MS) {
                cache.get(key)?.delete(page);
                return null;
            }
            return cached;
        };

        const getCatalogScope = () => isAdmin.value ? 'admin' : (userToken.value ? 'user' : 'guest');

        const clearCardListCaches = () => {
            ++cardsRequestId;
            ++uiTemplatesRequestId;
            reviewListError.value = '';
            reviewListRetried.value = false;
            pausedReviewPage = 0;
            editionRanked.value = [];
            cardCatalogTotal.value = 0;
            uiTemplatesTotal.value = 0;
            cardPageLoading.value = false;
            cardRequestController?.abort();
            uiTemplatesRequestController?.abort();
            cardRequestController = null;
            uiTemplatesRequestController = null;
            cardPageCache.clear();
            uiTemplatePageCache.clear();
        };

        // Admin mode browses with the admin cookie alone, which says nothing about whom the user follows,
        // so requests that depend on it carry the user's own token when there is one.
        const getCardRequestHeaders = (asUser = false) => {
            const headers = {};
            if (isAdmin.value && !(asUser && userToken.value)) Object.assign(headers, adminAuthHeaders());
            else if (userToken.value) Object.assign(headers, userAuthHeaders());
            return headers;
        };

        const fetchCardDetail = async (id, signal, asAuthor = false) => {
            const resp = await fetch(API_BASE + '/api/cards/' + encodeURIComponent(id), {
                headers: getCardRequestHeaders(asAuthor), signal, cache: 'no-store'
            });
            if (!resp.ok) throw Object.assign(new Error('完整内容请求失败'), { status: resp.status });
            return resp.json();
        };

        const fetchCardTags = async ({ reset = false } = {}) => {
            if (tagLibraryLoading.value && !reset) return;
            const requestId = ++cardTagsRequestId;
            const requestedZone = contentSection.value === 'unreviewed' ? 'unreviewed' : 'reviewed';
            if (reset) cardTagsRequestController?.abort();
            const controller = new AbortController();
            cardTagsRequestController = controller;
            if (reset) {
                tagLibraryVisibleCount.value = TAG_LIBRARY_PAGE_SIZE;
            }
            tagLibraryLoading.value = true;
            const timeout = setTimeout(() => controller.abort(), 15000);
            try {
                const params = new URLSearchParams({
                    zone: requestedZone,
                    limit: String(TAG_LIBRARY_PAGE_SIZE),
                    offset: String(reset ? 0 : databaseTags.value.length)
                });
                if (requestedZone === 'reviewed') params.set('scope', 'public');
                const resp = await fetch(API_BASE + '/api/cards/tags?' + params.toString(), {
                    headers: getCardRequestHeaders(),
                    signal: controller.signal
                });
                if (!resp.ok) throw new Error('加载失败');
                const items = await resp.json();
                const activeZone = contentSection.value === 'unreviewed' ? 'unreviewed' : 'reviewed';
                if (requestId !== cardTagsRequestId || requestedZone !== activeZone) return;
                const merged = reset ? [] : [...databaseTags.value];
                const known = new Set(merged.map(item => item.tag.toLowerCase()));
                for (const item of items) {
                    const key = String(item.tag || '').toLowerCase();
                    if (key && !known.has(key)) {
                        known.add(key);
                        merged.push(item);
                    }
                }
                databaseTags.value = merged;
                const total = Number(resp.headers.get('X-Total-Count'));
                tagLibraryTotal.value = Number.isFinite(total) ? total : merged.length;
            } catch (err) {
                if (requestId === cardTagsRequestId && err.name !== 'AbortError') console.error('Fetch card tags error:', err);
            } finally {
                clearTimeout(timeout);
                if (cardTagsRequestController === controller) cardTagsRequestController = null;
                if (requestId === cardTagsRequestId) tagLibraryLoading.value = false;
            }
        };

        const prepareCard = card => {
            parseCreatorNotes(card);
            card.ui_template_count = Number(card.ui_template_count || 0);
            card.has_ui_templates = isUiTemplateCard(card);
            const assetVersion = getCardAssetVersion(card);
            card.thumbnail_url = buildCardAssetUrl(card.id, 'thumbnail', assetVersion);
            card.preview_image_url = buildCardAssetUrl(card.id, 'preview-image', assetVersion);
            card.avatar_url = API_BASE + '/api/cards/' + card.id + '/avatar';
            return card;
        };
        const plazaActivity = ref(null);
        const loadPlazaActivity = async () => {
            try {
                const response = await fetch(API_BASE + '/api/showcase?activity_only=1');
                if (response.ok) plazaActivity.value = (await response.json()).activity || null;
            } catch { /* The rest of the homepage remains available. */ }
        };
        const fetchCardSectionCounts = async () => {
            const requestId = ++cardCountsRequestId;
            // An author page takes its counts from the author's profile.
            if (currentTab.value === 'author') return;
            try {
                const params = new URLSearchParams();
                if (currentTab.value === 'all') {
                    applyDiscoveryFilters(params);
                    if (isDiscoveryList.value) params.set('sort', cardApiSort.value);
                }
                const resp = await fetch(API_BASE + '/api/cards/counts?' + params, { headers: getCardRequestHeaders() });
                if (!resp.ok) return;
                const data = await resp.json();
                if (requestId !== cardCountsRequestId) return;
                cardSectionCounts.reviewed = Number(data.reviewed || 0);
                cardSectionCounts.unreviewed = Number(data.unreviewed || 0);
                cardSectionCounts.uiTemplates = Number(data.ui_templates || 0);
            } catch {}
        };
        // 只给待审列表 GET 一次重试机会。外层信号控制整次翻页，内层超时只结束这一轮。
        const readCatalogPage = async (url, options, controller, review) => {
            const { signal } = controller;
            const active = () => !signal.aborted && (!review || (isReviewQueue.value && StudioShell.studio.modTab === 'queue'));
            const deadline = Date.now() + 20000;
            const timeouts = review ? [12000, 7000] : [15000];
            const timeoutError = () => Object.assign(new Error('读取列表超时'), { name: 'TimeoutError' });
            for (const [index, duration] of timeouts.entries()) {
                if (!active()) return null;
                const remaining = Math.min(duration, deadline - Date.now());
                if (remaining <= 0) throw timeoutError();
                const attempt = new AbortController();
                const abort = () => attempt.abort();
                signal.addEventListener('abort', abort, { once: true });
                const timer = setTimeout(abort, remaining);
                try {
                    const response = await fetch(url, {
                        ...options, ...(review ? { priority: 'high' } : {}), signal: attempt.signal
                    });
                    if (!active()) return null;
                    if (attempt.signal.aborted) throw timeoutError();
                    if (!response.ok) throw Object.assign(new Error('加载失败'), { status: response.status });
                    const data = await response.json();
                    if (!active()) return null;
                    if (attempt.signal.aborted) throw timeoutError();
                    return { data, totalHeader: response.headers.get('X-Total-Count'), headers: response.headers };
                } catch (error) {
                    if (!active()) return null;
                    const expired = attempt.signal.aborted;
                    if (index + 1 === timeouts.length || (!expired && ![502, 503, 504].includes(error.status)))
                        throw expired ? timeoutError() : error;
                } finally {
                    clearTimeout(timer);
                    signal.removeEventListener('abort', abort);
                }
                if (deadline - Date.now() <= 400) throw timeoutError();
                reviewListRetried.value = true;
                await new Promise(resolve => {
                    const done = () => {
                        clearTimeout(delay);
                        signal.removeEventListener('abort', done);
                        resolve();
                    };
                    const delay = setTimeout(done, 400);
                    signal.addEventListener('abort', done, { once: true });
                });
            }
        };
        const fetchCards = async (options = {}) => {
            if (StudioShell.studio.embedded || contentSection.value === 'uitemplates') return;
            const { page = 1 } = options;
            const review = isReviewQueue.value;
            if (review && StudioShell.studio.modTab !== 'queue') {
                pausedReviewPage = page;
                return;
            }
            const force = options.force ?? Object.keys(options).length === 0;
            uiTemplatesRequestController?.abort();
            uiTemplatesRequestController = null;
            uiTemplatesRequestId += 1;
            const requestedSort = cardSort.value;
            const requestedSection = contentSection.value;
            const requestedZone = contentSection.value === 'unreviewed' ? 'unreviewed' : 'reviewed';
            const requestedQuery = String(searchQuery.value || '').trim();
            const requestedTag = String(selectedTag.value || '').trim();
            const requestedMine = currentTab.value === 'mine';
            const requestedAuthor = currentTab.value === 'author' ? viewingAuthor.value?.id || '' : '';
            const requestedPage = Math.max(1, Number(page) || 1);
            const requestedMotionKey = motionKeyForPage(requestedPage);
            const requestedScope = getCatalogScope();
            const pageSize = catalogPageSize.value;
            const params = new URLSearchParams({
                sort: cardApiSort.value,
                zone: requestedZone,
                limit: String(pageSize),
                offset: String((requestedPage - 1) * pageSize)
            });
            if (requestedScope === 'guest') params.set('exclude_r18', '1');
            if ((!requestedMine || review) && requestedZone === 'reviewed') params.set('view', 'list');
            if (requestedQuery) {
                params.set('q', requestedQuery);
                params.set('search_scope', 'work');
            }
            if (requestedTag) params.set('tag', requestedTag);
            if (requestedMine) params.set('mine', '1');
            if (viewingOwnCards.value) params.set('owned', '1');
            const queue = review ? StudioShell.studio.reviewZone : '';
            if (queue) params.set('queue', queue);
            if (requestedAuthor) params.set('author', String(requestedAuthor));
            if (isDiscoveryList.value) {
                applyDiscoveryFilters(params);
                if (cardApiSort.value === 'random') {
                    params.set('seed', String(discoverySeed.value));
                    for (const [key,value] of Object.entries(discoveryHistoryQuery)) params.set(key,value);
                }
            }
            const queryKey = JSON.stringify(['cards', pageSize, requestedScope, requestedSort, requestedZone, requestedQuery, requestedTag, requestedMine, params.get('owned'), queue, requestedAuthor, params.get('genre'), params.get('blocked'), params.get('blocked_authors'), params.get('blocked_titles'), params.get('seed')]);
            // 标签页与分区可能同一拍切换。审核只取当前页，不重复发同一请求或复用已审过的缓存。
            const reviewKey = review && queryKey + ':' + requestedPage;
            if (review && !force && cardRequestController?.reviewKey === reviewKey && !cardRequestController.signal.aborted) return;
            const requestId = ++cardsRequestId;
            cardRequestController?.abort();
            reviewListError.value = '';
            reviewListRetried.value = false;
            pausedReviewPage = 0;
            if (!review && (requestedPage === 1 || force)) fetchCardSectionCounts();
            if (force) {
                cardPageCache.clear();
                if (!review) fetchCardTags({ reset: true });
            }
            const cached = !review && !force ? getFreshCatalogPage(cardPageCache, queryKey, requestedPage) : null;
            if (cached) {
                editionRanked.value = cached.edition || [];
                cards.value = cached.items;
                cardCatalogTotal.value = cached.total;
                currentPage.value = requestedPage;
                pendingCardPage.value = null;
                loading.value = false;
                cardPageLoading.value = false;
                revealCatalogTab(requestedMotionKey);
                return;
            }
            editionRanked.value = [];
            const controller = new AbortController();
            cardRequestController = controller;
            controller.reviewKey = reviewKey;
            loading.value = true;
            cardPageLoading.value = true;
            pendingCardPage.value = requestedPage;
            try {
                const pending = readCatalogPage(API_BASE + '/api/cards?' + params.toString(), {
                    headers: getCardRequestHeaders(viewingOwnCards.value || requestedSort === 'following'),
                    ...(review ? { cache: 'no-store' } : {})
                }, controller, review);
                const recordCount = review && StudioShell.beginReviewList(queue === 'free' ? 'free' : 'cards',
                    requestedQuery || requestedTag || ['updated', 'featured', 'following'].includes(requestedSort), force);
                const result = await pending;
                if (!result || controller.signal.aborted) return;
                const { data, totalHeader, headers } = result;
                const items = Array.isArray(data) ? data : (data.items || []);
                const activeZone = contentSection.value === 'unreviewed' ? 'unreviewed' : 'reviewed';
                if (queue && queue !== StudioShell.studio.reviewZone) return;
                if (requestId !== cardsRequestId || requestedSort !== cardSort.value || requestedZone !== activeZone || requestedSection !== contentSection.value ||
                    review !== isReviewQueue.value || requestedScope !== getCatalogScope()) return;
                if (review && (!Array.isArray(data) || !/^\d+$/.test(totalHeader))) throw new Error('待审数量读取失败');
                const preparedItems = items.map(prepareCard);
                const responseTotal = totalHeader === null ? items.length : Number(totalHeader);
                const total = Number.isFinite(responseTotal) ? responseTotal : items.length;
                const lastPage = Math.max(1, Math.ceil(total / pageSize));
                if (totalHeader !== null && requestedPage > lastPage) {
                    cardPageCache.delete(queryKey);
                    return fetchCards({ page: lastPage });
                }
                const pageItems = preparedItems.slice(0, pageSize);
                const edition = [];
                if (!review) cacheCatalogPage(cardPageCache, queryKey, requestedPage, { items: pageItems, total, edition });
                if (recordCount) recordCount(totalHeader);
                if (review) StudioShell.recordSideCounts(headers);
                editionRanked.value = edition;
                cards.value = pageItems;
                cardCatalogTotal.value = total;
                currentPage.value = requestedPage;
                pendingCardPage.value = null;
                if (!review && databaseTags.value.length === 0 && !tagLibraryLoading.value) {
                    setTimeout(() => {
                        if (!isReviewQueue.value && databaseTags.value.length === 0 && !tagLibraryLoading.value) fetchCardTags({ reset: true });
                    }, 0);
                }
            } catch (err) {
                if (requestId !== cardsRequestId || controller.signal.aborted) return;
                console.error('Fetch error:', err);
                pendingCardPage.value = null;
                const timedOut = err.name === 'TimeoutError';
                if (review) reviewFailedPage.value = requestedPage;
                if (review) reviewListError.value = timedOut ? '角色卡队列加载超时' : '角色卡队列加载失败';
                else showToast(timedOut ? '加载超时，请重试' : '这一页加载失败，请重试', 'error');
                return;
            } finally {
                if (controller === cardRequestController) cardRequestController = null;
                if (requestId === cardsRequestId) cardPageLoading.value = false;
                if (requestId === cardsRequestId) loading.value = false;
            }
            revealCatalogTab(requestedMotionKey);
        };

        const fetchUiTemplates = async (options = {}) => {
            if (StudioShell.studio.embedded || contentSection.value !== 'uitemplates') return;
            const pageSize = catalogPageSize.value;
            const { page = 1 } = options;
            const force = options.force ?? Object.keys(options).length === 0;
            const review = isReviewQueue.value;
            if (review && StudioShell.studio.modTab !== 'queue') {
                pausedReviewPage = page;
                return;
            }
            if (!review && (page === 1 || force)) fetchCardSectionCounts();
            cardRequestController?.abort();
            cardRequestController = null;
            cardsRequestId += 1;
            const requestedSort = cardSort.value;
            const requestedQuery = String(searchQuery.value || '').trim();
            const requestedMine = currentTab.value === 'mine';
            const requestedAuthor = currentTab.value === 'author' ? viewingAuthor.value?.id || '' : '';
            const requestedPage = Math.max(1, Number(page) || 1);
            const requestedMotionKey = motionKeyForPage(requestedPage);
            const requestedScope = getCatalogScope();
            if (force) uiTemplatePageCache.clear();
            const params = new URLSearchParams({
                sort: requestedSort,
                limit: String(pageSize),
                offset: String((requestedPage - 1) * pageSize)
            });
            if (requestedQuery) params.set('q', requestedQuery);
            if (requestedMine) params.set('mine', '1');
            if (requestedAuthor) params.set('author', String(requestedAuthor));
            const queryKey = JSON.stringify(['templates', pageSize, requestedScope, requestedSort, requestedQuery, requestedMine, requestedAuthor]);
            const reviewKey = review && queryKey + ':' + requestedPage;
            if (review && !force && uiTemplatesRequestController?.reviewKey === reviewKey && !uiTemplatesRequestController.signal.aborted) return;
            const requestId = ++uiTemplatesRequestId;
            uiTemplatesRequestController?.abort();
            reviewListError.value = '';
            reviewListRetried.value = false;
            pausedReviewPage = 0;
            const cached = !review && !force ? getFreshCatalogPage(uiTemplatePageCache, queryKey, requestedPage) : null;
            if (cached) {
                uiTemplates.value = cached.items;
                uiTemplatesTotal.value = cached.total;
                currentPage.value = requestedPage;
                pendingCardPage.value = null;
                loading.value = false;
                cardPageLoading.value = false;
                revealCatalogTab(requestedMotionKey);
                return;
            }
            const controller = new AbortController();
            uiTemplatesRequestController = controller;
            controller.reviewKey = reviewKey;
            loading.value = true;
            cardPageLoading.value = true;
            pendingCardPage.value = requestedPage;
            try {
                const pending = readCatalogPage(API_BASE + '/api/ui-templates?' + params.toString(), {
                    cache: 'no-store',
                    headers: getCardRequestHeaders(requestedSort === 'following')
                }, controller, review);
                const recordCount = review && StudioShell.beginReviewList('templates',
                    requestedQuery || ['updated', 'featured', 'following'].includes(requestedSort), force);
                const result = await pending;
                if (!result || controller.signal.aborted) return;
                const { data: items, totalHeader } = result;
                if (requestId !== uiTemplatesRequestId || requestedSort !== cardSort.value || contentSection.value !== 'uitemplates' ||
                    review !== isReviewQueue.value || requestedScope !== getCatalogScope()) return;
                if (review && (!Array.isArray(items) || !/^\d+$/.test(totalHeader))) throw new Error('待审数量读取失败');
                const total = Number(totalHeader ?? items.length);
                const responseTotal = Number.isFinite(total) ? total : items.length;
                const lastPage = Math.max(1, Math.ceil(responseTotal / pageSize));
                if (totalHeader !== null && requestedPage > lastPage) {
                    uiTemplatePageCache.delete(queryKey);
                    return fetchUiTemplates({ page: lastPage });
                }
                if (!review) cacheCatalogPage(uiTemplatePageCache, queryKey, requestedPage, { items, total: responseTotal });
                if (recordCount) recordCount(totalHeader);
                uiTemplates.value = items;
                uiTemplatesTotal.value = responseTotal;
                currentPage.value = requestedPage;
                pendingCardPage.value = null;
            } catch (err) {
                if (requestId !== uiTemplatesRequestId || controller.signal.aborted) return;
                console.error('Fetch UI templates error:', err);
                pendingCardPage.value = null;
                const timedOut = err.name === 'TimeoutError';
                if (review) reviewFailedPage.value = requestedPage;
                if (review) reviewListError.value = timedOut ? 'UI 模板队列加载超时' : 'UI 模板队列加载失败';
                else showToast(timedOut ? '加载超时，请重试' : '这一页模板加载失败，请重试', 'error');
                return;
            } finally {
                if (controller === uiTemplatesRequestController) uiTemplatesRequestController = null;
                if (requestId === uiTemplatesRequestId) cardPageLoading.value = false;
                if (requestId === uiTemplatesRequestId) loading.value = false;
            }
            revealCatalogTab(requestedMotionKey);
        };

        const applyTemplateMetrics = (templateId, metrics) => {
            if (!templateId || !metrics) return;
            uiTemplatePageCache.clear();
            const apply = (template) => {
                if (!template) return;
                if (metrics.comment_count !== undefined) template.comment_count = Number(metrics.comment_count || 0);
                if (metrics.comment_heat_count !== undefined) template.comment_heat_count = Number(metrics.comment_heat_count || 0);
                if (metrics.views_count !== undefined) template.views_count = Number(metrics.views_count || 0);
                if (metrics.heat_score !== undefined) template.heat_score = Number(metrics.heat_score || 0);
                if (metrics.downloads_count !== undefined) template.downloads_count = Number(metrics.downloads_count || 0);
            };
            apply(uiTemplates.value.find(item => item.id === templateId));
            if (selectedTemplate.value && selectedTemplate.value.id === templateId) {
                apply(selectedTemplate.value);
            }
        };

        const applyCardMetrics = (cardId, metrics) => {
            if (!cardId || !metrics) return;
            cardPageCache.clear();
            const apply = (card) => {
                if (!card) return;
                if (metrics.favorite_count !== undefined) card.favorite_count = metrics.favorite_count;
                if (metrics.comment_count !== undefined) card.comment_count = Number(metrics.comment_count || 0);
                if (metrics.comment_heat_count !== undefined) card.comment_heat_count = Number(metrics.comment_heat_count || 0);
                if (metrics.views_count !== undefined) card.views_count = Number(metrics.views_count || 0);
                if (metrics.downloads_count !== undefined) card.downloads_count = Number(metrics.downloads_count || 0);
                if (metrics.heat_score !== undefined) card.heat_score = Number(metrics.heat_score || 0);
            };
            apply(cards.value.find(item => item.id === cardId));
            if (selectedCard.value && selectedCard.value.id === cardId) {
                apply(selectedCard.value);
            }
        };

        const setCardThumbnailState = (cardOrId, ready, failed = false) => {
            const cardId = typeof cardOrId === 'object' ? cardOrId?.id : cardOrId;
            if (!cardId) return;
            const apply = (card) => {
                if (!card || card.id !== cardId) return;
                card._thumbnailReady = Boolean(ready);
                card._thumbnailFailed = Boolean(failed);
            };
            if (typeof cardOrId === 'object') apply(cardOrId);
            apply(cards.value.find(item => item.id === cardId));
            if (selectedCard.value) apply(selectedCard.value);
        };

        // An embedded RP-Hub tab may block the optional image cookie. Non-public
        // covers then need the same authenticated, same-origin GET as the card.
        // Never include credentials in a URL, a rendered attribute or a card frame.
        const coverBinding = (card, width) => {
            const source = card?.thumbnail_url || card?.preview_image_url;
            const publicSrc = (width ? sizedThumbnailUrl(source, width) : source) || defaultAvatar;
            if (!card?.id || (!currentUser.value && !isAdmin.value)) return publicSrc;
            const newVersion = card.pending_revision && (canModerate.value || isSelf(card.uploader_user_id));
            if (!newVersion && !isPrivateCard(card) && !isR18Card(card) && !['pending', 'rejected'].includes(card.review_status)) return publicSrc;
            const thumbnail = buildCardAssetUrl(card.id, 'thumbnail', newVersion ? 'r' + card.pending_revision.submitted_at : getCardAssetVersion(card));
            const base = width ? sizedThumbnailUrl(thumbnail, width) : thumbnail;
            // 待审新版的封面：审核员和作者看新版。
            const url = newVersion ? base + '&revision=1' : base;
            const asAuthor = isSelf(card.uploader_user_id);
            const scope = isAdmin.value && !asAuthor ? 'admin' : currentUser.value.id;
            return {
                url, scope,
                async read(signal) {
                    const response = await fetch(url, {
                        headers: getCardRequestHeaders(asAuthor), signal, mode: 'same-origin', redirect: 'error', cache: 'no-store'
                    });
                    if (!response.ok) throw new Error('读取封面失败');
                    const blob = await response.blob();
                    if (!blob.type.startsWith('image/')) throw new Error('封面格式不支持');
                    return blob;
                }
            };
        };

        const markCardThumbnailLoaded = (card, event) => {
            if (event?.target) {
                event.target.style.opacity = 1;
            }
            setCardThumbnailState(card, true, false);
        };

        const markCardThumbnailError = (card, event) => {
            setCardThumbnailState(card, false, true);
            const target = event?.target;
            if (!target) return;
            if (target.dataset.fallback === '1') return;
            target.dataset.fallback = '1';
            target.removeAttribute('srcset');
            target.src = defaultAvatar;
            target.style.opacity = 1;
        };

        const useCoverFallback = image => {
            const alternate = selectedCard.value?.preview_image_url;
            if (alternate && image.getAttribute('src') !== alternate && !image.dataset.triedPreview) {
                image.dataset.triedPreview = '1';
                image.src = alternate;
            } else if (!detailCover.tile && image.getAttribute('src') !== defaultAvatar) {
                detailCover.failed = true;
                image.src = defaultAvatar;
            }
        };

        const stopPreviewOpening = ({ cancelPending = true } = {}) => {
            if (cancelPending) {
                previewOpenRequestId++;
                detailRequest?.abort();
                selectedTemplateLoading.value = false;
            }
            previewOpening.value = '';
        };

        const cancelPreviewLoad = () => {
            stopPreviewOpening();
            const type = parseRoute(StudioShell.path()).type;
            if (type !== 'card' && type !== 'template') return;
            if (history.state?.rphFrom === routePath.value) history.back();
            else if (StudioShell.path() !== routePath.value) history.replaceState(null, '', StudioShell.url(routePath.value));
        };

        const resetSelectedCardDetailState = () => {
            selectedCardDetailLoading.value = false;
            selectedCardDetailError.value = '';
            selectedCardDetailCardId.value = '';
        };

        const closeSelectedCard = () => {
            selectedCard.value = null;
            personalityExpanded.value = false;
            resetSelectedCardDetailState();
            stopPreviewOpening();
        };

        const isPngCardFile = file => file.type === 'image/png' || /\.png$/i.test(file.name);
        const readCharacterCardFile = async file => isPngCardFile(file)
            ? PlazaCardFile.readCardPng(new Uint8Array(await file.arrayBuffer()))
            : JSON.parse(await file.text());

        // Keep the original file for submission and a local URL for preview only.
        watch(() => uploadingCard.value?.avatar_url, (_, previous) => {
            if (previous?.startsWith('blob:')) URL.revokeObjectURL(previous);
        }, { flush: 'sync' });

        const hasRpHubWatermark = (charData) => {
            const data = charData?.data || charData || {};
            const watermark = data.extensions?.rp_hub_watermark;
            return typeof watermark === 'string' && watermark.trim().toLowerCase() === 'rp-hub';
        };

        const handleFileSelect = async (event) => {
            const input = event.target;
            const file = input.files[0];
            if (!file) return;
            if (file.size > 30 * 1024 * 1024) {
                showToast(`文件大小 (${(file.size / 1024 / 1024).toFixed(1)}MB) 超过 30MB 限制，请压缩后重试`, 'error');
                input.value = '';
                return;
            }

            try {
                const charData = await readCharacterCardFile(file);
                if (input.files[0] !== file || !input.isConnected) return;
                if (!charData) throw new Error('无法解析角色卡数据');
                if (!hasRpHubWatermark(charData)) throw new Error('非本站卡片，多次尝试将被封禁');
                const data = charData.data || charData;
                const png = isPngCardFile(file) ? file : null;
                // 投稿前预览：开场白和 UI 用广场详情页同一个预览框来显示，免得过审后才发现显示有问题。
                let previewDisplay = null;
                try {
                    previewDisplay = {
                        first_mes: CardOpeningPreview.render(charData),
                        uiTemplates: UiTemplatePreview.forCardPreview(UiTemplatePreview.extractEmbedded(charData))
                    };
                } catch { /* 预览只是参考，读不出来不影响投稿。 */ }
                uploadingCard.value = {
                    name: data.name || data.char_name || '未命名',
                    description: data.description || data.char_persona || '',
                    creator_notes: data.creator_notes || '',
                    avatar_url: png ? URL.createObjectURL(png) : defaultAvatar,
                    full_data: png ? null : charData,
                    png,
                    preview: previewDisplay,
                    previewTab: 'face',
                    scan: null
                };
                // 检查大卡要花一点时间，先让预览出来再查。服务器收到后还会自己查一遍。
                const draft = uploadingCard.value;
                setTimeout(() => {
                    if (uploadingCard.value !== draft) return;
                    draft.scan = CardScan.scan(charData, { name: draft.name, description: draft.description, creator_notes: draft.creator_notes });
                }, 80);
            } catch (err) {
                if (input.files[0] === file && input.isConnected) {
                    showToast('解析失败: ' + err.message, 'error');
                }
            }
        };

        // 把文件拖进窗口，等于在当前的选文件按钮里选了它。
        const dropUploadFile = event => {
            uploadDragging.value = false;
            const file = event.dataTransfer?.files?.[0], input = uploadDialog.value?.querySelector('input[type=file]');
            if (!file || !input) return;
            const picked = new DataTransfer();
            picked.items.add(file);
            input.files = picked.files;
            input.dispatchEvent(new Event('change'));
        };

        const formatFileSize = (bytes) => {
            const value = Number(bytes || 0);
            if (value < 1024) return value + ' B';
            if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
            return (value / 1024 / 1024).toFixed(1) + ' MB';
        };

        const buildTemplateTitleFromFileName = (fileName) => {
            return String(fileName || 'UI模板')
                .replace(/\.[^.]+$/, '')
                .replace(/[_-]+/g, ' ')
                .trim() || 'UI模板';
        };

        const isJsonTemplateFile = (file) => {
            return Boolean(file && /\.json$/i.test(file.name || ''));
        };

        const parseJsonTemplateContent = (content) => {
            try {
                JSON.parse(content);
                return true;
            } catch (err) {
                return false;
            }
        };

        const escapePreviewHtml = UiTemplatePreview.escapeHtml;

        const stripTemplateCodeFence = UiTemplatePreview.stripCodeFence;

        const buildUiTemplateEmptyMarkup = (message) => {
            return `<div style="min-height:360px;display:flex;align-items:center;justify-content:center;text-align:center;color:#64748b;font-weight:700;border:1px dashed #cbd5e1;border-radius:18px;background:white;padding:24px;margin:0;box-sizing:border-box;">${escapePreviewHtml(message)}</div>`;
        };

        const buildTemplateCssPreviewMarkup = (content) => {
            return `<style>${content}</style><div style="display:grid;gap:14px;max-width:420px;margin:24px auto;"><div style="font-size:20px;font-weight:900;">UI 模板样式预览</div><button>主要按钮</button><div style="padding:18px;border-radius:14px;border:1px solid #e5e7eb;background:white;">示例面板</div><input placeholder="输入框预览"></div>`;
        };

        const openTemplateDetail = async (template) => {
            if (!template) return;
            stopPreviewOpening();
            const requestId = previewOpenRequestId;
            const controller = new AbortController();
            detailRequest = controller;
            const openingTimer = setTimeout(() => {
                if (requestId !== previewOpenRequestId || !selectedTemplateLoading.value) return;
                previewOpening.value = '模板';
            }, 160);
            selectedTemplate.value = null;
            selectedTemplateLoading.value = true;
            comments.value = [];
            expandedComments.value = new Set();
            newComment.content = '';
            newComment.reply_to_id = null;
            newComment.reply_to_name = '';
            fetchComments(template.id, 'template');
            try {
                const headers = {};
                if (isAdmin.value) Object.assign(headers, adminAuthHeaders());
                else if (isLoggedIn.value) Object.assign(headers, userAuthHeaders());
                const resp = await fetch(API_BASE + '/api/ui-templates/' + template.id, { headers, signal: controller.signal });
                const data = await resp.json().catch(() => ({}));
                if (!resp.ok) throw new Error(data.error || '预览加载失败');
                if (requestId !== previewOpenRequestId) return;
                selectedTemplate.value = data;
                const idx = uiTemplates.value.findIndex(item => item.id === data.id);
                if (idx >= 0) {
                    uiTemplates.value[idx] = {
                        ...uiTemplates.value[idx],
                        ...data,
                        content: undefined
                    };
                }
            } catch (err) {
                if (requestId === previewOpenRequestId) {
                    showToast('预览加载失败: ' + err.message, 'error');
                    selectedTemplate.value = null;
                }
            } finally {
                clearTimeout(openingTimer);
                if (detailRequest === controller) detailRequest = null;
                if (requestId === previewOpenRequestId) {
                    selectedTemplateLoading.value = false;
                    stopPreviewOpening({ cancelPending: false });
                }
            }
        };

        const closeTemplateDetail = () => {
            selectedTemplate.value = null;
            selectedTemplateLoading.value = false;
            if (!selectedCard.value) {
                comments.value = [];
                expandedComments.value = new Set();
                newComment.content = '';
                newComment.reply_to_id = null;
                newComment.reply_to_name = '';
            }
        };

        // Author pages open from a card, a template or a comment; the list below reuses the catalog.
        // The plaza as it was when the first author page opened, so leaving puts it back.
        let plazaReturn = null;
        let pendingAuthorReturn = null;
        const catalogPosition = () => ({
            tab: currentTab.value, section: contentSection.value, query: searchQuery.value,
            tag: selectedTag.value, sort: cardSort.value, page: currentPage.value,
            scrollY: window.scrollY, path: routePath.value
        });
        const openAuthor = async (userId, link) => {
            const authorId = Number(userId);
            if (!authorId) return;
            pendingAuthorReturn = null;
            if (currentTab.value !== 'author') {
                const shelf = link?.closest('[data-byline-shelf]');
                plazaReturn = {
                    byline: shelf ? {
                        shelf: shelf.dataset.bylineShelf,
                        cardId: link.dataset.bylineCard, top: link.getBoundingClientRect().top, left: shelf.scrollLeft,
                        arrivalIndex: shelf.dataset.bylineShelf === 'arrivals'
                            ? shelf.start - 1 + Array.from(shelf.children).indexOf(link.closest('li'))
                            : null
                    } : null,
                    ...catalogPosition()
                };
            } else if (routePath.value === StudioShell.path()) {
                // 作品或评论再进入另一位作者时，保留上一层作者的分页与筛选。
                // popstate 已切换地址，此时不能用旧页面覆盖新历史条目。
                if (viewingAuthor.value?.id === authorId) {
                    closeSelectedCard();
                    closeTemplateDetail();
                    return;
                }
                const studioAuthor = { ...catalogPosition(), authorId: viewingAuthor.value?.id };
                history.replaceState({ ...history.state, studioAuthor }, '');
            }
            closeSelectedCard();
            closeTemplateDetail();
            // When nothing below changes no watcher fires, so the list is fetched here.
            const unchanged = currentTab.value === 'author' && contentSection.value === 'all' && !selectedTag.value && !searchQuery.value;
            if (viewingAuthor.value?.id !== authorId) viewingAuthor.value = { id: authorId };
            authorBioEditing.value = false;
            contentSection.value = 'all';
            currentTab.value = 'author';
            searchQuery.value = '';
            selectedTag.value = '';
            if (unchanged) fetchCards({ page: 1 });
            await nextTick(); // Give the author page its history entry before moving to the top.
            if (currentTab.value !== 'author' || viewingAuthor.value?.id !== authorId) return;
            window.scrollTo(0, 0);
        };
        const leaveAuthor = () => {
            if (history.state?.rphFrom) return history.back();
            if (StudioShell.studio.intent === 'author' && new URLSearchParams(location.search).has('back'))
                return StudioShell.studio.leave();
            const path = plazaReturn?.path || '/';
            history.replaceState(null, '', StudioShell.url(path));
            applyLocationRoute();
        };
        let restoringAuthorTab = false;
        const restoreAuthorCatalog = async (back = plazaReturn) => {
            restoringAuthorTab = true;
            if (back?.authorId) viewingAuthor.value = { id: back.authorId };
            else plazaReturn = null;
            if (!back) {
                currentTab.value = 'all';
                await nextTick();
                restoringAuthorTab = false;
                window.scrollTo(0, 0);
                return;
            }
            contentSection.value = back.section;
            currentTab.value = back.tab;
            searchQuery.value = back.query;
            selectedTag.value = back.tag;
            cardSort.value = back.sort;
            // Tab watchers load page one. After they settle, restore the saved page underneath the detail.
            await nextTick();
            restoringAuthorTab = false;
            const current = () => currentTab.value === back.tab && (!back.authorId || viewingAuthor.value?.id === back.authorId);
            if (!current()) return;

            await (back.section === 'uitemplates' ? fetchUiTemplates({ page: back.page }) : fetchCards({ page: back.page }));
            await nextTick();
            if (current()) {
                pendingAuthorReturn = back;
                restoreAuthorPosition();
            }
        };

        // Rendering the shelves and traversing browser history can finish in either order.
        const restoreAuthorPosition = () => {
            const back = pendingAuthorReturn;
            if (!back || StudioShell.path() !== routePath.value) return;
            requestAnimationFrame(() => {
                if (pendingAuthorReturn !== back || currentTab.value !== back.tab || StudioShell.path() !== routePath.value) return;
                const from = back.byline;
                if (from && showPicksLayout.value) {
                    if (front.arrivalState === 'loading') return;
                    if (from.shelf !== 'arrivals' && front.updateState === 'loading') return;
                    if (from.shelf === 'catalog' && front.randomState === 'loading') return;
                }
                const shelf = from && document.querySelector('[data-byline-shelf="' + from.shelf + '"]');
                const link = shelf?.querySelector('[data-byline-card="' + CSS.escape(from.cardId) + '"]');
                if (!link && from?.arrivalIndex != null && showPicksLayout.value && front.arrivalState === 'ready') {
                    const target = Math.floor(from.arrivalIndex / front.arrivalPageSize);
                    if (target !== front.arrivalPage && back.requestedGroup !== target) {
                        back.requestedGroup = target;
                        front.turnArrivals(target - front.arrivalPage);
                        // A group can disappear while the author page is open. Fall back if the turn was a no-op.
                        restoreAuthorPosition();
                        return;
                    }
                }
                pendingAuthorReturn = null;
                if (link) {
                    const tile = from.shelf === 'arrivals' && link.closest('li');
                    shelf.scrollLeft = tile
                        ? Math.min(tile.offsetLeft, Math.max(from.left, tile.offsetLeft + tile.offsetWidth - shelf.clientWidth))
                        : from.left;
                    link.focus({ preventScroll: true });
                }
                const top = link ? Math.max(0, Math.min(from.top, window.innerHeight - link.offsetHeight)) : 0;
                window.scrollTo({ top: link ? window.scrollY + link.getBoundingClientRect().top - top : back.scrollY, behavior: 'instant' });
            });
        };

        // The address follows the page: /card/<id>, /template/<id> and /author/<id> open those items, anything else is the plaza.
        const parseRoute = (path) => {
            const match = /^\/(card|template|author)\/([^/]+)\/?$/.exec(path);
            return match ? { type: match[1], id: decodeURIComponent(match[2]) } : { type: 'home', id: '' };
        };
        const routePath = computed(() => {
            if (selectedCard.value?.id) return '/card/' + encodeURIComponent(selectedCard.value.id);
            if (selectedTemplate.value?.id) return '/template/' + encodeURIComponent(selectedTemplate.value.id);
            if (currentTab.value === 'author' && viewingAuthor.value?.id) return '/author/' + viewingAuthor.value.id;
            return '/';
        });
        // Opening adds a history entry, so Back closes it; closing back to the entry it came from steps back
        // instead of stacking a second plaza entry, and a page entered straight from a link closes in place.
        watch(routePath, (path) => {
            if (StudioShell.studio?.embedded || restoringAuthorTab || path === StudioShell.path()) return;
            if (history.state?.rphFrom === path) history.back();
            else if (path === '/') history.replaceState(null, '', StudioShell.url('/'));
            else history.pushState({ rphFrom: StudioShell.path() }, '', StudioShell.url(path));
        });
        const openCardFromLink = async (id, fromAddress = false) => {
            stopPreviewOpening();
            const requestId = previewOpenRequestId;
            const controller = new AbortController();
            detailRequest = controller;
            const isCurrent = () => requestId === previewOpenRequestId
                && (!fromAddress || parseRoute(StudioShell.path()).id === id);
            const indicator = setTimeout(() => {
                if (isCurrent()) previewOpening.value = '角色卡';
            }, 160);
            try {
                const card = prepareCard(await fetchCardDetail(id, controller.signal));
                if (!isCurrent()) return;
                if (isR18Card(card) && !r18Confirmed.value) {
                    if (isLoggedIn.value) pendingR18Card = card;
                    showR18Disclaimer();
                    if (fromAddress) history.replaceState(null, '', StudioShell.url(routePath.value));
                    return;
                }
                previewCard(card, null, true);
            } catch (error) {
                if (isCurrent() && !controller.signal.aborted) {
                    if (selectedCard.value?.id === id) closeSelectedCard();
                    if ([401, 403, 404].includes(error.status)) refreshVisibilityLists();
                    showToast(error.status === 404 || error.status === 403 ? '卡片不存在或无权查看' : '读取作品失败，请重试。', 'error');
                    if (fromAddress) history.replaceState(null, '', StudioShell.url(routePath.value));
                }
            } finally {
                clearTimeout(indicator);
                if (detailRequest === controller) detailRequest = null;
                if (requestId === previewOpenRequestId) previewOpening.value = '';
            }
        };
        watch(showR18Modal, (open) => {
            if (open) return;
            if (pendingR18Card && r18Confirmed.value) previewCard(pendingR18Card);
            else if (pendingR18Card) restoreFavorites();
            pendingR18Card = null;
        });
        const applyLocationRoute = async () => {
            if (StudioShell.studio?.embedded) return;
            if (!selectedCard.value && detailRequest) stopPreviewOpening();
            const path = StudioShell.path();
            const route = parseRoute(path);
            if (route.type === 'card' && favoritesDialog.value?.open) holdFavorites(route.id);
            if (route.type !== 'card' && selectedCard.value) closeSelectedCard();
            if (route.type !== 'template' && selectedTemplate.value) closeTemplateDetail();
            const previous = history.state?.studioAuthor;
            if (previous?.authorId && previous.path === path &&
                (previous.section !== 'unreviewed' || isSelf(previous.authorId)) &&
                (currentTab.value !== 'author' || previous.authorId !== viewingAuthor.value?.id)) {
                restoreAuthorCatalog(previous);
                await nextTick();
                if (StudioShell.path() !== path) return;
            } else if (route.type === 'author') {
                if (currentTab.value !== 'author' || String(viewingAuthor.value?.id) !== route.id) openAuthor(route.id);
            } else if (currentTab.value === 'author' && (route.type === 'home' || history.state?.rphFrom !== '/author/' + viewingAuthor.value?.id)) {
                restoreAuthorCatalog();
                await nextTick();
                if (StudioShell.path() !== path) return;
            }
            if (route.type === 'card' && selectedCard.value?.id !== route.id) await openCardFromLink(route.id, true);
            if (route.type === 'template' && selectedTemplate.value?.id !== route.id) {
                await openTemplateDetail({ id: route.id });
                if (!selectedTemplate.value && parseRoute(StudioShell.path()).id === route.id) history.replaceState(null, '', StudioShell.url(routePath.value));
            }
            restoreAuthorPosition();
            await restoreFavorites();
        };
        // Whatever shows an author (card, template, author page) holds the follow state; a toggle updates them all.
        const favoritesDialog = ref(null);
        const favoriteShelf = reactive({ items: [], page: 1, total: 0, pageSize: 12, loading: false, error: '' });
        const revealFavoritePage = DiscoveryFront.useTabMotion(() => favoriteShelf.page);
        const favoriteActive = ref(false);
        const favoriteBusy = ref(false);
        let favoriteReady = false;
        let favoriteRequest = 0;
        let shelfRequest = 0;
        const favoriteApi = async (suffix, method = 'GET', body) => {
            const headers = userAuthHeaders();
            if (body) headers['Content-Type'] = 'application/json';
            const response = await fetch(API_BASE + '/api/user/favorites' + suffix, {
                method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store'
            });
            const data = await response.json();
            if (!response.ok) throw Error(data.error || '收藏操作失败，请重试');
            return data;
        };
        const loadFavorites = async (page = 1, pageTurn = false) => {
            const request = ++shelfRequest;
            const previousPage = favoriteShelf.page;
            Object.assign(favoriteShelf, { page, loading: true, error: '' });
            try {
                const result = await favoriteApi('?page=' + page);
                if (request !== shelfRequest) return;
                Object.assign(favoriteShelf, result);
            } catch (err) {
                if (request === shelfRequest) favoriteShelf.error = err.message;
                return;
            } finally {
                if (request === shelfRequest) favoriteShelf.loading = false;
            }
            if (pageTurn && favoriteShelf.page !== previousPage && favoritesDialog.value?.open) {
                revealFavoritePage(favoriteShelf.page, 'favorites');
            }
        };
        const removeUnavailableFavorite = async id => {
            const token = userToken.value;
            try {
                await favoriteApi('/' + encodeURIComponent(id), 'DELETE');
                if (token === userToken.value && favoritesDialog.value?.open) await loadFavorites(favoriteShelf.page);
            } catch (err) {
                if (token === userToken.value) showToast(err.message, 'error');
            }
        };
        let favoriteOrigin = '';
        let favoriteReturn = null;
        const openFavorites = () => {
            favoriteReturn = null;
            favoriteOrigin = location.href;
            showUserMenu.value = false;
            favoritesDialog.value.showModal();
            loadFavorites();
        };
        // 只有从同一页的收藏打开详情才恢复对话框。手动重开收藏仍从第一页开始。
        const holdFavorites = id => {
            const dialog = favoritesDialog.value;
            if (!dialog?.open) return;
            const top = dialog.querySelector('.favorite-list')?.scrollTop ?? 0;
            favoriteReturn = { id, page: favoriteShelf.page, top, href: favoriteOrigin };
            dialog.close();
        };
        const restoreFavorites = async () => {
            const saved = favoriteReturn;
            if (!saved || saved.href !== location.href || !isLoggedIn.value ||
                selectedCard.value || selectedTemplate.value || showR18Modal.value) return;
            favoriteReturn = null;
            const dialog = favoritesDialog.value;
            dialog.showModal();
            await loadFavorites(saved.page);
            await nextTick();
            if (!dialog.open || saved.href !== location.href || favoriteShelf.page !== saved.page) return;
            const list = dialog.querySelector('.favorite-list');
            if (!list) return;
            list.scrollTop = saved.top;
            const link = Array.from(list.querySelectorAll('[data-favorite-id]'))
                .find(item => item.dataset.favoriteId === String(saved.id));
            link?.focus({ preventScroll: true });
        };
        const openFavoriteCard = async id => {
            holdFavorites(id);
            await openCardFromLink(id);
            await restoreFavorites();
        };
        const refreshFavorite = async () => {
            const request = ++favoriteRequest;
            const card = selectedCard.value;
            favoriteReady = false;
            favoriteActive.value = false;
            favoriteBusy.value = !!(userToken.value && card?.review_status === 'approved' && !isPrivateCard(card));
            if (!favoriteBusy.value) return;
            try {
                const data = await favoriteApi('/' + encodeURIComponent(card.id) + '/seen', 'POST', { reviewed_at: card.reviewed_at ?? null });
                if (request === favoriteRequest) { favoriteActive.value = data.favorite; favoriteReady = true; }
            } catch (err) {
                if (request === favoriteRequest) showToast(err.message, 'error');
            } finally {
                if (request === favoriteRequest) favoriteBusy.value = false;
            }
        };
        watch([() => selectedCard.value?.id, () => selectedCard.value?.reviewed_at,
            () => selectedCard.value?.review_status, () => isPrivateCard(selectedCard.value), userToken], refreshFavorite);
        watch(userToken, () => {
            ++shelfRequest;
            favoriteReturn = null;
            favoritesDialog.value?.close();
            favoriteShelf.items = [];
        });
        const toggleFavorite = async () => {
            if (!isLoggedIn.value) { userAuthMode.value = 'login'; showUserAuthModal.value = true; return; }
            if (favoriteBusy.value || !selectedCard.value || isPrivateCard(selectedCard.value)) return;
            if (!favoriteReady) { await refreshFavorite(); return; }
            const request = ++favoriteRequest;
            favoriteBusy.value = true;
            try {
                const id = selectedCard.value.id;
                const data = await favoriteApi('/' + encodeURIComponent(id), favoriteActive.value ? 'DELETE' : 'PUT');
                applyCardMetrics(id, data);
                if (request !== favoriteRequest) return;
                favoriteActive.value = data.favorite;
                showToast(data.favorite ? '已收藏，新版过审后会提醒你' : '已取消收藏', 'success');
            } catch (err) {
                if (request === favoriteRequest) { favoriteReady = false; showToast(err.message, 'error'); }
            } finally {
                if (request === favoriteRequest) favoriteBusy.value = false;
            }
        };
        const followBusy = ref(false);
        const isSelf = (userId) => Boolean(currentUser.value) && currentUser.value.id === Number(userId);
        const ownerReviewCard = computed(() => isSelf(selectedCard.value?.uploader_user_id) ? selectedCard.value.id : '');
        const approvalNotes = ref([]);
        const approvalNotesFailed = ref(false);
        const approvalNotesRetry = ref(0);
        const showEarlierNotes = ref(false);
        watch([ownerReviewCard, userToken, approvalNotesRetry], async ([id, token], _, onCleanup) => {
            approvalNotes.value = [];
            approvalNotesFailed.value = false;
            showEarlierNotes.value = false;
            if (!id || !token) return;
            const controller = new AbortController();
            onCleanup(() => controller.abort());
            try {
                const response = await fetch(API_BASE + '/api/cards/' + encodeURIComponent(id) + '/approval-notes', {
                    headers: userAuthHeaders(), cache: 'no-store', signal: controller.signal
                });
                if (!response.ok) throw new Error('Approval notes unavailable');
                const data = await response.json();
                if (!controller.signal.aborted) approvalNotes.value = data.notes;
            } catch {
                if (!controller.signal.aborted) approvalNotesFailed.value = true;
            }
        });

        const toggleFollow = async (authorId, following) => {
            if (!isLoggedIn.value) {
                showUserAuthModal.value = true;
                userAuthMode.value = 'login';
                return;
            }
            if (followBusy.value) return;
            followBusy.value = true;
            try {
                const resp = await fetch(`${API_BASE}/api/authors/${authorId}/follow`, { method: following ? 'DELETE' : 'POST', headers: userAuthHeaders() });
                const data = await resp.json().catch(() => ({}));
                if (!resp.ok) throw new Error(data.error || '操作失败');
                for (const item of [selectedCard.value, selectedTemplate.value]) {
                    if (item && item.uploader_user_id === authorId) {
                        Object.assign(item, { uploader_followed: data.following, uploader_follower_count: data.follower_count });
                    }
                }
                if (viewingAuthor.value?.id === authorId) {
                    Object.assign(viewingAuthor.value, { following: data.following, follower_count: data.follower_count });
                }
                // Pages kept for the "following" sort no longer match.
                cardPageCache.clear();
                uiTemplatePageCache.clear();
                showToast(data.following ? '已关注，TA 上新或更新角色卡时会邮件提醒你' : '已取消关注', 'success');
            } catch (err) {
                showToast(err.message || '操作失败', 'error');
            } finally {
                followBusy.value = false;
            }
        };
        const formatJoinDate = (value) => {
            const match = /^(\d{4})-(\d{2})/.exec(String(value || ''));
            return match ? `${match[1]} 年 ${Number(match[2])} 月加入` : '';
        };

        const fetchTemplateDetail = async (template) => {
            const headers = {};
            if (isAdmin.value) Object.assign(headers, adminAuthHeaders());
            else if (isLoggedIn.value) Object.assign(headers, userAuthHeaders());
            const resp = await fetch(API_BASE + '/api/ui-templates/' + template.id, { headers });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) throw new Error(data.error || '模板详情加载失败');
            return data;
        };

        const startEditTemplate = async (template) => {
            if (!template || (!isAdmin.value && !isTemplateOwnedByCurrentUser(template))) return;
            try {
                const detail = template.content ? template : await fetchTemplateDetail(template);
                editingTemplate.value = {
                    id: detail.id,
                    review_status: detail.review_status,
                    title: detail.title || '',
                    description: detail.description || '',
                    content: detail.content || '',
                    file_name: detail.file_name || 'ui-template.json',
                    mime_type: detail.mime_type || 'application/json',
                    file_changed: false
                };
                showTemplateEditModal.value = true;
            } catch (err) {
                showToast('编辑加载失败: ' + err.message, 'error');
            }
        };

        const handleEditTemplateFileSelect = (event) => {
            const file = event.target.files[0];
            if (!file || !editingTemplate.value) return;
            if (!isJsonTemplateFile(file)) {
                showToast('UI 模板只支持 .json 文件', 'warning');
                event.target.value = '';
                return;
            }
            const MAX_TEMPLATE_FILE_SIZE = 2 * 1024 * 1024;
            if (file.size > MAX_TEMPLATE_FILE_SIZE) {
                showToast(`模板文件不能超过 2MB，当前 ${(file.size / 1024 / 1024).toFixed(1)}MB`, 'error');
                event.target.value = '';
                return;
            }
            const reader = new FileReader();
            reader.onload = (e) => {
                const content = String(e.target.result || '');
                if (!parseJsonTemplateContent(content)) {
                    showToast('JSON 模板解析失败，请检查文件内容', 'error');
                    event.target.value = '';
                    return;
                }
                editingTemplate.value.content = content;
                editingTemplate.value.file_name = file.name;
                editingTemplate.value.mime_type = file.type || 'application/json';
                editingTemplate.value.file_changed = true;
            };
            reader.onerror = () => showToast('模板文件读取失败', 'error');
            reader.readAsText(file);
        };

        const confirmEditTemplate = async () => {
            if (!editingTemplate.value || isTemplateEditSaving.value) return;
            if (!editingTemplate.value.title.trim()) {
                showToast('模板名称不能为空', 'warning');
                return;
            }
            if (editingTemplate.value.file_changed && !String(editingTemplate.value.content || '').trim()) {
                showToast('模板内容不能为空', 'warning');
                return;
            }
            isTemplateEditSaving.value = true;
            try {
                const templateFileChanged = editingTemplate.value.file_changed === true;
                const headers = isAdmin.value ? adminAuthHeaders() : userAuthHeaders();
                const payload = {
                    title: editingTemplate.value.title,
                    description: editingTemplate.value.description
                };
                if (templateFileChanged) {
                    payload.content = editingTemplate.value.content;
                    payload.file_name = editingTemplate.value.file_name;
                    payload.mime_type = editingTemplate.value.mime_type;
                }
                const resp = await fetch(API_BASE + '/api/ui-templates/' + editingTemplate.value.id, {
                    method: 'PUT',
                    headers,
                    body: JSON.stringify(payload)
                });
                const data = await resp.json().catch(() => ({}));
                if (!resp.ok) throw new Error(data.error || '保存失败');
                if (data.template) {
                    const idx = uiTemplates.value.findIndex(item => item.id === data.template.id);
                    if (idx !== -1) uiTemplates.value[idx] = { ...uiTemplates.value[idx], ...data.template, content: undefined };
                    if (selectedTemplate.value && selectedTemplate.value.id === data.template.id) {
                        selectedTemplate.value = data.template;
                    }
                }
                showTemplateEditModal.value = false;
                editingTemplate.value = null;
                const backToReview = !isAdmin.value && data.template?.review_status === 'pending';
                showToast(backToReview ? '已提交修改，等待审核' : '模板已更新', 'success');
                fetchUiTemplates();
            } catch (err) {
                showToast('保存失败: ' + err.message, 'error');
            } finally {
                isTemplateEditSaving.value = false;
            }
        };

        const handleTemplateFileSelect = (event) => {
            const file = event.target.files[0];
            if (!file) return;
            if (!isJsonTemplateFile(file)) {
                showToast('UI 模板只支持 .json 文件', 'warning');
                event.target.value = '';
                return;
            }
            const MAX_TEMPLATE_FILE_SIZE = 2 * 1024 * 1024;
            if (file.size > MAX_TEMPLATE_FILE_SIZE) {
                showToast(`模板文件不能超过 2MB，当前 ${(file.size / 1024 / 1024).toFixed(1)}MB`, 'error');
                event.target.value = '';
                return;
            }

            const reader = new FileReader();
            reader.onload = (e) => {
                const content = String(e.target.result || '');
                if (!parseJsonTemplateContent(content)) {
                    showToast('JSON 模板解析失败，请检查文件内容', 'error');
                    event.target.value = '';
                    return;
                }
                uploadingTemplate.value = {
                    title: buildTemplateTitleFromFileName(file.name),
                    description: '',
                    file_name: file.name,
                    file_size: file.size,
                    mime_type: file.type || 'application/json',
                    content,
                    content_preview: content.slice(0, 900)
                };
            };
            reader.onerror = () => showToast('模板文件读取失败', 'error');
            reader.readAsText(file);
        };

        const latestLabel = computed(() => currentTab.value === 'all' && contentSection.value === 'all' ? '最新过审' : '最新上传');
        const submissionQuota = ref(null);
        const quotaError = ref(false);
        const pauseDate = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'medium' });
        const formatPauseEnd = ms => pauseDate.format(ms) + '（北京时间）';
        // 兼任审核员或同时登录管理端时，本人的作品仍按作者身份读稿、计额、送审。
        const canEditCard = card => !!card && (isSelf(card.uploader_user_id) || isAdmin.value);
        const editingCard = ref(null);
        const editingAsAuthor = computed(() => isSelf(editingCard.value?.uploader_user_id));
        const quotaToken = computed(() => {
            const authorFormOpen = showEditModal.value ? editingAsAuthor.value : showUploadModal.value && uploadSection.value !== 'uitemplates';
            return authorFormOpen && isLoggedIn.value ? userToken.value : '';
        });
        const quotaFull = computed(() => !!quotaToken.value && submissionQuota.value && submissionQuota.value.used >= submissionQuota.value.limit);
        const cardPauseNotice = computed(() => {
            const until = quotaToken.value && submissionQuota.value?.upload_paused_until;
            return until ? '角色卡投稿冷静期至 ' + formatPauseEnd(until) + '。到期后可提交新卡或重新送审。' : '';
        });
        let quotaRequest = 0;
        let quotaTimer;
        const setQuota = data => {
            clearTimeout(quotaTimer);
            submissionQuota.value = data;
            quotaError.value = false;
            const nextChange = Math.min(Date.parse(data.resets_at), data.upload_paused_until || Infinity, data.request_paused_until || Infinity);
            const untilReset = Math.max(1000, nextChange - Date.now() + 250);
            quotaTimer = setTimeout(refreshQuota, data.request?.status === 'pending' ? Math.min(30000, untilReset) : untilReset);
        };
        const refreshQuota = async () => {
            const request = ++quotaRequest;
            const token = quotaToken.value;
            clearTimeout(quotaTimer);
            quotaError.value = false;
            if (!token) return;
            const until = submissionQuota.value?.upload_paused_until;
            if (until && until <= Date.now()) {
                submissionQuota.value = { ...submissionQuota.value, upload_paused_until: null };
            }
            try {
                const response = await fetch(API_BASE + '/api/user/card-submission-quota', { headers: userAuthHeaders(), cache: 'no-store' });
                if (!response.ok) throw new Error();
                const data = await response.json();
                if (request === quotaRequest && token === quotaToken.value) setQuota(data);
            } catch {
                if (request !== quotaRequest || token !== quotaToken.value) return;
                quotaError.value = true;
            }
        };
        watch(quotaToken, () => {
            submissionQuota.value = null;
            refreshQuota();
        });
        const cardSubmissionError = async (response, token, fallback) => {
            const body = await response.json().catch(() => null);
            if (body?.quota && token && token === quotaToken.value) {
                ++quotaRequest;
                setQuota(body.quota);
                if (cardPauseNotice.value) return cardPauseNotice.value;
            }
            if (response.status === 413) return body?.error || '提交内容超过服务器大小上限（HTTP 413）';
            return body?.error || fallback;
        };
        const requestCount = ref(null), requestReason = ref(''), requestBusy = ref(false);
        watch(userToken, () => { requestCount.value = null; requestReason.value = ''; });
        const submitQuotaRequest = async () => {
            if (requestBusy.value) return;
            requestBusy.value = true;
            try {
                const resp = await fetch(API_BASE + '/api/user/submission-requests', {
                    method: 'POST', headers: userAuthHeaders(),
                    body: JSON.stringify({ requested: requestCount.value, reason: requestReason.value })
                });
                const data = await resp.json();
                if (!resp.ok) throw new Error(data.error || '提交失败');
                requestReason.value = ''; requestCount.value = null;
                showToast('补档申请已提交', 'success');
            } catch (err) { showToast(err.message || '提交失败', 'error'); }
            finally { requestBusy.value = false; refreshQuota(); }
        };
        const rejectionHistory = ref(null);
        const cardHolds = ref(null);
        const previewTimeouts = ref(null);
        const submissionPauses = ref(null);
        const archiveInbox = ref(null);
        const openReviewInbox = async (type) => {
            if (!canModerate.value) return;
            StudioShell.studio.modTab = type;
            // 队列内看补档等记录时保留当前作品类型和页码，不在后台切换到角色卡。
            if (!isReviewQueue.value) openMine(false);
            else showUserMenu.value = false;
            await nextTick();
            if (!isReviewQueue.value || StudioShell.studio.modTab !== type) return;
            const inbox = type === 'card-holds' ? cardHolds.value?.$el
                : type === 'preview-timeouts' ? previewTimeouts.value?.$el
                : type === 'pauses' ? submissionPauses.value?.$el
                : type === 'rejections' ? rejectionHistory.value?.$el : archiveInbox.value;
            if (inbox) {
                inbox.open = true;
                inbox.querySelector('summary').focus({ preventScroll: true });
                inbox.scrollIntoView({ block: 'start' });
            }
        };
        const openQuotaInbox = () => openReviewInbox('archives');
        const requestedInbox = !StudioShell.studio.embedded && new URLSearchParams(location.search).get('review');
        if (['archives', 'rejections', 'pauses', 'preview-timeouts', 'card-holds'].includes(requestedInbox)) {
            const stop = watch(canModerate, allowed => { if (allowed) { stop(); openReviewInbox(requestedInbox); } });
        }
        const quotaInbox = ref([]), inboxError = ref(''), inboxLoading = ref(false);
        const inboxActor = computed(() => {
            if (!isReviewQueue.value || !canModerate.value || StudioShell.studio.modTab !== 'archives') return null;
            return isAdmin.value ? 'admin' : currentUser.value?.id;
        });
        let inboxRequest;
        const loadQuotaInbox = async () => {
            if (!inboxActor.value || inboxLoading.value) return;
            const request = inboxRequest = new AbortController();
            quotaInbox.value = [];
            inboxLoading.value = true; inboxError.value = '';
            try {
                const resp = await fetch(API_BASE + '/api/moderation/submission-requests', {
                    headers: moderationAuthHeaders(), cache: 'no-store', signal: request.signal
                });
                const rows = await resp.json();
                if (!resp.ok) throw new Error(rows.error || '读取失败');
                if (request === inboxRequest) quotaInbox.value = rows.map(row => ({ ...row, amount: row.requested, busy: false }));
            } catch (err) { if (request === inboxRequest) inboxError.value = err.message || '读取失败'; }
            finally { if (request === inboxRequest) inboxLoading.value = false; }
        };
        const cancelQuotaInbox = () => {
            inboxRequest?.abort();
            inboxRequest = null;
            quotaInbox.value = []; inboxError.value = ''; inboxLoading.value = false;
        };
        watch(inboxActor, actor => {
            cancelQuotaInbox();
            if (actor) loadQuotaInbox();
        });
        onUnmounted(cancelQuotaInbox);
        const reviewQuotaRequest = async (row, status) => {
            const actor = inboxActor.value;
            if (!actor || actor === row.user_id || row.busy || !quotaInbox.value.includes(row)) return;
            const decision = status === 'rejected' ? await askForRejection('request', row.username) : {};
            if (!decision || actor !== inboxActor.value || row.busy || !quotaInbox.value.includes(row)) return;
            row.busy = true;
            try {
                const resp = await fetch(API_BASE + '/api/moderation/submission-requests/' + row.id, {
                    method: 'PUT', headers: moderationAuthHeaders(),
                    body: JSON.stringify({ status, granted: row.amount, reply: decision.reason, pause_hours: decision.pause_hours })
                });
                const data = await resp.json();
                if (!resp.ok) throw new Error(data.error || '审核失败');
                showToast(status === 'approved' ? '已发放补档名额' : '申请已退回', 'success');
            } catch (err) { showToast(err.message || '审核失败', 'error'); }
            finally {
                row.busy = false;
                if (actor === inboxActor.value) {
                    // 多件操作接连完成时，先前启动的刷新可能还包含刚处理的记录。
                    if (inboxLoading.value) cancelQuotaInbox();
                    loadQuotaInbox();
                }
            }
        };
        const certificationEndpoint = API_BASE + '/api/user/author-certification';
        const closeUpload = () => {
            if (rulesPanel.value?.editing) return rulesPanel.value.cancelEdit();
            showUploadModal.value = false;
        };
        const continueUpload = () => {
            if (cardPauseNotice.value) return;
            // 无收益区的须知写在页面里，不用等收益区那份审核标准加载。
            const waiting = uploadPlace.zone !== 'free' && (!authorRules.state.ready
                || (showUploadModal.value && uploadStep.value === 'rules' && !rulesPanel.value?.ready));
            if (waiting) return;
            if (!isLoggedIn.value && !isAdmin.value) {
                resumeCardAfterLogin = true;
                closeUpload();
                userAuthMode.value = 'login';
                showUserAuthModal.value = true;
                return;
            }
            uploadStep.value = needsCertification.value ? 'quiz' : 'file';
        };
        const finishCertification = () => {
            if (!showUploadModal.value || uploadStep.value !== 'quiz' || !currentUser.value) return;
            currentUser.value = { ...currentUser.value, is_certified_author: true };
        };
        const handleUploadClick = (event, section = contentSection.value) => {
            if (showUploadModal.value) return;
            uploadOrigin = event?.currentTarget || document.activeElement;
            uploadSection.value = section;
            if (uploadSection.value === 'uitemplates') {
                if (!isLoggedIn.value && !isAdmin.value) {
                    // 顶栏和空列表也要像创作中心入口一样，登录后续开模板表单。
                    return StudioShell.studio.go('template-upload');
                }
                uploadingTemplate.value = null;
                uploadStep.value = 'file';
            } else {
                uploadingCard.value = null;
                uploadStep.value = 'zone';
                Object.assign(uploadPlace, UploadZone.last(currentUser.value?.id || 'admin'));
            }
            showUploadModal.value = true;
        };
        const uploadOrder = ['zone', 'rules', 'quiz', 'file'];
        watch([showUploadModal, uploadStep], async ([open, step], [wasOpen, before]) => {
            if (open) {
                // 还在选区时就把审核标准取回来，点下一步不用等。
                if (step === 'zone') import('/author-upload-rules.js').catch(() => {});
                await nextTick();
                const dialog = uploadDialog.value;
                if (!dialog) return;
                if (!dialog.open) dialog.showModal();
                const body = dialog.querySelector('.custom-scrollbar');
                body.scrollTop = 0;
                if (wasOpen && step !== before) StudioShell.glide(body, uploadOrder.indexOf(step) < uploadOrder.indexOf(before) ? 'back' : 'forward');
                uploadTitle.value?.focus({ preventScroll: true });
            } else if (wasOpen && !resumeCardAfterLogin) {
                await nextTick();
                if (uploadOrigin?.isConnected) uploadOrigin.focus({ preventScroll: true });
            }
        });
        watch([showUserAuthModal, showEmailBindModal, isLoggedIn], ([auth, bind, loggedIn]) => {
            if (!resumeCardAfterLogin || auth || bind) return;
            resumeCardAfterLogin = false;
            if (loggedIn && uploadSection.value !== 'uitemplates') {
                continueUpload();
                showUploadModal.value = true;
            } else if (uploadOrigin?.isConnected) uploadOrigin.focus({ preventScroll: true });
        });

        const confirmTemplateUpload = async () => {
            if (!uploadingTemplate.value || isUploadingTemplate.value) return;
            if (!uploadingTemplate.value.title.trim()) {
                showToast('模板名称不能为空', 'warning');
                return;
            }
            // 模板和角色卡共用每周投稿名额；管理员上传不占名额。
            if (!isAdmin.value && quotaFull.value) {
                showToast('本周投稿名额已满（角色卡和 UI 模板合计），可申请补档或下周再传', 'warning');
                return;
            }
            isUploadingTemplate.value = true;
            try {
                const headers = isLoggedIn.value ? userAuthHeaders() : adminAuthHeaders();
                const resp = await fetch(API_BASE + '/api/ui-templates', {
                    method: 'POST',
                    headers,
                    body: JSON.stringify({
                        title: uploadingTemplate.value.title,
                        description: uploadingTemplate.value.description,
                        file_name: uploadingTemplate.value.file_name,
                        mime_type: uploadingTemplate.value.mime_type,
                        content: uploadingTemplate.value.content
                    })
                });
                const data = await resp.json().catch(() => ({}));
                if (!resp.ok) throw new Error(data.error || '上传失败');

                if (Array.isArray(data) && data[0]) {
                    uiTemplates.value.unshift(data[0]);
                }
                refreshQuota();
                showToast(data?.some?.(item => item.pending_review) ? '上传成功，已进入管理员审核队列' : 'UI 模板发布成功', 'success');
                showUploadModal.value = false;
                uploadingTemplate.value = null;
                // 审核身份的 mine=1 表示待审队列，不能把它当作本人模板。
                const destination = canModerate.value ? 'templates' : 'mytemplates';
                if (StudioShell.studio.embedded) return StudioShell.finishEmbedded(destination);
                const refresh = StudioShell.studio.page === destination;
                StudioShell.studio.go(destination);
                if (refresh) fetchUiTemplates();
            } catch (err) {
                showToast('上传失败: ' + err.message, 'error');
            } finally {
                isUploadingTemplate.value = false;
            }
        };

        const getDownloadFileName = (disposition, fallback) => {
            const header = String(disposition || '');
            const encoded = header.match(/filename\*=UTF-8''([^;]+)/i);
            if (encoded) {
                try { return decodeURIComponent(encoded[1]); } catch (e) {}
            }
            const quoted = header.match(/filename="([^"]+)"/i);
            return quoted ? quoted[1] : fallback;
        };

        const triggerDirectDownload = (url, fallbackName) => {
            const a = document.createElement('a');
            a.href = url;
            if (fallbackName) a.download = fallbackName;
            a.rel = 'noopener';
            a.style.display = 'none';
            document.body.appendChild(a);
            a.click();
            a.remove();
        };

        const saveDownloadBlob = (blob, fileName) => {
            const objectUrl = URL.createObjectURL(blob);
            try {
                triggerDirectDownload(objectUrl, fileName);
            } finally {
                setTimeout(() => URL.revokeObjectURL(objectUrl), 3000);
            }
        };

        const fetchAndSaveDownload = async (url, headers, fallbackName) => {
            const resp = await fetch(API_BASE + url, { headers });
            if (!resp.ok) {
                const data = await resp.json().catch(() => ({}));
                throw new Error(data.error || '下载文件失败');
            }
            const blob = await resp.blob();
            saveDownloadBlob(blob, getDownloadFileName(resp.headers.get('Content-Disposition'), fallbackName));
        };

        const downloadTemplate = async (template) => {
            if (!template) return;
            const isOwner = isTemplateOwnedByCurrentUser(template);
            if (!canModerate.value && !isOwner && !isLoggedIn.value) {
                showUserAuthModal.value = true;
                userAuthMode.value = 'login';
                showToast('请先登录后再下载', 'warning', 4000);
                return;
            }
            if (!canModerate.value && !isOwner && !template.already_downloaded && downloadCredits.value <= 0) {
                showToast('下载次数不足！评论可获得更多下载次数', 'warning', 4000);
                return;
            }

            try {
                const headers = {};
                if (isAdmin.value) Object.assign(headers, adminAuthHeaders());
                else if (isLoggedIn.value) Object.assign(headers, userAuthHeaders());
                const resp = await fetch(API_BASE + '/api/ui-templates/' + template.id + '/download', {
                    method: 'POST',
                    headers
                });
                const data = await resp.json().catch(() => ({}));
                if (!resp.ok) {
                    throw new Error(data.error || '下载失败');
                }
                if (!data.download_url) {
                    throw new Error('下载链接生成失败');
                }
                const fallbackName = template.file_name || `${template.title || 'ui-template'}.ui`;
                const needsAuthDownload = isAdmin.value || canModerate.value || isTemplateOwnedByCurrentUser(template) || String(template.review_status || 'approved') !== 'approved';
                if (needsAuthDownload) {
                    await fetchAndSaveDownload(data.download_url, headers, fallbackName);
                } else {
                    triggerDirectDownload(data.download_url, fallbackName);
                }

                if (data.download_counted && !isOwner && !canModerate.value) {
                    const nextDownloads = data.downloads_count ?? ((template.downloads_count || 0) + 1);
                    template.downloads_count = nextDownloads;
                    const listTemplate = uiTemplates.value.find(item => item.id === template.id);
                    if (listTemplate && listTemplate !== template) {
                        listTemplate.downloads_count = nextDownloads;
                    }
                    if (selectedTemplate.value && selectedTemplate.value.id === template.id) {
                        selectedTemplate.value.downloads_count = nextDownloads;
                    }
                }
                if (data.new_credits !== undefined && currentUser.value) {
                    currentUser.value = { ...currentUser.value, download_credits: data.new_credits };
                }
                if (isLoggedIn.value) template.already_downloaded = true;
                showToast('模板下载已开始', 'success');
            } catch (err) {
                showToast('下载失败: ' + err.message, 'error');
            }
        };

        const reviewTemplate = async (template, status) => {
            if (!canModerate.value || !template) return;
            let reason = '';
            if (status === 'rejected') {
                // 和角色卡一样用站内的退回对话框，不再弹浏览器自带的输入框。
                const decision = await askTemplateRejection(template.title || template.name || '');
                if (!decision) return;
                reason = decision.reason;
            }
            try {
                const resp = await fetch(API_BASE + '/api/admin/ui-templates/' + template.id + '/review', {
                    method: 'PUT',
                    headers: moderationAuthHeaders(),
                    body: JSON.stringify({ status, reason })
                });
                const data = await resp.json().catch(() => ({}));
                if (!resp.ok) throw new Error(data.error || '审核失败');
                if (data.template) {
                    const idx = uiTemplates.value.findIndex(item => item.id === template.id);
                    if (idx !== -1) uiTemplates.value[idx] = { ...uiTemplates.value[idx], ...data.template };
                }
                showToast(StudioShell.studio?.reviewed?.(status, 'template') || (status === 'approved' ? '已通过模板审核' : '已退回该模板'), status === 'approved' ? 'success' : 'warning');
                if (contentSection.value === 'uitemplates') fetchUiTemplates({ page: currentPage.value, force: true });
            } catch (err) {
                showToast(err.message || '审核失败', 'error');
            }
        };

        const deleteTemplate = async (template) => {
            if (!template || !confirm(`确定要删除模板 "${template.title}" 吗？此操作无法撤销。`)) return;
            try {
                const headers = isAdmin.value ? adminAuthHeaders() : userAuthHeaders();
                const resp = await fetch(API_BASE + '/api/ui-templates/' + template.id, {
                    method: 'DELETE',
                    headers
                });
                const data = await resp.json().catch(() => ({}));
                if (!resp.ok) throw new Error(data.error || '删除失败');
                showToast('模板已删除', 'success');
                if (selectedTemplate.value?.id === template.id) closeTemplateDetail();
                uiTemplatePageCache.clear();
                const active = contentSection.value === 'uitemplates';
                if (active) fetchUiTemplates({ page: currentPage.value, force: true });
                if ((!active || !isReviewQueue.value) && template.review_status === 'pending') {
                    StudioShell.requestReviewCount('templates');
                }
            } catch (err) {
                showToast('删除失败: ' + err.message, 'error');
            }
        };

        const cardSubmissionRequest = (card, headers) => {
            const metadata = { name: card.name, description: card.description, creator_notes: card.creator_notes };
            if (card.card_version) metadata.card_version = card.card_version;
            if (card.reupload_replace !== undefined) metadata.reupload_replace = card.reupload_replace;
            // 编辑时没动过的分区不传，免得把作品挪错地方。
            for (const key of ['zone', 'audience']) if (card[key] && card[key] !== card['saved_' + key]) metadata[key] = card[key];
            if (/^(data:|https?:\/\/)/i.test(card.avatar_url || '')) metadata.avatar_url = card.avatar_url;

            if (card.png) {
                const body = new FormData();
                body.append('metadata', JSON.stringify(metadata));
                body.append('card_png', card.png);
                const formHeaders = new Headers(headers);
                formHeaders.delete('Content-Type'); // The browser adds the multipart boundary.
                return { headers: formHeaders, body };
            }
            if (card.full_data != null) metadata.data = card.full_data;
            return { headers, body: JSON.stringify(metadata) };
        };
        const confirmUpload = async () => {
            if (!uploadingCard.value || isUploading.value || uploadStep.value !== 'file' || needsCertification.value || cardPauseNotice.value || quotaFull.value) return;
            const free = uploadPlace.zone === 'free';
            const token = quotaToken.value;
            isUploading.value = true;
            try {
                const headers = isLoggedIn.value ? userAuthHeaders() : (isAdmin.value ? adminAuthHeaders() : { 'Content-Type': 'application/json' });
                const resp = await fetch(API_BASE + '/api/cards', {
                    method: 'POST',
                    ...cardSubmissionRequest({ ...uploadingCard.value, ...uploadPlace }, headers)
                });
                if (!resp.ok) throw new Error(await cardSubmissionError(resp, token, '上传失败'));
                UploadZone.remember(currentUser.value?.id || 'admin', uploadPlace);
                const data = await resp.json();
                if (token && token !== userToken.value) return;

                if (data && data.length > 0) {
                    saveMyCardId(data[0].id);
                }

                // Award upload credits
                const creditInfo = data?.find(d => d.new_credits !== undefined);
                if (creditInfo && currentUser.value) {
                    currentUser.value = { ...currentUser.value, download_credits: creditInfo.new_credits };
                    showToast('发布成功！获得 3 次下载机会 🎉', 'success');
                } else if (data?.some(d => d.pending_review)) {
                    showToast(free ? (data.some(d => d.has_words) ? '有几个词要审核员看一眼，' : '') + '已送去快审，没问题就上架！占用 1 个本周名额。' : '已送审，本次占用 1 个新卡名额。', 'success', 4000);
                } else if (free) {
                    showToast('检查通过，已经在无收益区上架啦！', 'success', 4000);
                } else {
                    showToast('发布成功！感谢您的无私奉献！', 'success');
                }
                showUploadModal.value = false;
                uploadingCard.value = null;

                // Land on the author's own works, also for moderators who submit cards.
                if (StudioShell.studio.embedded) return StudioShell.finishEmbedded('mine');
                const onMine = viewingOwnCards.value && contentSection.value === 'all';
                StudioShell.studio.go(isLoggedIn.value ? 'mine' : 'reviews');
                if (onMine) fetchCards();
            } catch (err) {
                if (token && token !== userToken.value) return;
                showToast('上传失败: ' + err.message, 'error');
            } finally {
                isUploading.value = false;
            }
        };


        const toggleFeatured = async (card) => {
            if (!isAdmin.value || isPrivateCard(card) || card?.review_status === 'unreviewed') return;
            try {
                const resp = await fetch(API_BASE + '/api/cards/' + card.id + '/feature', {
                    method: 'PUT',
                    headers: adminAuthHeaders()
                });
                if (!resp.ok) {
                    const errData = await resp.json().catch(() => null);
                    throw new Error(errData?.error || '操作失败');
                }
                const result = await resp.json();
                for (const list of [cards.value, editionRanked.value]) {
                    const item = list.find(item => item.id === card.id);
                    if (item) item.is_featured = result.is_featured;
                }
                front.refresh();
                // Update selected card if viewing detail
                if (selectedCard.value && selectedCard.value.id === card.id) {
                    selectedCard.value = { ...selectedCard.value, is_featured: result.is_featured };
                }
                showToast(result.is_featured ? '已设为精选' : '已取消精选', 'success');
                cardPageCache.clear();
                if (cardSort.value === 'featured') fetchCards();
            } catch (err) {
                showToast('精选操作失败: ' + err.message, 'error');
            }
        };

        const toggleTemplateFeatured = async (template) => {
            if (!isAdmin.value || !template) return;
            try {
                const resp = await fetch(API_BASE + '/api/ui-templates/' + template.id + '/feature', {
                    method: 'PUT',
                    headers: adminAuthHeaders()
                });
                if (!resp.ok) {
                    const errData = await resp.json().catch(() => null);
                    throw new Error(errData?.error || '操作失败');
                }
                const result = await resp.json();
                const idx = uiTemplates.value.findIndex(item => item.id === template.id);
                if (idx !== -1) {
                    uiTemplates.value[idx] = { ...uiTemplates.value[idx], is_featured: result.is_featured };
                }
                if (selectedTemplate.value && selectedTemplate.value.id === template.id) {
                    selectedTemplate.value = { ...selectedTemplate.value, is_featured: result.is_featured };
                }
                showToast(result.is_featured ? '已设为精选模板' : '已取消精选模板', 'success');
                uiTemplatePageCache.clear();
                if (cardSort.value === 'featured') fetchUiTemplates();
            } catch (err) {
                showToast('精选模板失败: ' + err.message, 'error');
            }
        };

        const reviewCard = async (card, status, withNote = false) => {
            const awaiting = card?.review_status === 'pending' || card?.pending_revision?.status === 'pending';
            if (!canModerate.value || !awaiting || card.moderation_state || isSelf(card.uploader_user_id)) return;
            const version = card.card_version;
            if (!version) {
                showToast('送审内容需要重新读取，请刷新后再审核', 'warning');
                return;
            }
            const decision = await cardReviewDecision(status, card.name, withNote);
            if (!decision) return;
            try {
                const resp = await fetch(API_BASE + '/api/admin/cards/' + card.id + '/review', {
                    method: 'PUT',
                    headers: moderationAuthHeaders(),
                    body: JSON.stringify({ status, ...decision, card_version: version })
                });
                const data = await resp.json().catch(() => ({}));
                if (resp.status === 409) {
                    if (selectedCard.value?.id === card.id) closeSelectedCard();
                    refreshVisibilityLists();
                }
                if (!resp.ok) throw new Error(data.error || '审核失败');

                if (data.card) {
                    const idx = cards.value.findIndex(c => c.id === card.id);
                    if (idx !== -1) cards.value[idx] = prepareCard({ ...cards.value[idx], ...data.card });
                    // A decision made inside the detail view updates that view too.
                    if (selectedCard.value?.id === card.id) selectedCard.value = prepareCard({ ...selectedCard.value, ...data.card });
                }
                rejectionHistory.value?.refresh();
                showToast(StudioShell.studio?.reviewed?.(status, card.free_zone ? 'free' : 'card') || (status === 'approved' ? '已通过审核' : '已退回该作品'), status === 'approved' ? 'success' : 'warning');
                front.refresh();
                if (contentSection.value !== 'uitemplates') fetchCards({ page: currentPage.value, force: true });
            } catch (err) {
                showToast(err.message || '审核失败', 'error');
            }
        };

        const visibilityDialog = ref(null), visibilityTarget = ref(null), visibilityBusy = ref(false);
        const visibilityReason = ref(''), visibilityError = ref('');
        const visibilityReasonLength = computed(() => Array.from(visibilityReason.value.trim()).length);
        const openVisibility = async (card, action) => {
            if (!card || visibilityTarget.value || visibilityBusy.value) return;
            if (!isPublishedCard(card) && !(action === 'show' && card.author_hidden)) return;
            const isOwner = isSelf(card.uploader_user_id);
            if (action === 'hide' || action === 'show') {
                if (!isOwner || !userToken.value || Boolean(card.author_hidden) !== (action === 'show')) return;
            } else {
                if (!canModerate.value || isOwner || selectedCard.value !== card ||
                    selectedCardDetailLoading.value || selectedCardDetailError.value) return;
                if (action === 'hold' && card.moderation_state === 'needs_changes') return;
                if (action === 'restore' && !card.moderation_state) return;
                if (card.moderation_state && !card.visibility_version) {
                    showToast('请重新打开作品，查看最新版本。', 'warning');
                    return;
                }
            }
            const titles = { hide: '隐藏作品', show: '取消隐藏',
                hold: card.moderation_state ? '要求再次修改' : '下架并通知作者',
                restore: card.moderation_state === 'revised' ? '复核通过' : '撤销下架' };
            // Keep the version the reviewer actually saw, even if an update arrives during confirmation.
            const { id, name, review_status, author_hidden, moderation_state, visibility_version } = card;
            visibilityTarget.value = { id, name, review_status, author_hidden, moderation_state, visibility_version, action, title: titles[action] };
            visibilityReason.value = visibilityError.value = '';
            await nextTick();
            if (visibilityTarget.value) visibilityDialog.value.showModal();
        };

        const refreshVisibilityLists = () => {
            cardPageCache.clear();
            front.refresh();
            cardHolds.value?.refresh();
            if (contentSection.value !== 'uitemplates') fetchCards({ page: currentPage.value, force: true });
        };

        const confirmVisibility = async () => {
            const target = visibilityTarget.value;
            if (!target || visibilityBusy.value) return;
            const { id, action, visibility_version, moderation_state } = target;
            const authorAction = action === 'hide' || action === 'show';
            const reason = visibilityReason.value.trim();
            if (action === 'hold' && (!reason || visibilityReasonLength.value > 2000)) return;
            const path = (authorAction ? '/api/cards/' : '/api/moderation/cards/') + encodeURIComponent(id)
                + (authorAction ? '/visibility' : '/hold');
            const body = authorAction ? { hidden: action === 'hide' } : { action };
            if (action === 'hold') body.reason = reason;
            if (!authorAction && moderation_state) body.visibility_version = visibility_version;
            visibilityBusy.value = true;
            visibilityError.value = '';
            try {
                const response = await fetch(API_BASE + path, {
                    method: 'PUT', headers: authorAction ? userAuthHeaders() : moderationAuthHeaders(), body: JSON.stringify(body)
                });
                const data = await response.json().catch(() => ({}));
                if (target !== visibilityTarget.value) return;
                if (response.status === 409 || response.status === 404) {
                    visibilityDialog.value.close();
                    refreshVisibilityLists();
                    if (selectedCard.value?.id === id) {
                        if (response.status === 404) closeSelectedCard();
                        else openCardFromLink(id);
                    }
                    showToast(response.status === 404 ? '作品不存在或已无法查看。' : '作品状态有变化，请查看最新版本后再操作。', 'warning');
                    return;
                }
                if (!response.ok || !data.card) throw Error(data.error || '操作失败，请重试。');
                const card = data.card;
                if (selectedCard.value?.id === id) Object.assign(selectedCard.value, card);
                if (currentTab.value === 'mine') {
                    const mine = cards.value.find(item => item.id === id);
                    if (mine) Object.assign(mine, card);
                } else if (isPrivateCard(card)) {
                    cards.value = cards.value.filter(item => item.id !== id);
                }
                visibilityDialog.value.close();
                refreshVisibilityLists();
                const message = {
                    hide: '作品已隐藏。',
                    show: card.moderation_state ? '已取消隐藏，作品仍未解除下架。'
                        : !isPublishedCard(card) ? '已取消隐藏，作品通过审核后才会公开。' : '已取消隐藏，作品已公开。',
                    hold: '已通知作者修改，作品暂不公开。',
                    restore: card.author_hidden ? '已解除下架，作品仍由作者隐藏。' : '已解除下架，作品已在原分区公开。'
                };
                showToast(message[action], 'success');
            } catch (error) {
                if (target === visibilityTarget.value) visibilityError.value = error.name === 'Error' ? error.message : '保存失败，请重试。';
            } finally {
                visibilityBusy.value = false;
            }
        };
        watch([userToken, isAdmin, () => currentUser.value?.id], ([token, admin, id], [oldToken, oldAdmin, oldId]) => {
            if (token === oldToken && admin === oldAdmin && !oldId) return;
            visibilityTarget.value = null;
            visibilityDialog.value?.close();
            if (selectedCard.value) closeSelectedCard();
        });

        const deleteDialog = ref(null), deleteTarget = ref(null), deleteBusy = ref(false), deleteError = ref('');
        const deleteCard = async (card) => {
            if (!card || deleteTarget.value) return;
            deleteTarget.value = card;
            deleteError.value = '';
            await nextTick();
            deleteDialog.value.showModal();
        };
        const confirmDeleteCard = async () => {
            const card = deleteTarget.value;
            if (!card || deleteBusy.value) return;
            deleteBusy.value = true;
            deleteError.value = '';
            try {
                const headers = isAdmin.value ? adminAuthHeaders() : userAuthHeaders();
                const resp = await fetch(API_BASE + '/api/cards/' + card.id, {
                    method: 'DELETE',
                    headers
                });
                const data = await resp.json();

                if (!resp.ok) throw new Error(data.error || '删除失败');

                // Treat an empty payload as a failed delete operation.
                if (!data || data.length === 0) {
                    throw new Error('删除失败');
                }

                // Remove from myUploadedIds and deduct credits
                if (myUploadedIds.value.includes(card.id)) {
                    myUploadedIds.value = myUploadedIds.value.filter(id => id !== card.id);
                    safeStorage.setItem('my_uploaded_ids', JSON.stringify(myUploadedIds.value));
                }
                deleteDialog.value.close();
                if (selectedCard.value?.id === card.id) closeSelectedCard();
                showToast('删除成功', 'success');
                refreshVisibilityLists();
                if (card.moderation_state) loadNotifications();
                refreshUserCredits();
            } catch (err) {
                deleteError.value = err.message || '删除失败，请重试';
            } finally { deleteBusy.value = false; }
        };

        const getCharacterDisplayName = (content = {}) => content.name || content.char_name || 'Character';

        const applyDisplayMacros = (text, content = {}) => {
            if (!text) return '';
            return text.replace(/\{\{char\}\}/gi, getCharacterDisplayName(content));
        };

        const renderUiTemplateSource = UiTemplatePreview.renderPreview;

        const buildStandaloneUiTemplatePreviewItems = (template) => {
            if (!template) return [];
            const content = String(template.content || '');
            const fileExt = String(template.file_ext || template.file_name?.split('.').pop() || '').toLowerCase();
            const baseOptions = {
                fallbackName: template.title || 'UI模板',
                idPrefix: `standalone-ui-${template.id || 'preview'}`
            };
            if (!content.trim()) {
                return UiTemplatePreview.extractItems([{ htmlTemplate: buildUiTemplateEmptyMarkup('这个模板暂时没有可预览内容') }], baseOptions);
            }
            const cleanedContent = stripTemplateCodeFence(content);
            if (fileExt === 'json' || cleanedContent.trim().startsWith('{') || cleanedContent.trim().startsWith('[')) {
                try {
                    const parsed = JSON.parse(cleanedContent);
                    const items = UiTemplatePreview.extractItems([parsed], baseOptions);
                    if (items.length) return items;
                    // Some plaza uploads wrap templates inside a card or its extensions.
                    for (const wrapper of [parsed?.data, parsed?.extensions, parsed?.data?.extensions]) {
                        if (!wrapper) continue;
                        const nested = UiTemplatePreview.extractItems([wrapper], {
                            ...baseOptions,
                            fallbackVariables: UiTemplatePreview.initialState(wrapper)
                        });
                        if (nested.length) return nested;
                    }
                    return UiTemplatePreview.extractItems([{ htmlTemplate: buildUiTemplateEmptyMarkup('这个 JSON 模板没有找到可直接预览的 HTML UI') }], baseOptions);
                } catch (e) {
                    return UiTemplatePreview.extractItems([{ htmlTemplate: buildUiTemplateEmptyMarkup('JSON 模板解析失败，无法生成预览') }], baseOptions);
                }
            }
            if (fileExt === 'css') {
                return UiTemplatePreview.extractItems([{ htmlTemplate: buildTemplateCssPreviewMarkup(cleanedContent) }], baseOptions);
            }
            if (/<html[\s>]|<!doctype/i.test(cleanedContent) || /<[a-z][\s\S]*>/i.test(cleanedContent)) {
                return UiTemplatePreview.extractItems([{ htmlTemplate: cleanedContent }], baseOptions);
            }
            return UiTemplatePreview.extractItems([{ htmlTemplate: buildUiTemplateEmptyMarkup('该模板文件不是可直接渲染的 HTML UI') }], baseOptions);
        };

        const uiTemplateRenderCache = new WeakMap();
        const renderUiTemplatePreview = (template) => {
            if (template && uiTemplateRenderCache.has(template)) return uiTemplateRenderCache.get(template);
            const html = renderUiTemplateSource(template);
            const rendered = html ? createIframe(html, UiTemplatePreview.frameStyle).outerHTML : '';
            if (template && typeof template === 'object') uiTemplateRenderCache.set(template, rendered);
            return rendered;
        };

        const selectedTemplatePreviewItems = computed(() => buildStandaloneUiTemplatePreviewItems(selectedTemplate.value));

        const buildPreviewCardModel = (card, dataOverride) => {
            if (!dataOverride && card?._display?.detail_ready) {
                return {
                    ...card,
                    _display: {
                        personality: card._display.personality || '',
                        first_mes: card._display.first_mes?.trim() || '',
                        description: card._display.description || card.description || '',
                        uiTemplates: UiTemplatePreview.forCardPreview(card._display.uiTemplates),
                        name: card._display.name || card.name || ''
                    }
                };
            }
            const raw = dataOverride || card.data || {};
            const content = raw.data || raw;
            const sourceDescription = card.description || content.description || content.char_persona || '';
            const processedDescription = applyDisplayMacros(sourceDescription, content);
            const processedPersonality = applyDisplayMacros(content.personality || '', content);
            const processedFirstMes = CardOpeningPreview.render(raw);
            const uiTemplates = UiTemplatePreview.forCardPreview(UiTemplatePreview.extractEmbedded(raw));
            return {
                ...card,
                data: dataOverride || card.data,
                _display: {
                    personality: processedPersonality,
                    first_mes: processedFirstMes.trim(),
                    description: processedDescription,
                    uiTemplates,
                    name: card.name || content.name || content.char_name || ''
                }
            };
        };

        const previewCard = async (card, source, verified = false) => {
            if (!canBrowseR18.value && isR18Card(card)) return;
            discoveryHistory.open(card);
            personalityExpanded.value = false;
            stopPreviewOpening();
            const requestId = previewOpenRequestId;
            if (!selectedCard.value) {
                cardOpener = source?.matches('a[href]:not([tabindex="-1"])') ? source
                    : source?.closest('.content-card, li')?.querySelector('h3 a[href], .update-title') || document.activeElement;
            }
            const tile = source?.closest('.content-card, li')?.querySelector('img');
            detailCover.tile = tile?.complete && tile.naturalWidth && !tile.dataset.fallback ? tile.currentSrc : '';
            detailCover.failed = false;

            // A cached listing is not proof that this viewer still has access.
            const lightweightPreview = buildPreviewCardModel(verified ? card : { ...card, data: undefined, _display: undefined });
            selectedCard.value = lightweightPreview;
            selectedCardDetailError.value = '';
            selectedCardDetailCardId.value = card.id;
            selectedCardDetailLoading.value = !verified;

            fetchComments(card.id);

            if (!isCardOwnedByCurrentUser(card)) {
                try {
                    const viewHeaders = { 'Content-Type': 'application/json' };
                    if (isLoggedIn.value) Object.assign(viewHeaders, userAuthHeaders());
                    fetch(API_BASE + '/api/cards/' + card.id + '/view', { method: 'POST', headers: viewHeaders })
                        .then(response => response.ok ? response.json() : null)
                        .then(data => {
                            if (!data || data.counted === false) return;
                            const listCard = cards.value.find(c => c.id === card.id);
                            if (listCard) listCard.views_count = Number(data.views_count ?? ((listCard.views_count || 0) + 1));
                        })
                        .catch(error => console.error('Track view error:', error));
                } catch (e) {
                    console.error('Track view error:', e);
                }
            }

            if (!verified) {
                const controller = new AbortController();
                detailRequest = controller;
                try {
                    const fullCard = await fetchCardDetail(card.id, controller.signal, isSelf(card.uploader_user_id));
                    if (requestId !== previewOpenRequestId) return;
                    if (selectedCard.value?.id !== card.id) return;
                    if (!canBrowseR18.value && isR18Card(fullCard)) {
                        closeSelectedCard();
                        showR18Disclaimer();
                        return;
                    }
                    // Keep raw data, review reasons and visibility versions out of shared list caches.
                    // 频道是列表分类，详情接口不带。作品标签和备注始终服从详情原文。
                    fullCard.discovery_genre ??= card.discovery_genre;
                    selectedCard.value = buildPreviewCardModel(prepareCard(fullCard));
                } catch (e) {
                    if (controller.signal.aborted || requestId !== previewOpenRequestId) return;
                    if ([401, 403, 404].includes(e.status)) {
                        closeSelectedCard();
                        refreshVisibilityLists();
                        showToast('卡片不存在或无权查看。', 'error');
                        return;
                    }
                    console.error('Load card data error:', e);
                    if (requestId === previewOpenRequestId && selectedCard.value && selectedCard.value.id === card.id) {
                        selectedCardDetailError.value = '完整内容加载失败，刷新或稍后再试一下。';
                    }
                } finally {
                    if (detailRequest === controller) detailRequest = null;
                    if (requestId === previewOpenRequestId && selectedCard.value && selectedCard.value.id === card.id) {
                        selectedCardDetailLoading.value = false;
                    }
                }
            } else {
                selectedCardDetailLoading.value = false;
            }
        };

        const selectedCardHasComplexUi = computed(() => {
            if (!selectedCard.value) return false;
            const candidateText = [
                selectedCard.value._display?.first_mes,
                selectedCard.value._display?.description,
                selectedCard.value.description,
                ...(selectedCard.value._display?.uiTemplates || []).map(template => template.htmlTemplate)
            ].filter(Boolean).join('\n');
            return /<!doctype|<html|<iframe|<script|<style|<div|<section|<table/i.test(candidateText);
        });

        const canDownloadSelectedCard = computed(() =>
            Boolean(selectedCard.value) && !selectedCardDetailLoading.value && !selectedCardDetailError.value && !preparingCardIds.has(selectedCard.value.id)
        );

        const canImportSelectedCard = computed(() => canDownloadSelectedCard.value && !cardTransferProgress.cardId);

        const downloadButtonLabel = computed(() => {
            if (selectedCard.value) {
                const isOwner = isCardOwnedByCurrentUser(selectedCard.value);
                const isFreeDownload = selectedCard.value.review_status === 'unreviewed';
                if (!canModerate.value && !isOwner && !isLoggedIn.value) return '登录后下载';
                if (selectedCard.value.already_downloaded) return '再次下载（不消耗次数）';
                if (!isFreeDownload && !canModerate.value && !isOwner && downloadCredits.value <= 0) return '下载次数不足';
                if (isFreeDownload) return '下载角色卡';
            }
            return '下载角色卡';
        });

        const formatDate = (dateStr) => {
            const date = new Date(dateStr);
            return date.toLocaleString('zh-CN', {
                year: 'numeric',
                month: 'numeric',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit'
            });
        };

        // Configure marked to disable indented code blocks for better HTML support
        marked.use({
            breaks: true,
            tokenizer: {
                code(src) { return undefined; }
            }
        });

        // 和广场的作品框（square-frame.js）同一套权限：能跑作者的脚本，但没有站点身份；
        // 不能读剪贴板、不能把整页跳到别的网站，弹出的新窗口仍受沙箱限制。测试会核对两边一致。
        const htmlIframeSandbox = 'allow-scripts allow-forms allow-modals allow-downloads allow-pointer-lock allow-presentation allow-popups';
        const htmlIframeAllow = 'fullscreen; autoplay; encrypted-media; picture-in-picture';

        const buildExecutableHtmlDocument = (rawHtml, frameId, frameStyle) => {
            const metaViewport = '<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">';
            const resetStyle = frameStyle || '<style>html,body{margin:0!important;padding:0!important;width:100%!important;word-wrap:break-word!important;box-sizing:border-box!important;}::-webkit-scrollbar{display:none;}*,*::before,*::after{box-sizing:inherit!important;}img,video,canvas,svg{max-width:100%!important;}table{max-width:100%!important;}pre{white-space:pre-wrap!important;word-wrap:break-word!important;max-width:100%!important;}</style>';
            const jqueryScript = /\bjQuery\b|\$\s*[.(]/.test(rawHtml)
                ? '<script src="/jquery-3.7.1.min.js"><\/script>' : '';
            const resizeScript = `<script>(${PreviewFrame.installBridge.toString()})(${JSON.stringify(frameId)});<\/script>`;
            const content = String(rawHtml || '');
            const injection = metaViewport + PreviewFrame.gestureStyle + resetStyle + jqueryScript + resizeScript;
            const headRegex = /<head(\s[^>]*)?>/i;
            const htmlRegex = /<html(\s[^>]*)?>/i;
            if (/^\s*(<!doctype|<html)/i.test(content)) {
                if (headRegex.test(content)) return content.replace(headRegex, match => match + injection);
                if (htmlRegex.test(content)) return content.replace(htmlRegex, match => match + '<head>' + injection + '</head>');
            }
            return `<!DOCTYPE html><html><head>${injection}</head><body>${content}</body></html>`;
        };

        const createIframe = (rawHtml, frameStyle) => {
            const iframe = document.createElement('iframe');
            const frameId = window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
            iframe.className = 'w-full border-0 bg-white shadow-sm block executable-html-frame';
            iframe.dataset.rphFrameId = frameId;
            iframe.loading = 'lazy';
            iframe.style.height = 'auto';
            iframe.style.transition = 'none';
            iframe.style.margin = '0';
            iframe.style.padding = '0';
            iframe.setAttribute('sandbox', htmlIframeSandbox);
            iframe.setAttribute('allow', htmlIframeAllow);
            iframe.setAttribute('referrerpolicy', 'no-referrer');
            iframe.setAttribute('credentialless', '');
            iframe.srcdoc = buildExecutableHtmlDocument(rawHtml, frameId, frameStyle);
            return iframe;
        };
        const fetchComments = async (targetId, targetType = 'card', { append = false } = {}) => {
            if (append && (commentTarget.id !== targetId || commentTarget.type !== targetType)) return;
            const requestId = ++commentsRequestId;
            const offset = append ? commentTarget.nextOffset : 0;
            loadingComments.value = !append;
            loadingMoreComments.value = append;
            if (!append) {
                comments.value = [];
                commentTotal.value = 0;
                commentsHasMore.value = false;
                commentTarget.id = targetId;
                commentTarget.type = targetType;
                commentTarget.nextOffset = 0;
            }
            try {
                const headers = isLoggedIn.value ? { 'Authorization': 'Bearer ' + userToken.value } : {};
                const baseUrl = targetType === 'template'
                    ? API_BASE + '/api/ui-templates/' + targetId + '/comments'
                    : API_BASE + '/api/cards/' + targetId + '/comments';
                const resp = await fetch(`${baseUrl}?limit=${COMMENT_PAGE_SIZE}&offset=${offset}`, { headers });
                if (!resp.ok) throw new Error('获取评论失败');
                const data = await resp.json();
                if (requestId !== commentsRequestId) return;
                const pageComments = Array.isArray(data) ? data : (data.comments || []);
                if (append) {
                    const loadedIds = new Set(comments.value.map(comment => comment.id));
                    comments.value.push(...pageComments.filter(comment => !loadedIds.has(comment.id)));
                } else {
                    comments.value = pageComments;
                }
                commentTotal.value = Number(data.total ?? comments.value.length);
                commentsHasMore.value = Boolean(data.has_more);
                commentTarget.nextOffset = Number(data.next_offset ?? (offset + COMMENT_PAGE_SIZE));
            } catch (err) {
                console.error('Error fetching comments:', err);
            } finally {
                if (requestId === commentsRequestId) {
                    loadingComments.value = false;
                    loadingMoreComments.value = false;
                }
            }
        };

        const refreshOpenComments = () => {
            const { type, id } = commentTarget;
            const open = type === 'template' ? selectedTemplate.value : selectedCard.value;
            if (id && open?.id === id) fetchComments(id, type);
        };
        watch(userToken, refreshOpenComments);
        const loadMoreComments = () => {
            if (!commentsHasMore.value || loadingMoreComments.value) return;
            fetchComments(commentTarget.id, commentTarget.type, { append: true });
        };

        watch(commentsLoadSentinel, (element) => {
            if (commentsLoadObserver) commentsLoadObserver.disconnect();
            commentsLoadObserver = null;
            if (!element || !('IntersectionObserver' in window)) return;
            commentsLoadObserver = new IntersectionObserver((entries) => {
                if (entries.some(entry => entry.isIntersecting)) loadMoreComments();
            }, { rootMargin: '300px 0px' });
            commentsLoadObserver.observe(element);
        }, { flush: 'post' });

        const submitComment = async () => {
            if (isPrivateCard(selectedCard.value)) return;
            if (!isLoggedIn.value) {
                showUserAuthModal.value = true;
                showToast('请先登录后再评论', 'warning');
                return;
            }
            if (!newComment.content.trim()) {
                showToast('请输入评论内容', 'warning');
                return;
            }
            if (newComment.content.trim().length < 5) {
                showToast('评论不能少于5个字', 'warning');
                return;
            }
            // Anti-spam: block 5+ consecutive identical characters
            if (/(.)\1{4,}/.test(newComment.content.trim())) {
                showToast('评论包含过多连续重复字符，请修改后再提交', 'warning');
                return;
            }
            const isTemplateComment = !!selectedTemplate.value && !selectedCard.value;
            const target = isTemplateComment ? selectedTemplate.value : selectedCard.value;
            if (!target) return;

            try {
                const url = isTemplateComment
                    ? API_BASE + '/api/ui-templates/' + target.id + '/comments'
                    : API_BASE + '/api/cards/' + target.id + '/comments';
                const resp = await fetch(url, {
                    method: 'POST',
                    headers: userAuthHeaders(),
                    body: JSON.stringify({ content: newComment.content.trim(), reply_to_id: newComment.reply_to_id || undefined })
                });
                if (!resp.ok) {
                    const err = await resp.json();
                    throw new Error(err.error || '评论失败');
                }
                const data = await resp.json();

                if (data && data.comment && !data.comment_hidden) {
                    if (data.comment.reply_to_id) comments.value.push(data.comment);
                    else comments.value.unshift(data.comment);
                    commentTotal.value += 1;
                    // Auto-expand replies for the root comment this reply belongs to
                    if (data.comment.reply_to_id) {
                        const byId = {};
                        comments.value.forEach(c => byId[c.id] = c);
                        function findRoot(c, visited) {
                            if (c.featured_at || !c.reply_to_id) return c.id;
                            if (visited.has(c.id)) return c.id;
                            visited.add(c.id);
                            const parent = byId[c.reply_to_id];
                            if (!parent) return c.id;
                            return findRoot(parent, visited);
                        }
                        const rootId = findRoot(data.comment, new Set());
                        const s = new Set(expandedComments.value);
                        s.add(rootId);
                        expandedComments.value = s;
                    }
                }

                // Update credits from server response
                if (data.new_credits !== undefined && currentUser.value) {
                    currentUser.value = { ...currentUser.value, download_credits: data.new_credits };
                }
                newComment.content = '';
                newComment.reply_to_id = null;
                newComment.reply_to_name = '';

                // Update local comment_count on the card to reflect heat change
                if (isTemplateComment && selectedTemplate.value) {
                    if (data.template_metrics) {
                        applyTemplateMetrics(selectedTemplate.value.id, data.template_metrics);
                    } else {
                        const listTemplate = uiTemplates.value.find(item => item.id === selectedTemplate.value.id);
                        if (listTemplate) {
                            listTemplate.comment_count = (listTemplate.comment_count || 0) + 1;
                            listTemplate.heat_score = calculateTemplateHeatFromCounts(listTemplate);
                        }
                        selectedTemplate.value.comment_count = (selectedTemplate.value.comment_count || 0) + 1;
                        selectedTemplate.value.heat_score = calculateTemplateHeatFromCounts(selectedTemplate.value);
                    }
                } else if (selectedCard.value) {
                    if (data.card_metrics) {
                        applyCardMetrics(selectedCard.value.id, data.card_metrics);
                    } else {
                        const listCard = cards.value.find(c => c.id === selectedCard.value.id);
                        if (listCard) {
                            listCard.comment_count = (listCard.comment_count || 0) + 1;
                        }
                        selectedCard.value.comment_count = (selectedCard.value.comment_count || 0) + 1;
                    }
                }

                    if (data.credits_earned) {
                        showToast('评论发布成功！获得 2 次下载机会', 'success');
                    } else if (!isTemplateComment && target.review_status === 'unreviewed') {
                        showToast('评论发布成功', 'success');
                    } else {
                        showToast('评论发布成功！今日评论获取下载机会已达上限', 'info');
                    }
            } catch (err) {
                console.error('Error submitting comment:', err);
                showToast('评论失败: ' + err.message, 'error');
            }
        };

        const replyToComment = (comment) => {
            if (!isLoggedIn.value) {
                showUserAuthModal.value = true;
                userAuthMode.value = 'login';
                showToast('请先登录后再回复', 'warning');
                return;
            }
            newComment.reply_to_id = comment.id;
            newComment.reply_to_name = comment.author_name || comment.nickname;
            newComment.content = '';
        };

        const cancelReply = () => {
            newComment.reply_to_id = null;
            newComment.reply_to_name = '';
        };

        const computeHeat = (card) => {
            return Math.round((card.views_count || 0) * 1.0 + getCommentHeatCount(card) * 2 + (card.downloads_count || 0) * 2.5);
        };

        const shelfHeat = card => {
            if (card.heat_score != null) return card.heat_score;
            const complete = card.views_count != null && card.downloads_count != null && (card.comment_heat_count ?? card.comment_count) != null;
            return complete ? computeHeat(card) : null;
        };

        // ============== Admin Heat Adjustment ==============
        const showHeatEditModal = ref(false);
        const editingHeatCard = ref(null);
        const editingHeatType = ref('card');
        const heatEditForm = reactive({ views_count: 0, comment_heat_count: 0, downloads_count: 0 });

        const openHeatEdit = (card, type = 'card') => {
            if (!isAdmin.value) return;
            editingHeatCard.value = card;
            editingHeatType.value = type;
            heatEditForm.views_count = card.views_count || 0;
            heatEditForm.comment_heat_count = getCommentHeatCount(card);
            heatEditForm.downloads_count = card.downloads_count || 0;
            showHeatEditModal.value = true;
        };

        const submitHeatEdit = async () => {
            if (!editingHeatCard.value) return;
            try {
                const isTemplateHeat = editingHeatType.value === 'template';
                const resp = await fetch(API_BASE + (isTemplateHeat ? '/api/ui-templates/' : '/api/cards/') + editingHeatCard.value.id + '/heat', {
                    method: 'PUT',
                    headers: adminAuthHeaders(),
                    body: JSON.stringify({
                        views_count: parseInt(heatEditForm.views_count) || 0,
                        comment_heat_count: parseInt(heatEditForm.comment_heat_count) || 0,
                        downloads_count: parseInt(heatEditForm.downloads_count) || 0
                    })
                });
                if (!resp.ok) {
                    const err = await resp.json();
                    throw new Error(err.error || '调整失败');
                }
                const data = await resp.json();
                const targetList = isTemplateHeat ? uiTemplates.value : cards.value;
                const listItem = targetList.find(item => item.id === editingHeatCard.value.id);
                if (listItem) {
                    listItem.views_count = data.views_count;
                    listItem.comment_count = data.comment_count;
                    if (data.comment_heat_count !== undefined) listItem.comment_heat_count = data.comment_heat_count;
                    listItem.downloads_count = data.downloads_count;
                    if (data.heat_score !== undefined) listItem.heat_score = data.heat_score;
                }
                if (isTemplateHeat && selectedTemplate.value && selectedTemplate.value.id === editingHeatCard.value.id) {
                    selectedTemplate.value.views_count = data.views_count;
                    selectedTemplate.value.comment_count = data.comment_count;
                    if (data.comment_heat_count !== undefined) selectedTemplate.value.comment_heat_count = data.comment_heat_count;
                    selectedTemplate.value.downloads_count = data.downloads_count;
                    if (data.heat_score !== undefined) selectedTemplate.value.heat_score = data.heat_score;
                } else if (!isTemplateHeat && selectedCard.value && selectedCard.value.id === editingHeatCard.value.id) {
                    selectedCard.value.views_count = data.views_count;
                    selectedCard.value.comment_count = data.comment_count;
                    if (data.comment_heat_count !== undefined) selectedCard.value.comment_heat_count = data.comment_heat_count;
                    selectedCard.value.downloads_count = data.downloads_count;
                    if (data.heat_score !== undefined) selectedCard.value.heat_score = data.heat_score;
                }
                showHeatEditModal.value = false;
                showToast('热度调整成功', 'success');
            } catch (err) {
                showToast(err.message || '调整失败', 'error');
            }
        };

        const likeComment = async (comment) => {
            if (!isLoggedIn.value) {
                showUserAuthModal.value = true;
                showToast('请先登录后再点赞', 'warning');
                return;
            }
            try {
                const isTemplateComment = !!comment.template_id || (!!selectedTemplate.value && !selectedCard.value);
                const resp = await fetch(API_BASE + (isTemplateComment ? '/api/ui-template-comments/' : '/api/comments/') + comment.id + '/like', {
                    method: 'POST',
                    headers: userAuthHeaders()
                });
                if (!resp.ok) {
                    const err = await resp.json();
                    throw new Error(err.error || '操作失败');
                }
                const data = await resp.json();

                // Update comment in list
                const idx = comments.value.findIndex(c => c.id === comment.id);
                if (idx !== -1) {
                    comments.value[idx] = { ...comments.value[idx], likes_count: data.likes_count, user_liked: data.liked };
                }

                // Update credits if liked (not unliked)
                if (data.liked) {
                    showToast('点赞成功', 'success');
                } else if (!data.liked) {
                    showToast('已取消点赞', 'info');
                }
            } catch (err) {
                console.error('Like error:', err);
                showToast(err.message, 'error');
            }
        };

        const featureBusy = ref(false);
        const setCommentFeatured = async comment => {
            if (featureBusy.value) return;
            featureBusy.value = true;
            try {
                const response = await fetch(API_BASE + '/api/cards/' + encodeURIComponent(comment.card_id)
                    + '/comments/' + encodeURIComponent(comment.id) + '/feature', {
                    method: 'PUT', headers: userAuthHeaders(), body: JSON.stringify({ featured: !comment.featured_at })
                });
                const result = await response.json();
                if (!response.ok) throw Error(result.error || '修改精选失败');
                if (selectedCard.value?.id === comment.card_id && commentTarget.type === 'card') {
                    await fetchComments(comment.card_id);
                    showToast(result.featured ? '评论已精选置顶' : '已取消精选', 'success');
                }
            } catch (err) { showToast(err.message, 'error'); }
            finally { featureBusy.value = false; }
        };
        const canDeleteComment = (comment) => {
            return isAdmin.value || (isLoggedIn.value && currentUser.value && comment && comment.user_id === currentUser.value.id);
        };

        const deleteComment = async (commentId) => {
            if (!confirm('确定要删除这条评论吗？')) return;
            try {
                const headers = isAdmin.value ? adminAuthHeaders() : userAuthHeaders();
                const comment = comments.value.find(c => c.id === commentId);
                const isTemplateComment = !!comment?.template_id || (!!selectedTemplate.value && !selectedCard.value);
                const resp = await fetch(API_BASE + (isTemplateComment ? '/api/ui-template-comments/' : '/api/comments/') + commentId, {
                    method: 'DELETE',
                    headers
                });
                const data = await resp.json().catch(() => ({}));
                if (!resp.ok) throw new Error(data.error || '删除失败');

                const removedCount = comments.value.filter(c => c.id === commentId).length;
                comments.value = comments.value.filter(c => c.id !== commentId);
                commentTotal.value = Math.max(0, commentTotal.value - removedCount);

                // Update local comment_count on the card to reflect heat change immediately
                if (isTemplateComment && selectedTemplate.value) {
                    if (data.template_metrics) {
                        applyTemplateMetrics(selectedTemplate.value.id, data.template_metrics);
                    } else {
                        const listTemplate = uiTemplates.value.find(item => item.id === selectedTemplate.value.id);
                        if (listTemplate) {
                            listTemplate.comment_count = Math.max(0, (listTemplate.comment_count || 0) - removedCount);
                            listTemplate.heat_score = calculateTemplateHeatFromCounts(listTemplate);
                        }
                        selectedTemplate.value.comment_count = Math.max(0, (selectedTemplate.value.comment_count || 0) - removedCount);
                        selectedTemplate.value.heat_score = calculateTemplateHeatFromCounts(selectedTemplate.value);
                    }
                } else if (selectedCard.value) {
                    if (data.card_metrics) {
                        applyCardMetrics(selectedCard.value.id, data.card_metrics);
                    } else {
                        const listCard = cards.value.find(c => c.id === selectedCard.value.id);
                        if (listCard) {
                            listCard.comment_count = Math.max(0, (listCard.comment_count || 0) - removedCount);
                        }
                        selectedCard.value.comment_count = Math.max(0, (selectedCard.value.comment_count || 0) - removedCount);
                    }
                }
                showToast('评论已删除', 'success');
            } catch (err) {
                console.error('Delete comment error:', err);
                showToast('删除失败: ' + err.message, 'error');
            }
        };

        const renderMarkdownUncached = text => {
            if (!text) return '';
            const trimmed = text.trim();

            // 这里的结果直接插进工作台页面，和登录令牌、管理员登录同源。只留排版用的标签：
            // <iframe srcdoc> 里的脚本与页面同源，曾被用来读取后台设置；按钮、表单和行内事件同理禁用。
            // 带脚本或交互的简介在下面整体放进沙箱 iframe（renderHtmlFrame），不经过这份清单。
            const cleanConfig = {
                ADD_TAGS: ['details', 'summary', 'svg', 'path', 'g', 'circle', 'rect', 'defs', 'linearGradient', 'stop', 'style', 'div', 'span'],
                ADD_ATTR: ['style', 'open', 'class', 'id', 'viewBox', 'fill', 'stroke', 'stroke-width', 'd', 'stroke-linecap', 'stroke-linejoin', 'x1', 'y1', 'x2', 'y2', 'offset', 'stop-color', 'stop-opacity', 'width', 'height', 'data-slash'],
                FORBID_TAGS: ['iframe', 'frame', 'frameset', 'object', 'embed', 'script', 'form', 'input', 'button', 'textarea', 'select', 'base', 'link', 'meta'],
                FORBID_ATTR: ['srcdoc', 'sandbox', 'allow', 'onclick', 'onmouseover', 'onload', 'onerror', 'formaction', 'action'],
                FORCE_BODY: true
            };
            const renderHtmlFrame = (rawHtml) => {
                const container = document.createElement('div');
                container.className = 'html-card-container';
                container.style.marginBottom = '-1px';
                container.appendChild(createIframe(rawHtml));
                return container;
            };
            const looksLikeHtmlBlock = rawHtml => /^\s*<(!doctype|html|head|body|div|span|style|script|table|img|iframe|section|article|aside|header|footer)/i.test(rawHtml);
            const parseMarkdown = value => DOMPurify.sanitize(marked.parse(value), cleanConfig);

            // Check for HTML Document
            const htmlDocPattern = /(<!doctype html>|<html\b[^>]*>)/i;
            const htmlMatch = trimmed.match(htmlDocPattern);

            if (htmlMatch && !trimmed.includes('```')) {
                const startIndex = htmlMatch.index;
                const closeTag = '</html>';
                const closeIndex = trimmed.toLowerCase().lastIndexOf(closeTag);

                let htmlContent, preText, postText;
                if (closeIndex !== -1 && closeIndex > startIndex) {
                    const endIndex = closeIndex + closeTag.length;
                    htmlContent = trimmed.substring(startIndex, endIndex);
                    preText = trimmed.substring(0, startIndex);
                    postText = trimmed.substring(endIndex);
                } else {
                    htmlContent = trimmed.substring(startIndex);
                    preText = trimmed.substring(0, startIndex);
                    postText = '';
                }

                let resultHtml = '';
                if (preText.trim()) resultHtml += parseMarkdown(preText);

                resultHtml += renderHtmlFrame(htmlContent).outerHTML;

                if (postText.trim()) resultHtml += parseMarkdown(postText);
                return resultHtml;
            }

            // Smart detection for block HTML (without standard doc tags)
            const startsWithBlockHtml = /^\s*<(div|table|section|article|aside|header|footer|style|script|iframe)/i.test(trimmed);
            if (startsWithBlockHtml && !trimmed.includes('```')) {
                return renderHtmlFrame(text).outerHTML;
            }

            // Standard Markdown
            const html = parseMarkdown(text);
            try {
                const parser = new DOMParser();
                const doc = parser.parseFromString(html, 'text/html');
                let modified = false;

                doc.querySelectorAll('pre code').forEach(block => {
                    const rawHtml = block.textContent || '';
                    const className = block.className || '';
                    const isHtmlClass = /\blanguage-(html|xml)\b/i.test(className);
                    if (isHtmlClass || looksLikeHtmlBlock(rawHtml)) {
                        const pre = block.parentElement;
                        if (pre && pre.parentNode) {
                            pre.parentNode.replaceChild(renderHtmlFrame(rawHtml), pre);
                            modified = true;
                        }
                    }
                });

                doc.querySelectorAll('p').forEach(p => {
                    const rawHtml = p.textContent || '';
                    const renderedAsHtml = /&lt;|<br/i.test(p.innerHTML);
                    if (looksLikeHtmlBlock(rawHtml) && renderedAsHtml) {
                        p.parentNode.replaceChild(renderHtmlFrame(rawHtml), p);
                        modified = true;
                    }
                });

                if (modified) return doc.body.innerHTML;
            } catch (e) {
                console.warn('HTML preview render fallback:', e);
            }
            return html;
        };

        const markdownRenderCache = new Map();
        const renderMarkdown = text => {
            const key = String(text || '');
            if (markdownRenderCache.has(key)) return markdownRenderCache.get(key);
            const rendered = renderMarkdownUncached(key);
            if (markdownRenderCache.size >= 2000) markdownRenderCache.delete(markdownRenderCache.keys().next().value);
            markdownRenderCache.set(key, rendered);
            return rendered;
        };

        const rulesDialog = ref(null);
        const openRecommendationRules = () => {
            rulesDialog.value.showModal();
            rulesDialog.value.scrollTop = 0;
        };
        const isRulesLink = link => {
            const url = window.ForumLinks.destination(link.getAttribute('href'));
            return url?.origin === location.origin && url.pathname === '/recommendation-rules.html';
        };
        const onAnnouncementLink = event => {
            const link = event.target.closest('a[href]');
            if (!link || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
            if (isRulesLink(link)) {
                event.preventDefault();
                openRecommendationRules();
            }
        };
        const renderAnnouncementMarkdown = (text) => {
            const source = String(text || '').trim();
            if (!source) return '';
            const cleanConfig = {
                ALLOWED_TAGS: ['p', 'br', 'strong', 'em', 'u', 's', 'a', 'ul', 'ol', 'li', 'blockquote', 'code', 'pre', 'h1', 'h2', 'h3', 'h4', 'hr', 'span'],
                ALLOWED_ATTR: ['href', 'target', 'rel', 'class'],
                FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button'],
                FORBID_ATTR: ['style', 'onclick', 'onerror', 'onload']
            };
            const html = DOMPurify.sanitize(marked.parse(source), cleanConfig);
            try {
                const parser = new DOMParser();
                const doc = parser.parseFromString(html, 'text/html');
                doc.querySelectorAll('a[href]').forEach(link => {
                    if (window.ForumLinks.prepare(link) && isRulesLink(link)) link.setAttribute('aria-haspopup', 'dialog');
                });
                return doc.body.innerHTML;
            } catch {
                return html;
            }
        };

        const sendCardToRPHub = async (buffer) => {
            const requestId = crypto.randomUUID();
            let timeout;
            try {
                return await new Promise((resolve, reject) => {
                    pendingCardImport = { requestId, resolve, reject };
                    timeout = setTimeout(() => reject(new Error('导入结果确认超时，请先查看角色库，避免重复导入')), 60000);
                    window.parent.postMessage({ type: 'RPH_FORUM_IMPORT_CARD', requestId, buffer },
                        rphubImportOrigin.value === 'null' ? '*' : rphubImportOrigin.value, [buffer]);
                });
            } finally {
                clearTimeout(timeout);
                pendingCardImport = null;
            }
        };

        const prepareCardDownload = async (card, headers, importOnly, signal) => {
            const accountId = currentUser.value?.id;
            const adminSession = isAdmin.value;
            if (preparingCardIds.size) overlappingCardRequests = true;
            preparingCardIds.add(card.id);
            try {
                let result;
                if (importOnly) {
                    result = await CardImport.request(card.id, headers, signal);
                } else {
                    const resp = await fetch(API_BASE + '/api/cards/' + card.id + '/download', {
                        method: 'POST', headers, signal, body: JSON.stringify({ delivery: 'browser' })
                    });
                    const data = await resp.json().catch(() => ({}));
                    if (!resp.ok) throw new Error(data.error || '下载次数更新失败');
                    result = { data };
                }
                const { data } = result;
                if (accountId !== currentUser.value?.id || adminSession !== isAdmin.value) {
                    throw new Error('登录状态已更改，请重试');
                }
                if (data.download_counted) {
                    const count = data.downloads_count ?? ((card.downloads_count || 0) + 1);
                    card.downloads_count = count;
                    const listCard = cards.value.find(item => item.id === card.id);
                    if (listCard) listCard.downloads_count = count;
                    if (selectedCard.value?.id === card.id) selectedCard.value.downloads_count = count;
                }
                if (Number.isInteger(data.new_credits) && currentUser.value) {
                    ++creditSnapshotVersion;
                    const balance = overlappingCardRequests
                        ? Math.min(downloadCredits.value, data.new_credits) : data.new_credits;
                    currentUser.value = { ...currentUser.value, download_credits: balance };
                }
                if (isLoggedIn.value) {
                    card.already_downloaded = true;
                    if (selectedCard.value?.id === card.id) selectedCard.value.already_downloaded = true;
                }
                if (!result.file && !data.download_url) throw new Error('下载链接生成失败');
                return result;
            } finally {
                preparingCardIds.delete(card.id);
                if (!preparingCardIds.size && overlappingCardRequests) {
                    // Concurrent responses can arrive out of order. Read the settled balance once.
                    overlappingCardRequests = false;
                    void refreshUserCredits();
                }
            }
        };

        // 切换身份后，前一个账号尚未收完的文件不能继续写进角色库。
        watch([userToken, isAdmin, () => currentUser.value?.id], () => cardImportController?.abort(), { flush: 'sync' });
        const downloadCard = async (card, importOnly = false) => {
            if (!card || preparingCardIds.has(card.id) || (importOnly && cardTransferProgress.cardId)) return;
            if (importOnly && rphubImportOrigin.value === null) {
                showToast('请在 RP-Hub 的万相广场中使用导入', 'warning');
                return;
            }
            if (!isLoggedIn.value && !isAdmin.value) {
                showUserAuthModal.value = true;
                userAuthMode.value = 'login';
                showToast('请先登录后再下载', 'warning', 4000);
                return;
            }
            const isFreeDownload = card.review_status === 'unreviewed';
            if (!isFreeDownload && !canModerate.value && !isCardOwnedByCurrentUser(card)
                && !card.already_downloaded && downloadCredits.value <= 0) {
                showToast('下载次数不足！评论可获得更多下载次数', 'warning', 4000);
                return;
            }

            const controller = importOnly ? new AbortController() : null;
            if (importOnly) {
                clearTimeout(cardDoneTimer);
                cardImportController = controller;
                Object.assign(cardTransferProgress, { cardId: card.id, phase: 'preparing', loaded: 0, total: 0 });
            }
            try {
                const headers = isAdmin.value ? adminAuthHeaders() : userAuthHeaders();
                if (!importOnly) {
                    const { data } = await prepareCardDownload(card, headers, false);
                    triggerDirectDownload(data.download_url, `${card.name || 'character-card'}.png`);
                    showToast(data.previously_downloaded ? '已发起下载，请查看浏览器下载列表；本次不消耗下载次数' : '已发起下载，请查看浏览器下载列表', 'success');
                    return;
                }
                const { buffer } = await CardImport.receive({
                    id: card.id, headers, controller,
                    prepare: signal => prepareCardDownload(card, headers, true, signal),
                    progress: state => Object.assign(cardTransferProgress, state),
                });
                if (controller.signal.aborted) return;
                cardTransferProgress.phase = 'saving';
                const name = await sendCardToRPHub(buffer);
                if (controller.signal.aborted) return;
                cardTransferProgress.phase = 'done';
                showToast(`已将“${name || card.name}”导入角色库`, 'success');
            } catch (err) {
                if (err.code === 'RPH_IMPORT_TIMEOUT') void refreshUserCredits();
                else if (controller?.signal.aborted || err.name === 'AbortError') return;
                console.error('Download error:', err);
                showToast(err.message || (importOnly ? '导入失败' : '下载失败'), 'error', 4000);
            } finally {
                if (controller) {
                    cardImportController = null;
                    const reset = () => Object.assign(cardTransferProgress, { cardId: '', phase: '' });
                    if (cardTransferProgress.phase === 'done') cardDoneTimer = setTimeout(reset, 1100);
                    else reset();
                }
            }
        };

        // ============== Edit Card ==============
        const isEditUploading = ref(false);
        watch([userToken, isAdmin], () => {
            if (showEditModal.value) {
                showEditModal.value = false;
                editingCard.value = null;
            }
            if (showUploadModal.value) closeUpload();
        }, { flush: 'sync' });
        watch(() => currentUser.value?.id, (id, previous) => {
            if (!previous || id === previous) return;
            if (currentTab.value === 'mine') currentTab.value = 'all';
            showEditModal.value = false;
            editingCard.value = null;
            if (contentSection.value !== 'uitemplates') {
                showUploadModal.value = false;
                uploadingCard.value = null;
            }
        });

        const editFileReading = ref(null);
        let editOpenRequestId = 0;
        const startEditCard = async (card) => {
            if (!canEditCard(card)) return;
            const asAuthor = isSelf(card.uploader_user_id);
            const requestId = ++editOpenRequestId;
            if ((asAuthor && isAdmin.value) || !('creator_notes' in card) || !card.card_version) {
                const scope = viewerScope.value;
                const url = location.href;
                const stillEditing = () => requestId === editOpenRequestId && scope === viewerScope.value && url === location.href;
                try {
                    const fullCard = await fetchCardDetail(card.id, undefined, asAuthor);
                    if (!stillEditing() || !canEditCard(fullCard) || asAuthor !== isSelf(fullCard.uploader_user_id)) return;
                    card = { ...card, pending_revision: null, ...fullCard };
                } catch {
                    if (stillEditing()) showToast('读取作品原文失败，请重试', 'error');
                    return;
                }
            }
            editFileReading.value = null;
            editingCard.value = {
                id: card.id,
                uploader_user_id: card.uploader_user_id,
                card_version: card.card_version,
                pending_revision: card.pending_revision,
                name: card.name,
                description: card.description || '',
                avatar_url: card.avatar_url || card.avatar || '',
                creator_notes: card.creator_notes || '',
                data: card.data,
                full_data: card.data,
                review_status: card.review_status,
                rejection_reason: card.rejection_reason || '',
                moderation_state: card.moderation_state,
                moderation_reason: card.moderation_reason,
                author_hidden: card.author_hidden,
                zone: card.free_zone ? 'free' : 'revenue',
                saved_zone: card.free_zone ? 'free' : 'revenue',
                audience: card.audience || 'general',
                saved_audience: card.audience || 'general',
                reupload_replace: false
            };
            showEditModal.value = true;
        };

        const handleEditFileSelect = async e => {
            const input = e.target;
            const file = input.files[0];
            const draft = editingCard.value;
            if (!file || !draft) return;
            const png = isPngCardFile(file) ? file : null;
            if (!png && !/\.json$/i.test(file.name)) return;
            editFileReading.value = file;
            try {
                const json = await readCharacterCardFile(file);
                const data = json?.data || json || {};
                let cover = '';
                if (!png) {
                    cover = data.avatar || draft.avatar_url || '';
                    // Selecting a JSON after a PNG can pair the new data with the previous image.
                    if (!cover && draft.png) {
                        cover = await new Promise((resolve, reject) => {
                            const reader = new FileReader();
                            reader.onload = () => resolve(reader.result);
                            reader.onerror = () => reject(reader.error);
                            reader.readAsDataURL(draft.png.slice(0, draft.png.size, 'image/png'));
                        });
                    }
                }
                if (editFileReading.value !== file || editingCard.value !== draft || !input.isConnected) return;
                Object.assign(draft, {
                    name: data.name || data.char_name || draft.name || '未命名',
                    description: data.description || data.char_persona || draft.description || '',
                    creator_notes: data.creator_notes || draft.creator_notes || '',
                    avatar_url: cover,
                    full_data: png ? null : json,
                    png,
                    reupload_replace: true
                });
                showToast((png ? 'PNG' : 'JSON') + ' 解析成功', 'success');
            } catch (err) {
                if (editFileReading.value === file && input.isConnected) {
                    showToast((png ? 'PNG' : 'JSON') + ' 解析失败: ' + err.message, 'error');
                }
            } finally {
                if (editFileReading.value === file) editFileReading.value = null;
            }
        };

        const confirmEditCard = async () => {
            if (!canEditCard(editingCard.value) || editFileReading.value || isEditUploading.value || cardPauseNotice.value) return;
            const token = quotaToken.value;
            isEditUploading.value = true;
            try {
                const headers = editingAsAuthor.value ? userAuthHeaders() : adminAuthHeaders();
                const resp = await fetch(API_BASE + '/api/cards/' + editingCard.value.id, {
                    method: 'PUT',
                    ...cardSubmissionRequest(editingCard.value, headers)
                });
                if (resp.status === 409) refreshVisibilityLists();
                if (!resp.ok) throw new Error(await cardSubmissionError(resp, token, '更新失败'));
                const data = await resp.json();
                if (token && token !== userToken.value) return;
                let updatedCard = null;
                if (data && data.length > 0) {
                    const assetVersion = Date.now();
                    updatedCard = {
                        ...data[0],
                        thumbnail_url: buildCardAssetUrl(data[0].id, 'thumbnail', assetVersion),
                        preview_image_url: buildCardAssetUrl(data[0].id, 'preview-image', assetVersion),
                        avatar_url: API_BASE + '/api/cards/' + data[0].id + '/avatar?v=' + assetVersion
                    };
                    parseCreatorNotes(updatedCard);
                    updatedCard.ui_template_count = Number(updatedCard.ui_template_count || 0);
                    updatedCard.has_ui_templates = isUiTemplateCard(updatedCard);
                }
                const message = updatedCard?.moderation_state === 'revised' ? '修改已保存，等待复核。'
                    : updatedCard?.moderation_state === 'needs_changes' ? '作品仍待修改，请根据下架原因修改内容。'
                    : updatedCard?.pending_revision?.status === 'pending' ? '新版已送审。审核期间广场上照常显示现在的版本，过审后自动换成新版。'
                    : updatedCard?.review_status === 'pending' ? '修改已保存，等待审核。'
                    : updatedCard?.review_status === 'unreviewed' && editingCard.value.review_status !== 'unreviewed' ? '检查通过，已经在无收益区上架啦！'
                    : updatedCard?.review_status === 'unreviewed' && !updatedCard.author_hidden ? '检查通过，新内容已经生效！'
                    : updatedCard?.author_hidden ? '修改已保存，作品仍处于隐藏状态。' : '修改成功';
                showToast(message, 'success');
                showEditModal.value = false;
                editingCard.value = null;
                if (updatedCard && selectedCard.value?.id === updatedCard.id) {
                    selectedCard.value = buildPreviewCardModel({ ...selectedCard.value, ...updatedCard }, updatedCard.data);
                }
                refreshVisibilityLists();
            } catch (err) {
                if (token && token !== userToken.value) return;
                showToast('修改失败: ' + err.message, 'error');
            } finally {
                isEditUploading.value = false;
            }
        };

        // ============== Tag expand state ==============
        const tagsExpanded = ref(false);

        // The bell is scoped to the current signed-in account.
        const notifications = ref([]);
        const unreadNotifications = ref(0);
        const showNotifications = ref(false);
        const notificationsLoading = ref(false);
        let notificationTimer = null;
        const loadNotifications = async () => {
            const token = userToken.value;
            if (StudioShell.studio.embedded || !isLoggedIn.value || !token) return;
            notificationsLoading.value = true;
            try {
                const resp = await fetch(API_BASE + '/api/notifications', { headers: userAuthHeaders(), cache: 'no-store' });
                if (!resp.ok) return;
                const data = await resp.json();
                if (userToken.value !== token) return;
                notifications.value = data.items || [];
                unreadNotifications.value = Number(data.unread) || 0;
            } catch (error) {
                console.error('Load notifications error:', error);
            } finally {
                if (userToken.value === token) notificationsLoading.value = false;
            }
        };
        // Opening the panel reads everything; the unread ones stay highlighted until it closes.
        const toggleNotifications = async () => {
            showNotifications.value = !showNotifications.value;
            showUserMenu.value = false;
            if (!showNotifications.value) return;
            const token = userToken.value;
            await loadNotifications();
            if (userToken.value !== token || !showNotifications.value || !unreadNotifications.value) return;
            unreadNotifications.value = 0;
            fetch(API_BASE + '/api/notifications/read', { method: 'POST', headers: userAuthHeaders() }).catch(() => {});
        };
        const NOTIFICATION_ACTIONS = { card_new: '发布了新角色卡', card_update: '更新了角色卡', follow: '关注了你', reply: '回复了你在', list_comment: '评论了你的书单', tip: '打赏了你 ' };
        const notificationAction = item => NOTIFICATION_ACTIONS[item.type] || '';
        const formatNoticeTime = (value) => {
            const minutes = Math.floor((Date.now() - new Date(value).getTime()) / 60000);
            if (minutes < 1) return '刚刚';
            if (minutes < 60) return `${minutes} 分钟前`;
            if (minutes < 1440) return `${Math.floor(minutes / 60)} 小时前`;
            if (minutes < 10080) return `${Math.floor(minutes / 1440)} 天前`;
            const date = new Date(value);
            return `${date.getMonth() + 1}月${date.getDate()}日`;
        };
        const opensComments = item => item.type === 'reply' && Boolean(item.card_id || item.template_id);
        const notificationDestination = item => {
            if (item.type === 'card_hold') return item.card_id ? '查看下架原因和作品详情' : '';
            if (item.type === 'hold_revised') return '去下架管理复核';
            if (item.type === 'card_approval_note') return item.card_id ? '查看卡内审核建议' : '';
            if (item.list_id || opensComments(item)) return '查看评论';
            return item.actor?.id ? '进入 ' + item.actor.username + ' 的主页' : '';
        };
        // The comment section appears once the detail has loaded, so wait for it (about five seconds at most).
        const scrollToComments = async () => {
            const cardId = selectedCard.value?.id;
            const templateId = selectedTemplate.value?.id;
            if (!cardId && !templateId) return;
            for (let attempt = 0; attempt < 50; attempt++) {
                await nextTick();
                if (selectedCard.value?.id !== cardId || selectedTemplate.value?.id !== templateId) return;
                const section = cardId ? cardReader.value?.querySelector('.comment-section')
                    : [...document.querySelectorAll('.comment-section')].find(element => element.getClientRects().length);
                if (section && !selectedCardDetailLoading.value && !selectedTemplateLoading.value) {
                    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
                    section.scrollIntoView({ behavior, block: 'start' });
                    return;
                }
                await new Promise(resolve => setTimeout(resolve, 100));
            }
        };
        const openNotification = async (item) => {
            if (!notificationDestination(item)) return;
            StudioShell.followMessage();
            showNotifications.value = false;
            if (item.type === 'card_approval_note' || item.type === 'card_hold') return openCardFromLink(item.card_id);
            if (item.type === 'hold_revised') return openReviewInbox('card-holds');
            // 书单在广场那一页，打开后会自己翻到评论。
            if (item.list_id) return location.assign('/?v=5#lists/' + item.list_id + '/talk');
            if (!opensComments(item)) {
                if (item.actor?.id) openAuthor(item.actor.id);
                return;
            }
            if (item.card_id) await openCardFromLink(item.card_id);
            else await openTemplateDetail({ id: item.template_id });
            if (item.card_id && selectedCard.value?.id !== item.card_id) return;
            scrollToComments();
        };
        watch([canBrowseR18, () => currentUser.value?.id], ([allowed, id], [, oldId]) => {
            if (allowed && (!oldId || oldId === id)) return;
            pendingR18Card = null;
            showR18Modal.value = false;
            if (isR18Card(selectedCard.value)) closeSelectedCard();
            if (isR18Tag(selectedTag.value)) selectedTag.value = '';
            if (currentTab.value === 'author' && contentSection.value === 'unreviewed' && !isSelf(viewingAuthor.value?.id)) {
                contentSection.value = 'all';
            }
        });
        watch([userToken, () => currentUser.value?.id], () => {
            notifications.value = [];
            unreadNotifications.value = 0;
            notificationsLoading.value = false;
            showNotifications.value = false;
            if (isLoggedIn.value) return loadNotifications();
            if (cardSort.value === 'following') cardSort.value = isDiscoveryList.value ? 'random' : 'latest';
        });

        // Author header backdrop: a few of the author's covers take turns, at random, faintly behind it. R18 covers count
        // too, heavily blurred until the viewer has confirmed they are an adult, as on the tiles; clear covers come first.
        const authorBackdropIndex = ref(0);
        const authorBackdropCovers = computed(() => {
            if (currentTab.value !== 'author') return [];
            const covers = new Map();
            pagedCards.value
                .filter(card => card.uploader_user_id === viewingAuthor.value?.id && !isPrivateCard(card) && card.thumbnail_url)
                .sort((a, b) => isR18Card(a) - isR18Card(b))
                .forEach((card) => {
                    const url = sizedThumbnailUrl(card.thumbnail_url, 480);
                    if (!covers.has(url)) covers.set(url, { url, veiled: isR18Card(card) && !r18Confirmed.value });
                });
            return [...covers.values()].slice(0, 6);
        });
        let authorBackdropTimer = null;

        // Tips in 🍪 from the tipper's own STA1N account, straight into the author's withdrawable earnings.
        const TIP_PRESETS = [10, 66, 88, 188, 288];
        const tipsEnabled = ref(false);
        const canTipAuthor = computed(() => tipsEnabled.value && viewingAuthor.value && !isSelf(viewingAuthor.value.id)
            && (viewingAuthor.value.card_count > 0 || viewingAuthor.value.unreviewed_count > 0 || viewingAuthor.value.template_count > 0));
        const showTipModal = ref(false);
        const tipCookies = ref('');
        const tipMessage = ref('');
        const tipSubmitting = ref(false);
        const tipCookiesValid = computed(() => /^\d+(\.\d{1,2})?$/.test(tipCookies.value) && Number(tipCookies.value) >= 10 && Number(tipCookies.value) <= 10000);
        const openTipModal = () => {
            if (!canTipAuthor.value) return;
            if (!isLoggedIn.value) {
                showUserAuthModal.value = true;
                userAuthMode.value = 'login';
                return;
            }
            tipCookies.value = '66';
            tipMessage.value = '';
            showTipModal.value = true;
        };
        const submitTip = async () => {
            if (!canTipAuthor.value || tipSubmitting.value) return;
            const authorId = viewingAuthor.value.id;
            tipSubmitting.value = true;
            try {
                const resp = await fetch(`${API_BASE}/api/authors/${authorId}/tip`, {
                    method: 'POST',
                    headers: userAuthHeaders(),
                    body: JSON.stringify({ cookies: tipCookies.value, message: tipMessage.value.trim() })
                });
                const data = await resp.json().catch(() => ({}));
                if (!resp.ok) throw new Error(data.error || '打赏失败');
                showTipModal.value = false;
                showToast(`已打赏 ${formatCookieAmount(data.cookies)}🍪，谢谢你的支持！`, 'success');
                if (currentTab.value === 'author' && viewingAuthor.value?.id === authorId) {
                    const tip = { tipper_name: currentUser.value?.username, cookies: data.cookies, message: data.message };
                    viewingAuthor.value.recent_tips = [tip, ...(viewingAuthor.value.recent_tips || [])].slice(0, 30);
                }
            } catch (err) {
                showToast(err.message || '打赏失败', 'error');
            } finally {
                tipSubmitting.value = false;
            }
        };

        // The author's introduction, edited in place on their own page.
        const authorBioEditing = ref(false);
        const authorBioDraft = ref('');
        const authorBioSaving = ref(false);
        const startAuthorBioEdit = () => {
            authorBioDraft.value = viewingAuthor.value?.bio || '';
            authorBioEditing.value = true;
        };
        const saveAuthorBio = async () => {
            authorBioSaving.value = true;
            try {
                const resp = await fetch(API_BASE + '/api/user/bio', { method: 'PUT', headers: userAuthHeaders(), body: JSON.stringify({ bio: authorBioDraft.value }) });
                const data = await resp.json().catch(() => ({}));
                if (!resp.ok) throw new Error(data.error || '保存失败');
                viewingAuthor.value = { ...viewingAuthor.value, bio: data.bio };
                authorBioEditing.value = false;
                showToast('简介已保存', 'success');
            } catch (err) {
                showToast(err.message || '保存失败', 'error');
            } finally {
                authorBioSaving.value = false;
            }
        };
        // Tips received drift across the author header like danmaku, looping over the recent ones:
        // two lanes on wider screens, one lane spaced further apart on phones, where the header is short.
        const danmakuLanes = computed(() => windowWidth.value <= 640 ? 1 : 2);
        const authorMotionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
        const authorReducedMotion = ref(authorMotionPreference.matches);
        const syncAuthorMotion = event => { authorReducedMotion.value = event.matches; };
        const danmakuItems = ref([]);
        let danmakuTimer = null;
        let danmakuSeq = 0;
        const spawnDanmaku = (tip, lanes) => {
            danmakuSeq += 1;
            danmakuItems.value = [...danmakuItems.value.slice(-7), {
                key: danmakuSeq,
                lane: (danmakuSeq - 1) % lanes,
                name: tip.tipper_name || '已注销用户',
                amount: String(Number(Number(tip.cookies).toFixed(2))),
                message: tip.message || ''
            }];
        };
        const removeDanmaku = (key) => {
            danmakuItems.value = danmakuItems.value.filter(item => item.key !== key);
        };
        watch([() => viewingAuthor.value?.recent_tips, currentTab, danmakuLanes, authorReducedMotion], ([tips, tab, lanes, reduced]) => {
            clearInterval(danmakuTimer);
            danmakuItems.value = [];
            if (tab !== 'author' || !tips?.length) return;
            let cursor = 0;
            const next = () => spawnDanmaku(tips[cursor++ % tips.length], lanes);
            next();
            if (!reduced) danmakuTimer = setInterval(next, lanes === 1 ? 4200 : 2400);
        });

        watch([authorBackdropCovers, authorReducedMotion], ([covers, reduced]) => {
            clearInterval(authorBackdropTimer);
            authorBackdropIndex.value = Math.floor(Math.random() * Math.max(covers.length, 1));
            if (covers.length < 2 || reduced) return;
            authorBackdropTimer = setInterval(() => {
                const next = Math.floor(Math.random() * (covers.length - 1));
                authorBackdropIndex.value = next >= authorBackdropIndex.value ? next + 1 : next;
            }, 5200);
        });
        const showTagLibrary = ref(false);
        watch(showTagLibrary, open => {
            if (!open) {
                pendingTagRestore = null;
                StudioShell.clearTagPosition();
            }
        }, { flush: 'sync' });

        // ============== Pagination ==============
        const pendingCardPage = ref(null);
        const jumpPageInput = ref('');
        watch(viewportPageSize, (size, previousSize) => {
            if (!isDiscoveryList.value) return;
            const firstItem = ((pendingCardPage.value ?? currentPage.value) - 1) * previousSize;
            fetchCards({ page: Math.floor(firstItem / size) + 1 });
        });

        const currentListLength = computed(() => {
            return contentSection.value === 'uitemplates' ? uiTemplatesTotal.value : cardCatalogTotal.value;
        });

        const totalPages = computed(() => Math.ceil(currentListLength.value / catalogPageSize.value));


        const pageNumbers = computed(() => DiscoveryFront.catalogPageNumbers(
            totalPages.value, currentPage.value, windowWidth.value <= 480
        ));
        const turningCatalogPage = ref(false);
        const feedToolbar = ref(null);
        const goToPage = async (target, event) => {
            const page = Math.min(Math.max(Number(target) || 1, 1), Math.max(totalPages.value, 1));
            if (page === currentPage.value || cardPageLoading.value || turningCatalogPage.value) return;
            const origin = event?.currentTarget;
            const keyboard = event?.type === 'keyup' || (event?.type === 'click' && event.detail === 0);
            turningCatalogPage.value = true;
            try {
                if (contentSection.value === 'uitemplates') await fetchUiTemplates({ page });
                else await fetchCards({ page });
                if (currentPage.value !== page || !isDiscoveryList.value) return;
                await nextTick();
                if (keyboard && (document.activeElement === origin || document.activeElement === document.body)) {
                    feedToolbar.value?.focus({ preventScroll: true });
                }
                feedToolbar.value?.scrollIntoView({ block: 'start' });
            } finally {
                turningCatalogPage.value = false;
            }
        };

        const jumpToPage = event => {
            const target = parseInt(jumpPageInput.value, 10);
            if (!Number.isFinite(target)) {
                jumpPageInput.value = '';
                return;
            }
            goToPage(target, event);
            jumpPageInput.value = '';
        };

        watch([searchQuery, selectedTag, cardSort, currentTab, contentSection,
            blockedTags, blockedAuthors, titleWords, discoveryGenre, discoverySeed], (now, prev) => {
            const [query, tag, sort, tab, section] = now;
            const [oldQuery, oldTag, oldSort, oldTab, oldSection] = prev;
            const changedCatalog = tab !== oldTab || section !== oldSection;
            if ((changedCatalog || sort !== oldSort) && !selectedCard.value && detailRequest) stopPreviewOpening();
            // Section and tab transitions have their own loaders.
            if (changedCatalog) return;
            if (query === oldQuery && tag === oldTag && sort === oldSort && !isDiscoveryList.value) return;
            if (contentSection.value === 'uitemplates') fetchUiTemplates({ page: 1 });
            else fetchCards({ page: 1 });
        });
        watch([currentTab, personalMine], ([tab]) => {
            // Leaving the owner's catalog must not expose its private unreviewed tab.
            if (tab !== 'author' && !viewingOwnCards.value && contentSection.value === 'unreviewed') {
                contentSection.value = 'all';
                return;
            }
            if (tab !== 'all' && cardSort.value === 'following') {
                cardSort.value = 'latest';
                return;
            }
            if (contentSection.value === 'uitemplates') fetchUiTemplates({ page: 1 });
            else fetchCards({ page: 1 });
        });
        const openCatalogSort = async sort => {
            cardSort.value = sort;
            await nextTick();
            const activeSort = feedToolbar.value?.querySelector('.home-feed-sorts [aria-pressed="true"]');
            activeSort?.focus({ preventScroll: true });
            feedToolbar.value?.scrollIntoView({ block: 'nearest' });
        };
        let sortTrigger;
        const closeSortMenu = (restoreFocus = false) => {
            showSortDropdown.value = false;
            if (restoreFocus) sortTrigger?.focus({ preventScroll: true });
            sortTrigger = null;
        };
        const toggleSortMenu = async event => {
            if (showSortDropdown.value) return closeSortMenu();
            sortTrigger = event.currentTarget;
            showSortDropdown.value = true;
            await nextTick();
            const menu = document.getElementById('catalog-sort-menu');
            (menu?.querySelector('[aria-pressed="true"]') || menu?.querySelector('button'))?.focus({ preventScroll: true });
        };
        const selectDiscoveryGenre = (genre, event) => {
            if (!genre && !discoveryGenre.value) return toggleSortMenu(event);
            discoveryGenre.value = genre;
        };
        const dismissSortOutside = event => {
            if (showSortDropdown.value && !sortTrigger?.contains(event.target) &&
                !document.getElementById('catalog-sort-menu')?.contains(event.target)) closeSortMenu();
        };
        const onSortMenuKey = event => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closeSortMenu(true);
            } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
                event.preventDefault();
                const items = [...event.currentTarget.querySelectorAll('button')];
                const index = items.indexOf(event.target);
                const next = { Home: 0, End: items.length - 1, ArrowDown: index + 1, ArrowUp: index - 1 }[event.key];
                items[(next + items.length) % items.length].focus();
            }
        };
        watch([currentTab, contentSection], () => closeSortMenu());
        const selectHomeSort = sort => {
            if (sort === 'random') {
                if (cardSort.value === 'random' && !searchQuery.value && !selectedTag.value && currentPage.value !== 1) {
                    fetchCards({ page: 1 });
                }
                clearCardFilters();
            } else {
                searchQuery.value = '';
            }
            cardSort.value = sort;
        };
        const homeSorts = [
            { value: 'random', label: '首页', short: '首页' }, { value: 'newest', label: '最近新卡', short: '新卡' },
            { value: 'updated', label: '最近更新', short: '更新' }
        ];
        watch(discoverySort, sort => {
            if (!isDiscoveryList.value || StudioShell.studio.overview || StudioShell.path() !== '/') return;
            const address = new URL(location.href);
            if (!address.searchParams.has('sort') && sort !== 'favorites') return;
            if (publicSorts.includes(sort)) address.searchParams.set('sort', sort);
            else address.searchParams.delete('sort');
            if (address.href !== location.href) history.replaceState(history.state, '', address);
        });
        const isPopularSort = computed(() => popularSorts.some(sort => sort.value === discoverySort.value));
        // 精选按发布时间展示，其余热门榜单标出名次。
        const isRankedList = computed(() => isDiscoveryList.value && isPopularSort.value && cardSort.value !== 'featured');
        const lastPopularSort = ref('weekly');
        watch(discoverySort, sort => { if (isPopularSort.value) lastPopularSort.value = sort; }, { immediate: true });
        // Recommendations and update shelves live exclusively on the square.
        // The workspace uses the paginated catalog, including for random sort.
        const showPicksLayout = ref(false);
        const viewerScope = computed(() => JSON.stringify([getCatalogScope(), currentUser.value?.id, userToken.value]));
        watch([() => currentTab.value === 'author' ? viewingAuthor.value?.id : null, viewerScope], async ([authorId], _, onCleanup) => {
            if (!authorId) return;
            const controller = new AbortController();
            onCleanup(() => controller.abort());
            viewingAuthor.value = { id: authorId };
            Object.assign(cardSectionCounts, { reviewed: 0, unreviewed: 0, uiTemplates: 0 });
            try {
                const resp = await fetch(API_BASE + '/api/authors/' + authorId, { headers: getCardRequestHeaders(true), signal: controller.signal });
                if (!resp.ok) throw new Error('author');
                const author = await resp.json();
                if (controller.signal.aborted) return;
                viewingAuthor.value = author;
                Object.assign(cardSectionCounts, { reviewed: author.card_count, unreviewed: author.unreviewed_count, uiTemplates: author.template_count });
            } catch {
                if (!controller.signal.aborted) showToast('作者信息加载失败', 'error');
            }
        });
        const isFrontLocked = card => isR18Card(card) && !r18Confirmed.value;
        const arrivalImage = (card, cover) => isFrontLocked(card) ? null : {
            fetchpriority: cover?.ahead ? 'low' : null,
            srcset: !cover?.compact && card.thumbnail_url?.includes('/thumbnail?') ? sizedThumbnailUrl(card.thumbnail_url, 352) + ' 2x, ' + sizedThumbnailUrl(card.thumbnail_url, 480) + ' 3x' : null,
            src: sizedThumbnailUrl(card.thumbnail_url, 240) || defaultAvatar
        };
        const restoringUser = ref(Boolean(userToken.value));
        const front = DiscoveryFront.use({
            arrivalImage,
            compactArrivals: computed(() => windowWidth.value <= 767),
            total: cardCatalogTotal,
            ranked: editionRanked, seed: discoverySeed,
            scope: viewerScope,
            query: computed(() => !restoringUser.value && showPicksLayout.value
                ? applyDiscoveryFilters(new URLSearchParams({ zone: 'reviewed', view: 'list' })).toString() : ''),
            canRead: card => canBrowseR18.value || !isR18Card(card),
            async readPage(filters, options, signal) {
                const params = new URLSearchParams(filters);
                if (options.sort === 'random') {
                    for (const [key, value] of Object.entries(discoveryHistoryQuery)) params.set(key, value);
                }
                for (const [key, value] of Object.entries(options)) params.set(key, value);
                const response = await fetch(API_BASE + '/api/cards?' + params, { headers: getCardRequestHeaders(), signal });
                if (!response.ok) throw new Error('作品加载失败');
                const rows = await response.json();
                const total = response.headers.get('X-Total-Count');
                return { items: rows.map(prepareCard),
                    total: total === null ? Number(options.offset || 0) + rows.length : Number(total) };
            }
        });
        watch(() => front.arrivalState, state => {
            if (state === 'ready' && showPicksLayout.value) revealCatalogTab(catalogMotionView.value, 'arrivals');
        });
        watch(() => [front.arrivalState, front.updateState, front.randomState], restoreAuthorPosition, { flush: 'post' });
        const randomTitle = ref(null);
        const randomFooter = ref(null);
        const randomBatchDisabled = computed(() => front.randomState === 'loading'
            || (!front.canShuffle && front.randomState !== 'error'));
        const randomBatchLabel = computed(() => {
            if (front.randomState === 'error') return '加载失败，重试';
            if (front.randomState === 'loading' && front.randomCards.length) return '正在换一批';
            return '换一批';
        });
        let footerBatch = null;
        function changeRandomBatch(event) {
            if (randomBatchDisabled.value) return;
            const fromFooter = event.currentTarget === randomFooter.value;
            footerBatch = fromFooter ? front.randomBatch : null;
            if (fromFooter) event.currentTarget.focus({ preventScroll: true });
            if (front.randomState === 'error') front.retryRandom();
            else front.shuffleRandom();
        }
        watch(() => front.randomState, state => {
            if (state === 'loading' || footerBatch === null) return;
            const changed = state === 'ready' && front.randomBatch > footerBatch;
            footerBatch = null;
            const button = randomFooter.value;
            if (!changed || document.hidden || !button || document.activeElement !== button) return;
            const bounds = button.getBoundingClientRect();
            if (bounds.bottom <= 0 || bounds.top >= window.innerHeight) return;
            nextTick(() => {
                const title = randomTitle.value;
                if (!title) return;
                title.focus({ preventScroll: true });
                title.scrollIntoView({ block: 'start', behavior: 'instant' });
            });
        });
        const arrivalRail = ref(null);
        const arrivalNav = DiscoveryFront.useArrivalShelf(arrivalRail, front);
        const frontCover = (card, width = 480) => card && !isFrontLocked(card) ? sizedThumbnailUrl(card.thumbnail_url, width) : '';
        const openFrontCard = (card, source) => {
            if (!isFrontLocked(card)) return previewCard(card, source);
            if (isLoggedIn.value) pendingR18Card = card;
            showR18Disclaimer();
        };
        const fullDay = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });
        const releaseDates = computed(() => DiscoveryFront.timelineHeadings(
            isDiscoveryList.value ? pagedCards.value : [], cardSort.value, fullDay
        ));
        const shortDate = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' });
        const updateClock = new Intl.DateTimeFormat('zh-CN', {
            hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
        });
        const shelfDate = (value, formatter) => {
            const time = DiscoveryFront.catalogTime(value);
            return Number.isFinite(time) ? formatter.format(time) : '';
        };
        const shelfDateTime = value => {
            const time = DiscoveryFront.catalogTime(value);
            return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
        };
        const arrivalDate = value => shelfDate(value, shortDate);
        const updateTime = value => shelfDate(value, updateClock);
        watch(showPicksLayout, active => { if (active) loadPlazaActivity(); }, { immediate: true });
        watch(contentSection, (section, previous) => {
            if ((section === 'unreviewed') !== (previous === 'unreviewed')) {
                // 模板页本身不取卡片标签，切过来时不能沿用无收益区的标签。
                cardTagsRequestController?.abort();
                databaseTags.value = [];
                tagLibraryTotal.value = 0;
            }
            if (section === 'uitemplates') selectedTag.value = '';
            if ((section === 'unreviewed' && cardSort.value === 'featured') ||
                (section === 'uitemplates' && cardSort.value === 'favorites')) {
                cardSort.value = 'latest';
                return;
            }
            if (section === 'uitemplates') fetchUiTemplates({ page: 1 });
            else {
                fetchCards({ page: 1 });
                if (!isReviewQueue.value) fetchCardTags({ reset: true });
            }
        });
        watch(() => showUserAuthModal.value, (val) => {
            if (val) resetTurnstile();
            else if (!showEmailBindModal.value) resetTurnstile();
            if (!val && !passwordRenewal.bindToken) Object.assign(passwordRenewal, { active: false, forced: false, username: '', byPassword: false, emailJustBound: false });
        });
        watch(() => userAuthMode.value, (val) => {
            if (showUserAuthModal.value) resetTurnstile();
            userAuthError.value = '';
            emailCodeMessage.value = '';
            forgotStep.value = 'verify';
            forgotCheckedCode = '';
            forgotConfirm.value = '';
        });
        watch(() => showEmailBindModal.value, (val) => {
            if (val) return resetTurnstile();
            emailChangeMode.value = false;
            if (!showUserAuthModal.value || userAuthMode.value === 'login') resetTurnstile();
        });
        watch(() => selectedCard.value?.id, id => {
            if (id) {
                cardReader.value?.querySelector('.detail-close, .reader-back')?.focus({ preventScroll: true });
            } else {
                if (cardOpener?.isConnected) cardOpener.focus({ preventScroll: true });
                cardOpener = null;
            }
        }, { flush: 'post' });

        // ============== Visit Tracking ==============
        const totalVisits = ref(0);

        const trackVisit = async () => {
            try {
                await fetch(API_BASE + '/api/track/visit', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ path: window.location.pathname })
                });
            } catch {}
        };

        const fetchVisits = async () => {
            try {
                const resp = await fetch(API_BASE + '/api/stats/visits');
                if (resp.ok) {
                    const data = await resp.json();
                    totalVisits.value = data.totalVisits || 0;
                }
            } catch {}
        };

        watch(() => isAdmin.value && viewingOwnCards.value, enabled => {
            if (enabled) fetchVisits();
            else totalVisits.value = 0;
        });

        const handleWindowMessage = (event) => {
            const data = event.data || {};
            if (window.parent !== window && event.source === window.parent) {
                if (data.type === 'RPHUB_IMPORT_READY' && (rphubImportOrigin.value === null || event.origin === rphubImportOrigin.value)) {
                    rphubImportOrigin.value = event.origin;
                    return;
                }
                if (data.type === 'RPHUB_IMPORT_RESULT' && event.origin === rphubImportOrigin.value && pendingCardImport?.requestId === data.requestId) {
                    if (data.error) pendingCardImport.reject(new Error(data.error));
                    else pendingCardImport.resolve(data.name);
                    return;
                }
            }
            const frames = Array.from(document.querySelectorAll('iframe.executable-html-frame'));
            const sourceFrame = frames.find(frame => frame.contentWindow === event.source)
                || frames.find(frame => data.frameId && frame.dataset.rphFrameId === data.frameId);
            if (!sourceFrame || sourceFrame.closest('.wx-frame')) return;
            if (data.type === 'rph_iframe_resize') {
                const height = Number(data.height);
                if (!Number.isFinite(height)) return;
                const nextHeight = Math.min(Math.max(height, 1), 50000);
                const currentHeight = sourceFrame.getBoundingClientRect().height;
                if (nextHeight > currentHeight || currentHeight - nextHeight > 1) sourceFrame.style.height = nextHeight + 'px';
            } else if (data.type === 'slash_command') {
                showToast(`触发指令：${data.content}`, 'success');
            }
        };

        onMounted(() => {
            if (StudioShell.studio.intent === 'cup') return StudioShell.start();
            favoritesDialog.value?.addEventListener('close', () => {
                if (!favoriteReturn && !favoritesDialog.value?.open) StudioShell.closeFavorites();
            });
            // A shared address opens once the session is known, so permissions and the R18 choice are the visitor's own.
            // 公共公告和上传设置不参与审核授权，网络慢时也不阻塞队列首屏。
            window.addEventListener('resize', handleWindowResize);
            const settings = loadPublicSettings();
            const reviewEntry = StudioShell.studio.intent === 'reviews';
            Promise.allSettled([checkAdminToken(), checkUserToken(), ...(reviewEntry ? [] : [settings])]).then(async () => {
                firstSession = null;
                restoringUser.value = false;
                await applyLocationRoute();
                await StudioShell.start();
            });
            window.addEventListener('popstate', applyLocationRoute);
            // 广场自身管理浏览历史、通知、访问计数和 RP-Hub 通信。表单只复用登录与安全验证。
            if (StudioShell.studio.embedded) return;
            trackVisit();
            announcementPollTimer = setInterval(loadPublicSettings, 30000);
            authorMotionPreference.addEventListener?.('change', syncAuthorMotion);
            window.addEventListener('focus', handleWindowFocus);
            document.addEventListener('visibilitychange', handleWindowFocus);
            document.addEventListener('pointerdown', dismissSortOutside, true);
            document.addEventListener('focusin', dismissSortOutside);
            document.addEventListener('click', () => { showUserMenu.value = false; showNotifications.value = false; });
            notificationTimer = setInterval(loadNotifications, 60000);
            window.addEventListener('message', handleWindowMessage);
            if (window.parent !== window) window.parent.postMessage({ type: 'RPH_FORUM_READY' }, '*');
        });

        onUnmounted(() => {
            authorLookup.reset();
            blockAuthorLookup.reset();
            document.removeEventListener('pointerdown', dismissSortOutside, true);
            document.removeEventListener('focusin', dismissSortOutside);
            detailRequest?.abort();
            clearTimeout(cardDoneTimer);
            cardImportController?.abort();
            pendingCardImport?.reject(new Error('导入已取消'));
            turnstileRenderVersion += 1;
            if (turnstileWidgetId !== null && window.turnstile) {
                try { window.turnstile.remove(turnstileWidgetId); } catch {}
            }
            window.removeEventListener('resize', handleWindowResize);
            authorMotionPreference.removeEventListener?.('change', syncAuthorMotion);
            window.removeEventListener('focus', handleWindowFocus);
            document.removeEventListener('visibilitychange', handleWindowFocus);
            window.removeEventListener('message', handleWindowMessage);
            window.removeEventListener('popstate', applyLocationRoute);
            clearInterval(notificationTimer);
            clearInterval(authorBackdropTimer);
            clearInterval(danmakuTimer);
            if (commentsLoadObserver) commentsLoadObserver.disconnect();
            if (tagLibraryLoadObserver) tagLibraryLoadObserver.disconnect();

            cardRequestController?.abort();
            uiTemplatesRequestController?.abort();
            cardTagsRequestController?.abort();
            clearTimeout(quotaTimer);
            if (announcementPollTimer) {
                clearInterval(announcementPollTimer);
                announcementPollTimer = null;
            }
            clearAnnouncementConfirmDelay();
            for (const timer of cooldownTimers.values()) clearInterval(timer);
            cooldownTimers.clear();
        });

        provide('cardDetail', {
            studio: StudioShell.studio, reviewCard, closeSelectedCard, previewCard,
            isAdmin, shelfHeat, openHeatEdit,
            favoriteActive, favoriteBusy, toggleFavorite, ownerReviewCard, approvalNotes, approvalNotesFailed,
            canModerate, currentUser, startEditCard, isPublishedCard, isPrivateCard, holdLabel, openVisibility,
            approvalNotesRetry, showEarlierNotes, formatDate,
            selectedCard, detailCover, coverBinding, useCoverFallback, personalityExpanded, selectedCardDetailLoading, selectedCardDetailError,
            renderMarkdown, renderUiTemplatePreview, openAuthor, isSelf, followBusy, toggleFollow, authorHueStyle
        });
        provide('commentSection', {
            comments, loadingComments, loadingMoreComments, commentTotal, commentsHasMore, commentTree, expandedComments,
            newComment, isLoggedIn, formatDate, submitComment, cancelReply, replyToComment, toggleReplies,
            likeComment, canDeleteComment, deleteComment, openAuthor, isSelf, featureBusy, setCommentFeatured,
            setCommentsSentinel: element => { commentsLoadSentinel.value = element; },
            openLogin: () => { showUserAuthModal.value = true; userAuthMode.value = 'login'; }
        });

        // Appearance: theme.js owns the choice; the app only mirrors it for the switch.
        const isDark = ref(document.documentElement.dataset.appTheme === 'dark');
        const themeFollowsParent = ref(window.ForumTheme.followsParent);
        window.addEventListener('forum-theme-change', event => {
            isDark.value = event.detail === 'dark';
            themeFollowsParent.value = window.ForumTheme.followsParent;
        });
        const toggleTheme = () => window.ForumTheme.toggle();

        return {
            studio: StudioShell.studio, loadCatalog: () => fetchCards({ page: 1 }), scrollToComments, isDark, themeFollowsParent, toggleTheme,
            reviewListError, reviewFailedPage, reviewListRetried, retryReviewList, setReviewVisibility,
            isDiscoveryList, discoveryGenres, discoveryGenre, shuffleDiscovery, blockRules, blockedTags, blockedAuthors, blockCount, isBlockedAuthor, toggleAuthorBlock, titleDraft, titleWords, addTitleWord, removeTitleWord,
            authorQuery, blockAuthorResults: blockAuthorLookup.result, resetAuthorResults, searchBlockAuthors, blockDialog, openBlockSettings,
            customBlockedTags, toggleBlockedTag, addCustomBlock, blockEntry, blockSection, selectBlockSection, mailDraft, mailMessage, mailState, updateMailKeywords,
            cards, uiTemplates, cardSectionCounts, cardPageLoading, pendingCardPage, cardSort, showSortDropdown, toggleSortMenu, closeSortMenu, selectDiscoveryGenre, onSortMenuKey, homeSorts, selectHomeSort, popularSorts, isPopularSort, isRankedList, lastPopularSort, openCatalogSort, showPicksLayout, feedToolbar, editionRanked, front, randomTitle, randomFooter, randomBatchDisabled, randomBatchLabel, changeRandomBatch, arrivalRail, arrivalNav, arrivalImage, frontCover, isFrontLocked, openFrontCard, firstPublishedAt: DiscoveryFront.firstPublishedAt, arrivalDate, updateTime, shelfDateTime, releaseDates,
            openFavorites, openFavoriteCard, favoritesDialog, favoriteShelf, loadFavorites, removeUnavailableFavorite,
            plazaActivity, openCardFromLink, latestLabel, submissionQuota, quotaFull, cardPauseNotice, quotaError, refreshQuota, formatPauseEnd, openQuotaInbox, openReviewInbox, archiveInbox, rejectionHistory, submissionPauses, previewTimeouts, cardHolds, moderationAuthHeaders,
            requestCount, requestReason, requestBusy, submitQuotaRequest, quotaInbox, inboxError, inboxLoading, loadQuotaInbox, reviewQuotaRequest,
            viewingAuthor, openAuthor, leaveAuthor, submitSearch, sizedThumbnailUrl, buildCardAssetUrl,
            notifications, unreadNotifications, showNotifications, notificationsLoading, toggleNotifications, notificationAction, formatNoticeTime,
            openNotification, notificationDestination, authorBackdropCovers, authorBackdropIndex, authorBioEditing, authorBioDraft, authorBioSaving, startAuthorBioEdit, saveAuthorBio,
            TIP_PRESETS, tipsEnabled, canTipAuthor, showTipModal, danmakuItems, removeDanmaku, tipCookies, tipMessage, tipCookiesValid, tipSubmitting, openTipModal, submitTip, receivedTips, authorHueStyle, formatJoinDate, isSelf, followBusy, toggleFollow, pickAvatar, loading, searchQuery, selectedTag, clearCardFilters, pagedCards, defaultAvatar,
            showUploadModal, uploadSection, guide, uploadDialog, uploadTitle, uploadStep, uploadPlace, uploadDragging, dropUploadFile, zoneName: UploadZone.zoneName, audienceName: UploadZone.audienceName, closeUpload, continueUpload, finishCertification,
            isCertifiedAuthor, needsCertification, certificationEndpoint, userAuthHeaders, rulesPanel, showSearchModal, searchTrigger, searchInput, openSearch, closeSearch,
            searchDraft, searchMode, setSearchMode, searchPlaceholder, publicAuthors: authorLookup.result, submitWorkSearch, onSearchEnter, showUserMenu, uploadingCard, uploadingTemplate, isUploading, isUploadingTemplate,
            editingTemplate, showTemplateEditModal, isTemplateEditSaving, startEditTemplate, handleEditTemplateFileSelect, confirmEditTemplate,
            selectedTemplate, selectedTemplateLoading, selectedTemplatePreviewItems, openTemplateDetail, closeTemplateDetail,
            handleFileSelect, handleTemplateFileSelect, confirmUpload, confirmTemplateUpload, handleUploadClick,
            downloadTemplate, reviewTemplate, deleteTemplate, toggleTemplateFeatured, formatFileSize, isTemplateOwnedByCurrentUser, canViewTemplateDownloads, computeTemplateHeat,
            isPublishedCard, isPrivateCard, holdLabel, formatDate, openVisibility, confirmVisibility,
            visibilityDialog, visibilityTarget, visibilityBusy, visibilityReason, visibilityReasonLength, visibilityError,
            selectedCard, previewCard, downloadCard, deleteCard, deleteDialog, deleteTarget, deleteBusy, deleteError, confirmDeleteCard, toggleFeatured, reviewCard, markCardThumbnailLoaded, markCardThumbnailError,
            rphubImportOrigin, preparingCardIds, isSelectedCardImporting, cardTransferProgress,
            previewOpening, previewCancel, cancelPreviewLoad, closeSelectedCard,
            toasts, currentTab, contentSection, myUploadedIds, popularTags, visiblePopularTags, showPopularTagsToggle, searchTagPool, modalPopularTags, refreshSearchTags, searchTag,
            isUiTemplateCard, uiTemplateCardsCount, emptyStateTitle, emptyStateDescription, emptyStateActionLabel, showEmptyStateAction, uploadButtonLabel,
            formatTemplateVariableBadge,
            windowWidth,
            isAdmin, canModerate, openMine, viewingOwnCards, isReviewQueue, handleLogoClick, handleAdminLogout, renderMarkdown, renderAnnouncementMarkdown, rulesDialog, openRecommendationRules, onAnnouncementLink, renderUiTemplatePreview,
            showAdminLogin, adminLoginForm, adminLoginError, handleAdminLogin,
            downloadCredits, computeHeat, shelfHeat,
            showHeatEditModal, editingHeatCard, editingHeatType, heatEditForm, openHeatEdit, submitHeatEdit,
            cardReader, detailCover, coverBinding, useCoverFallback, canDownloadSelectedCard, canImportSelectedCard, downloadButtonLabel, selectedCardHasComplexUi,
            // User Auth
            isLoggedIn, currentUser, showUserAuthModal, userAuthMode, userAuthForm, userAuthError,
            forgotStep, forgotVerifiedEmail, forgotConfirm, forgotChecking, verifyForgotCode, backToForgotVerify, authStepEntered,
            announcement, showAnnouncementModal, announcementConfirmCountdown, closeAnnouncement,
            authTitle, authSubtitle, emailCodeSending, emailCodeCooldown, emailCodeMessage,
            handleUserAuth, handleUserLogout, sendAuthEmailCode,
            passwordRenewal, openPasswordChange, isSystemRejection,
            renewForm, canRenewByPassword, useCurrentPasswordRenewal, useEmailRenewal,
            showEmailBindModal, emailChangeMode, openEmailChange, bindEmailForm, bindEmailError, bindEmailMessage, bindEmailSending, bindEmailCooldown, sendBindEmailCode, handleBindEmail,
            showNewApiModal, newApiRewardLoading, newApiSaving, newApiUnbinding, newApiRedeeming, newApiReward, newApiForm,
            openNewApiModal, rewardError, tipsError, tipsLoading, loadReceivedTips, bindNewApiUser, unbindNewApiUser, redeemNewApiQuota, formatCookieAmount,
            showUserSettingsModal, userSettingsSaving, userSettingsForm, openUserSettingsModal, saveUserSettings,
            authTurnstileRef, bindTurnstileRef, turnstileState, resetTurnstile,
            // R18
            r18Confirmed, showR18Modal, isR18Card, showR18Disclaimer, confirmR18,
            // Edit Card
            editingCard, canEditCard, editingAsAuthor, showEditModal, isEditUploading, editFileReading, startEditCard, handleEditFileSelect, confirmEditCard,
            // Visit Tracking
            totalVisits,
            tagsExpanded, showTagLibrary, allTags, visibleTagLibrary, tagLibraryLoadSentinel, tagLibraryDisplayTotal, tagLibraryLoading,
            tagLibraryPane, tagPosition, restoreTagLibrary,
            catalogPageSize, currentPage, totalPages, pageNumbers, turningCatalogPage, currentListLength, goToPage, jumpPageInput, jumpToPage
        };
    }
});

// Hold each private cover only for the lifetime of its image element.
const imageReads = new WeakMap();
const releaseCardImage = element => {
    const state = imageReads.get(element);
    if (!state) return;
    state.controller?.abort();
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    imageReads.delete(element);
};
const loadCardImage = async element => {
    const state = imageReads.get(element);
    if (!state || !state.url) return;
    if (!state.read) {
        if (element.getAttribute('src') !== state.url) element.src = state.url;
        return;
    }
    const controller = new AbortController();
    state.controller = controller;
    try {
        const blob = await state.read(controller.signal);
        if (controller.signal.aborted || imageReads.get(element) !== state) return;
        state.objectUrl = URL.createObjectURL(blob);
        element.src = state.objectUrl;
    } catch {
        // Native image loading retains the existing scoped asset-cookie path.
        if (!controller.signal.aborted && imageReads.get(element) === state) element.src = state.url;
    }
};
const cardImageObserver = 'IntersectionObserver' in window
    ? new IntersectionObserver(entries => {
        entries.forEach(entry => {
            if (!entry.isIntersecting) return;
            loadCardImage(entry.target);
            cardImageObserver.unobserve(entry.target);
        });
    }, { rootMargin: '200px 0px' })
    : null;
// An excerpt can resize the whole shelf. Finish measuring every title before
// applying its line count on the next frame, outside ResizeObserver delivery.
const pendingTitleLines = new Map();
let titleLinesFrame = 0;
function applyTitleLines() {
    titleLinesFrame = 0;
    for (const [title, lines] of pendingTitleLines) {
        const card = title.closest('.content-card, .arrival-list > li');
        if (card && card.dataset.titleLines !== lines) card.dataset.titleLines = lines;
    }
    pendingTitleLines.clear();
}
const titleLineObserver = 'ResizeObserver' in window
    ? new ResizeObserver(entries => {
        for (const { target, contentRect } of entries) {
            const lineHeight = parseFloat(getComputedStyle(target).lineHeight);
            pendingTitleLines.set(target, String(Math.round(contentRect.height / lineHeight)));
        }
        if (!titleLinesFrame) titleLinesFrame = requestAnimationFrame(applyTitleLines);
    })
    : null;
function positionTabUnderline(group, switched = false) {
    const active = group.querySelector(':scope > [aria-pressed="true"], :scope > [aria-selected="true"]');
    if (!active) {
        group.removeAttribute('data-underline');
        group.removeAttribute('data-tab-switched');
        return;
    }
    const x = active.offsetLeft + 'px';
    const y = active.offsetTop + 'px';
    const width = String(active.offsetWidth);
    const height = active.offsetHeight + 'px';
    const style = group.style;
    const rowChanged = style.getPropertyValue('--tab-top') !== y;
    const resized = style.getPropertyValue('--tab-x') !== x || style.getPropertyValue('--tab-width') !== width
        || style.getPropertyValue('--tab-height') !== height;
    // A real switch glides within its row. Wrapping or resizing snaps to the new geometry.
    if (rowChanged || (!switched && resized)) group.removeAttribute('data-tab-switched');
    else if (switched && group.hasAttribute('data-underline')) group.setAttribute('data-tab-switched', '');
    style.setProperty('--tab-x', x);
    style.setProperty('--tab-top', y);
    style.setProperty('--tab-width', width);
    style.setProperty('--tab-height', height);
    group.dataset.underline = '';
}
app.directive('active-underline', {
    mounted(group) {
        positionTabUnderline(group);
        if (!window.ResizeObserver) return;
        group._tabResize = new ResizeObserver(() => positionTabUnderline(group));
        for (const button of group.children) group._tabResize.observe(button);
        group._tabResize.observe(group);
    },
    updated(group, binding) {
        if (binding.value !== binding.oldValue) positionTabUnderline(group, true);
    },
    unmounted(group) { group._tabResize?.disconnect(); }
});
// Load each decoration on its first enabled card. The catalogue can mount on its own.
function lazyCardDirective(load) {
    let directive;
    let requested = false;
    let waiting = new Map();

    function apply(hook, el, binding) {
        if (directive) return directive[hook](el, binding);
        if (!waiting) return;
        if (!binding.value) {
            waiting.delete(el);
            return;
        }
        waiting.set(el, binding.value);
        if (requested) return;
        requested = true;
        load().then(module => {
            directive = module.default;
            for (const [tile, value] of waiting) directive.mounted(tile, { value });
        }).catch(error => console.warn('Could not apply card decoration:', error))
            .finally(() => { waiting = null; });
    }

    return {
        mounted(el, binding) { apply('mounted', el, binding); },
        updated(el, binding) {
            if (binding.value !== binding.oldValue) apply('updated', el, binding);
        },
        beforeUnmount(el) {
            waiting?.delete(el);
            directive?.beforeUnmount(el);
        }
    };
}
app.directive('cover-tone', lazyCardDirective(() => import('/card-cover-tone.js')));
app.directive('shelf-enter', lazyCardDirective(() => import('/shelf-entrance.js')));
app.directive('recommendation-impression', discoveryHistory.directive);
app.directive('title-lines', {
    mounted: element => titleLineObserver?.observe(element),
    unmounted(element) {
        titleLineObserver?.unobserve(element);
        pendingTitleLines.delete(element);
    }
});
const observeCardImage = (element, binding) => {
    const value = binding.value;
    const next = typeof value === 'string' ? { url: value } : value;
    const previous = imageReads.get(element);
    if (previous && previous.url === next.url && previous.scope === next.scope) return;
    releaseCardImage(element);
    imageReads.set(element, next);
    element.dataset.lazySource = next.url;
    delete element.dataset.fallback;
    delete element.dataset.triedPreview;
    if (element.hasAttribute('data-card-id')) element.style.opacity = '0';
    if (cardImageObserver) cardImageObserver.observe(element);
    else loadCardImage(element);
};
app.directive('lazy-card-image', {
    mounted: observeCardImage,
    updated: observeCardImage,
    unmounted(element) {
        cardImageObserver?.unobserve(element);
        releaseCardImage(element);
    }
});
// A press that starts inside a dialog and is released on its backdrop is a drag, not a click on the backdrop,
// so the dialog stays open.
let pressTarget = null;
document.addEventListener('pointerdown', (event) => { pressTarget = event.target; }, true);
document.addEventListener('click', (event) => {
    if (event.target !== pressTarget && event.target.matches?.('.fixed.inset-0')) event.stopPropagation();
}, true);
app.component('st-icon', StudioShell.icon);
app.component('work-metrics', WorkMetrics);
app.component('scan-brief', ScanView.brief);
app.component('scan-report', ScanView.report);
app.component('zone-picker', UploadZone.picker);
app.component('free-zone-rules', UploadZone.rules);
app.component('free-zone-verdict', UploadZone.verdict);
app.component('card-review-actions', {
    setup() { return inject('cardDetail'); },
    template: '#card-review-actions'
});
// 广场详情页的预览框，投稿前预览开场白和 UI 用。
if (window.SquareFrame) app.component('square-frame', window.SquareFrame);
StudioShell.bind(app.mount('#app'));
