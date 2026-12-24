// SessionDeck voice input on macOS (D123): one spoken sentence -> text, on this Mac. macOS 26+: SpeechAnalyzer +
// SpeechTranscriber (on-device, works with Siri/Dictation off; the language model downloads once). Older macOS:
// SFSpeechRecognizer (needs Dictation on in System Settings > Keyboard). Same contract as the Windows PowerShell script: stdout is a JSON string (the words) or
// `null` (nothing understood); errors go to stderr as one line starting with a code the app maps to advice:
//   not-authorized: ...   no-recognizer: ...   no-microphone: ...   dictation-off: ...   failed: ...
// Usage: sd-listen [--wav <file>] [--initial-silence <s>] [--max <s>]   (--wav reads a file: the e2e test seam)
//
// Privacy: the binary embeds its own Info.plist (usage strings, bundle id). It re-launches itself once with the
// "responsibility disclaimed" spawn flag, so macOS asks for (and remembers) the microphone and speech permission for
// THIS helper instead of blaming the parent app, whose Info.plist (e.g. the dev Electron.app) has no speech string.
import AVFoundation
import Darwin
import Foundation
import Speech

setvbuf(stdout, nil, _IONBF, 0)

func fail(_ code: String, _ message: String) -> Never {
  FileHandle.standardError.write("\(code): \(message)\n".data(using: .utf8)!)
  exit(2)
}

func emit(_ text: String?) -> Never {
  if let text = text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty,
    let data = try? JSONSerialization.data(withJSONObject: [text]),
    let array = String(data: data, encoding: .utf8)
  {
    print(String(array.dropFirst().dropLast()), terminator: "")
  } else {
    print("null", terminator: "")
  }
  exit(0)
}

// ---- disclaim responsibility: run the real work in a child that is its own TCC "responsible process"
@_silgen_name("responsibility_spawnattrs_setdisclaim")
func responsibility_spawnattrs_setdisclaim(_ attrs: UnsafeMutablePointer<posix_spawnattr_t?>, _ disclaim: Int32) -> Int32

if ProcessInfo.processInfo.environment["SD_LISTEN_CHILD"] == nil {
  var attrs: posix_spawnattr_t?
  posix_spawnattr_init(&attrs)
  _ = responsibility_spawnattrs_setdisclaim(&attrs, 1)
  let path = CommandLine.arguments[0]
  var env = ProcessInfo.processInfo.environment
  env["SD_LISTEN_CHILD"] = "1"
  let envp: [UnsafeMutablePointer<CChar>?] = env.map { strdup("\($0.key)=\($0.value)") } + [nil]
  let argv: [UnsafeMutablePointer<CChar>?] = CommandLine.arguments.map { strdup($0) } + [nil]
  var pid: pid_t = 0
  let rc = posix_spawn(&pid, path, nil, &attrs, argv, envp)
  if rc != 0 { fail("failed", "could not start the speech helper (\(rc))") }
  // Forward a cancel (SIGTERM from the app) to the child.
  signal(SIGTERM, SIG_IGN)
  let source = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
  source.setEventHandler { kill(pid, SIGTERM) }
  source.resume()
  DispatchQueue.global().async {
    var status: Int32 = 0
    waitpid(pid, &status, 0)
    let code = (status & 0x7f) == 0 ? (status >> 8) & 0xff : 128 + (status & 0x7f)
    exit(code)
  }
  dispatchMain()
}

// ---- arguments
var wavPath: String?
var initialSilence = 8.0
var maxSeconds = 30.0
let endSilence = 1.2
var args = Array(CommandLine.arguments.dropFirst())
while !args.isEmpty {
  let flag = args.removeFirst()
  switch flag {
  case "--wav": wavPath = args.isEmpty ? nil : args.removeFirst()
  case "--initial-silence": initialSilence = Double(args.isEmpty ? "" : args.removeFirst()) ?? initialSilence
  case "--max": maxSeconds = Double(args.isEmpty ? "" : args.removeFirst()) ?? maxSeconds
  default: fail("failed", "unknown argument \(flag)")
  }
}



signal(SIGTERM, SIG_IGN)
let term = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
term.setEventHandler { emit(nil) }
term.resume()

func debug(_ text: String) {
  if ProcessInfo.processInfo.environment["SD_LISTEN_DEBUG"] != nil {
    FileHandle.standardError.write("debug: \(text)\n".data(using: .utf8)!)
  }
}

/** Starts the microphone; every buffer goes to `onBuffer`. */
func startMicrophone(_ onBuffer: @escaping (AVAudioPCMBuffer) -> Void) -> AVAudioEngine {
  let audio = AVAudioEngine()
  let input = audio.inputNode
  let format = input.outputFormat(forBus: 0)
  if format.channelCount == 0 || format.sampleRate == 0 { fail("no-microphone", "no microphone input is available") }
  input.installTap(onBus: 0, bufferSize: 4096, format: format) { buffer, _ in onBuffer(buffer) }
  audio.prepare()
  do { try audio.start() } catch { fail("no-microphone", "the microphone could not start: \(error.localizedDescription)") }
  return audio
}

/** Ends live listening after the silences or the longest sentence, like the Windows recognizer. */
final class SilenceClock {
  let started = Date()
  var heardAt: Date?
  func heard() { heardAt = Date() }
  var over: Bool {
    let now = Date()
    if heardAt == nil { return now.timeIntervalSince(started) > initialSilence }
    if now.timeIntervalSince(heardAt!) > endSilence { return true }
    return now.timeIntervalSince(started) > maxSeconds
  }
}

// ---- macOS 26+: SpeechAnalyzer
@available(macOS 26, *)
func listenWithAnalyzer() async -> Never {
  var found = await SpeechTranscriber.supportedLocale(equivalentTo: Locale.current)
  if found == nil { found = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "en-US")) }
  guard let locale = found else { fail("no-recognizer", "no on-device speech model for \(Locale.current.identifier)") }
  let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults], attributeOptions: [])
  do {
    if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
      debug("downloading the \(locale.identifier) speech model")
      try await request.downloadAndInstall()
    }
  } catch {
    fail("no-recognizer", "the \(locale.identifier) speech model could not be downloaded: \(error.localizedDescription)")
  }
  let analyzer = SpeechAnalyzer(modules: [transcriber])
  let clock = SilenceClock()
  let collected = Task { () -> String in
    var final = ""
    var volatile = ""
    do {
      for try await result in transcriber.results {
        let text = String(result.text.characters)
        await MainActor.run { clock.heard() }
        if result.isFinal {
          final += text
          volatile = ""
        } else {
          volatile = text
        }
      }
    } catch {
      debug("results: \(error)")
    }
    return (final + volatile).trimmingCharacters(in: .whitespacesAndNewlines)
  }

  if let wavPath {
    do {
      let file = try AVAudioFile(forReading: URL(fileURLWithPath: wavPath))
      if let last = try await analyzer.analyzeSequence(from: file) {
        try await analyzer.finalizeAndFinish(through: last)
      } else {
        await analyzer.cancelAndFinishNow()
      }
    } catch {
      fail("failed", "the audio file could not be read: \(error.localizedDescription)")
    }
    emit(await collected.value)
  }

  guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else {
    fail("no-recognizer", "the speech model has no usable audio format")
  }
  let (stream, input) = AsyncStream<AnalyzerInput>.makeStream()
  var converter: AVAudioConverter?
  let engine = startMicrophone { buffer in
    if converter == nil { converter = AVAudioConverter(from: buffer.format, to: format) }
    guard let converter else { return }
    let ratio = format.sampleRate / buffer.format.sampleRate
    let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 64
    guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return }
    var consumed = false
    var error: NSError?
    converter.convert(to: out, error: &error) { _, status in
      if consumed {
        status.pointee = .noDataNow
        return nil
      }
      consumed = true
      status.pointee = .haveData
      return buffer
    }
    if error == nil && out.frameLength > 0 { input.yield(AnalyzerInput(buffer: out)) }
  }
  do {
    try await analyzer.start(inputSequence: stream)
  } catch {
    fail("failed", "speech recognition could not start: \(error.localizedDescription)")
  }
  while !(await MainActor.run { clock.over }) {
    try? await Task.sleep(nanoseconds: 100_000_000)
  }
  engine.stop()
  engine.inputNode.removeTap(onBus: 0)
  input.finish()
  try? await analyzer.finalizeAndFinishThroughEndOfInput()
  emit(await collected.value)
}

// ---- older macOS: SFSpeechRecognizer (needs Dictation on)
func listenWithRecognizer() -> Never {
  let auth = DispatchSemaphore(value: 0)
  var status = SFSpeechRecognizer.authorizationStatus()
  if status == .notDetermined {
    SFSpeechRecognizer.requestAuthorization { s in
      status = s
      auth.signal()
    }
    auth.wait()
  }
  guard status == .authorized else { fail("not-authorized", "speech recognition is not allowed for SessionDeck Voice") }
  guard let recognizer = SFSpeechRecognizer(locale: Locale.current) ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US")),
    recognizer.isAvailable
  else { fail("no-recognizer", "no speech recognizer is available for \(Locale.current.identifier)") }

  var best = ""
  let clock = SilenceClock()
  var finished = false
  func finish() {
    if finished { return }
    finished = true
    emit(best)
  }
  let request: SFSpeechRecognitionRequest
  var engine: AVAudioEngine?
  if let wavPath {
    request = SFSpeechURLRecognitionRequest(url: URL(fileURLWithPath: wavPath))
  } else {
    let live = SFSpeechAudioBufferRecognitionRequest()
    engine = startMicrophone { live.append($0) }
    request = live
  }
  request.shouldReportPartialResults = true
  if recognizer.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }
  _ = recognizer.recognitionTask(with: request) { result, error in
    DispatchQueue.main.async {
      if let result {
        let text = result.bestTranscription.formattedString
        if text != best {
          best = text
          clock.heard()
        }
        if result.isFinal { finish() }
      }
      if let error {
        debug("\(error)")
        let ns = error as NSError
        // kLSRErrorDomain 201: "Siri and Dictation are disabled".
        if ns.domain == "kLSRErrorDomain" && ns.code == 201 {
          fail("dictation-off", "turn on Dictation in System Settings > Keyboard > Dictation")
        }
        // "No speech detected" ends a task without a result: that is "nothing understood", not a failure.
        finish()
      }
    }
  }
  if let engine {
    Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { _ in
      if clock.over {
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        (request as? SFSpeechAudioBufferRecognitionRequest)?.endAudio()
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { finish() }
      }
    }
  } else {
    Timer.scheduledTimer(withTimeInterval: maxSeconds + 5, repeats: false) { _ in finish() }
  }
  RunLoop.main.run()
  exit(0)
}

if #available(macOS 26, *), ProcessInfo.processInfo.environment["SD_LISTEN_LEGACY"] == nil {
  Task { await listenWithAnalyzer() }
  dispatchMain()
} else {
  listenWithRecognizer()
}
