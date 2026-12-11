// Draws the app icon (1024x1024 PNG): dunes under a map grid with a location pin.
// Usage: swift build/make-icon.swift build/icon.png
import AppKit

let size = 1024.0
let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "icon.png"

let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size), pixelsHigh: Int(size),
                           bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                           colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)

func rgb(_ r: Double, _ g: Double, _ b: Double, _ a: Double = 1) -> NSColor {
    NSColor(deviceRed: r / 255, green: g / 255, blue: b / 255, alpha: a)
}

// Rounded-square tile (macOS icon grid: ~100px margin, ~185px corner radius).
let tile = NSRect(x: 100, y: 100, width: 824, height: 824)
let tilePath = NSBezierPath(roundedRect: tile, xRadius: 185, yRadius: 185)
tilePath.addClip()

// Dusk sky.
NSGradient(colors: [rgb(255, 196, 120), rgb(214, 110, 52), rgb(92, 40, 30)])!
    .draw(in: tile, angle: -90)

// Sun.
rgb(255, 236, 190, 0.9).setFill()
NSBezierPath(ovalIn: NSRect(x: 560, y: 600, width: 200, height: 200)).fill()

// Dunes: three layered curves, back to front.
func dune(_ baseY: Double, _ peak: Double, _ shift: Double, _ color: NSColor) {
    let p = NSBezierPath()
    p.move(to: NSPoint(x: 100, y: 100))
    p.line(to: NSPoint(x: 100, y: baseY))
    p.curve(to: NSPoint(x: 924, y: baseY - 40),
            controlPoint1: NSPoint(x: 360 + shift, y: baseY + peak),
            controlPoint2: NSPoint(x: 640 + shift, y: baseY - peak))
    p.line(to: NSPoint(x: 924, y: 100))
    p.close()
    color.setFill()
    p.fill()
}
dune(560, 160, 0, rgb(196, 120, 64))
dune(450, 200, 120, rgb(222, 160, 92))
dune(330, 150, -80, rgb(240, 196, 128))

// Faint map grid.
rgb(60, 30, 20, 0.22).setStroke()
for i in 1..<6 {
    let v = 100 + Double(i) * 824 / 6
    let h = NSBezierPath(); h.move(to: NSPoint(x: 100, y: v)); h.line(to: NSPoint(x: 924, y: v)); h.lineWidth = 6; h.stroke()
    let w = NSBezierPath(); w.move(to: NSPoint(x: v, y: 100)); w.line(to: NSPoint(x: v, y: 924)); w.lineWidth = 6; w.stroke()
}

// Map pin.
let pinCenter = NSPoint(x: 430, y: 520)
let pin = NSBezierPath()
pin.move(to: NSPoint(x: pinCenter.x, y: pinCenter.y - 230))
pin.curve(to: NSPoint(x: pinCenter.x - 120, y: pinCenter.y),
          controlPoint1: NSPoint(x: pinCenter.x - 40, y: pinCenter.y - 140),
          controlPoint2: NSPoint(x: pinCenter.x - 120, y: pinCenter.y - 90))
pin.appendArc(withCenter: pinCenter, radius: 120, startAngle: 180, endAngle: 0, clockwise: true)
pin.curve(to: NSPoint(x: pinCenter.x, y: pinCenter.y - 230),
          controlPoint1: NSPoint(x: pinCenter.x + 120, y: pinCenter.y - 90),
          controlPoint2: NSPoint(x: pinCenter.x + 40, y: pinCenter.y - 140))
pin.close()
let shadow = NSShadow()
shadow.shadowColor = rgb(0, 0, 0, 0.45)
shadow.shadowBlurRadius = 24
shadow.shadowOffset = NSSize(width: 0, height: -10)
shadow.set()
rgb(40, 22, 16).setFill()
pin.fill()
NSShadow().set()
rgb(255, 214, 140).setFill()
NSBezierPath(ovalIn: NSRect(x: pinCenter.x - 50, y: pinCenter.y - 50, width: 100, height: 100)).fill()

NSGraphicsContext.restoreGraphicsState()
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
print("wrote \(out)")
