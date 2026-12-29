// Start the dev server with npm run dev, then run swift tools/blur-export-probe.swift.
// Pass an alternate local dev-server URL as the first argument if needed.
import AppKit
import WebKit

let serverURL = URL(string: CommandLine.arguments.dropFirst().first ?? "http://127.0.0.1:1420/")!
let pixelCheck = """
const { renderFlattenedPng } = await import('/src/lib/annotationRendering.ts');
const canvas = document.createElement('canvas');
canvas.width = 64;
canvas.height = 32;
const ctx = canvas.getContext('2d');
ctx.fillStyle = 'black';
ctx.fillRect(0, 0, 64, 32);
ctx.fillStyle = 'white';
ctx.fillRect(32, 0, 32, 32);
const capture = { width: 64, height: 32, assetUrl: canvas.toDataURL() };
const blur = { kind: 'blur', id: 1, radius: 4, rect: { x: 16, y: 8, width: 32, height: 16 } };
const bytes = await renderFlattenedPng(capture, [blur]);
const image = new Image();
image.src = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
await image.decode();
ctx.clearRect(0, 0, 64, 32);
ctx.drawImage(image, 0, 0);
URL.revokeObjectURL(image.src);
const pixel = (x, y) => ctx.getImageData(x, y, 1, 1).data[0];
const edge = [30, 31, 32, 33, 34].map(x => pixel(x, 16));
if (!edge.every((n, i) => n > 0 && n < 255 && (i === 0 || n > edge[i - 1]))) {
    throw new Error('Blurred edge has unexpected pixels: ' + edge);
}
if (pixel(31, 2) !== 0 || pixel(32, 2) !== 255) throw new Error('Pixels outside the blur changed');
const { checkPaint } = await import('/src/paint-probe.ts');
await checkPaint();
return edge.join(', ') + '. Blur at the border, pixelate, text coverage and crop/cut stacking passed.';
"""

final class Probe: NSObject, WKNavigationDelegate {
    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        view.callAsyncJavaScript(pixelCheck, arguments: [:], in: nil, in: .page) { result in
            switch result {
            case .success(let samples):
                print("[PASS] Exported blur pixels: \(samples)")
                exit(0)
            case .failure(let error):
                print("[FAIL] \(error)")
                exit(1)
            }
        }
    }

    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        print("[FAIL] Could not reach the dev server: \(error.localizedDescription)")
        exit(1)
    }
}

let app = NSApplication.shared
let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 980, height: 648))
let probe = Probe()
view.navigationDelegate = probe
view.load(URLRequest(url: serverURL))
DispatchQueue.main.asyncAfter(deadline: .now() + 30) {
    print("[FAIL] Timed out waiting for the exported PNG")
    exit(1)
}
app.run()
