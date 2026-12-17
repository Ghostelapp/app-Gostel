Pod::Spec.new do |s|
  s.name           = 'GhostelMlsExperimental'
  s.version        = '0.1.0'
  s.summary        = 'Staging-only native Ghostel MLS adapter'
  s.description    = 'Calls the existing Rust MLS JSON boundary.'
  s.homepage       = 'https://github.com/Ghostelapp/app-Gostel'
  s.license        = { :type => 'Proprietary' }
  s.author         = 'Ghostel'
  s.source         = { :git => 'https://github.com/Ghostelapp/app-Gostel.git' }
  s.platform       = :ios, '15.1'
  s.swift_version  = '5.9'
  s.source_files   = '*.swift'
  s.vendored_frameworks = 'GhostelMLSNative.xcframework'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
end
