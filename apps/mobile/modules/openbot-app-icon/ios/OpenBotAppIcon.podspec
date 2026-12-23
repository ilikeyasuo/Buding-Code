Pod::Spec.new do |s|
  s.name           = 'OpenBotAppIcon'
  s.version        = '1.0.0'
  s.summary        = 'Native alternate app icon bridge for OpenBot mobile'
  s.description    = 'Reads and switches the home screen app icon on iOS via UIApplication alternate icon APIs.'
  s.license        = 'MIT'
  s.author         = 'T3 Tools'
  s.homepage       = 'https://t3tools.com'
  s.platforms      = { :ios => '18.0' }
  s.swift_version  = '5.9'
  s.source         = { :path => '.' }
  s.static_framework = true
  s.frameworks     = 'UIKit'

  s.dependency 'ExpoModulesCore'

  s.source_files = "**/*.swift"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
