# Changelog

## 0.3.1

### 性能优化

- MCP 长驻进程不再每条命令都重发 ~51 KB 的 `lib.jsx`：首次调用把脚本库缓存进 Illustrator 的 `$.global`（版本化键 `__aiBridge_0_3_1`），后续命令只发 ~150 字节的分派语句，消除每次调用重新解析整份 ExtendScript 的开销。
- Illustrator 重启后自动回退：缓存未命中（`__cache_miss__`）时自动重新引导一次并重建缓存，无需手动处理。
- `src/asr.mjs` 复用 `bridge.mjs` 的 `findPwsh()` 定位 PowerShell 7（原硬编码 `pwsh`，与 worker 实际使用的 pwsh.exe 路径可能不一致）。

### 其它

- 版本号同步到 0.3.1（`package.json` / `mcp-server.mjs` / `cli.mjs` / `lib.jsx`）。
- 缓存键随版本变化：升级 `lib.jsx` 后 bump `JSX_VERSION` 即可让已运行的 Illustrator 自动重新引导，避免用旧脚本库。

## 0.3.0

### 新增：中文语音指令

- `ai_voice` MCP 工具（第 27 个工具）：接受中文语音（WAV/MP3/MP4/M4A/WebM/base64）或中文文本，自动识别意图并画图/改图。
- 识别后端：`windows`（System.Speech，离线零依赖，默认）、`openai`（Whisper API）、`whisper`（本地 CLI）、`auto`。
- `src/asr.mjs`：统一的 `transcribe()` 接口，支持 base64、magic-byte 格式探测、30 MB 上限、临时文件清理。
- `src/voice.mjs`：中文指令解析器 + 执行器。内置颜色/形状词表、中文数字与尺寸/百分比解析、同音字纠错（画←挂/瓜/刮、圆形←缘起/原型、矩形←举行/巨型、五角星←五星）。意图：新建/导出/改色/文字/移动/缩放/旋转/删除/绘图。
- 识别失败时按 `alternatives` 备选结果逐条重试，提高短语音短语的命中率。
- CLI：`ai.cmd voice --text "..."` / `--audio 文件` / `--provider openai`。

### 修复

- Windows `System.Speech` 输出 GBK 乱码：`asr-windows.ps1` 顶部强制 UTF-8 输出编码。
- `ai_text_style` / `ai_select` / `ai_layers` 的 ops 层参数漏传（见 0.2.1）。
- MCP 冒烟测试工具数从 26 更新为 27。

## 0.2.1

### 修复

- `ai_transform` / `ai_modify(width,height)` 的缩放比例错误：ExtendScript `resize()` 需要百分比数值，旧代码多除了 100，导致对象被缩到 1% 左右。
- `ai_text_style` 的 CLI 漏传 `doc/name/index`，按名称改文字样式会报 “name or index required”。
- `ai_select` 现在真正设置 Illustrator 选区，并支持 `names` 批量选择与 `deselect`；无目标时仍返回对象清单。
- `ai_pathfinder` 现在用“编组 → Live Pathfinder 效果 → 展开 → 解组”的可靠路径执行，支持按 `items` 或当前选区操作。
- `ai_layers` 的 ops 层补传参数，`--newName` 可真正重命名图层。
- CLI 支持 `--fill` / `--stroke` / `--stops` 别名，与 README 示例一致。
- `ai_modify` 对 `TextFrame` 的填充/描边改到 characterAttributes，避免直接设置文本框属性无效。

### 打包

- 新增 `scripts/package.ps1`：按版本生成带根目录的 zip 和 SHA256，排除测试产物与备份文件。
- 版本号同步到 0.2.1；包内包含 `CHANGELOG.md`、`LICENSE`、示例和空 `output/`。

## 0.2.0

### 新增：编辑已有图稿（13 个新工具）

- `ai_open` / `ai_save` / `ai_close(save, saveOpt)`：打开、保存、关闭已有图稿。
- `ai_select`：按名称/索引定位对象，或取消全选。
- `ai_modify`：改名称、可见性、锁定、填充/描边颜色、描边粗细、不透明度、混合模式、位置、尺寸、旋转。
- `ai_delete`：删除指定对象。
- `ai_duplicate`：按偏移复制对象。
- `ai_transform`：旋转、缩放、平移。
- `ai_layers`：查看图层结构、新建/重命名图层。
- `ai_group` / `ai_ungroup`：编组与解组。
- `ai_effect`：投影、描边化等效果。
- `ai_pathfinder`：路径查找器（unite/minus/intersect/exclude 等）。
- `ai_gradient`：为对象添加线性/径向渐变。
- `ai_mask`：用矩形对图层内容做剪切蒙版。
- `ai_text_style`：修改文字对象的字号、字体、字重、颜色、对齐。

### 改进

- `ai_close` 支持 `save` / `saveOpt`（保存并关闭）。
- worker 退出时恢复 Illustrator 用户交互层级（UIL）。
- 版本号在 `package.json`、`mcp-server.mjs`、`cli.mjs`、`lib.jsx` 四处同步为 0.2.0。
- README 与 AGENTS.md 补充编辑已有图稿的工作流和 CLI 示例。

## 0.1.0

- 初版：MCP 服务 + CLI，支持新建文档、绘图（矩形/椭圆/线/多边形/星形/文字/图片）、矢量化、裁切、导出、脚本执行等 13 个工具。
