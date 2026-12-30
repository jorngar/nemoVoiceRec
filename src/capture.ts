// What this browser can record besides the microphone. Only Chrome, Edge and other Chromium
// browsers on a computer can share sound with a web page, and the person picks what to
// share each time; how much they can pick depends on the system:
//   Windows, ChromeOS  everything the computer plays, with "Entire screen"
//   macOS 14.2+        the same, from Chrome 141
//   Linux, older macOS the sound of one browser tab
// Firefox, Safari and phones share no sound at all, so there only the microphone is left.
export type Reach = "everything" | "tab" | "none";
export type CaptureSupport = {
  reach: Reach;
  system: "windows" | "mac" | "chromeos" | "linux" | "phone";
};
type Brands = {
  brands?: { brand: string; version: string }[];
  platform?: string;
  mobile?: boolean;
  getHighEntropyValues?(hints: string[]): Promise<{ platformVersion?: string }>;
};
export function supportFrom(
  userAgent: string,
  hasShare: boolean,
  data?: { mobile?: boolean; chromium?: number; systemVersion?: string },
): CaptureSupport {
  const phone =
    data?.mobile || /Android|iPhone|iPad|iPod|Mobile/.test(userAgent);
  const system = phone
    ? "phone"
    : /Windows/.test(userAgent)
      ? "windows"
      : /CrOS/.test(userAgent)
        ? "chromeos"
        : /Macintosh|Mac OS X/.test(userAgent)
          ? "mac"
          : "linux";
  const chromium =
    data?.chromium || Number(/(?:Chrome|Chromium)\/(\d+)/.exec(userAgent)?.[1]) || 0;
  if (phone || !hasShare || !chromium) return { reach: "none", system };
  if (system === "windows" || system === "chromeos")
    return { reach: "everything", system };
  if (system === "mac") {
    // The user agent always claims macOS 10.15; only the newer interface tells the version.
    const [major = 0, minor = 0] = (data?.systemVersion || "").split(".").map(Number);
    const recent = !data?.systemVersion || major > 14 || (major === 14 && minor >= 2);
    return { reach: chromium >= 141 && recent ? "everything" : "tab", system };
  }
  return { reach: "tab", system };
}
// Found out once, before the window is drawn (main.tsx). The desktop app decides for itself.
let found: CaptureSupport = { reach: "none", system: "linux" };
export const support = () => found;
export const findSupport = async () => {
  found = await captureSupport();
  microphone = await navigator.permissions
    ?.query({ name: "microphone" as PermissionName })
    .catch(() => null);
};
// Whether the browser has yet to ask about the microphone. The answer keeps itself current.
let microphone: PermissionStatus | null | undefined = null;
export const microphoneUnasked = () => microphone?.state === "prompt";
// Asks now, so that the question can't come up behind another tab later.
export async function askForMicrophone() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  stream.getTracks().forEach((t) => t.stop());
}
async function captureSupport(): Promise<CaptureSupport> {
  const data = (navigator as { userAgentData?: Brands }).userAgentData;
  const version = await data
    ?.getHighEntropyValues?.(["platformVersion"])
    .then((v) => v.platformVersion)
    .catch(() => undefined);
  return supportFrom(
    navigator.userAgent,
    !!navigator.mediaDevices?.getDisplayMedia,
    data && {
      mobile: data.mobile,
      chromium: Number(data.brands?.find((b) => b.brand === "Chromium")?.version) || undefined,
      systemVersion: version,
    },
  );
}
// After someone shares a tab, Chrome takes them to it. Voices asks to stay, to show that it
// is recording. It is only a wish: Chrome waits about a second for it, which a busy computer
// can miss, so nothing may depend on it (the microphone is asked for beforehand).
function stayHere() {
  const { CaptureController: Controller } = window as unknown as {
    CaptureController?: new () => { setFocusBehavior?(behavior: string): void };
  };
  const controller = Controller && new Controller();
  controller?.setFocusBehavior?.("no-focus-change");
  return controller ? { controller } : {};
}
// Sound taken as it is, without voice processing.
export const UNPROCESSED = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
};
// What to ask the browser to share. The sound is taken as it is, and without what Voices
// itself plays. A picture always comes with it; Voices drops it at once.
export const shareOptions = (reach: Reach) =>
  ({
    video: { displaySurface: reach === "everything" ? "monitor" : "browser" },
    audio: {
      ...UNPROCESSED,
      suppressLocalAudioPlayback: false,
      restrictOwnAudio: true,
    },
    systemAudio: "include",
    windowAudio: "system",
    monitorTypeSurfaces: "include",
    selfBrowserSurface: "exclude",
    surfaceSwitching: "include",
    ...stayHere(),
  }) as unknown as DisplayMediaStreamOptions;
// Starts an AudioContext, waiting at most `within` ms. A browser may hold one back (on a very
// busy computer, or while its audio system restarts); a held-back mix records nothing, and
// waiting for it without a limit would leave the person looking at a button that did nothing.
export async function startAudio(context: AudioContext, within = 5000) {
  if (context.state === "running") return true;
  await Promise.race([
    context.resume().catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, within)),
  ]);
  return (context.state as string) === "running";
}
// Calls back once if nothing at all has been heard for a while: the usual sign that the
// wrong tab was shared or the system is holding the sound back.
export function watchSilence(
  context: AudioContext,
  stream: MediaStream,
  onSilent: () => void,
  after = 25000,
) {
  const analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  context.createMediaStreamSource(stream).connect(analyser);
  const data = new Float32Array(analyser.fftSize),
    started = Date.now();
  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(data);
    if (data.some((v) => Math.abs(v) > 0.0005)) return clearInterval(timer);
    if (Date.now() - started > after) {
      clearInterval(timer);
      onSilent();
    }
  }, 100);
  return () => clearInterval(timer);
}
