// OpenBot runs in Electron, whose `process` carries the app's resources folder; T3 never sets it.
declare namespace NodeJS {
  interface Process {
    resourcesPath?: string;
    parentPort?: unknown;
  }
}
