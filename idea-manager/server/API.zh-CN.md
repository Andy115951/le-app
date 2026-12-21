# 个人想法管理器本机接口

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

命令格式见 [operations.ts](../src/operations.ts)，MCP 的 `ideas_write` 工具也会公开相同参数。新建小实验或把随记转成想法时，发送带 `parentId` 的想法 `capture` 命令。HTTP 409 或 MCP 工具错误中的 409 表示修订号已过期。应先重新读取现有记录，再决定是否重新提交修改。

用 `{ "op": "batch", "commands": [...] }` 提交 1–50 条命令，整批使用同一个已读取的修订号，并按照顺序执行。全部成功后，修订号只增加一次。有一项失败即整批回滚。批次拒绝嵌套批次和 `removeResource`。返回的 `ids` 与命令顺序一一对应，没有返回记录 ID 的项为 `null`。

用带 `id` 和 `archive` 的 `archiveResource` 归档随记、链接或读书笔记。常规列表、画布和回顾会排除已归档记录。列表可用 `archived: "archived"` 或 `archived: "all"` 查询，传入 `archive: false` 可恢复记录及其原先的画布位置。

随记可通过 `capture.input.title` 和 `editResource.patch.title` 设置标题。编辑时省略 `title` 会保留原标题，传空字符串可清除标题。搜索可匹配标题和正文，按 ID 读取可获得原始 Markdown 以及带日期的感想。用带随记 ID 的 `reflection` 追加一条观察。

画布坐标 `{x, y}` 使用 0 至 12,000 的整数。调用 `capture` 时传入 `position`，可在同一次写入中放置新卡片。用带 `id` 和 `position` 的 `setCanvas` 放置或移动记录，传入 `position: null` 可收起卡片。画布分页返回起点 `from` 在本页的连线，连线两端均在画布上。按 ID 读取记录可获取完整内容和关联。卡片的 `placed` 为 `false` 时，坐标由画布自动安排。

每页画布数据都带有 `groups`。分组返回 `id`、`title`、`x`、`y`、`width`、`height` 和框内卡片的 `cardIds`。以卡片中心是否位于框内判定归属。用 `saveCanvasGroup` 传入 `title` 和 `bounds: {x, y, width, height}` 新建分组，传入现有 `id` 可更新分组。用 `moveCanvasGroup` 传入 `id` 和目标 `position`，可在同一次写入里平移分组和框内卡片。用 `removeCanvasGroup` 移除分组框，卡片仍留在原处。

用 `canvasRelation` 传入两张卡片的 ID `from` 和 `to`、`linked` 和可选的 `reason`。涉及想法时会写入已有的关联，两个资料之间的连线可通过单条记录的 `resourceRelations` 查询。设置 `linked: false` 可解除连线。

备份恢复批准由桌面界面经用户确认后发出。桌面向 `POST /backup/approve` 传入 `text`、`revision`、`confirm: true`，再使用一次性批准。桌面也可用 `POST /removal/approve` 传入 `id`、`revision` 和 `confirm: true`，批准移除指定工具链接或片段。两种批准均在五分钟后过期。桌面应用移除前会询问用户，AI 客户端执行 `removeResource` 还需要提交批准。

手机录入使用单独开启的 HTTPS 监听。用手机令牌向 `POST /mobile/api/v1/notes` 发送稳定 UUID `id`、`text`、ISO UTC 格式的 `writtenAt`。成功返回 `id` 和 `receivedAt`。使用相同 ID 重试会拿到同一份回执。
