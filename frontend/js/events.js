// static/js/events.js
let currentAudio = null;

export const TTS_Events = {
    // 事件监听器存储
    _listeners: {},

    /**
     * 注册事件监听器
     * @param {string} eventName - 事件名称
     * @param {Function} callback - 回调函数
     */
    on(eventName, callback) {
        if (!this._listeners[eventName]) {
            this._listeners[eventName] = [];
        }
        this._listeners[eventName].push(callback);
        console.log(`[TTS_Events] ✅ 已注册事件监听: ${eventName}`);
    },

    /**
     * 移除事件监听器
     * @param {string} eventName - 事件名称
     * @param {Function} callback - 回调函数
     */
    off(eventName, callback) {
        if (!this._listeners[eventName]) return;

        const index = this._listeners[eventName].indexOf(callback);
        if (index > -1) {
            this._listeners[eventName].splice(index, 1);
            console.log(`[TTS_Events] ✅ 已移除事件监听: ${eventName}`);
        }
    },

    /**
     * 触发事件
     * @param {string} eventName - 事件名称
     * @param {*} data - 事件数据
     */
    emit(eventName, data) {
        if (!this._listeners[eventName]) return;

        console.log(`[TTS_Events] 📤 触发事件: ${eventName}`, data);
        this._listeners[eventName].forEach(callback => {
            try {
                callback(data);
            } catch (error) {
                console.error(`[TTS_Events] ❌ 事件回调执行失败 (${eventName}):`, error);
            }
        });
    },

    init() {
        this.bindClickEvents();
        this.bindMessageEvents();
        this.bindMenuEvents();
        this.initAutoPlay();
        this.initManualPlayButton();
        console.log("✅[Events] 事件监听器已加载");
    },

    // ============ 自动连播 (按 DOM 顺序续播新出现的语音气泡) ============
    _autoPlayInited: false,
    _autoPlayedKeys: new Set(),

    initAutoPlay() {
        if (this._autoPlayInited) return;
        this._autoPlayInited = true;
        // 任意气泡变 ready 都尝试一次续播 (覆盖缓存命中 + 新生成两条路径)
        this.on('audio_ready', () => {
            // 略延迟, 给同一帧内可能并发就绪的多个气泡一个稳定的 DOM 顺序
            setTimeout(() => this.tryAutoPlayNext(), 50);
        });
    },

    isAutoPlayEnabled() {
        const s = window.TTS_State && window.TTS_State.CACHE && window.TTS_State.CACHE.settings;
        return !!(s && s.auto_play);
    },

    /**
     * 把当前页面上所有已存在的气泡标记为"已播过"
     * 防止用户开开关或刷新后, 把整段历史从头朗读一遍
     */
    markAllExistingAsPlayed() {
        const before = this._autoPlayedKeys.size;
        $('.voice-bubble').each((_, el) => {
            const k = $(el).attr('data-key');
            if (k) this._autoPlayedKeys.add(k);
        });
        console.log(`[AutoPlay] 历史气泡已忽略 (${before} -> ${this._autoPlayedKeys.size})`);
    },

    /**
     * 在 DOM 顺序中找下一个该播的气泡
     * - 跳过已播过的
     * - 跳过 waiting 状态 (waiting = 没被调度过, 永远不会就绪, 不能阻塞)
     * - 遇到 loading/queued/generating 才阻塞 (这些会就绪, 等它即可保持顺序)
     */
    findNextAutoPlayBubble() {
        const all = document.querySelectorAll('.voice-bubble');
        for (const el of all) {
            const $b = $(el);
            const k = $b.attr('data-key');
            if (!k || this._autoPlayedKeys.has(k)) continue;
            const status = $b.attr('data-status');
            if (status === 'ready') {
                const url = $b.attr('data-audio-url') || $b.data('audio-url');
                if (url) return { $b, key: k, url };
                // ready 但没 url, 视为异常, 跳过别阻塞
                this._autoPlayedKeys.add(k);
                continue;
            }
            // 真在生成中 -> 阻塞等它, 保证按顺序播
            if (status === 'loading' || status === 'queued' || status === 'generating') {
                return null;
            }
            // waiting / error / 其他: 跳过, 不影响后续 ready 气泡的播放
            // (waiting 一般是历史消息没被调度, 不会自然变 ready)
            // 不加入 _autoPlayedKeys, 这样后面 schedule 完成它真就绪后还能被发现
        }
        return null;
    },

    /**
     * 公开方法: 重置自动播放屏蔽集 (供 console / 其他模块调用)
     * 调用后所有未播过状态都会被重置, ▶念 / 自动连播 会重新考虑所有 ready 气泡
     */
    resetAutoPlayMemory() {
        const n = this._autoPlayedKeys.size;
        this._autoPlayedKeys.clear();
        this._refreshManualPlayBadge();
        console.log(`[AutoPlay] 屏蔽集已清空 (释放 ${n} 条)`);
    },

    tryAutoPlayNext() {
        if (!this.isAutoPlayEnabled()) return;
        if (currentAudio) return; // 用户在听 / 自己在播, 别打断

        const next = this.findNextAutoPlayBubble();
        if (!next) return;

        this._autoPlayedKeys.add(next.key);
        // 复用 playAudio 的视觉动画 + currentAudio 锁
        this.playAudio(next.key, next.url);

        // 给当前 audio 叠加一个 ended 钩子用来续播
        // 注意: 用户中途点别的气泡会触发 currentAudio.pause(), 不会触发 ended, 所以不会乱续播
        if (currentAudio) {
            currentAudio.addEventListener('ended', () => {
                setTimeout(() => this.tryAutoPlayNext(), 80);
            }, { once: true });
        }
        this._refreshManualPlayBadge();
    },

    /**
     * 手动强制播下一条 (无视 auto_play 开关; 用户点击 = 用户手势, 解除浏览器自动播放策略)
     * 播完后自动续下一条 (链式), 直到点了暂停或没有可播为止
     */
    forcePlayNext() {
        const next = this.findNextAutoPlayBubble();
        if (!next) {
            console.log('[ManualPlay] 没有未播过的就绪气泡');
            return false;
        }
        this._autoPlayedKeys.add(next.key);
        this.playAudio(next.key, next.url);

        if (currentAudio) {
            currentAudio.addEventListener('ended', () => {
                setTimeout(() => this.forcePlayNext(), 80);
            }, { once: true });
        }
        this._refreshManualPlayBadge();
        return true;
    },

    getUnreadCount() {
        let n = 0;
        document.querySelectorAll('.voice-bubble[data-status="ready"]').forEach(el => {
            const k = el.getAttribute('data-key');
            if (k && !this._autoPlayedKeys.has(k)) n++;
        });
        return n;
    },

    _refreshManualPlayBadge() {
        const $btn = $('#tts-manual-play-btn');
        if (!$btn.length) return;
        const n = this.getUnreadCount();
        $btn.find('.tts-mp-count').text(n);
        $btn.toggleClass('has-unread', n > 0);
    },

    initManualPlayButton() {
        if ($('#tts-manual-play-btn').length) return;

        // 注入按钮 (固定屏幕底部居中, 和心率 / TTS 配置浮动按钮分开避免挤)
        $('body').append(`
            <div id="tts-manual-play-btn" title="点一下顺序播放当前对话里下一条还没听过的语音">
                <span class="tts-mp-icon">▶</span>
                <span class="tts-mp-text">念</span>
                <span class="tts-mp-count">0</span>
            </div>
        `);

        // 内联 CSS, 不依赖后端 style.css 加载
        if (!document.getElementById('tts-manual-play-style')) {
            $('head').append(`
                <style id="tts-manual-play-style">
                    #tts-manual-play-btn {
                        position: fixed;
                        right: 20px;
                        bottom: 80px;
                        z-index: 99998;
                        padding: 10px 16px;
                        border-radius: 24px;
                        background: linear-gradient(135deg, #8B5CF6 0%, #EC4899 100%);
                        color: #fff;
                        font-size: 14px;
                        font-weight: 600;
                        cursor: pointer;
                        user-select: none;
                        box-shadow: 0 4px 14px rgba(139, 92, 246, 0.45);
                        display: inline-flex;
                        align-items: center;
                        gap: 6px;
                        transition: transform 0.12s ease, box-shadow 0.18s ease, opacity 0.18s ease;
                        opacity: 0.6;
                    }
                    #tts-manual-play-btn:hover { transform: translateY(-1px); box-shadow: 0 6px 18px rgba(139, 92, 246, 0.6); opacity: 1; }
                    #tts-manual-play-btn:active { transform: translateY(0); }
                    #tts-manual-play-btn.has-unread { opacity: 1; animation: ttsMpPulse 1.6s ease-in-out infinite; }
                    #tts-manual-play-btn .tts-mp-icon { font-size: 11px; }
                    #tts-manual-play-btn .tts-mp-count {
                        background: rgba(255, 255, 255, 0.28);
                        padding: 1px 8px;
                        border-radius: 10px;
                        font-size: 12px;
                        min-width: 18px;
                        text-align: center;
                    }
                    @keyframes ttsMpPulse {
                        0%,100% { box-shadow: 0 4px 14px rgba(139, 92, 246, 0.45); }
                        50%     { box-shadow: 0 4px 20px rgba(236, 72, 153, 0.7); }
                    }
                </style>
            `);
        }

        // 点击 = 强制播下一条 (用户手势, 解锁自动播放策略)
        $(document).off('click.ttsManualPlay').on('click.ttsManualPlay', '#tts-manual-play-btn', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const ok = this.forcePlayNext();
            if (!ok) {
                // 没有可播的, 抖一下让用户感知
                $('#tts-manual-play-btn').css('transform', 'translateX(3px)');
                setTimeout(() => $('#tts-manual-play-btn').css('transform', ''), 80);
            }
        });

        // 监听 audio_ready, 让红点数字实时更新
        this.on('audio_ready', () => this._refreshManualPlayBadge());

        // 兜底: 每 2 秒刷一次 (DOM 增删 / 用户在不同 chat 切换时)
        setInterval(() => this._refreshManualPlayBadge(), 2000);

        console.log('[ManualPlay] ▶念 浮动按钮已注入');
    },

    playAudio(key, audioUrl) {
        if (currentAudio) {
            currentAudio.pause();
            currentAudio = null;
        }

        // 定义动画同步函数 (使用 filter 方法避免特殊字符导致选择器语法错误)
        const setAnim = (active) => {
            const func = active ? 'addClass' : 'removeClass';
            // 使用 filter + 属性比较，避免 key 中的特殊字符破坏选择器
            $('.voice-bubble').filter(function () {
                return $(this).attr('data-key') === key;
            })[func]('playing');
            $('iframe').each(function () {
                try {
                    $(this).contents().find('.voice-bubble').filter(function () {
                        return $(this).attr('data-key') === key;
                    })[func]('playing');
                } catch (e) { }
            });
        };

        if (!audioUrl) return;
        const audio = new Audio(audioUrl);
        currentAudio = audio;

        setAnim(true);

        audio.onended = () => {
            currentAudio = null;
            setAnim(false);
        };

        audio.onerror = () => {
            console.error("音频播放出错");
            setAnim(false);
            currentAudio = null;
        };

        audio.play();
    },

    handleContextMenu(e, $btn) {
        e.preventDefault();

        if ($btn.attr('data-status') !== 'ready') return;

        const $menu = $('#tts-bubble-menu');
        $menu.data('target', $btn);

        let clientX = e.clientX;
        let clientY = e.clientY;

        if (e.originalEvent && e.originalEvent.touches && e.originalEvent.touches.length > 0) {
            clientX = e.originalEvent.touches[0].clientX;
            clientY = e.originalEvent.touches[0].clientY;
        }

        let left = clientX + 10;
        let top = clientY + 10;
        if (left + 150 > $(window).width()) left = $(window).width() - 160;
        if (top + 160 > $(window).height()) top = $(window).height() - 170;

        $menu.css({ top: top + 'px', left: left + 'px' }).fadeIn(150);
    },

    bindClickEvents() {
        $(document).on('click', '.voice-bubble', (e) => {
            const $btn = $(e.currentTarget);
            const charName = $btn.data('voice-name');
            const CACHE = window.TTS_State.CACHE;
            const Scheduler = window.TTS_Scheduler;

            if ($btn.attr('data-status') === 'ready') {
                const audioUrl = $btn.attr('data-audio-url') || $btn.data('audio-url');

                if (!audioUrl) {
                    $btn.attr('data-status', 'error').removeClass('playing');
                    alert("音频加载失败,请刷新页面重试");
                    return;
                }

                if ($btn.hasClass('playing')) {
                    if (currentAudio) {
                        currentAudio.pause();
                        currentAudio = null;
                    }
                    $('.voice-bubble').removeClass('playing');
                    $('iframe').each(function () {
                        try { $(this).contents().find('.voice-bubble').removeClass('playing'); } catch (e) { }
                    });
                    return;
                }

                const key = $btn.data('key') || Scheduler.getTaskKey(charName, $btn.data('text'));
                $btn.attr('data-key', key);

                this.playAudio(key, audioUrl);
            }
            else if ($btn.attr('data-status') === 'waiting' || $btn.attr('data-status') === 'error') {
                if (CACHE.settings.enabled === false) {
                    alert('TTS 功能可能已关闭,请检查设置后重试');
                    return;
                }

                if (!CACHE.mappings[charName]) {
                    if (window.TTS_UI) {
                        // 修复竞态条件：先刷新数据，确保模型列表已加载，再弹出面板
                        const showPanelAndFill = () => {
                            window.TTS_UI.showDashboard();
                            $('#tts-new-char').val(charName);
                            $('#tts-new-model').focus();
                            setTimeout(() => {
                                alert(`⚠️ 角色 "${charName}" 尚未绑定 TTS 模型。\n已为您自动填好角色名，请在右侧选择模型并点击"绑定"！`);
                            }, 100);
                        };

                        if (window.TTS_UI.CTX && window.TTS_UI.CTX.Callbacks && window.TTS_UI.CTX.Callbacks.refreshData) {
                            // 先刷新数据，完成后再弹出面板（确保模型列表已加载）
                            window.TTS_UI.CTX.Callbacks.refreshData()
                                .then(showPanelAndFill)
                                .catch((err) => {
                                    console.warn('[TTS] 刷新数据失败，仍弹出面板:', err);
                                    showPanelAndFill(); // 即使失败也弹出面板
                                });
                        } else {
                            // 降级处理：直接弹出
                            showPanelAndFill();
                        }
                    }
                    return;
                }

                // 获取或生成 key
                const key = $btn.data('key') || Scheduler.getTaskKey(charName, $btn.data('text'));
                $btn.attr('data-key', key);

                // 无论是否缓存,先停止当前播放
                if (CACHE.audioMemory[key]) {
                    this.playAudio(key, CACHE.audioMemory[key]);
                    return;
                }

                // 准备生成
                if (CACHE.settings.enabled === false) { alert('TTS 插件已关闭'); return; }

                // 尝试定位真实 DOM 按钮 (使用 filter 方法避免特殊字符导致选择器语法错误)
                let $realBtn = null;
                $('iframe').each(function () {
                    try {
                        const b = $(this).contents().find('.voice-bubble').filter(function () {
                            return $(this).attr('data-key') === key;
                        });
                        if (b.length) $realBtn = b;
                    } catch (e) { }
                });
                if (!$realBtn || !$realBtn.length) {
                    $realBtn = $('.voice-bubble').filter(function () {
                        return $(this).attr('data-key') === key;
                    });
                }

                // 执行调度
                if ($realBtn && $realBtn.length) {
                    $realBtn.attr('data-key', key);
                    $realBtn.removeClass('error').attr('data-status', 'waiting');
                    Scheduler.addToQueue($realBtn);
                    Scheduler.run();
                } else {
                    $btn.removeClass('error');
                    $btn.data('auto-play-after-gen', true);
                    Scheduler.addToQueue($btn);
                    Scheduler.run();
                }
            }
        });

        $(document).on('contextmenu', '.voice-bubble', (e) => {
            this.handleContextMenu(e, $(e.currentTarget));
        });

        $(document).on('click', (e) => {
            if (!$(e.target).closest('#tts-bubble-menu').length) {
                $('#tts-bubble-menu').fadeOut(100);
            }
        });
    },

    bindMessageEvents() {
        window.addEventListener('message', (event) => {
            if (!event.data || event.data.type !== 'play_tts') return;

            const { key, text, charName, emotion } = event.data;
            const CACHE = window.TTS_State.CACHE;
            const Scheduler = window.TTS_Scheduler;

            if (!CACHE.mappings[charName]) {
                if (window.TTS_UI) {
                    // 修复竞态条件：先刷新数据，确保模型列表已加载，再弹出面板
                    const showPanelAndFill = () => {
                        window.TTS_UI.showDashboard();
                        $('#tts-new-char').val(charName);
                        $('#tts-new-model').focus();
                        setTimeout(() => {
                            alert(`⚠ 角色 "${charName}" 尚未绑定 TTS 模型。\n请为该角色配置后重试,面板已自动打开,请选择模型并点击绑定。`);
                        }, 100);
                    };

                    if (window.TTS_UI.CTX && window.TTS_UI.CTX.Callbacks && window.TTS_UI.CTX.Callbacks.refreshData) {
                        // 先刷新数据，完成后再弹出面板（确保模型列表已加载）
                        window.TTS_UI.CTX.Callbacks.refreshData()
                            .then(showPanelAndFill)
                            .catch((err) => {
                                console.warn('[TTS] 刷新数据失败，仍弹出面板:', err);
                                showPanelAndFill(); // 即使失败也弹出面板
                            });
                    } else {
                        // 降级处理：直接弹出
                        showPanelAndFill();
                    }
                }
                return;
            }

            if (CACHE.audioMemory[key]) {
                this.playAudio(key, CACHE.audioMemory[key]);
                return;
            }

            if (CACHE.settings.enabled === false) { alert('TTS 功能已关闭'); return; }

            let $realBtn = null;
            $('iframe').each(function () {
                try {
                    const b = $(this).contents().find(`.voice-bubble[data-key='${key}']`);
                    if (b.length) $realBtn = b;
                } catch (e) { }
            });
            if (!$realBtn || !$realBtn.length) $realBtn = $(`.voice-bubble[data-key='${key}']`);

            if ($realBtn && $realBtn.length) {
                $realBtn.attr('data-key', key);
                $realBtn.removeClass('error').attr('data-status', 'waiting');
                Scheduler.addToQueue($realBtn);
                Scheduler.run();
            } else {
                console.warn("[TTS] 按钮DOM丢失,等待DOM刷新后重试...");
                setTimeout(() => { window.postMessage(event.data, '*'); }, 200);
            }
        });
    },

    async downloadAudio(audioUrl, speaker, text) {
        if (!audioUrl) {
            alert("无法下载:音频文件不存在");
            return;
        }

        const cleanText = text.substring(0, 50).replace(/[<>:"/\\|?*\x00-\x1F]/g, '_');
        const filename = `${speaker}:${cleanText}.wav`;

        try {
            // 🎯 统一下载逻辑:先 fetch 再下载,避免浏览器直接打开文件
            console.log('[Download] 开始下载:', audioUrl);

            const response = await fetch(audioUrl);
            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }

            const blob = await response.blob();
            const downloadUrl = URL.createObjectURL(blob);

            const a = document.createElement('a');
            a.href = downloadUrl;
            a.download = filename;
            document.body.appendChild(a);
            a.click();

            setTimeout(() => {
                document.body.removeChild(a);
                URL.revokeObjectURL(downloadUrl);
            }, 100);

            console.log('[Download] ✅ 下载成功:', filename);
            window.TTS_Utils.showNotification("✅ 下载成功: " + filename, "success");
        } catch (e) {
            console.error("[Download] ❌ 下载失败:", e);
            alert("❌下载失败: " + e.message);
        }
    },

    bindMenuEvents() {
        $(document).on('click', '#tts-action-download', async () => {
            const $btn = $('#tts-bubble-menu').data('target');
            $('#tts-bubble-menu').fadeOut(100);

            if (!$btn || !$btn.length) return;

            const audioUrl = $btn.attr('data-audio-url') || $btn.data('audio-url');
            const speaker = $btn.data('voice-name') || 'Unknown';
            const text = $btn.data('text') || '';

            await window.TTS_Events.downloadAudio(audioUrl, speaker, text);
        });

        $(document).on('click', '#tts-action-reroll', async () => {
            const $btn = $('#tts-bubble-menu').data('target');
            $('#tts-bubble-menu').fadeOut(100);

            if (!$btn || !$btn.length) return;

            const serverFilename = $btn.attr('data-server-filename');

            if (!serverFilename) {
                console.warn("未找到服务器文件名记录,跳过删除缓存,直接重新生成");
                resetAndRegen($btn);
                return;
            }

            if (!confirm("确定要清除缓存并重新生成吗?")) return;

            try {
                console.log(`准备删除服务器缓存: ${serverFilename}`);
                await window.TTS_API.deleteCache(serverFilename);
                console.log(`[Re-roll] 服务器缓存 ${serverFilename} 已删除`);
            } catch (e) {
                console.warn("删除服务器缓存失败,可能文件已不存在,继续执行重新生成", e);
            }

            $btn.removeAttr('data-server-filename');
            resetAndRegen($btn);
        });

        function resetAndRegen($btn) {
            const key = $btn.data('key');
            const CACHE = window.TTS_State.CACHE;
            const Scheduler = window.TTS_Scheduler;

            if (key && CACHE.audioMemory[key]) {
                URL.revokeObjectURL(CACHE.audioMemory[key]);
                delete CACHE.audioMemory[key];
            }

            if ($btn.hasClass('playing')) {
                if (window.TTS_Events.playAudio) window.TTS_Events.playAudio(null, null);
            }

            $btn.attr('data-status', 'waiting')
                .removeClass('ready error playing')
                .css('opacity', '0.6');

            Scheduler.addToQueue($btn);
            Scheduler.run();
        }


        $(document).on('click', '#tts-action-fav', async () => {
            const $btn = $('#tts-bubble-menu').data('target');
            $('#tts-bubble-menu').fadeOut(100);
            if (!$btn) return;

            const serverFilename = $btn.attr('data-server-filename');
            if (!serverFilename) {
                alert("无法收藏:未找到源文件(可能是旧缓存)");
                return;
            }

            const msgFingerprint = window.TTS_Utils.getEnhancedFingerprint($btn);
            const branchId = window.TTS_Utils.getCurrentChatBranch();

            let context = [];
            try {
                if (window.SillyTavern && window.SillyTavern.getContext) {
                    const stContext = window.SillyTavern.getContext();
                    const chatMessages = stContext.chat;

                    const recentMessages = chatMessages.slice(-4, -1);
                    context = recentMessages.map(msg => {
                        const text = msg.mes || '';
                        return text.substring(0, 100) + (text.length > 100 ? "..." : "");
                    });
                } else {
                    throw new Error('API not available');
                }
            } catch (e) {
                let $msgContainer = $btn.closest('.mes, .message-body');
                if ($msgContainer.length) {
                    let $prev = $msgContainer.prevAll('.mes, .message-body').slice(0, 3);
                    $($prev.get().reverse()).each((i, el) => {
                        let text = $(el).find('.mes_text, .markdown-content').text() || $(el).text();
                        context.push(text.substring(0, 100) + "...");
                    });
                }
            }

            const favItem = {
                char_name: $btn.data('voice-name') || "Unknown",
                text: $btn.data('text'),
                filename: serverFilename,
                audio_url: $btn.attr('data-audio-url'),
                fingerprint: msgFingerprint,
                chat_branch: branchId,
                context: context,
                emotion: $btn.data('voice-emotion') || $btn.attr('data-voice-emotion') || ""
            };

            try {
                await window.TTS_API.addFavorite(favItem);
                window.TTS_Utils.showNotification("✅ 已收藏到分支: " + branchId, "success");
            } catch (e) {
                console.error(e);
                alert("收藏失败: " + e.message);
            }
        });
    }
};
