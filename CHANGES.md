# Changes (CN-Fix Fork)

> 这是 fork 自 [haide-D/SillyTavern-GPT-SoVITS](https://github.com/haide-D/SillyTavern-GPT-SoVITS) 的修改记录。
> 上游所有功能保留, 这里只列**新增 / 修复**的部分。

## 修复 (Bug Fixes)

### 1. Windows + 中文路径下 SoVITS 权重切换失败 (`[Errno 22] Invalid argument`)

**症状**: 角色 / 模型目录路径里含某些中文字符 (例: `MyCharacters\莉莉丝\s2Gv4.pth`), 调 `proxy_set_sovits_weights` 时 GPT-SoVITS 报 `[Errno 22] Invalid argument`, GPT 权重 (`.ckpt`) 加载没事但 SoVITS 权重 (`.pth`) 加载就崩。

**根因**: PyTorch 的 `torch.load()` 在 Windows 下对路径里某些 Unicode 字符 (尤其是不在系统 ANSI codepage 里的) 处理有 bug, 底层文件 open 失败。GPT 部分用别的库 (不走 `torch.load`) 所以不敏感。

**修法**: 在 Manager 后端 (`services/model_weight_service.py`) 加 ASCII 路径净化 fallback:
- 检测 `weights_path` 是否含非 ASCII 字符
- 若是, 自动复制到一个保证 ASCII 的缓存目录 (`G:\tts_ascii_cache` 或 `C:\ProgramData\tts_ascii_cache`), 用净化后的路径调 GPT-SoVITS
- 缓存键 = `mtime + size`, 模型文件改了会自动重新复制
- **注意**: 如果你的 Windows 用户名也是中文 (例: `C:\Users\花泽香肠\`), `%TEMP%` 自身就非 ASCII, 所以不能用 `%TEMP%` 做缓存根。本 Fork 选择固定 `G:\` 或 `C:\ProgramData` 作为根。

### 2. `weights_path` 没 URL encode, 中文/反斜杠路径被截断

**症状**: 上面那个修复完后, GPT-SoVITS 收到的 `weights_path` 还是有时候缺一截。

**修法**: `frontend/js/api.js` 的 `switchWeights` 给 `weights_path` 加 `encodeURIComponent`。

### 3. `start.bat` 因 Python 打印 emoji 崩溃

**症状**: 启动 Manager 后端瞬间退出, 没任何日志。手动跑发现是 `UnicodeEncodeError: 'gbk' codec can't encode character '\\u2705'` (因为代码里有 `print("✅ ...")`)。

**修法**: `start.bat` 在 `chcp 65001` 之后加:

```bat
set "PYTHONIOENCODING=utf-8"
set "PYTHONUTF8=1"
```

### 4. 远程 IP 字段被粘了一整段 URL 进去, 导致 API host 损坏

**症状**: 把 `http://127.0.0.1:3000/` 整段塞进 IP 字段, 前端拼出来的 URL 变成 `http://http://127.0.0.1:3000/:3000/...`, 一切请求 502。

**修法**: `index.js` 加 `sanitizeApiHost`, 对用户输入做防御性清洗 (剥协议、路径、端口), 并把清洗结果写回 `localStorage`。

### 5. 参考音频文件名不规范导致合成出男声 / 怪声

**症状**: 莉莉丝 (女声) 角色合成出来是男声, 跟训练的样子完全无关。

**根因**: 插件约定的命名规范是 `情绪_真实台词.wav` (例: `calm_こんにちは.wav`), `_` 后面必须是音频里**实际说的那段话的文字稿**, GPT-SoVITS 拿这个 `prompt_text` 跟参考音频做对齐。如果文件名后半段是某个内部 ID (例: `default_karin1_53.wav`, "karin1_53" 不是台词), 对齐就崩, 合成出来声学特征全乱 (常见: 音色变性、说话风格诡异)。**最坑的点**: 插件选音时优先 `emotion=default`, 如果你的角色目录里**唯一**的 default 文件刚好是命名不规范的, 就 100% 中坑。

**修法**: `utils.py` 的 `scan_audio_files` 加文件名校验:
- `_` 后半段必须含 CJK 假名/汉字, **或**至少 5 个连续英文字母
- 不符合的直接跳过, 控制台打 warning 提示用户

## 新功能 (Features)

### 6. 跨语种合成 (中文文本 + 日语参考音色)

`frontend/js/scheduler.js`:

- 加 `detectTextLang(text)`: 自动识别要念的文本语种 (假名 → ja, 汉字 → zh, 拉丁 → en)
- 加 `langDirToCode(name)`: 把参考音目录名 (`Japanese` / `Chinese` / `English`) 映射到 GPT-SoVITS 的语言代码 (`ja` / `zh` / `en`)
- `text_lang` 跟着要念的文本走, `prompt_lang` 跟着参考音频走

效果: AI 用中文回复也能用日语训练的莉莉丝声音念出来 (跨语种合成本身有局限, 语调可能像"日本人说中文", 是 GPT-SoVITS 模型本身的特性, 不是 bug)。

### 7. 自动连播 + 浮动手动播放按钮

`frontend/js/events.js` (新增 213 行):

- `audio_ready` 事件: 气泡变 `ready` 时由 `scheduler` 触发
- `tryAutoPlayNext`: 维护一个"已播过"集合, 按 DOM 顺序找下一个 `ready` 气泡播
- `findNextAutoPlayBubble`: 跳过 `waiting` 状态 (这种气泡不会自动转 `ready`, 不能作为阻塞条件)
- 浮动 ▶ 念 按钮 (右下角): 用户主动点一下绕开浏览器 `autoplay` 限制, 之后能自动连播
- 角标显示未读数

启用方式: 仪表盘里勾选 `AI 回复后自动连播 (按顺序)`。

### 8. 引号自动识别为对白

`frontend/js/dom_parser.js`:

- 用 `MutationObserver` 监听新消息
- 正则只匹配 `「...」` (U+300C / U+300D), 故意**不**匹配 `『...』` 和 `""` (这俩在中文里常用作书名号 / 强调号, 误识率太高)
- 命中的引号内容自动包成 `<span class="voice-bubble">`, 走标准 TTS 流程
- 用负向预查跳过已经处理过的引号, 避免无限循环

启用方式: 仪表盘里勾选 `自动识别引号「」"" 为对白 (无需 AI 加标签)`。

效果: AI 不需要被强制要求输出 `[TTSVoice:角色] 你好` 这种标签, 直接 `他叹了口气, 「...这就是答案。」` 也能正常合成。

## 配置变更

`frontend/js/state.js` 的默认 `settings` 里加:

```js
{
    auto_play: false,
    auto_quote_to_voice: false
}
```

`frontend/js/ui_templates.js` 加两个对应的 checkbox; `frontend/js/ui_dashboard.js` 把 change 事件绑到 `index.js` 的 `toggleAutoPlay` / `toggleAutoQuote` callback; `index.js` 用 `localStorage` 持久化这两个开关。

## 不变的部分

- 整个 admin UI / 仪表盘 / 模型管理 / 12 种气泡风格 / 智能电话 / 偷听等功能**完全保持**上游原版行为
- LICENSE 不动 (MIT, 原 Copyright 2026 haide-D 保留)
- API 协议不动, 跟上游 v2.0.6 100% 兼容

## 致谢

- [haide-D](https://github.com/haide-D) - 上游 SillyTavern-GPT-SoVITS 的全部功能, 这个 fork 的所有"上游" diff 都基于他的代码
- [RVC-Boss](https://github.com/RVC-Boss) - GPT-SoVITS 模型本体
- [SillyTavern](https://github.com/SillyTavern/SillyTavern) - 主体平台

如果上游接受这些修复, 欢迎我把改动以 PR 形式合并回去 — 在那之前, 这个 fork 仅作为我自己使用的备份。
