# Fainer Barber Shop: put it online and install it on your iPhone

The app is this folder of files. You host it once for free, open the address in Safari, and add it to your home screen. After that it runs full screen with its own icon and works offline.

---

## Step 1: Host it for free on GitHub Pages (recommended)

1. On your computer, go to **github.com** and create a free account (or sign in).
2. Top right, click **+** then **New repository**.
   - Repository name: `fainer-barber`
   - Set it to **Public** (free Pages hosting needs that. Only the app code is public. Your income data never leaves your phone.)
   - Click **Create repository**.
3. On the next page, click the link **"uploading an existing file"**.
4. Unzip `Fainer-Barber-PWA.zip`. Open the `fainer-barber` folder, select **everything inside it** (`index.html`, `app.js`, `app.css`, `sw.js`, `manifest.webmanifest`, and the `icons` and `fonts` folders), and drag it all into the GitHub page.
   - Drag the *contents*, not the outer folder. `index.html` must end up at the top level of the repository.
5. Click **Commit changes**.
6. Go to **Settings**, then **Pages** (left menu).
   - Under *Build and deployment*, set Source to **Deploy from a branch**, Branch to **main** and **/(root)**, then click **Save**.
7. Wait 1–2 minutes and refresh. GitHub shows your address:
   **`https://YOUR-USERNAME.github.io/fainer-barber/`**

**Alternative: Netlify.** Create a free account at **netlify.com**, go to **app.netlify.com/drop**, and drag the `fainer-barber` folder onto the page. You get an address like `https://something.netlify.app`. You can rename it under *Site configuration*, but only do that **before** you install the app (see "Keep the same address" below).

---

## Step 2: Add it to your iPhone home screen

1. On the iPhone, open **Safari** (it must be Safari) and go to your address.
2. Tap the **Share** button. On iOS 26, tap the **⋯** button next to the address bar first, then **Share**.
3. Scroll down and tap **Add to Home Screen**.
4. Make sure **Open as Web App** is **on**. The name should already say **Fainer Barber**. Tap **Add**.
5. Open it from the new icon. It opens full screen, like an app.

> ⚠️ Enter your real haircuts **only in the home-screen app**, not in the Safari tab. iPhone keeps the Safari tab's data and the home-screen app's data separately.

---

## Step 3 (optional): Turn on Face ID

In the app, tap ⚙︎ (top left), then **נעילה עם Face ID**.
- The iPhone asks to save a passkey for "Fainer Barber". Approve it with Face ID. This is how the lock works.
- Then choose a **4-digit backup code** for when Face ID doesn't work (for example, with a mask or gloves). If Face ID fails, the iPhone also lets you use your phone passcode.
- From then on, the app asks for Face ID every time you open it, and again if it was in the background for more than 30 seconds.
- Turning the lock off asks for Face ID or the code first.

This lock keeps people from casually seeing your numbers. It isn't bank-grade encryption. The data stays on your phone either way.

---

## How saving works

Every haircut is written immediately to the iPhone's permanent app storage (IndexedDB), plus a second internal copy. The app also asks iOS for persistent storage. Your data survives closing the app, restarting the phone, and weeks without opening it.

**What deletes the data:** removing the app icon from the home screen, or clearing website data in *Settings → Apps → Safari*. That's why there's a backup.

### Backup and restore
- **⚙︎ → גיבוי לקובץ** creates a file with your whole history. Choose **Save to Files** (iCloud Drive is best), or send it to yourself on WhatsApp or by email. The app reminds you if you haven't backed up in 30 days.
- **⚙︎ → שחזור מקובץ** on a new phone: pick that file and everything comes back. Restoring never deletes anything and never creates duplicates, so you can restore the same file twice safely.

### Keep the same address
Your data belongs to the address the app was installed from. If you later move to a different address (for example, switch from GitHub to Netlify), back up first, install from the new address, then restore.

---

## Updating the app later
If you ever change a file, open `sw.js`, change `VERSION` (for example to `fainer-barber-v1.0.1`), and upload the changed files to GitHub the same way. Phones pick up the update the next time they open the app online. Your data isn't touched.
