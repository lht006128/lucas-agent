// The window's own controls, for the frameless shell: the page draws them, this bridges
// them to the main process. Nothing else crosses the boundary — no Node, no fs.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("lucasWindow", {
  minimize: () => ipcRenderer.send("lucas:window", "minimize"),
  toggleMaximize: () => ipcRenderer.send("lucas:window", "toggle-maximize"),
  close: () => ipcRenderer.send("lucas:window", "close"),
  /** Ask for the current state once, then whenever it changes (maximize/unmaximize). */
  onMaximizedChange: (callback) => {
    const listener = (_event, maximized) => callback(Boolean(maximized));
    ipcRenderer.on("lucas:maximized", listener);
    ipcRenderer.send("lucas:window-state");
    return () => ipcRenderer.removeListener("lucas:maximized", listener);
  },
  /** False in the browser; the title bar uses it to stay out of the way there. */
  isElectron: true,
});
