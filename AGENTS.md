# AGENTS.md — ai-codex-bridge

本仓库是一个 **MCP 工具服务**，让 Codex 通过 `ai_*` 工具直接操作 Adobe Illustrator 2022。
在这里工作时，优先把它当成“可调用的本地能力”，而不是要改的普通 Node 项目。

## 给 Codex 的硬性规则

1. **不要在 Illustrator 界面里操作**。不要模拟点击、不要用 UI 自动化；只用 MCP 工具或本仓库的 `ai.cmd`。
2. 开始任务先调用 `ai_status`，确认 Illustrator 在线、当前文档是什么；没有文档时用 `ai_new_document` 或 `ai_draw` 新建。
3. 画图/改图后必须 **导出并自检**：`ai_export`（CLI 为 `ai.cmd export`）生成 PNG/JPEG，确认文件和尺寸；需要给用户看时传 `inline:true`。
4. 默认输出到 `output/`，文件名用有意义的英文短横线命名，不要覆盖别人的产物；测试稿用 `tmp-` 前缀。
5. 一次只做一个 COM 操作；MCP 服务内部已串行化，不要并发狂刷工具。
6. 用完文档要收尾：测试稿 `ai_close`（不保存），需要保留的用 `ai_save` 存 `.ai`；不要留下几十个未命名文档。
7. 结束会话时才 `ai_quit`。如果 Illustrator 是用户自己开的，默认不要 `force:true`。
8. 不要修改 `src/worker.ps1` 的退出策略、`src/bridge.mjs` 的超时/重启逻辑来“绕过”错误；先读错误信息，必要时用 `ai_run_jsx` 做最小复现。
9. 需要新能力时，优先在 `src/jsx/lib.jsx` 增加命令并在 `ops.mjs` / `mcp-server.mjs` 暴露；保持 ES3 兼容（无 `const/let`、无原生 `JSON`）。
10. 不要把 `node_modules`、外部依赖或 Python 引入本项目；目标是零依赖、可移植。
11. 编辑已有图稿优先 `ai_select` 定位 + `ai_modify`/`ai_transform`/`ai_text_style` 修改，不要用 `ai_run_jsx` 盲改；改完必须导出自检。

## 常用命令

```powershell
.\ai.cmd status
.\ai.cmd draw examples\poster.scene.json --out output\my-poster.png --scale 1
.\ai.cmd place --image C:\Temp\photo.jpg --x 100 --y 80 --width 1000 --height 640 --fit contain
.\ai.cmd trace --image output\logo.png --preset 高色 --ignoreWhite --palette "#111827,#ff4d6d" --out output\logo-vector.png
.\ai.cmd crop --x 100 --y 100 --width 800 --height 600
.\ai.cmd export --out output\result.png --scale 2
.\ai.cmd open C:\Temp\artwork.ai
.\ai.cmd select --name "标题"
.\ai.cmd modify --name "标题" --opacity 60 --fill "#ff4d6d"
.\ai.cmd transform --name "标题" --rotate 15 --scale 120
.\ai.cmd layers
.\ai.cmd group --name "标题" --groupName "标题组"
.\ai.cmd effect --name "标题" --type shadow --dx 4 --dy 4
.\ai.cmd pathfinder --operation unite
.\ai.cmd gradient --name "背景" --type linear --angle 45 --stops "#ff4d6d,#3b82f6"
.\ai.cmd mask --x 100 --y 100 --width 800 --height 600
.\ai.cmd text-style --name "标题" --size 72 --font MicrosoftYaHei-Bold
```

## 返回约定

- 成功：`{ "ok": true, ... }`，导出类结果带 `file`、`bytes`、`width`、`height`
- 失败：`{ "ok": false, "error": "...", "line": ... }` 或 MCP `isError:true`
- 坐标：左上角原点、y 向下、默认 px；`star` 用中心点 `cx,cy`

## 验证方式

- `node scripts/test-mcp.mjs`：完整走一遍 initialize → tools/list → ai_status → ai_draw → ai_quit
- `node src/cli.mjs status`：最小连通性检查
- 改完 `lib.jsx` 后至少跑一次 `draw` + `export`，并检查导出的 PNG 尺寸/内容
