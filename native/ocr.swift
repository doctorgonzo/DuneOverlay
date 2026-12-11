// Reads the text in an image with macOS's Vision framework and prints it as JSON:
// [{ "text": "Sector A-5", "conf": 0.98, "x": 0.04, "y": 0.13, "w": 0.06, "h": 0.02 }, ...]
// x/y/w/h are fractions of the image, with y measured from the top.
//
// Built by `npm run package` (see package.json) and run by locate.js on a screen capture.
import Foundation
import ImageIO
import Vision

func fail(_ message: String) -> Never {
    FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
    exit(1)
}

guard CommandLine.arguments.count > 1 else { fail("usage: ocr <image.png>") }
let url = URL(fileURLWithPath: CommandLine.arguments[1])
guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
      let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { fail("cannot read \(url.path)") }

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = false // sector names aren't words

do {
    try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
} catch {
    fail("text recognition failed: \(error.localizedDescription)")
}

var lines: [[String: Any]] = []
for observation in request.results ?? [] {
    guard let best = observation.topCandidates(1).first else { continue }
    let box = observation.boundingBox // normalised, origin at the bottom-left
    lines.append([
        "text": best.string,
        "conf": best.confidence,
        "x": box.minX,
        "y": 1 - box.maxY,
        "w": box.width,
        "h": box.height,
    ])
}
FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: lines))
