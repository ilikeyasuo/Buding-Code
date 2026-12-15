internal import AVFoundation
internal import Foundation
internal import NitroModules

private final class SpeechCompletion: NSObject, AVSpeechSynthesizerDelegate {
  let utterance: ObjectIdentifier
  let callback: any Callback<(Bool), Void>

  init(_ item: AVSpeechUtterance, callback: any Callback<(Bool), Void>) {
    utterance = ObjectIdentifier(item)
    self.callback = callback
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish item: AVSpeechUtterance) {
    if ObjectIdentifier(item) == utterance { callback.callAndForget(true) }
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel item: AVSpeechUtterance) {
    if ObjectIdentifier(item) == utterance { callback.callAndForget(false) }
  }
}

final class SpeechReader {
  private let synthesizer = AVSpeechSynthesizer()
  private var delegate: SpeechCompletion?
  private var player: AVPlayer?
  private var observation: NSKeyValueObservation?
  private var observers: [NSObjectProtocol] = []

  var isPlaying: Bool { player != nil || delegate != nil }

  private func activate(recording: Bool) -> Bool {
    stop()
    let session = AVAudioSession.sharedInstance()
    do {
      if !recording {
        try session.setCategory(.playback, mode: .spokenAudio)
      }
      try session.setActive(true)
      return true
    } catch {
      return false
    }
  }

  func speak(_ text: String, speed: Double, recording: Bool, completion: any Callback<(Bool), Void>) {
    guard activate(recording: recording) else {
      completion.callAndForget(false)
      return
    }
    let item = AVSpeechUtterance(string: text)
    item.rate = AVSpeechUtteranceDefaultSpeechRate * Float(speed)
    delegate = SpeechCompletion(item, callback: completion)
    synthesizer.delegate = delegate
    synthesizer.speak(item)
  }

  func play(_ url: String, speed: Double, recording: Bool, completion: any Callback<(Bool), Void>) {
    guard let source = URL(string: url), activate(recording: recording) else {
      completion.callAndForget(false)
      return
    }
    let item = AVPlayerItem(url: source)
    let audio = AVPlayer(playerItem: item)
    player = audio
    observation = item.observe(\.status, options: [.initial, .new]) { item, _ in
      if item.status == .failed { completion.callAndForget(false) }
    }
    let center = NotificationCenter.default
    observers = [
      center.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { _ in
        completion.callAndForget(true)
      },
      center.addObserver(forName: .AVPlayerItemFailedToPlayToEndTime, object: item, queue: .main) { _ in
        completion.callAndForget(false)
      },
    ]
    audio.playImmediately(atRate: Float(speed))
  }

  func stop() {
    guard player != nil || delegate != nil else { return }
    delegate = nil
    synthesizer.stopSpeaking(at: .immediate)
    observation = nil
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
    observers.removeAll()
    player?.pause()
    player = nil
    let session = AVAudioSession.sharedInstance()
    if session.category == .playback {
      try? session.setActive(false, options: .notifyOthersOnDeactivation)
    }
  }
}
