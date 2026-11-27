# InstaFollow Check — Chrome Extension (Manifest V3)

**InstaFollow Check** is a free, strictly read-only Chrome extension that compares your Instagram **Following** and **Followers** lists inside a Chrome Side Panel (or Full Tab), highlights non-followers with emoji status badges, and tracks who unfollowed you since your last scan — with separate local history for you and your partner.

---

## 📦 How to Install `instafollow-check.zip` on Any Chrome Browser (No Developer Account Needed)

Because Chrome Web Store developer accounts are not required for personal/sideloaded use, you can install `instafollow-check.zip` in **Developer Mode** on any Chrome, Brave, Edge, or Arc browser:

1. **Unzip `instafollow-check.zip`** into a permanent folder on your computer (for example, `Documents/instafollow-check`).  
   *(Keep this folder — Chrome reads the extension files directly from it.)*
2. Open Chrome and go to **`chrome://extensions`** in the address bar.
3. Toggle **Developer mode** **ON** in the top-right corner.
4. Click **Load unpacked** in the top-left corner.
5. Select the unzipped folder containing `manifest.json`.
6. Pin the **InstaFollow Check** icon from Chrome's puzzle-piece toolbar menu, then click the icon to open the **Side Panel**.

> **Stateless & Private:** `instafollow-check.zip` contains **zero** personal data or saved scan history. Installing it on another browser starts completely fresh, and all scan history stays strictly inside that browser's local storage.

---

## ✨ Features & Emoji Guide

- **Side Panel + Full Tab View**: Click the extension icon to open the Side Panel alongside `instagram.com`, or click **Full Tab ↗** for a wide-screen dashboard.
- **Human-Paced Live Scan**: Automatically detects whoever is currently logged into `instagram.com` and fetches your lists using randomized delays and periodic safety breathers (`🐢 Safe`, `⚡ Faster`, or `🛡️ Ultra-Safe` pace).
- **Offline Instagram Export Import (`📥 Import`)**: Upload Instagram's official **Download Your Information** `.zip` archive directly, or select `followers_1.json` + `following.json`.
- **Emoji Status Tabs & Badges**:
  - `💔 Not Following`: Everyone you follow who doesn't follow you back.
  - `📉 Changes`: Shows **how many followers unfollowed since your last scan (or any earlier scan) and who they are** (`👋 Unfollowed You` badged with `💔 Still following them` or `🚪 Neither follows`), plus `🎉 New Followers` and `🔄 Renamed Accounts`.
  - `📋 Following`: Complete list of accounts you follow with `🤝 Follows you` or `💔 Doesn't follow back` pills.
  - `🤝 Mutuals`: People who follow each other.
  - `🌟 Fans`: Followers you don't follow back.
  - `🛡️ Whitelist`: Ignore specific accounts (such as celebrities or brands) from `💔 Not Following`.
  - `☑️ Hide Verified` / `🛡️ Hide Whitelisted` filters, instant search, and `📤 CSV` export for the active view.
- **Multi-Account History (`👤 Viewing Member`)**:
  - Automatically stores separate snapshots and whitelists per Instagram account — if you log out and your partner logs in, both histories are remembered independently.
  - Click **🗄️ Data** to delete individual snapshots, **clear history for a specific member** (e.g., just you or just your partner), or **clear the entire database**.
- **Strictly Read-Only Safety**: Never automates clicks or sends Unfollow requests — click any `@username` link to open their profile in Instagram directly.
