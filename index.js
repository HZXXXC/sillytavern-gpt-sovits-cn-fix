// ================= ES6 模块导入 =================
// 导入 SillyTavern 核心 API
// 插件路径: data/default-user/extensions/st-direct-tts/index.js
// 参考 LittleWhiteBox: public/ 目录在浏览器中被映射为根路径 /
// 从当前目录向上4级到达 SillyTavern 根,然后访问 script.js 和 scripts/extensions.js
import { eventSource, event_types } from '../../../../script.js';
import { extension_settings, getContext } from '../../../extensions.js';

// 导入子模块
import * as TTS_Utils from './frontend/js/utils.js';
import { TTS_API } from './frontend/js/api.js';
import { TTS_State } from './frontend/js/state.js';
import { TTS_Parser } from './frontend/js/dom_parser.js';
import { TTS_Scheduler } from './frontend/js/scheduler.js';
import { TTS_Events } from './frontend/js/events.js';
import * as TTS_Templates from './frontend/js/ui_templates.js';
import { SpeakerManager } from './frontend/js/speaker_manager.js';

import { TTS_UI } from './frontend/js/ui_main.js';
import './frontend/js/ui_dashboard.js';  // 导入 ui_dashboard.js 以加载事件绑定函数
import { LLM_Client } from './frontend/js/llm_client.js';
import { TTS_Mobile } from './frontend/js/mobile_ui.js';
import { WebSocketManager } from './frontend/js/websocket_manager.js';
import { ChatEventListener } from './frontend/js/chat_event_listener.js';

// ================= 1. 配置区域 =================
const lsConfig = localStorage.getItem('tts_plugin_remote_config');
let remoteConfig = lsConfig ? JSON.parse(lsConfig) : { useRemote: false, ip: "" };
let apiHost = "127.0.0.1";

// 清洗用户填的 IP 字段, 防御类似 "http://127.0.0.1:3000/" 这种粘贴整个 URL 的情况
function sanitizeApiHost(raw) {
    if (!raw) return "";
    let s = String(raw).trim();
    s = s.replace(/^https?:\/\//i, "");   // 去掉协议
    s = s.replace(/\/.*$/, "");             // 去掉路径
    s = s.replace(/:\d+$/, "");             // 去掉端口 (Manager 固定 3000, 后面会自己加)
    return s;
}

if (remoteConfig.useRemote && remoteConfig.ip) {
    const cleaned = sanitizeApiHost(remoteConfig.ip);
    if (cleaned) {
        apiHost = cleaned;
        // 如果用户填了脏数据, 顺手把存储里的也清干净, 下次配置面板显示也是干净的
        if (cleaned !== remoteConfig.ip) {
            try {
                localStorage.setItem('tts_plugin_remote_config',
                    JSON.stringify({ ...remoteConfig, ip: cleaned }));
                console.warn('[TTS] 已自动清洗远程 IP 字段:', remoteConfig.ip, '->', cleaned);
            } catch (_) {}
        }
    }
} else {
    const current = window.location.hostname;
    // 正则匹配：192.168.x.x / 10.x.x.x / 172.16-31.x.x / IPv6
    const isLanOrIPv6 = /^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[0-1])\.|:/.test(current);

    if (current === 'localhost' || current === '127.0.0.1') {
        apiHost = '127.0.0.1';
    } else if (isLanOrIPv6) {
        apiHost = current; // 软路由/局域网环境：直接使用当前 IP
    } else {
        apiHost = '127.0.0.1'; // 公网域名/其他环境：安全回退到本地
    }
}

// IPv6 格式修正
if (apiHost.includes(':') && !apiHost.startsWith('[')) {
    apiHost = `[${apiHost}]`;
}

const MANAGER_API = `http://${apiHost}:3000`;

// ================= 暴露模块到 window 对象 (向后兼容) =================
// 由于部分模块内部仍使用 window.TTS_* 引用,需要暴露到全局
window.TTS_Utils = TTS_Utils;
window.TTS_API = TTS_API;
window.TTS_State = TTS_State;
window.TTS_Parser = TTS_Parser;
window.TTS_Scheduler = TTS_Scheduler;
window.TTS_Events = TTS_Events;
window.TTS_Templates = TTS_Templates;
window.LLM_Client = LLM_Client;  // 暴露 LLM_Client 供 mobile_ui.js 使用
// 不要覆盖整个 window.TTS_UI,只添加 Templates
// ui_main.js 的 IIFE 已经初始化了 window.TTS_UI.CTX
if (!window.TTS_UI.Templates) {
    window.TTS_UI.Templates = TTS_Templates;
}
if (!window.TTS_UI.CTX) {
    window.TTS_UI.CTX = null;  // 如果 ui_main.js 还没设置,则初始化为 null
}

// ================= 2. 主逻辑函数 =================
function initPlugin() {
    console.log("✅ [TTS] 开始初始化插件核心...");

    const cachedStyle = localStorage.getItem('tts_bubble_style');
    const styleToApply = cachedStyle || 'default';

    document.body.setAttribute('data-bubble-style', styleToApply);
    console.log(`🎨 [Init] 皮肤已加载: ${styleToApply}`);

    // 2. 模块初始化
    TTS_API.init(MANAGER_API);
    TTS_State.init();
    TTS_State.CACHE.API_URL = MANAGER_API; // 保存 API URL 供其他模块使用

    // 从 localStorage 恢复纯前端开关 (不依赖后端 schema)
    try {
        const persistedAutoPlay = localStorage.getItem('tts_auto_play');
        if (persistedAutoPlay !== null) {
            TTS_State.CACHE.settings.auto_play = persistedAutoPlay === '1';
        }
        const persistedAutoQuote = localStorage.getItem('tts_auto_quote_to_voice');
        if (persistedAutoQuote !== null) {
            TTS_State.CACHE.settings.auto_quote_to_voice = persistedAutoQuote === '1';
        }
    } catch (_) {}

    if (TTS_Parser.init) TTS_Parser.init();
    if (TTS_Events.init) TTS_Events.init();
    if (TTS_Scheduler.init) TTS_Scheduler.init();

    // 如果 auto_play 是开的, 把页面上已有的历史气泡都标记为"已听过"
    // 否则刷新一次会从最早一句开始全部重播
    if (TTS_State.CACHE.settings.auto_play && TTS_Events.markAllExistingAsPlayed) {
        // 延迟一下让 Parser 先扫一遍把 bubble 渲染出来
        setTimeout(() => TTS_Events.markAllExistingAsPlayed(), 1500);
    }

    // 3. 建立局部引用
    const CACHE = TTS_State.CACHE;
    const Scheduler = TTS_Scheduler;

    // 3. 加载全局 CSS
    TTS_Utils.loadGlobalCSS(`${MANAGER_API}/static/css/style.css?t=${new Date().getTime()}`, (cssContent) => {
        // CSS加载完毕后，手动扫描一次
        if (TTS_Parser.scan) TTS_Parser.scan();

        // 修复 Iframe 样式
        $('iframe').each(function () {
            try {
                const head = $(this).contents().find('head');
                if (head.length > 0 && head.find('#sovits-iframe-style').length === 0) {
                    head.append(`<style id='sovits-iframe-style'>${cssContent}</style>`);
                }
            } catch (e) { }
        });
    });

    // 强制加载 CSS (修复版)
    const mobileCssUrl = `${MANAGER_API}/static/css/mobile.css?t=${new Date().getTime()}`;
    const phoneCallCssUrl = `${MANAGER_API}/static/css/phone_call.css?t=${new Date().getTime()}`;
    const mobileAppsCssUrl = `${MANAGER_API}/static/css/mobile_apps.css?t=${new Date().getTime()}`;

    // 加载 mobile.css
    fetch(mobileCssUrl)
        .then(response => response.text())
        .then(cssText => {
            const style = document.createElement('style');
            style.id = 'tts-mobile-force-style';

            const extraCss = `
                #tts-mobile-trigger { z-index: 2147483647 !important; }
                #tts-mobile-root { z-index: 2147483647 !important; }
            `;

            style.textContent = cssText + extraCss;
            document.head.appendChild(style);
            console.log("✅ [TTS] 手机端 CSS 已强制注入成功！");
        })
        .catch(err => {
            console.error("❌ [TTS] 手机端 CSS 加载失败:", err);
        });

    // 加载 phone_call.css
    fetch(phoneCallCssUrl)
        .then(response => response.text())
        .then(cssText => {
            const style = document.createElement('style');
            style.id = 'tts-phone-call-style';
            style.textContent = cssText;
            document.head.appendChild(style);
            console.log("✅ [TTS] 通话界面 CSS 已加载成功！");
        })
        .catch(err => {
            console.error("❌ [TTS] 通话界面 CSS 加载失败:", err);
        });

    // 加载 mobile_apps.css (App 页面样式)
    fetch(mobileAppsCssUrl)
        .then(response => response.text())
        .then(cssText => {
            const style = document.createElement('style');
            style.id = 'tts-mobile-apps-style';
            style.textContent = cssText;
            document.head.appendChild(style);
            console.log("✅ [TTS] 手机 App 样式 CSS 已加载成功！");
        })
        .catch(err => {
            console.error("❌ [TTS] 手机 App 样式 CSS 加载失败:", err);
        });

    // 4. 定义核心回调函数 (传给 UI 模块使用)
    async function refreshData() {
        try {
            TTS_Utils.injectStyles();
            $('#tts-manager-btn').css({ 'border-color': 'rgba(255,255,255,0.3)', 'color': '#fff' }).text('🔊 TTS配置');

            const data = await TTS_API.getData();

            // 更新 State
            CACHE.models = data.models;
            CACHE.mappings = data.mappings;
            if (data.settings) CACHE.settings = { ...CACHE.settings, ...data.settings };

            if (CACHE.settings.bubble_style) {
                document.body.setAttribute('data-bubble-style', CACHE.settings.bubble_style);
                localStorage.setItem('tts_bubble_style', CACHE.settings.bubble_style);

                const currentStyle = CACHE.settings.bubble_style || 'default';
                const $trigger = $('.select-trigger');
                const $targetOption = $(`.option-item[data-value="${currentStyle}"]`);

                if ($targetOption.length > 0) {
                    $trigger.find('span').text($targetOption.text());
                    $trigger.attr('data-value', currentStyle);
                }
            }

            // 强制覆盖 iframe_mode
            const localIframeMode = localStorage.getItem('tts_plugin_iframe_mode');
            if (localIframeMode !== null) CACHE.settings.iframe_mode = (localIframeMode === 'true');

            CACHE.pendingTasks.clear();

            // 刷新 UI
            if (TTS_UI.renderModelOptions) {
                TTS_UI.renderModelOptions();
                TTS_UI.renderDashboardList();
            }

            // 自动生成检查
            if (CACHE.settings.enabled !== false && CACHE.settings.auto_generate) {
                Scheduler.scanAndSchedule();
            }
        } catch (e) {
            console.error("🔴 [TTS Backend Error]:", e);
            console.log("🔴 [Debug] 准备弹出救援配置界面...");
            TTS_Utils.showNotification("❌ 未检测到 TTS 后端服务", "error");
            $('#tts-manager-btn').css({ 'border-color': '#ff5252', 'color': '#ff5252' }).text('⚠️ TTS断开');

            console.log("🔴 [Debug] 调用 showEmergencyConfig, MANAGER_API =", MANAGER_API);
            showEmergencyConfig(MANAGER_API);
            console.log("🔴 [Debug] showEmergencyConfig 调用完成");
        }
    }

    async function toggleMasterSwitch(checked) {
        CACHE.settings.enabled = checked;
        if (checked && TTS_Parser.scan) TTS_Parser.scan();
        try { await TTS_API.updateSettings({ enabled: checked }); } catch (e) { }
    }

    async function toggleAutoGenerate(checked) {
        CACHE.settings.auto_generate = checked;
        try {
            await TTS_API.updateSettings({ auto_generate: checked });
            if (checked && CACHE.settings.enabled !== false) Scheduler.scanAndSchedule();
        } catch (e) { }
    }

    async function toggleAutoPlay(checked) {
        CACHE.settings.auto_play = checked;
        // 这个开关只前端用, 不打扰 Manager 后端 (避免改后端 schema)
        try { localStorage.setItem('tts_auto_play', checked ? '1' : '0'); } catch (_) {}

        if (checked) {
            // 开启时把现存所有气泡视作"已经听过", 只播之后新出的
            if (TTS_Events.markAllExistingAsPlayed) TTS_Events.markAllExistingAsPlayed();
            // 立刻试一次, 防止用户开关时刚好有就绪气泡
            if (TTS_Events.tryAutoPlayNext) TTS_Events.tryAutoPlayNext();
        } else {
            // 关闭时把当前正在播的(如果是自动播的)停掉; 用户手动播的不动
            console.log('[AutoPlay] 已关闭');
        }
    }

    async function toggleAutoQuote(checked) {
        CACHE.settings.auto_quote_to_voice = checked;
        try { localStorage.setItem('tts_auto_quote_to_voice', checked ? '1' : '0'); } catch (_) {}

        if (checked) {
            console.log('[AutoQuote] 已开启, 立刻扫描现有消息中的引号对白...');
            if (TTS_Parser && TTS_Parser.scan) TTS_Parser.scan();
            // 调度所有消息里 waiting 状态的气泡 (默认 scanAndSchedule 只扫最后一条消息, 这里全调度)
            setTimeout(() => {
                let scheduled = 0;
                $('.voice-bubble[data-status="waiting"]').each((_, btn) => {
                    const $b = $(btn);
                    const charName = $b.data('voice-name');
                    if (CACHE.mappings && CACHE.mappings[charName]) {
                        Scheduler.addToQueue($b);
                        scheduled++;
                    }
                });
                if (scheduled > 0) {
                    console.log(`[AutoQuote] 已加入队列: ${scheduled} 条`);
                    Scheduler.run();
                }
            }, 300);
        } else {
            console.log('[AutoQuote] 已关闭, 已生成的气泡不会消失 (保留缓存); 后续新消息不再自动包');
        }
    }

    async function changeBubbleStyle(styleName) {
        console.log("🎨 正在切换风格为:", styleName);

        document.body.setAttribute('data-bubble-style', styleName);
        localStorage.setItem('tts_bubble_style', styleName);

        try {
            const response = await fetch(`${MANAGER_API}/update_settings`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ bubble_style: styleName })
            });

            const res = await response.json();
            if (res.status === 'success') {
                console.log("✅ 风格已永久保存:", styleName);
                if (TTS_State.CACHE.settings) {
                    TTS_State.CACHE.settings.bubble_style = styleName;
                }
            }
        } catch (e) {
            console.error("❌ 保存风格失败:", e);
        }
    }

    async function saveSettings(base, cache) {
        const b = base !== undefined ? base : $('#tts-base-path').val().trim();
        const c = cache !== undefined ? cache : $('#tts-cache-path').val().trim();
        try {
            await TTS_API.updateSettings({ base_dir: b, cache_dir: c });
            return true;
        } catch (e) { return false; }
    }

    // 5. 初始化 UI 模块
    if (TTS_UI.init) {
        TTS_UI.init({
            CACHE: CACHE,
            API_URL: MANAGER_API,
            Utils: TTS_Utils,
            Callbacks: { refreshData, saveSettings, toggleMasterSwitch, toggleAutoGenerate, toggleAutoPlay, toggleAutoQuote, changeBubbleStyle }
        }, false);
    }

    // 自定义下拉菜单交互逻辑
    $('body').on('click', '.select-trigger', function (e) {
        e.stopPropagation();
        $(this).parent('.tts-custom-select').toggleClass('open');
    });

    $('body').on('click', '.option-item', function () {
        const val = $(this).attr('data-value');
        const text = $(this).text();
        const $wrapper = $(this).closest('.tts-custom-select');

        const $trigger = $wrapper.find('.select-trigger');
        $trigger.find('span').text(text);
        $trigger.attr('data-value', val);

        $wrapper.removeClass('open');
        changeBubbleStyle(val);
    });

    $(document).on('click', function () {
        $('.tts-custom-select').removeClass('open');
    });

    // 6. 启动心跳看门狗
    function runWatchdog() {
        if (document.hidden) return;

        if (TTS_Utils.getStyleContent) {
            const currentCSS = TTS_Utils.getStyleContent();
            if ($('#sovits-iframe-style-main').length === 0 && currentCSS) {
                $('head').append(`<style id='sovits-iframe-style-main'>${currentCSS}</style>`);
            }
        }

        if (CACHE.settings.enabled && TTS_Parser.scan) {
            TTS_Parser.scan();
        }
    }

    // 立即执行一次
    refreshData();

    // 启动循环
    setInterval(runWatchdog, 1500);

    // 启动 DOM 监听
    const observer = new MutationObserver((mutations) => {
        let shouldScan = false;
        for (const mutation of mutations) {
            if (mutation.addedNodes.length > 0) {
                shouldScan = true;
                break;
            }
        }
        if (shouldScan && CACHE.settings.enabled && TTS_Parser.scan) {
            TTS_Parser.scan();
        }
    });
    observer.observe(document.body, { childList: true, subtree: true });

    // 暴露全局刷新
    window.refreshTTS = refreshData;
    setTimeout(runWatchdog, 500);
}

// ================= [新增] 救援模式 UI (手动 IP 配置) =================
function showEmergencyConfig(currentApi) {
    if ($('#tts-emergency-box').length > 0) return;

    const html = `
        <div id="tts-emergency-box" style="
            position: fixed; top: 10px; right: 10px; z-index: 999999;
            background: #2d3436; color: #fff; padding: 15px;
            border-radius: 8px; box-shadow: 0 4px 15px rgba(0,0,0,0.5);
            font-family: sans-serif; font-size: 14px; border: 1px solid #ff7675;
            max-width: 250px;
        ">
            <div style="font-weight:bold; color:#ff7675; margin-bottom:8px;">⚠️ 无法连接插件后端，请检查是否开启插件后端</div>
            <div style="font-size:12px; color:#aaa; margin-bottom:8px;">尝试连接: ${currentApi} 失败。<br>请手动输入电脑 IP：</div>

            <input type="text" id="tts-emergency-ip" placeholder="例如: 192.168.1.5"
                style="width:100%; box-sizing:border-box; padding:5px; margin-bottom:8px; border-radius:4px; border:none;">

            <button id="tts-emergency-save" style="
                width:100%; padding:6px; background:#0984e3; color:white;
                border:none; border-radius:4px; cursor:pointer;
            ">保存并重连</button>

            <div style="margin-top:8px; text-align:center;">
                <button id="tts-emergency-close" style="background:none; border:none; color:#aaa; font-size:12px; text-decoration:underline; cursor:pointer;">关闭</button>
            </div>
        </div>
    `;

    $('body').append(html);

    const saved = localStorage.getItem('tts_plugin_remote_config');
    if (saved) {
        try {
            const p = JSON.parse(saved);
            if (p.ip) $('#tts-emergency-ip').val(p.ip);
        } catch (e) { }
    }

    $('#tts-emergency-close').on('click', function () {
        $('#tts-emergency-box').remove();
    });

    $('#tts-emergency-save').on('click', function () {
        const ip = $('#tts-emergency-ip').val().trim();
        if (!ip) return alert("请输入 IP");

        localStorage.setItem('tts_plugin_remote_config', JSON.stringify({
            useRemote: true,
            ip: ip
        }));

        alert(`设置已保存: ${ip}\n页面即将刷新...`);
        location.reload();
    });
}

// ================= 3. 启动插件 =================
console.log("🚀 [TTS] 正在初始化插件...");
initPlugin();

// 初始化手机端 UI
if (TTS_Mobile && TTS_Mobile.init) {
    TTS_Mobile.init();
}

// 初始化聊天事件监听器 (延迟 2 秒,确保 SillyTavern 完全加载)
setTimeout(() => {
    if (ChatEventListener && ChatEventListener.init) {
        console.log("📞 [Loader] 开始初始化聊天事件监听器...");
        ChatEventListener.init();
    } else {
        console.warn("⚠️ [Loader] ChatEventListener 模块未找到");
    }
}, 2000);

console.log("✅ [TTS] 插件初始化完成");
