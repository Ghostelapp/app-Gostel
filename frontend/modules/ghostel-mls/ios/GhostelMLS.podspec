Pod::Spec.new do |s|
  unless File.file?(File.join(__dir__, 'GhostelMLSNative.xcframework', 'Info.plist'))
    raise 'Missing native MLS library. From the repository root run: node scripts/build-native-mls.cjs ios'
  end
  s.name           = 'GhostelMLS'
  s.version        = '0.1.0'
  s.summary        = 'Ghostel native Rust/OpenMLS adapter'
  s.description    = 'Calls the existing MLS JSON boundary without a WebView.'
  s.homepage       = 'https://github.com/Ghostelapp/app-Gostel'
  s.license        = { :type => 'Proprietary' }
  s.author         = 'Ghostel'
  s.source         = { :git => 'https://github.com/Ghostelapp/app-Gostel.git' }
  s.platform       = :ios, '15.1'
  s.swift_version  = '5.9'
  s.source_files   = '*.swift'
  s.vendored_frameworks = 'GhostelMLSNative.xcframework'
  s.static_framework = true
  s.libraries = 'c++', 'iconv'
  s.dependency 'ExpoModulesCore'
end
