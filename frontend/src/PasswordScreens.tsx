import React, { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { ArrowLeft } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { api, formatApiErrorDetail } from './api';
import { useAuth } from './auth';
import { usePinLock } from './pinLock';
import { theme } from './theme';

export function ForgotPasswordScreen() { return <PasswordScreen mode="forgot" />; }
export function ChangePasswordScreen() { return <PasswordScreen mode="change" />; }

function PasswordScreen({ mode }: { mode: 'forgot' | 'change' }) {
  const { t } = useTranslation();
  const router = useRouter();
  const { user, logout } = useAuth();
  const { forceClearForLogout } = usePinLock();
  const [email, setEmail] = useState('');
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [totp, setTotp] = useState('');
  const [needsTotp, setNeedsTotp] = useState(Boolean(user?.two_factor_enabled));
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const forgot = mode === 'forgot';
  const submit = async () => {
    setError('');
    if (!forgot && password !== confirm) { setError(t('passwords.mismatch')); return; }
    const bytes = Array.from(password).reduce((size, char) => {
      const code = char.codePointAt(0)!;
      return size + (code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4);
    }, 0);
    if (!forgot && (Array.from(password).length < 8 || bytes > 72)) {
      setError(t('passwords.length')); return;
    }
    setBusy(true);
    try {
      if (forgot) {
        await api.post('/auth/request-password-reset', { email: email.trim().toLowerCase() });
      } else {
        const { data } = await api.post('/auth/change-password', {
          current_password: current, new_password: password, totp_code: totp || undefined,
        });
        if (data.requires_2fa) { setNeedsTotp(true); return; }
        // Logout removes the token, but keeps this account's private device keys.
        await logout();
        await forceClearForLogout();
      }
      setCurrent(''); setPassword(''); setConfirm(''); setTotp(''); setDone(true);
    } catch (e) { setError(formatApiErrorDetail(e)); }
    finally { setBusy(false); }
  };
  const field = (label: string, value: string, setter: (value: string) => void, secret = true, currentPassword = false) => (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput value={value} onChangeText={setter} secureTextEntry={secret} autoCapitalize="none"
        autoCorrect={false} editable={!busy} accessibilityLabel={label} style={styles.input}
        textContentType={secret ? (currentPassword ? 'password' : 'newPassword') : 'emailAddress'}
        autoComplete={secret ? (currentPassword ? 'current-password' : 'new-password') : 'email'}
        keyboardType={secret ? 'default' : 'email-address'} />
    </View>
  );
  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} accessibilityLabel={t('common.back')} hitSlop={12}>
          <ArrowLeft color={theme.colors.textPrimary} size={24} />
        </TouchableOpacity>
        <Text style={styles.title}>{t(forgot ? 'passwords.recover' : 'passwords.change')}</Text>
      </View>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Text style={styles.help}>{t(done ? (forgot ? 'passwords.sent' : 'passwords.success') : (forgot ? 'passwords.intro' : 'passwords.hint'))}</Text>
          {done ? (
            <TouchableOpacity style={styles.button} onPress={() => router.replace('/(auth)/login')}>
              <Text style={styles.buttonText}>{t('passwords.back')}</Text>
            </TouchableOpacity>
          ) : <>
            {forgot ? field(t('passwords.email'), email, setEmail, false) : <>
              {field(t('passwords.current'), current, setCurrent, true, true)}
              {field(t('passwords.new'), password, setPassword)}
              {field(t('passwords.confirm'), confirm, setConfirm)}
              {needsTotp && <View style={styles.field}>
                <Text style={styles.label}>{t('passwords.totp')}</Text>
                <TextInput accessibilityLabel={t('passwords.totp')} value={totp} onChangeText={v => setTotp(v.replace(/\D/g, ''))}
                  keyboardType="number-pad" maxLength={6} style={styles.input} autoComplete="one-time-code" />
              </View>}
            </>}
            {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
            <TouchableOpacity testID="password-submit" style={styles.button} onPress={submit}
              disabled={busy || (forgot ? !email.trim() : !current || !password || !confirm)}>
              {busy ? <ActivityIndicator color={theme.colors.background} /> : <Text style={styles.buttonText}>{t(forgot ? 'passwords.send' : 'passwords.change')}</Text>}
            </TouchableOpacity>
          </>}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: theme.colors.background },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 18 },
  title: { fontSize: 19, fontWeight: '600', color: theme.colors.textPrimary },
  content: { padding: 24, width: '100%', maxWidth: 480, alignSelf: 'center' },
  help: { color: theme.colors.textSecondary, lineHeight: 21, marginBottom: 24 },
  field: { marginBottom: 18 },
  label: { color: theme.colors.textSecondary, marginBottom: 8 },
  input: { padding: 14, borderRadius: theme.radius.md, borderWidth: 1, borderColor: theme.colors.border, color: theme.colors.textPrimary, backgroundColor: theme.colors.surface },
  button: { marginTop: 16, padding: 16, alignItems: 'center', backgroundColor: theme.colors.primary, borderRadius: theme.radius.md },
  buttonText: { color: theme.colors.background, fontWeight: '700' },
  error: { color: theme.colors.error, marginTop: 8 },
});
