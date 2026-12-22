Pod::Spec.new do |s|
  s.name           = 'OpenBotIntents'
  s.version        = '1.0.0'
  s.summary        = 'iOS App Intents and Siri Shortcuts bridge for OpenBot'
  s.description    = 'Exposes OpenBot channel, bot, message, and voice App Intents to Siri and Shortcuts.'
  s.license        = 'MIT'
  s.author         = 'T3 Tools'
  s.homepage       = 'https://t3tools.com'
  s.platforms      = { :ios => '18.0' }
  s.swift_version  = '5.9'
  s.source         = { :path => '.' }
  s.static_framework = true
  s.frameworks     = 'AppIntents'

  s.dependency 'ExpoModulesCore'

  s.source_files = "**/*.swift"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
