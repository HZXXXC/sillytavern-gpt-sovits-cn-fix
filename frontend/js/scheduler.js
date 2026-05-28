// static/js/scheduler.js

// 把目录名 (Japanese/Chinese/English) 映射为 GPT-SoVITS 的语言代码
function langDirToCode(name) {
    if (!name) return 'zh';
    if (name === 'Japanese' || name === '日语') return 'ja';
    if (name === 'English' || name === '英语') return 'en';
    return 'zh';
}

// 自动检测要合成的文本语言: 假名 > 汉字 > 字母
function detectTextLang(text) {
    if (!text) return 'zh';
    if (/[\u3040-\u309F\u30A0-\u30FF]/.test(text)) return 'ja'; // 平假名 / 片假名
    if (/[\u4E00-\u9FFF]/.test(text)) return 'zh';               // 汉字
    if (/[A-Za-z]/.test(text)) return 'en';
    return 'zh';
}

export const TTS_Scheduler = {
    queue: [],
    isRunning: false,

    updateStatus($btn, status) {
        $btn.attr('data-status', status).removeClass('playing loading error');

        if (status === 'queued' || status === 'generating') {
            $btn.addClass('loading');
        }
        else if (status === 'error') {
            $btn.addClass('error');
            $btn.css('opacity', '');
        }

        if (status === 'ready') {
            $btn.css('opacity', '');
            // 通知监听者: 此气泡音频已可播 (覆盖缓存命中 + 新生成两条路径)
            if (window.TTS_Events && typeof window.TTS_Events.emit === 'function') {
                window.TTS_Events.emit('audio_ready', { $btn, key: $btn.attr('data-key') });
            }
        }
    },

    getTaskKey(charName, text) {
        return `${charName}_${text}`;
    },

    validateModel(modelName, config) {
        let missing = [];
        if (!config.gpt_path) missing.push("GPT权重");
        if (!config.sovits_path) missing.push("SoVITS权重");

        const langs = config.languages || {};
        if (Object.keys(langs).length === 0) {
            missing.push("参考音频 (reference_audios)");
        }

        if (missing.length > 0) {
            window.TTS_Utils.showNotification(`模型 "${modelName}" 缺失: ${missing.join(', ')}`, 'error');
            return false;
        }
        return true;
    },

    scanAndSchedule() {
        const settings = window.TTS_State.CACHE.settings;
        const mappings = window.TTS_State.CACHE.mappings;

        if (settings.enabled === false) return;

        const $lastMessage = $('.mes_text').last();
        $lastMessage.find('.voice-bubble[data-status="waiting"]').each((_, btn) => {
            const charName = $(btn).data('voice-name');
            if (mappings[charName]) {
                this.addToQueue($(btn));
            }
        });
        if (!this.isRunning && this.queue.length > 0) this.run();
    },

    addToQueue($btn) {
        if ($btn.attr('data-status') !== 'waiting') return;

        const CACHE = window.TTS_State.CACHE;
        const charName = $btn.data('voice-name');
        const text = $btn.data('text');
        const key = this.getTaskKey(charName, text);

        // 【修复】规范化情绪参数：空字符串、null、undefined 统一转为 'default'
        const rawEmotion = $btn.data('voice-emotion');
        const normalizedEmotion = (rawEmotion && rawEmotion.trim() !== '') ? rawEmotion : 'default';

        // 一级缓存
        if (CACHE.audioMemory[key]) {
            $btn.data('audio-url', CACHE.audioMemory[key]);
            this.updateStatus($btn, 'ready');
            return;
        }
        if (CACHE.pendingTasks.has(key)) {
            this.updateStatus($btn, 'queued');
            return;
        }

        this.updateStatus($btn, 'queued');
        CACHE.pendingTasks.add(key);
        this.queue.push({ charName, emotion: normalizedEmotion, text, key, $btn });
    },

    async run() {
        const CACHE = window.TTS_State.CACHE;

        if (CACHE.settings.enabled === false) {
            this.isRunning = false;
            this.queue = [];
            return;
        }

        this.isRunning = true;
        let groups = {};
        let unboundTasks = [];

        while (this.queue.length > 0) {
            const task = this.queue.shift();
            if (CACHE.audioMemory[task.key]) {
                this.finishTask(task.key, CACHE.audioMemory[task.key]);
                continue;
            }
            const mName = CACHE.mappings[task.charName];
            if (!mName) { unboundTasks.push(task); continue; }
            if (!groups[mName]) groups[mName] = [];
            groups[mName].push(task);
        }

        unboundTasks.forEach(t => {
            this.updateStatus(t.$btn, 'error');
            CACHE.pendingTasks.delete(t.key);
        });

        for (const modelName of Object.keys(groups)) {
            const tasks = groups[modelName];
            const modelConfig = CACHE.models[modelName];

            if (!modelConfig || !this.validateModel(modelName, modelConfig)) {
                console.warn(`[TTS] Model ${modelName} is missing files. Skipping generation.`);
                tasks.forEach(t => {
                    this.updateStatus(t.$btn, 'error');
                    CACHE.pendingTasks.delete(t.key);
                });
                continue;
            }

            tasks.forEach(task => {
                task.selectedRef = this.selectRefAudio(task, modelConfig);
            });

            const checkPromises = tasks.map(async (task) => {
                if (CACHE.audioMemory[task.key]) return { task, cached: true };
                const result = await this.checkCache(task, modelConfig);
                return { task, cached: result && result.cached === true };
            });

            const results = await Promise.all(checkPromises);
            const tasksToGenerate = [];

            for (const res of results) {
                if (res.cached) await this.processSingleTask(res.task, modelConfig);
                else tasksToGenerate.push(res.task);
            }

            if (tasksToGenerate.length > 0) {
                try {
                    await this.switchModel(modelConfig);
                    for (const task of tasksToGenerate) await this.processSingleTask(task, modelConfig);
                } catch (e) {
                    console.error("模型切换或生成失败:", e);
                    const errorMsg = e.message || "未知错误";
                    window.TTS_Utils.showNotification(`❌ 模型切换失败: ${errorMsg}`, 'error');
                    tasksToGenerate.forEach(t => {
                        this.updateStatus(t.$btn, 'error');
                        CACHE.pendingTasks.delete(t.key);
                    });
                }
            }
        }
        this.isRunning = false;
        if (this.queue.length > 0) this.run();
    },

    finishTask(key, audioUrl) {
        const CACHE = window.TTS_State.CACHE;
        CACHE.audioMemory[key] = audioUrl;
        CACHE.pendingTasks.delete(key);

        if (window.TTS_Parser && window.TTS_Parser.updateState) {
            window.TTS_Parser.updateState();
        }
    },

    async checkCache(task, modelConfig) {
        try {
            const ref = task.selectedRef;
            if (!ref) return { cached: false };

            const params = {
                text: task.text,
                text_lang: detectTextLang(task.text),
                ref_audio_path: ref.path,
                prompt_text: ref.text,
                prompt_lang: langDirToCode(ref._lang),
                emotion: task.emotion
            };
            return await window.TTS_API.checkCache(params);
        } catch { return { cached: false }; }
    },

    async switchModel(config) {
        const CURRENT_LOADED = window.TTS_State.CURRENT_LOADED;

        if (CURRENT_LOADED.gpt_path === config.gpt_path && CURRENT_LOADED.sovits_path === config.sovits_path) return;

        if (CURRENT_LOADED.gpt_path !== config.gpt_path) {
            await window.TTS_API.switchWeights('proxy_set_gpt_weights', config.gpt_path);
            CURRENT_LOADED.gpt_path = config.gpt_path;
        }
        if (CURRENT_LOADED.sovits_path !== config.sovits_path) {
            await window.TTS_API.switchWeights('proxy_set_sovits_weights', config.sovits_path);
            CURRENT_LOADED.sovits_path = config.sovits_path;
        }
    },

    async processSingleTask(task, modelConfig) {
        const { text, emotion, key, $btn } = task;
        const settings = window.TTS_State.CACHE.settings;
        const CACHE = window.TTS_State.CACHE;

        const ref = task.selectedRef;

        if (!ref) {
            this.updateStatus($btn, 'error');
            CACHE.pendingTasks.delete(key);
            return;
        }

        try {
            // 跨语言合成: text_lang 跟着要念的文本走, prompt_lang 跟着参考音频走
            // 这样 "中文文本 + 日语参考音" 也能正常念 (GPT-SoVITS v2+ 支持)
            const textLangCode = detectTextLang(text);
            const promptLangCode = langDirToCode(ref._lang || settings.default_lang);

            const params = {
                text: text,
                text_lang: textLangCode,
                ref_audio_path: ref.path,
                prompt_text: ref.text,
                prompt_lang: promptLangCode,
                emotion: emotion
            };
            console.log(`[TTS] 合成参数: text_lang=${textLangCode} prompt_lang=${promptLangCode} text="${text.slice(0,20)}..."`);
            console.log(`[TTS] 角色=${task.charName || '?'}  权重 GPT=${modelConfig?.gpt_path || '?'}  SoVITS=${modelConfig?.sovits_path || '?'}`);
            console.log(`[TTS] 参考音=${ref.path}  prompt_text="${(ref.text || '').slice(0,30)}"`);

            const { blob, filename } = await window.TTS_API.generateAudio(params);
            if (filename) {
                $btn.attr('data-server-filename', filename);
                console.log(`[TTS] 文件名已记录: ${filename}`);
            }

            // 【关键修复】先生成 URL 并写入 DOM，再更新状态
            const audioUrl = URL.createObjectURL(blob);
            $btn.attr('data-audio-url', audioUrl);  // 直接写入 DOM 属性
            $btn.attr('data-key', key);             // 确保 key 也写入

            this.finishTask(key, audioUrl);
            this.updateStatus($btn, 'ready');

        } catch (e) {
            console.error("生成失败:", e);
            // 显示详细错误信息给用户
            const errorMsg = e.message || "未知错误";
            window.TTS_Utils.showNotification(`❌ TTS 生成失败: ${errorMsg}`, 'error');
            this.updateStatus($btn, 'error');
            CACHE.pendingTasks.delete(key);
        }
    },

    selectRefAudio(task, modelConfig) {
        const settings = window.TTS_State.CACHE.settings;
        const currentLang = settings.default_lang || 'default';
        let availableLangs = modelConfig.languages || {};
        let targetRefs = availableLangs[currentLang];

        if (!targetRefs) {
            if (availableLangs['default']) targetRefs = availableLangs['default'];
            else {
                const keys = Object.keys(availableLangs);
                if (keys.length > 0) targetRefs = availableLangs[keys[0]];
            }
        }

        if (!targetRefs || targetRefs.length === 0) return null;

        let matchedRefs = targetRefs.filter(r => r.emotion === task.emotion);
        if (matchedRefs.length === 0) matchedRefs = targetRefs.filter(r => r.emotion === 'default');
        if (matchedRefs.length === 0) matchedRefs = targetRefs;

        const picked = matchedRefs[Math.floor(Math.random() * matchedRefs.length)];
        // 把这个 ref 来自哪个语言目录的信息附上去, 后面合成时给 prompt_lang 用
        // 保持是新对象避免污染 modelConfig.languages 共享数组里的引用
        return picked ? { ...picked, _lang: currentLang } : null;
    },

    init() {
        console.log("✅[Scheduler] 调度器已加载");
    }
};
