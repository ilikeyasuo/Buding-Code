Pod::Spec.new do |s|
  s.name           = 'OpenBotRemoteViewerProxy'
  s.version        = '1.0.0'
  s.summary        = 'Loopback HTTP and WebSocket server for the OpenBot remote desktop viewer'
  s.description    = 'Listens on 127.0.0.1 and bridges HTTP requests and WebSocket frames to JavaScript.'
  s.license        = 'MIT'
  s.author         = 'T3 Tools'
  s.homepage       = 'https://t3tools.com'
  s.platforms      = { :ios => '18.0' }
  s.swift_version  = '5.9'
  s.source         = { :path => '.' }
  s.static_framework = true
  s.frameworks     = 'Network', 'CryptoKit'

  s.dependency 'ExpoModulesCore'

  s.source_files = "**/*.swift"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
