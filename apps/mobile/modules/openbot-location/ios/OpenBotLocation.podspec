Pod::Spec.new do |s|
  s.name           = 'OpenBotLocation'
  s.version        = '1.0.0'
  s.summary        = 'Native CoreLocation bridge for OpenBot mobile device requests'
  s.description    = 'Requests foreground location permission and captures a single GPS fix when approved by the user.'
  s.license        = 'MIT'
  s.author         = 'T3 Tools'
  s.homepage       = 'https://t3tools.com'
  s.platforms      = { :ios => '18.0' }
  s.swift_version  = '5.9'
  s.source         = { :path => '.' }
  s.static_framework = true
  s.frameworks     = 'CoreLocation'

  s.dependency 'ExpoModulesCore'

  s.source_files = "**/*.swift"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
