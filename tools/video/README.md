# Product videos

English | [简体中文](./README.zh-CN.md)

From the repository root, use Node.js 22 and install the shared Remotion dependencies once.

```sh
cd tools/video
npm ci
npm run studio
```

Select a composition in Remotion Studio, or run its render command from `tools/video`.

| Product | Animation source | Render command | Output |
| --- | --- | --- | --- |
| Ledger (简账) | [src/ledger](./src/ledger) | `npm run render:ledger` | `out/ledger-intro.mp4` |
| Diary Inbox (留一句) | [src/diary](./src/diary) | `npm run render:diary` | `out/diary-intro.mp4` |
| Shanghai Metro Commute (上海地铁通勤) | [src/metro](./src/metro) | `npm run render:metro` | `out/metro-intro.mp4` |
| Shanghai Metro Commute with audio | [src/metro](./src/metro) | `npm run render:metro:sound` | `out/metro-intro-sound.mp4` |

[Root.tsx](./src/Root.tsx) registers the compositions. Keep product-specific public assets in separate subdirectories under `public/`. The Diary Inbox icon comes from [the app's public assets](../../diary-inbox/assets/desktop-icon.png). The Metro train image is an original AI-generated illustration reused from the poster series.

Use synthetic content and public assets in the videos. Git ignores `out/` and `node_modules/`.

The Metro audio version uses conversational Mandarin narration generated locally with [Qwen3-TTS CustomVoice](https://github.com/QwenLM/Qwen3-TTS#custom-voice-generate), original instrumental music, and a synthesized train arrival sound. The three tracks are in [public/metro](./public/metro).
