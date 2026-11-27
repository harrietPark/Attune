// Cuts the demo video together from an edit list: video segments (trimmed, sped up, cropped), still
// cards, transparent PNG layers (subtitles, lens overlays, labels), picture-in-picture crops, and audio
// taken from the source clips. Uses only macOS AVFoundation, so no ffmpeg is needed.
//
//   swift scripts/demo/compose.swift <edit.json> <out.mp4>
//
// edit.json (times in seconds; rects are [x, y, w, h] from the top left of the 1920×1080 frame or source):
// { "width": 1920, "height": 1080, "fps": 30,
//   "segments": [{ "dur": 12, "src": "a.mp4", "from": 0, "rate": 1, "crop": [x, y, w, h] }
//                | { "dur": 3, "fill": "#0d0e10" }],
//   "pips":   [{ "at": 26, "to": 38, "src": "b.mp4", "from": 32, "rate": 1, "crop": [...], "rect": [...], "radius": 28 }],
//   "layers": [{ "png": "sub1.png", "at": 0, "to": 12, "fade": 0.25, "rect": [...] }],
//   "audio":  [{ "src": "b.mp4", "from": 30, "dur": 8, "at": 40 }],
//   "voice":  [{ "src": "vo1.m4a", "from": 0, "dur": 30, "at": 1 }] }   (optional; ducks "audio" under each line)
import AVFoundation
import CoreGraphics
import Foundation
import ImageIO
import VideoToolbox

struct Seg: Decodable { let dur: Double; let src: String?; let from: Double?; let rate: Double?; let crop: [Double]?; let fill: String? }
struct Pip: Decodable { let at: Double; let to: Double; let src: String; let from: Double; let rate: Double?; let crop: [Double]; let rect: [Double]; let radius: Double? }
struct Layer: Decodable { let png: String; let at: Double; let to: Double; let fade: Double?; let rect: [Double]? }
struct Aud: Decodable { let src: String; let from: Double; let dur: Double; let at: Double }
struct Edit: Decodable { let width: Int; let height: Int; let fps: Int; let segments: [Seg]; let pips: [Pip]; let layers: [Layer]; let audio: [Aud]; let voice: [Aud]? }

let args = CommandLine.arguments
guard args.count >= 3 else { print("usage: swift compose.swift <edit.json> <out.mp4>"); exit(1) }
let edit = try JSONDecoder().decode(Edit.self, from: Data(contentsOf: URL(fileURLWithPath: args[1])))
let outURL = URL(fileURLWithPath: args[2])
let W = edit.width, H = edit.height, fps = edit.fps
let space = CGColorSpaceCreateDeviceRGB()

/// Reads one source clip forward in time and hands out the latest frame at or before each requested time.
final class Reader {
  let reader: AVAssetReader
  let output: AVAssetReaderTrackOutput
  var last: CGImage?
  var next: (CMTime, CVPixelBuffer)?
  init(_ path: String, from: Double, to: Double) {
    let asset = AVURLAsset(url: URL(fileURLWithPath: path))
    let track = asset.tracks(withMediaType: .video).first!
    reader = try! AVAssetReader(asset: asset)
    reader.timeRange = CMTimeRange(start: CMTime(seconds: max(0, from - 0.2), preferredTimescale: 600),
                                   end: CMTime(seconds: min(to + 0.5, asset.duration.seconds), preferredTimescale: 600))
    output = AVAssetReaderTrackOutput(track: track, outputSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA])
    output.alwaysCopiesSampleData = false
    reader.add(output)
    reader.startReading()
  }
  private func pull() -> (CMTime, CVPixelBuffer)? {
    while let sb = output.copyNextSampleBuffer() {
      if let pb = CMSampleBufferGetImageBuffer(sb) { return (CMSampleBufferGetPresentationTimeStamp(sb), pb) }
    }
    return nil
  }
  func frame(at t: Double) -> CGImage? {
    if next == nil { next = pull() }
    while let n = next, n.0.seconds <= t + 0.0005 {
      var img: CGImage?
      VTCreateCGImageFromCVPixelBuffer(n.1, options: nil, imageOut: &img)
      if let img { last = img }
      next = pull()
    }
    if last == nil, let n = next { var img: CGImage?; VTCreateCGImageFromCVPixelBuffer(n.1, options: nil, imageOut: &img); last = img }
    return last
  }
}

func color(_ hex: String) -> CGColor {
  var v: UInt64 = 0
  Scanner(string: hex.replacingOccurrences(of: "#", with: "")).scanHexInt64(&v)
  return CGColor(red: CGFloat((v >> 16) & 255) / 255, green: CGFloat((v >> 8) & 255) / 255, blue: CGFloat(v & 255) / 255, alpha: 1)
}
func png(_ path: String) -> CGImage {
  guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil), let img = CGImageSourceCreateImageAtIndex(src, 0, nil)
  else { print("cannot read \(path)"); exit(1) }
  return img
}
/// Top-left rect → Core Graphics (bottom-left) rect.
func cg(_ r: [Double]) -> CGRect { CGRect(x: r[0], y: Double(H) - r[1] - r[3], width: r[2], height: r[3]) }
func cropped(_ img: CGImage, _ c: [Double]?) -> CGImage {
  guard let c else { return img }
  return img.cropping(to: CGRect(x: c[0], y: c[1], width: c[2], height: c[3])) ?? img
}

// ---- 1. video only ----
let videoURL = outURL.deletingPathExtension().appendingPathExtension("video-only.mp4")
try? FileManager.default.removeItem(at: videoURL)
let writer = try AVAssetWriter(outputURL: videoURL, fileType: .mp4)
let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
  AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: W, AVVideoHeightKey: H,
  AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 12_000_000, AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel],
])
input.expectsMediaDataInRealTime = false
let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
  kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: W, kCVPixelBufferHeightKey as String: H,
])
writer.add(input)
guard writer.startWriting() else { print("writer: \(String(describing: writer.error))"); exit(1) }
writer.startSession(atSourceTime: .zero)

let layerImages = edit.layers.map { png($0.png) }
var segStart: [Double] = []
var acc = 0.0
for s in edit.segments { segStart.append(acc); acc += s.dur }
let total = Int((acc * Double(fps)).rounded())
var segReader: (Int, Reader)?
var pipReaders: [Int: Reader] = [:]

for n in 0..<total {
  let t = Double(n) / Double(fps)
  var si = 0
  while si + 1 < edit.segments.count && segStart[si + 1] <= t { si += 1 }
  let seg = edit.segments[si]
  var pb: CVPixelBuffer?
  CVPixelBufferPoolCreatePixelBuffer(nil, adaptor.pixelBufferPool!, &pb)
  guard let buf = pb else { continue }
  CVPixelBufferLockBaseAddress(buf, [])
  let ctx = CGContext(data: CVPixelBufferGetBaseAddress(buf), width: W, height: H, bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(buf),
                      space: space, bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
  ctx.interpolationQuality = .high
  ctx.setFillColor(color(seg.fill ?? "#0d0e10"))
  ctx.fill(CGRect(x: 0, y: 0, width: W, height: H))
  if let src = seg.src {
    let rate = seg.rate ?? 1, from = seg.from ?? 0
    if segReader?.0 != si { segReader = (si, Reader(src, from: from, to: from + seg.dur * rate)) }
    if let img = segReader!.1.frame(at: from + (t - segStart[si]) * rate) {
      ctx.draw(cropped(img, seg.crop), in: CGRect(x: 0, y: 0, width: W, height: H))
    }
  }
  for (i, p) in edit.pips.enumerated() where t >= p.at && t < p.to {
    if pipReaders[i] == nil { pipReaders[i] = Reader(p.src, from: p.from, to: p.from + (p.to - p.at) * (p.rate ?? 1)) }
    if let img = pipReaders[i]!.frame(at: p.from + (t - p.at) * (p.rate ?? 1)) {
      let r = cg(p.rect)
      ctx.saveGState()
      ctx.addPath(CGPath(roundedRect: r, cornerWidth: p.radius ?? 0, cornerHeight: p.radius ?? 0, transform: nil))
      ctx.clip()
      ctx.draw(cropped(img, p.crop), in: r)
      ctx.restoreGState()
    }
  }
  for (i, l) in edit.layers.enumerated() where t >= l.at && t < l.to {
    let f = l.fade ?? 0
    let a = f > 0 ? min(1, (t - l.at) / f, (l.to - t) / f) : 1
    ctx.setAlpha(CGFloat(max(0, a)))
    ctx.draw(layerImages[i], in: l.rect.map(cg) ?? CGRect(x: 0, y: 0, width: W, height: H))
    ctx.setAlpha(1)
  }
  CVPixelBufferUnlockBaseAddress(buf, [])
  while !input.isReadyForMoreMediaData { Thread.sleep(forTimeInterval: 0.002) }
  adaptor.append(buf, withPresentationTime: CMTime(value: CMTimeValue(n), timescale: CMTimeScale(fps)))
  if n % (fps * 10) == 0 { print("video \(n / fps) s / \(total / fps) s") }
}
input.markAsFinished()
let done = DispatchSemaphore(value: 0)
writer.finishWriting { done.signal() }
done.wait()
guard writer.status == .completed else { print("writer: \(String(describing: writer.error))"); exit(1) }

// ---- 2. audio from the source clips ----
let comp = AVMutableComposition()
let vAsset = AVURLAsset(url: videoURL)
let duration = vAsset.duration
let vTrack = comp.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid)!
try vTrack.insertTimeRange(CMTimeRange(start: .zero, duration: duration), of: vAsset.tracks(withMediaType: .video).first!, at: .zero)
/// Lays clips on one track at their times; returns the time ranges they ended up covering.
func place(_ clips: [Aud], on track: AVMutableCompositionTrack) throws -> [CMTimeRange] {
  var placed: [CMTimeRange] = []
  for a in clips.sorted(by: { $0.at < $1.at }) {
    let asset = AVURLAsset(url: URL(fileURLWithPath: a.src))
    guard let src = asset.tracks(withMediaType: .audio).first else { continue }
    let at = CMTime(seconds: a.at, preferredTimescale: 48000)
    let from = CMTime(seconds: a.from, preferredTimescale: 48000)
    // The source's audio may end before its video (the last line is said well before the end).
    if at >= duration || from >= src.timeRange.end { continue }
    let len = CMTimeMinimum(CMTimeMinimum(CMTime(seconds: a.dur, preferredTimescale: 48000), duration - at), src.timeRange.end - from)
    let range = CMTimeRange(start: from, duration: len)
    if track.segments.isEmpty {
      // An empty track ignores leading gaps, so the first clip would start at 0: insert it, then push it to its time.
      try track.insertTimeRange(range, of: src, at: .zero)
      if at > .zero { track.insertEmptyTimeRange(CMTimeRange(start: .zero, duration: at)) }
      placed.append(CMTimeRange(start: at, duration: len))
    } else {
      let end = track.timeRange.end
      if at > end { track.insertEmptyTimeRange(CMTimeRange(start: end, duration: at - end)) }
      let start = CMTimeMaximum(at, track.timeRange.end)
      try track.insertTimeRange(range, of: src, at: start)
      placed.append(CMTimeRange(start: start, duration: len))
    }
  }
  return placed
}
var mixParams: [AVMutableAudioMixInputParameters] = []
let main = edit.audio.isEmpty ? nil : comp.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid)
if let main { _ = try place(edit.audio, on: main) }
if let voice = edit.voice, !voice.isEmpty, let vo = comp.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid) {
  let lines = try place(voice, on: vo)
  // Duck the source audio under each voice-over line.
  if let main {
    let p = AVMutableAudioMixInputParameters(track: main)
    let low: Float = 0.25, fade = CMTime(seconds: 0.3, preferredTimescale: 600)
    var cursor = CMTime.zero
    for r in lines {
      let down = CMTimeMaximum(cursor, r.start - fade)
      if down < r.start { p.setVolumeRamp(fromStartVolume: 1, toEndVolume: low, timeRange: CMTimeRange(start: down, end: r.start)) }
      p.setVolume(low, at: r.start)
      p.setVolumeRamp(fromStartVolume: low, toEndVolume: 1, timeRange: CMTimeRange(start: r.end, duration: fade))
      cursor = r.end + fade
    }
    mixParams.append(p)
  }
  print("voice-over lines placed: \(lines.count)")
}
try? FileManager.default.removeItem(at: outURL)
let export = AVAssetExportSession(asset: comp, presetName: AVAssetExportPresetHighestQuality)!
if !mixParams.isEmpty { let mix = AVMutableAudioMix(); mix.inputParameters = mixParams; export.audioMix = mix }
export.outputURL = outURL
export.outputFileType = .mp4
let exported = DispatchSemaphore(value: 0)
export.exportAsynchronously { exported.signal() }
exported.wait()
if export.status != .completed { print("export: \(String(describing: export.error))"); exit(1) }
try? FileManager.default.removeItem(at: videoURL)
print("wrote \(outURL.path) (\(Int(duration.seconds)) s)")
