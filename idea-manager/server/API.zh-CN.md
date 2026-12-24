# 个人想法管理器 API

[English](./API.md) | 简体中文

电脑在 `http://127.0.0.1:5177` 提供浏览器界面和本机接口。JSON HTTP 接口的前缀为 `/api/v1`，AI 也可通过 Streamable HTTP 访问 `/mcp`。电脑网页在本机回环地址使用 `X-Idea-Local: 1`。外部 AI 客户端使用通过 **连接设置** 授权的 Bearer 令牌。

| 方法和路径 | 权限 | 结果 |
| --- | --- | --- |
| `GET /entries` | 读取 | 分页查询。筛选项包括 `type`、`query`、`horizon`、`status`、`archived` 和 `linkId`。分页使用 `offset` 和 `limit`（1–100）。 |
| `GET /entries/{id}` | 读取 | 条目、关联、感想及视频片段预览。按链接 ID 查询可分页查看全部片段。读取单个片段可获取截图。 |
| `GET /canvas` | 读取 | 画布卡片的 ID、类型、标题、坐标、是否手动放置及关联。链接附 `url` 和 `reason`，想法附 `status`。用 `offset` 和 `limit`（1–100）分页。MCP 的 `ideas_canvas` 提供相同数据。 |
| `GET /review` | 读取 | 想法和读书笔记的回顾候选，附想法权重。 |
| `POST /commands` | 写入 | 按客户端已读取的 `revision` 执行校验后的命令，返回新修订号和可能新建的 ID。 |
| `GET /backup` | 读取 | `text` 包含完整备份，同时返回当前修订号。 |
| `POST /backup/check` | 写入 | 校验 `text` 中的备份并返回数量。 |
| `POST /backup/restore` | 写入与批准 | 提供 `text`、`revision` 和对这份备份的 `approval`，恢复到空资料库。 |

命令格式见 [operations.ts](../src/operations.ts)，MCP 的 `ideas_write` 工具也会公开相同参数。`revision` 过期时会返回 HTTP 409 或 MCP 工具错误 409。应先重新读取现有记录，再决定是否重新提交修改。

发送 `{ "op": "reflection", "id": "<entry-id>", "text": "画出步道" }`，可以给链接、随记、读书笔记或想法追加带日期的感想。搜索可以匹配感想内容。用 `ideas_read` 读取原记录可获得感想和关联。只有想法与读书笔记支持 `review` 命令。

发送 `{ "op": "capture", "parentId": "<source-id>", "input": { "type": "idea", "content": "绘制地图" } }`，即可在一次事务中创建想法并关联来源。来源为链接、随记或读书笔记时创建资料关联，来源为想法时创建想法之间的关联。可以用 `relationReason` 说明关联理由。来源无效时整次写入失败。

用 `{ "op": "batch", "commands": [...] }` 提交 1–50 条命令，整批使用同一个已读取的修订号，并按照顺序执行。全部成功后，修订号只增加一次。有一项失败即整批回滚。批次拒绝嵌套批次和 `removeResource`。返回的 `ids` 与命令顺序一一对应，没有返回记录 ID 的项为 `null`。

用带 `id` 和 `archive` 的 `archiveResource` 归档随记、链接或读书笔记。常规列表、画布和回顾会排除已归档记录。列表可用 `archived: "archived"` 或 `archived: "all"` 查询，传入 `archive: false` 可恢复记录及其原先的画布位置。

随记可通过 `capture.input.title` 和 `editResource.patch.title` 设置标题。编辑时省略 `title` 会保留原标题，传空字符串可清除标题。搜索可匹配标题和正文，按 ID 读取可获得原始 Markdown 以及带日期的感想。用带随记 ID 的 `reflection` 追加一条观察。

画布坐标 `{x, y}` 使用 0 至 12,000 的整数。调用 `capture` 时传入 `position`，可在同一次写入中放置新卡片。用带 `id` 和 `position` 的 `setCanvas` 放置或移动记录，传入 `position: null` 可收起卡片。画布分页返回起点 `from` 在本页的连线，连线两端均在画布上。按 ID 读取记录可获取完整内容和关联。卡片的 `placed` 为 `false` 时，坐标由画布自动安排。

每页画布数据都带有 `groups`。分组返回 `id`、`title`、`x`、`y`、`width`、`height` 和框内卡片的 `cardIds`。以卡片中心是否位于框内判定归属。用 `saveCanvasGroup` 传入 `title` 和 `bounds: {x, y, width, height}` 新建分组，传入现有 `id` 可更新分组。用 `moveCanvasGroup` 传入 `id` 和目标 `position`，可在同一次写入里平移分组和框内卡片。用 `removeCanvasGroup` 移除分组框，卡片仍留在原处。

用 `canvasRelation` 传入两张卡片的 ID `from` 和 `to`、`linked` 和可选的 `reason`。涉及想法时会写入已有的关联，两个资料之间的连线可通过单条记录的 `resourceRelations` 查询。设置 `linked: false` 可解除连线。

备份恢复批准由桌面界面经用户确认后发出。桌面向 `POST /backup/approve` 传入 `text`、`revision`、`confirm: true`，再使用一次性批准。桌面也可用 `POST /removal/approve` 传入 `id`、`revision` 和 `confirm: true`，批准移除指定工具链接或片段。两种批准均在五分钟后过期。桌面应用移除前会询问用户，AI 客户端执行 `removeResource` 还需要提交批准。

手机录入使用单独开启的 HTTPS 监听。用手机令牌向 `POST /mobile/api/v1/notes` 发送稳定 UUID `id`、`text`、ISO UTC 格式的 `writtenAt`。成功返回 `id` 和 `receivedAt`。使用相同 ID 重试会拿到同一份回执。

## 私人云端

部署后的 PWA 使用同一套资料 API 和 `/mcp` 工具契约。浏览器通过签名的 `HttpOnly`、`Secure`、`SameSite=Strict` 会话 Cookie 和 `X-Idea-Local: 1` 请求头识别所有者。单独发送请求头不授予权限。AI 使用独立的 Bearer 令牌。审批码五分钟后过期，在提交已批准命令的同一数据库事务内消耗。

- `POST /api/v1/mobile` 使用所有者会话提交一条[移动端操作](../src/operations.ts)。新建记录发送 `op: "capture"`、固定 UUID `id`、ISO UTC `createdAt` 和 `input`，其中 `input` 包含 `type`（`memo`、`idea`、`link` 或 `note`）、`content` 及可选字段。新建想法可在顶层指定 `parentId`。追加感想发送 `op: "reflection"`、感想自身的 UUID `id`、`createdAt`、目标 `entryId` 和 `text`。离线创建关联记录时，先上传来源。
- `POST /api/v1/shortcut` 使用快捷指令令牌和 JSON。发送 `url` 或 `text`，可选 `title` 和 UUID `id`。重发同一次分享时使用相同的 `id` 和内容。省略 `id` 时，服务端每次分配新 ID。该令牌只能通过这个入口创建记录，无权读取资料或调用 MCP。
- 这两个入口在重试同一记录时返回原来的 `{id, revision}` 回执。相同 UUID 配不同内容会返回 409。追加操作基于最新版本合并，编辑旧记录或排布仍需要传入读取到的版本。云端写入和恢复会拒绝内嵌截图。
- 手机随手记和画布在保存时提示重复链接。API、MCP 和快捷指令录入会保留原网址，允许存在多条相同网址的记录。
