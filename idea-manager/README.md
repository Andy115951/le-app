# Personal Idea Manager

English | [简体中文](./README.zh-CN.md)

Capture ideas, save links, and revisit reading notes in a personal browser workspace. See the [development plan](../docs/IDEA-MANAGER.md) for first-release workflows and acceptance checks.

## Run locally

Use Node.js 22. Install dependencies in this directory.

```sh
npm ci
npm run dev
```

Open <http://127.0.0.1:5177/>. Records are stored in IndexedDB for this browser profile and address. A different browser profile, browser, port, or device opens its own library. For a production bundle, run `npm run build`. Stop the dev server before running `npm run preview` at the same address.

## Backup

Use **Backup and restore** in the sidebar to download a JSON backup. Keep it outside the repository. Restore the file from the same panel in an empty library. Clearing site data removes the local library, so check that you have a backup before doing so.

## Checks

```sh
npm test
npm run build
```
