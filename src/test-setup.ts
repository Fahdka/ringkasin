import 'fake-indexeddb/auto';
import * as pdfjsLib from 'pdfjs-dist';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Polyfill Uint8Array.prototype.toHex (ECMAScript Uint8Array toHex proposal)
// required by pdfjs-dist v6 in environments lacking native support
if (!('toHex' in Uint8Array.prototype)) {
  Object.defineProperty(Uint8Array.prototype, 'toHex', {
    value: function () {
      return Array.from(this, (b) => Number(b).toString(16).padStart(2, '0')).join('');
    },
    configurable: true,
    writable: true,
  });
}

// Point pdf.worker to local node_modules in test environments
try {
  const workerPath = path.resolve('node_modules/pdfjs-dist/build/pdf.worker.mjs');
  pdfjsLib.GlobalWorkerOptions.workerSrc = pathToFileURL(workerPath).href;
} catch {
  // ignore
}
