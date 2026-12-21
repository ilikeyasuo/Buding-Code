Pod::Spec.new do |s|
  s.name           = 'OpenBotHealth'
  s.version        = '1.0.0'
  s.summary        = 'Apple Health access for OpenBot'
  s.description    = 'Reads Apple Health data and saves entries in it when the person allows an agent request.'
  s.license        = 'MIT'
  s.author         = 'T3 Tools'
  s.homepage       = 'https://t3tools.com'
  s.platforms      = { :ios => '18.0' }
  s.swift_version  = '5.9'
  s.source         = { :path => '.' }
  s.static_framework = true
  s.frameworks     = 'HealthKit'

  s.dependency 'ExpoModulesCore'

  s.source_files = "**/*.swift"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
