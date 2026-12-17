import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import {
  PhoneOff,
  Mic,
  MicOff,
  ShieldCheck,
  Volume2,
  VolumeX,
} from 'lucide-react-native';
import Avatar from '../../src/Avatar';
import { useAuth } from '../../src/auth';
import { theme } from '../../src/theme';
import { useCallEngineContext } from '../../src/CallEngineProvider';

export default function CallScreen() {
  const { loading, user } = useAuth();
  const params = useLocalSearchParams<{id: string; role?: string; caller_id?: string; conversation_id?: string}>();
  const { session, start } = useCallEngineContext();
  const router = useRouter();
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    if (!loading && user?.id && typeof params.id === 'string') {
      setUnavailable(!start({ id: params.id, role: params.role, caller_id: params.caller_id, conversation_id: params.conversation_id }));
    }
  }, [loading, user?.id, params.id, params.role, params.caller_id, params.conversation_id, start]);
  if (!loading && (!user?.id || (unavailable && session?.id !== params.id))) {
    return <SafeAreaView style={styles.safe}>
      <View style={styles.content}>
        <Text style={styles.statusText}>Call unavailable or another call is active.</Text>
        <TouchableOpacity style={styles.ctrlBtn} onPress={() => router.replace('/(tabs)/calls')}>
          <PhoneOff color={theme.colors.textPrimary} size={24} />
        </TouchableOpacity>
      </View>
    </SafeAreaView>;
  }
  if (loading || !session || session.id !== params.id) {
    return <SafeAreaView style={styles.safe}><ActivityIndicator /></SafeAreaView>;
  }
  return <CallView session={session} />;
}

function CallView({session}: {session: NonNullable<ReturnType<typeof useCallEngineContext>['session']>}) {
  const { t } = useTranslation();
  const { isCaller, callerName, status, muted, speakerOn, elapsedSec, errMsg, debugLine, toggleMute, toggleSpeaker, handleEndPress } = session;
  const fmtElapsed = () => `${Math.floor(elapsedSec / 60)}:${(elapsedSec % 60).toString().padStart(2, '0')}`;
  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------
  const statusLine = (() => {
    if (errMsg && (status === 'failed' || status === 'ended')) return errMsg;
    switch (status) {
      case 'init':
        return 'Preparing…';
      case 'ringing':
        return isCaller ? 'Calling…' : 'Incoming call…';
      case 'connecting':
        return 'Connecting…';
      case 'connected':
        return fmtElapsed();
      case 'failed':
        return errMsg || 'Connection failed';
      case 'ended':
        return 'Call ended';
      default:
        return elapsedSec > 0 ? fmtElapsed() : '';
    }
  })();

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <View style={styles.bg} />
      <View style={styles.content}>
        <View style={styles.statusRow}>
          <ShieldCheck color={theme.colors.primary} size={14} strokeWidth={2.5} />
          <Text style={styles.encryptedText}>{t('calls.encrypted_call')}</Text>
        </View>

        <Avatar name={callerName} size={140} color={theme.colors.primary} />
        <Text style={styles.name}>{callerName}</Text>
        <Text style={styles.statusText}>{statusLine}</Text>

        {errMsg && status !== 'ended' && status !== 'failed' && (
          <Text style={styles.warnText}>{errMsg}</Text>
        )}
        {debugLine ? <Text style={styles.debugText}>{debugLine}</Text> : null}
      </View>

      <View style={styles.controls}>
        <TouchableOpacity
          testID="speaker-button"
          onPress={toggleSpeaker}
          style={[
            styles.ctrlBtn,
            speakerOn && { backgroundColor: theme.colors.primaryDark },
          ]}
          disabled={status !== 'connected'}
        >
          {speakerOn ? (
            <Volume2 color={theme.colors.primary} size={22} strokeWidth={2} />
          ) : (
            <VolumeX color={theme.colors.textPrimary} size={22} strokeWidth={2} />
          )}
        </TouchableOpacity>

        <TouchableOpacity
          testID="end-call-button"
          onPress={handleEndPress}
          style={[styles.ctrlBtn, styles.endBtn]}
        >
          <PhoneOff color="#fff" size={26} strokeWidth={2.4} />
        </TouchableOpacity>

        <TouchableOpacity
          testID="mute-button"
          onPress={toggleMute}
          style={[
            styles.ctrlBtn,
            muted && { backgroundColor: theme.colors.warning },
          ]}
          disabled={status !== 'connected' && status !== 'connecting'}
        >
          {muted ? (
            <MicOff color={theme.colors.background} size={22} strokeWidth={2} />
          ) : (
            <Mic color={theme.colors.textPrimary} size={22} strokeWidth={2} />
          )}
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------
const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: theme.colors.background },
  bg: { ...StyleSheet.absoluteFillObject, backgroundColor: theme.colors.background },
  remoteAudioSink: {
    position: 'absolute',
    width: 1,
    height: 1,
    opacity: 0,
  },
  content: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: theme.colors.surface,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: theme.radius.pill,
    borderWidth: 1,
    borderColor: theme.colors.primaryDark,
    marginBottom: 30,
  },
  encryptedText: {
    color: theme.colors.primary,
    fontSize: 12,
    fontWeight: '600',
  },
  name: {
    color: theme.colors.textPrimary,
    fontSize: 26,
    fontWeight: '700',
    marginTop: 24,
  },
  statusText: {
    color: theme.colors.textSecondary,
    fontSize: 15,
    marginTop: 8,
  },
  warnText: {
    color: theme.colors.warning,
    fontSize: 12,
    marginTop: 12,
    textAlign: 'center',
    lineHeight: 18,
  },
  debugText: {
    color: theme.colors.textMuted,
    fontSize: 11,
    marginTop: 12,
    textAlign: 'center',
    lineHeight: 16,
    maxWidth: 320,
  },
  controls: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'center',
    paddingHorizontal: 40,
    paddingBottom: 36,
    paddingTop: 12,
  },
  ctrlBtn: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: theme.colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  endBtn: {
    backgroundColor: theme.colors.error,
    borderColor: theme.colors.error,
  },
});
