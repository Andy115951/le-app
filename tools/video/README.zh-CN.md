# 产品视频

[English](./README.md) | 简体中文

在仓库根目录使用 Node.js 22，安装一次共用的 Remotion 依赖。

```sh
cd tools/video
npm ci
npm run studio
```

在 Remotion Studio 中选择要预览的视频，也可以在 `tools/video` 中运行对应的出片命令。

| 产品 | 动画源码 | 出片命令 | 输出 |
| --- | --- | --- | --- |
| 简账 | [src/ledger](./src/ledger) | `npm run render:ledger` | `out/ledger-intro.mp4` |
| 留一句 | [src/diary](./src/diary) | `npm run render:diary` | `out/diary-intro.mp4` |

两支片子在 [Root.tsx](./src/Root.tsx) 中注册。各产品的公开素材分别放在 `public/` 的子目录中。「留一句」的图标取自[应用公开素材](../../diary-inbox/assets/desktop-icon.png)。

视频使用虚构内容和公开素材。`out/` 和 `node_modules/` 由 Git 忽略。
