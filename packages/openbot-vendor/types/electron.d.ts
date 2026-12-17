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
  export interface NativeImage {
    isEmpty(): boolean;
    getSize(): { width: number; height: number };
    toPNG(): Buffer;
    toJPEG(quality: number): Buffer;
    resize(options: { width?: number; height?: number; quality?: string }): NativeImage;
  }
  export const nativeImage: {
    createFromBuffer(buffer: Buffer): NativeImage;
    createFromPath(path: string): NativeImage;
    createEmpty(): NativeImage;
  };
  export interface Dialog {
    showMessageBox(
      options: Record<string, unknown>,
    ): Promise<{ response: number; checkboxChecked: boolean }>;
  }
  export interface Shell {
    openPath(path: string): Promise<string>;
    openExternal(url: string): Promise<void>;
    showItemInFolder(fullPath: string): void;
  }
}
