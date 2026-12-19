import { normalizeFichaCode } from "@/features/ficha/lib/ficha-code";

const SCAN_INTERVAL_MS = 200;

/**
 * A câmera só lê QR com contexto seguro (https ou localhost), câmera e
 * `BarcodeDetector` com `qr_code`. Sem isso, o balcão digita o código.
 */
export async function canScanQr(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return false;
  }
  const Detector = window.BarcodeDetector;
  if (!Detector) return false;
  try {
    return (await Detector.getSupportedFormats()).includes("qr_code");
  } catch {
    return false;
  }
}

export type ScanError = "denied" | "no-camera" | "failed";

function scanErrorOf(err: unknown): ScanError {
  const name = (err as { name?: string } | null)?.name;
  if (name === "NotAllowedError" || name === "SecurityError") return "denied";
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return "no-camera";
  }
  return "failed";
}

/**
 * Abre a câmera traseira no `<video>` e procura um código de ficha a cada
 * 200 ms, sem leituras sobrepostas. QR que não é ficha é ignorado. Devolve a
 * função que para tudo (e desliga a câmera).
 */
export function startQrScan(
  video: HTMLVideoElement,
  onCode: (code: string) => void,
  onError: (error: ScanError) => void,
): () => void {
  let stopped = false;
  let stream: MediaStream | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    video.srcObject = null;
  };

  (async () => {
    try {
      const Detector = window.BarcodeDetector;
      if (!Detector) throw new Error("BarcodeDetector indisponível");
      const detector = new Detector({ formats: ["qr_code"] });
      const media = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
        audio: false,
      });
      if (stopped) {
        media.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = media;
      video.srcObject = media;
      await video.play();

      const tick = async () => {
        if (stopped) return;
        try {
          if (video.readyState >= 2) {
            for (const found of await detector.detect(video)) {
              const code = normalizeFichaCode(found.rawValue);
              if (code && !stopped) {
                stop();
                onCode(code);
                return;
              }
            }
          }
        } catch {
          // Quadro ruim: tenta o próximo.
        }
        if (!stopped) timer = setTimeout(() => void tick(), SCAN_INTERVAL_MS);
      };
      void tick();
    } catch (err) {
      if (!stopped) {
        stop();
        onError(scanErrorOf(err));
      }
    }
  })();

  return stop;
}

export function scanErrorMessage(error: ScanError): string {
  switch (error) {
    case "denied":
      return "Sem permissão para a câmera. Digite o código.";
    case "no-camera":
      return "Nenhuma câmera encontrada. Digite o código.";
    default:
      return "Não foi possível abrir a câmera. Digite o código.";
  }
}
