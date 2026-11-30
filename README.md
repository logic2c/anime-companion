# Anime Companion · AI 看番搭子

一个轻量、零依赖、极致省钱的 **Edge / Chrome 浏览器插件（Manifest V3）**，在网页看番时唤出 2D 虚拟形象，实时读取动画画面并适时吐槽，同时支持语音聆听与自然互动。

## 核心特性

- **零后端、开箱即用**：纯原生 HTML/CSS/JS，无需安装 Node/Python，直接在 Edge/Chrome 加载文件夹即可运行。
- **低成本实时看番感知**：
  - 自动检测 `<video>` 播放状态，暂停时不浪费调用；低频抽帧（512px JPEG）+ 轻量帧差跳过静止画面。
  - 优先直接截取 `<video>`，遇到跨域限制自动降级 `chrome.tabs.captureVisibleTab` 并裁剪视频区域。
  - 顺带读取番剧页面标题与播放时间进度，提升剧情理解力。
- **分层 Prompt 引擎（防话痨 / 防写小作文）**：
  - **底层行为约束层**（短句口语化、不复述画面、不剧透、平淡画面保持沉默）与 **自定义人设层** 完全解耦，并在设置页提供独立微调入口。
  - 配合发言冷却时间、`max_tokens` 物理上限和三档话痨程度调节。
- **完全自由的 API 配置**：
  - 支持任意 **OpenAI 兼容格式**（智谱 `GLM-4V-Flash` 免费版、硅基流动 `Qwen2.5-VL`、OpenAI、OpenRouter、自建中转）以及 **Google Gemini 原生格式**（AI Studio 免费层）。
  - 所有外部 API 请求经由后台 Service Worker 发出，规避网页 CORS 限制。
- **双模式语音输入**：
  - **浏览器原生 `Web Speech API`**（免费零配置）。
  - **前端轻量能量 VAD + OpenAI 兼容 STT API**（国内直连稳定，支持硅基流动 `SenseVoiceSmall`、Groq `Whisper` 等）。
- **2D 虚拟形象浮层**：
  - Shadow DOM 样式隔离、支持拖拽定位、支持**网页全屏看番**自动挂载。
  - 内置 6 套表情（默认/开心/惊讶/无语/感动/思考），支持在设置页上传自定义立绘。
  - 代码中已预留二期 **TTS 语音回复** 扩展钩子（`AvatarUI.setTtsAdapter`）。

## 快速安装（Edge / Chrome）

1. 打开 Edge 浏览器，地址栏输入 `edge://extensions`（Chrome 为 `chrome://extensions`）。
2. 打开左侧/右上角的 **开发人员模式**。
3. 点击 **加载解压缩的扩展**，选择本项目根目录（包含 `manifest.json` 的目录）。
4. 点击浏览器右上角的插件图标 → 点右上角 ⚙️ 进入设置页：
   - 选择一个免费/低价多模态模型预设（如智谱 `glm-4v-flash` 或 Gemini `gemini-2.5-flash`），填入你自己的 `API Key`，点击 **测试 API 连通性**。
   - 按喜好自定义人设 Prompt 和语音模式，点击 **保存全部设置**。
5. 打开 B 站或任意动漫网页，点击插件图标 → **唤出看番搭子** 即可开始一起看番！

## 项目结构

```text
anime-companion/
├── manifest.json                 # Manifest V3 扩展清单
├── assets/
│   ├── icon16.png / 48 / 128     # 插件图标
│   └── avatars/*.svg             # 内置 6 套 2D 表情立绘
├── src/
│   ├── shared/                   # 默认配置、存储封装、分层 Prompt 引擎
│   ├── background/               # Service Worker、多模态 LLM 客户端、STT 客户端
│   ├── content/                  # 视频抽帧、语音输入、2D 浮层 UI、页面主控
│   ├── popup/                    # 插件快捷开关面板
│   └── options/                  # 完整设置中心
└── tests/
    └── prompts.test.mjs          # Prompt 分层与 JSON 容错解析测试
```

## 本地测试

```bash
node --test tests/prompts.test.mjs
```
