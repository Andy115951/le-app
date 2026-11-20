# Product videos

English | [简体中文](./README.zh-CN.md)

From the repository root, use Node.js 22 and install the shared Remotion dependencies once.

```sh
cd tools/video
npm ci
npm run studio
```

Select either composition in Remotion Studio, or run its render command from `tools/video`.

| Product | Animation source | Render command | Output |
| --- | --- | --- | --- |
| Ledger (简账) | [src/ledger](./src/ledger) | `npm run render:ledger` | `out/ledger-intro.mp4` |
| Diary Inbox (留一句) | [src/diary](./src/diary) | `npm run render:diary` | `out/diary-intro.mp4` |

[Root.tsx](./src/Root.tsx) registers both compositions. Keep product-specific public assets in separate subdirectories under `public/`. The Diary Inbox icon comes from [the app's public assets](../../diary-inbox/assets/desktop-icon.png).

Use synthetic content and public assets in both videos. Git ignores `out/` and `node_modules/`.
