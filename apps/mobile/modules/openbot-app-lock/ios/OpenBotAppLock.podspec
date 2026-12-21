Pod::Spec.new do |s|
  s.name           = 'OpenBotAppLock'
  s.version        = '1.0.0'
  s.summary        = 'Native app lock, biometrics, PBKDF2 PIN derivation, and privacy curtain for OpenBot'
  s.description    = 'Monitors background time, authenticates with Face ID/Touch ID/passcode, and derives PIN hashes natively.'
  s.license        = 'MIT'
  s.author         = 'T3 Tools'
  s.homepage       = 'https://t3tools.com'
  s.platforms      = { :ios => '18.0' }
  s.swift_version  = '5.9'
  s.source         = { :path => '.' }
  s.static_framework = true
  s.frameworks     = 'LocalAuthentication'

  s.dependency 'ExpoModulesCore'

  s.source_files = "**/*.swift"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
