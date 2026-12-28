/**
 * A plain browser for the specs that judge a file outside Harnu: one window, nothing of the app,
 * no preload. Run as an Electron app of its own, so a browser-wide switch (such as
 * `--force-prefers-reduced-motion`) reaches the images it shows.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { app, BrowserWindow } = require('electron')

app.whenReady().then(() => {
  const win = new BrowserWindow({
    useContentSize: true,
    webPreferences: { sandbox: true }
  })
  void win.loadURL('about:blank')
})
