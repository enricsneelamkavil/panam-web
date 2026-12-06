// pdfjs-dist ships no type declarations for the server-side worker module.
declare module "pdfjs-dist/legacy/build/pdf.worker.mjs" {
  export class WorkerMessageHandler {
    constructor(workerName: string, port: unknown);
  }
}
