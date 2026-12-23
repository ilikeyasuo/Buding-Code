internal import AVFoundation
internal import AudioToolbox
internal import Foundation
internal import NitroModules
internal import UIKit
internal import UserNotifications

// MARK: - OpenBot Notification Sounds

final class T3OpenBotNotificationSound: @unchecked Sendable {
  static let shared = T3OpenBotNotificationSound()

  private static let defaultsKey = "t3code.openbot.notification-sound"
  private static let soundFiles: [String: String] = [
    "openbot": "openbot-task",
    "warm": "openbot-warm",
    "mech": "openbot-mech",
    "bubble": "openbot-bubble",
    "press": "openbot-press",
  ]

  private let lock = NSLock()
  private var player: AVAudioPlayer?

  func setSound(_ sound: String) {
    let normalized: String
    if sound == "none" || sound == "default" || Self.soundFiles[sound] != nil {
      normalized = sound
    } else {
      normalized = "openbot"
    }
    UserDefaults.standard.set(normalized, forKey: Self.defaultsKey)
  }

  func currentNotificationSound() -> UNNotificationSound? {
    let sound = UserDefaults.standard.string(forKey: Self.defaultsKey) ?? "openbot"
    if sound == "none" { return nil }
    if sound == "default" { return .default }
    guard let base = Self.soundFiles[sound] else { return .default }
    return UNNotificationSound(named: UNNotificationSoundName(rawValue: "\(base).wav"))
  }

  func preview(_ sound: String) {
    if sound == "none" { return }
    if sound == "default" {
      AudioServicesPlaySystemSound(1007)
      return
    }
    guard
      let base = Self.soundFiles[sound],
      let url = Bundle.main.url(forResource: base, withExtension: "wav")
    else {
      AudioServicesPlaySystemSound(1007)
      return
    }
    lock.lock()
    defer { lock.unlock() }
    do {
      try AVAudioSession.sharedInstance().setCategory(.ambient, options: [.mixWithOthers])
      let next = try AVAudioPlayer(contentsOf: url)
      player?.stop()
      player = next
      next.prepareToPlay()
      next.play()
    } catch {
      AudioServicesPlaySystemSound(1007)
    }
  }
}

// MARK: - Browser Hardware Keyboard Capture

@MainActor
private final class BrowserHardwareKeysView: UIView {
  var onKey: ((String, String, Double) -> Void)?

  override var canBecomeFirstResponder: Bool { true }

  override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    var others = Set<UIPress>()
    for press in presses {
      if let key = press.key, let payload = BrowserHardwareKey.payload(key) {
        onKey?(payload.key, payload.text, Double(payload.modifiers))
      } else {
        others.insert(press)
      }
    }
    if !others.isEmpty { super.pressesBegan(others, with: event) }
  }

  override func pressesChanged(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    let others = BrowserHardwareKey.others(presses)
    if !others.isEmpty { super.pressesChanged(others, with: event) }
  }

  override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    let others = BrowserHardwareKey.others(presses)
    if !others.isEmpty { super.pressesEnded(others, with: event) }
  }

  override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    let others = BrowserHardwareKey.others(presses)
    if !others.isEmpty { super.pressesCancelled(others, with: event) }
  }
}

@MainActor
private enum BrowserHardwareKey {
  struct Payload {
    let key: String
    let text: String
    let modifiers: Int
  }

  static let named: [UIKeyboardHIDUsage: String] = [
    .keyboardDeleteOrBackspace: "Backspace",
    .keyboardDeleteForward: "Delete",
    .keyboardReturnOrEnter: "Enter",
    .keypadEnter: "Enter",
    .keyboardTab: "Tab",
    .keyboardEscape: "Escape",
    .keyboardLeftArrow: "ArrowLeft",
    .keyboardRightArrow: "ArrowRight",
    .keyboardUpArrow: "ArrowUp",
    .keyboardDownArrow: "ArrowDown",
    .keyboardHome: "Home",
    .keyboardEnd: "End",
    .keyboardPageUp: "PageUp",
    .keyboardPageDown: "PageDown",
  ]

  static let letters = Array("abcdefghijklmnopqrstuvwxyz")

  static func payload(_ key: UIKey) -> Payload? {
    let modifiers = modifierBits(key.modifierFlags)
    if let name = named[key.keyCode] {
      return Payload(key: name, text: "", modifiers: modifiers)
    }
    let shortcut = key.modifierFlags.contains(.command) || key.modifierFlags.contains(.control)
    let text = shortcut ? shortcutLetter(key) ?? key.charactersIgnoringModifiers : key.characters
    guard !text.isEmpty,
      !text.hasPrefix("UIKeyInput"),
      !text.unicodeScalars.contains(where: { $0.properties.generalCategory == .control })
    else { return nil }
    return Payload(key: "", text: text, modifiers: modifiers)
  }

  static func shortcutLetter(_ key: UIKey) -> String? {
    let offset = key.keyCode.rawValue - UIKeyboardHIDUsage.keyboardA.rawValue
    guard (0..<letters.count).contains(offset) else { return nil }
    return String(letters[offset])
  }

  static func others(_ presses: Set<UIPress>) -> Set<UIPress> {
    presses.filter { press in press.key.map { payload($0) == nil } ?? true }
  }

  static func modifierBits(_ flags: UIKeyModifierFlags) -> Int {
    var bits = 0
    if flags.contains(.alternate) { bits |= 1 }
    if flags.contains(.control) { bits |= 2 }
    if flags.contains(.command) { bits |= 4 }
    if flags.contains(.shift) { bits |= 8 }
    return bits
  }
}

@MainActor
final class T3BrowserHardwareKeys {
  static let shared = T3BrowserHardwareKeys()

  private var listener: (any Callback<(String, String, Double), Void>)?
  private var responderView: BrowserHardwareKeysView?

  func setListener(_ next: (any Callback<(String, String, Double), Void>)?) {
    listener = next
    guard let next else {
      teardown()
      return
    }
    attach(callback: next)
  }

  private func attach(callback: any Callback<(String, String, Double), Void>) {
    let window = activeKeyWindow()
    guard let window else { return }
    let view = responderView ?? BrowserHardwareKeysView(frame: CGRect(x: -100, y: 0, width: 1, height: 1))
    view.isUserInteractionEnabled = false
    view.alpha = 0
    view.isAccessibilityElement = false
    view.accessibilityElementsHidden = true
    view.onKey = { key, text, modifiers in
      callback.callAndForget(key, text, modifiers)
    }
    if view.superview !== window {
      view.removeFromSuperview()
      window.addSubview(view)
    }
    responderView = view
    if !view.isFirstResponder {
      view.becomeFirstResponder()
    }
  }

  private func teardown() {
    if let view = responderView {
      view.onKey = nil
      if view.isFirstResponder { view.resignFirstResponder() }
      view.removeFromSuperview()
    }
    responderView = nil
  }

  private func activeKeyWindow() -> UIWindow? {
    for scene in UIApplication.shared.connectedScenes {
      guard let windowScene = scene as? UIWindowScene else { continue }
      if let key = windowScene.windows.first(where: \.isKeyWindow) {
        return key
      }
      if let first = windowScene.windows.first {
        return first
      }
    }
    return nil
  }
}
