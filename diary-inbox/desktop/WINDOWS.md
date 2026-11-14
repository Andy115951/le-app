# Diary Inbox for Windows

English | [简体中文](./WINDOWS.zh-CN.md)

Windows 10/11, 64-bit x64 portable edition. Extract the entire ZIP before running it. No Node.js installation or administrator access is needed.

1. Double-click **Start-Diary.cmd**. The program opens its interface in your default browser.
2. Keep the program's console window open while using the diary. Close that window to stop the local service.
3. For phone sync, stop the normal service and run **Start-Phone-Sync.cmd**. Connect both devices to the same Wi-Fi, unlock the diary, and generate a pairing code under **My → LAN sync**. Allow the app through Windows Firewall only on your trusted private network.

If the browser does not open, visit **http://127.0.0.1:47831**. If the port is already in use, close the other Diary Inbox console first. Run only one launcher at a time.

The browser tab displays the diary icon. To use the same icon on a desktop shortcut, create a shortcut to **Start-Diary.cmd**. In its properties, select **Change Icon** and choose **Diary-Inbox.ico** from the extracted folder.

Diary data is kept under **%LOCALAPPDATA%\diary-inbox**, outside the extracted program directory. Upgrading the program ZIP does not overwrite that directory. Keep independent `.diary` backups. Diary files and backups are plaintext; the password is only a local app lock. Different devices set their own passwords.

This edition uses a local service and your browser, not a separate native desktop window. The bundled runtime comes from the official Node.js distribution; its license is included under `runtime`. Third-party library licenses are included with their packages under `app/node_modules`.
