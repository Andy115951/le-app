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
| 上海地铁通勤 | [src/metro](./src/metro) | `npm run render:metro` | `out/metro-intro.mp4` |
| 上海地铁通勤有声版 | [src/metro](./src/metro) | `npm run render:metro:sound` | `out/metro-intro-sound.mp4` |

各视频在 [Root.tsx](./src/Root.tsx) 中注册。各产品的公开素材分别放在 `public/` 的子目录中。「留一句」的图标取自[应用公开素材](../../diary-inbox/assets/desktop-icon.png)。「上海地铁通勤」复用了海报中用 AI 生成的原创列车配图。

视频使用虚构内容和公开素材。`out/` 和 `node_modules/` 由 Git 忽略。

地铁有声版使用 [Qwen3-TTS CustomVoice](https://github.com/QwenLM/Qwen3-TTS#custom-voice-generate) 在本机生成聊天口吻的普通话旁白，配上原创纯音乐和合成的列车进站声。三条音轨位于 [public/metro](./public/metro)。
