/**
 * Shape Detection API (`BarcodeDetector`), que o lib.dom do TypeScript ainda
 * não declara. Só o que a tela de balcão usa (US-30b); sem biblioteca.
 */
export {};

declare global {
  interface DetectedBarcode {
    rawValue: string;
    format: string;
  }

  interface BarcodeDetectorOptions {
    formats?: string[];
  }

  class BarcodeDetector {
    constructor(options?: BarcodeDetectorOptions);
    static getSupportedFormats(): Promise<string[]>;
    detect(source: ImageBitmapSource): Promise<DetectedBarcode[]>;
  }

  interface Window {
    BarcodeDetector?: typeof BarcodeDetector;
  }
}
