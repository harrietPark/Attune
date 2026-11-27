// Turns a recorded frame sequence (Chrome screencast JPEGs with timestamps) into an H.264 MP4 at a
// constant 30 fps, then lays the speaker's voice clips on the audio track at the times they were sent.
// Uses only macOS AVFoundation, so no ffmpeg is needed.
//
//   swift scripts/demo/encode.swift <recording dir> <out.mp4>
//
// <recording dir>/meta.json: { width, height, start, end, frames: [{ f, t }], audio: [{ file, at }] }
// (t, at, start, end are wall-clock seconds; f is a file in <recording dir>/frames/)
import AVFoundation
import CoreGraphics
import Foundation
import ImageIO

struct Frame: Decodable { let f: String; let t: Double }
struct Clip: Decodable { let file: String; let at: Double }
struct Meta: Decodable { let width: Int; let height: Int; let start: Double; let end: Double; let frames: [Frame]; let audio: [Clip] }

let args = CommandLine.arguments
guard args.count >= 3 else { print("usage: swift encode.swift <recording dir> <out.mp4>"); exit(1) }
let dir = URL(fileURLWithPath: args[1])
let outURL = URL(fileURLWithPath: args[2])
let meta = try JSONDecoder().decode(Meta.self, from: Data(contentsOf: dir.appendingPathComponent("meta.json")))
guard !meta.frames.isEmpty else { print("no frames"); exit(1) }
let fps: Int32 = 30

// ---- 1. video only ----
let videoURL = dir.appendingPathComponent("video-only.mp4")
try? FileManager.default.removeItem(at: videoURL)
let writer = try AVAssetWriter(outputURL: videoURL, fileType: .mp4)
let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
  AVVideoCodecKey: AVVideoCodecType.h264,
  AVVideoWidthKey: meta.width,
  AVVideoHeightKey: meta.height,
  AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 10_000_000, AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel],
])
input.expectsMediaDataInRealTime = false
let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
  kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
  kCVPixelBufferWidthKey as String: meta.width,
  kCVPixelBufferHeightKey as String: meta.height,
])
writer.add(input)
guard writer.startWriting() else { print("writer: \(String(describing: writer.error))"); exit(1) }
writer.startSession(atSourceTime: .zero)

func buffer(for name: String) -> CVPixelBuffer? {
  let url = dir.appendingPathComponent("frames").appendingPathComponent(name)
  guard let src = CGImageSourceCreateWithURL(url as CFURL, nil), let img = CGImageSourceCreateImageAtIndex(src, 0, nil),
        let pool = adaptor.pixelBufferPool else { return nil }
  var pb: CVPixelBuffer?
  CVPixelBufferPoolCreatePixelBuffer(nil, pool, &pb)
  guard let buf = pb else { return nil }
  CVPixelBufferLockBaseAddress(buf, [])
  defer { CVPixelBufferUnlockBaseAddress(buf, []) }
  guard let ctx = CGContext(data: CVPixelBufferGetBaseAddress(buf), width: meta.width, height: meta.height, bitsPerComponent: 8,
                            bytesPerRow: CVPixelBufferGetBytesPerRow(buf), space: CGColorSpaceCreateDeviceRGB(),
                            bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue) else { return nil }
  ctx.setFillColor(CGColor(red: 0.05, green: 0.055, blue: 0.063, alpha: 1))
  ctx.fill(CGRect(x: 0, y: 0, width: meta.width, height: meta.height))
  ctx.draw(img, in: CGRect(x: 0, y: 0, width: meta.width, height: meta.height))
  return buf
}

let total = Int(((meta.end - meta.start) * Double(fps)).rounded(.up))
var fi = 0
var shown = -1
var current: CVPixelBuffer?
for n in 0..<total {
  let t = meta.start + Double(n) / Double(fps)
  while fi + 1 < meta.frames.count && meta.frames[fi + 1].t <= t { fi += 1 }
  if fi != shown, let b = buffer(for: meta.frames[fi].f) { current = b; shown = fi }
  guard let c = current else { continue }
  while !input.isReadyForMoreMediaData { Thread.sleep(forTimeInterval: 0.002) }
  adaptor.append(c, withPresentationTime: CMTime(value: CMTimeValue(n), timescale: fps))
  if n % 300 == 0 { print("video \(n / Int(fps)) s / \(total / Int(fps)) s") }
}
input.markAsFinished()
let done = DispatchSemaphore(value: 0)
writer.finishWriting { done.signal() }
done.wait()
guard writer.status == .completed else { print("writer: \(String(describing: writer.error))"); exit(1) }

// ---- 2. add the voice ----
let comp = AVMutableComposition()
let vAsset = AVURLAsset(url: videoURL)
let duration = vAsset.duration
guard let vSrc = vAsset.tracks(withMediaType: .video).first,
      let vTrack = comp.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid) else { print("no video track"); exit(1) }
try vTrack.insertTimeRange(CMTimeRange(start: .zero, duration: duration), of: vSrc, at: .zero)
if !meta.audio.isEmpty, let aTrack = comp.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid) {
  var placed = 0
  for clip in meta.audio.sorted(by: { $0.at < $1.at }) {
    let a = AVURLAsset(url: URL(fileURLWithPath: clip.file))
    guard let src = a.tracks(withMediaType: .audio).first else { continue }
    let at = CMTime(seconds: max(0, clip.at - meta.start), preferredTimescale: 48000)
    if at >= duration { continue }
    let len = CMTimeMinimum(a.duration, duration - at)
    // Clips never overlap (the speaker says one sentence at a time); fill the gap first so each lands at its time.
    let range = CMTimeRange(start: .zero, duration: len)
    if aTrack.segments.isEmpty {
      // An empty track ignores leading gaps, so the first clip would start at 0: insert it, then push it to its time.
      try aTrack.insertTimeRange(range, of: src, at: .zero)
      if at > .zero { aTrack.insertEmptyTimeRange(CMTimeRange(start: .zero, duration: at)) }
    } else {
      let end = aTrack.timeRange.end
      if at > end { aTrack.insertEmptyTimeRange(CMTimeRange(start: end, duration: at - end)) }
      try aTrack.insertTimeRange(range, of: src, at: CMTimeMaximum(at, aTrack.timeRange.end))
    }
    placed += 1
  }
  print("voice clips placed: \(placed)")
}
try? FileManager.default.removeItem(at: outURL)
guard let export = AVAssetExportSession(asset: comp, presetName: AVAssetExportPresetHighestQuality) else { print("no export session"); exit(1) }
export.outputURL = outURL
export.outputFileType = .mp4
let exported = DispatchSemaphore(value: 0)
export.exportAsynchronously { exported.signal() }
exported.wait()
if export.status != .completed { print("export: \(String(describing: export.error))"); exit(1) }
print("wrote \(outURL.path) (\(Int(duration.seconds)) s)")
