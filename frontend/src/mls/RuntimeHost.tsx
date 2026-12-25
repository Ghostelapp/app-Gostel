import { useEffect } from 'react';
import { requireOptionalNativeModule } from 'expo';
import { createNativeTransport, type NativeMLSModule } from './nativeTransport';
import { installMLSTransport } from './runtime';

// Mobile always uses Rust through Swift/Kotlin. Web resolves RuntimeHost.web.tsx.
export default function RuntimeHost() {
  useEffect(() => {
    const native = createNativeTransport(requireOptionalNativeModule<NativeMLSModule>('GhostelMLS'));
    const uninstall = installMLSTransport(native.invoke);
    return () => { uninstall(); native.close(); };
  }, []);
  return null;
}
