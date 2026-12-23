Pod::Spec.new do |s|
  s.name           = 'OpenBotBrowserKeys'
  s.version        = '1.0.0'
  s.summary        = 'Hardware keyboard key capture for OpenBot live browser view'
  s.description    = 'Captures physical keyboard key presses on iOS and forwards them to the live browser stream.'
  s.license        = 'MIT'
  s.author         = 'T3 Tools'
  s.homepage       = 'https://t3tools.com'
  s.platforms      = { :ios => '18.0' }
  s.swift_version  = '5.9'
  s.source         = { :path => '.' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = "**/*.swift"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
