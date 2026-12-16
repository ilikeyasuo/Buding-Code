// Minimal Electron types for vendored OpenBot files that only reference Electron types.
declare module "electron" {
  export interface Point {
    x: number;
    y: number;
  }
  export interface Rectangle {
    x: number;
    y: number;
    width: number;
    height: number;
  }
  export interface WebContents {
    on(event: "input-event", listener: () => void): this;
  }
  export interface BrowserWindow {
    webContents: WebContents;
  }
}
