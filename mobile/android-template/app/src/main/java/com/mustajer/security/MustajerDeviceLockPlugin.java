package com.mustajer.security;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.concurrent.Executor;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(name = "MustajerDeviceLock")
public class MustajerDeviceLockPlugin extends Plugin {
    private static final String STORE_ALIAS = "mustajer_lock_storage_v1";
    private static final String BIO_ALIAS = "mustajer_biometric_unlock_v1";
    private static final String PREFS = "mustajer_device_lock";
    private static final String PIN_CIPHER = "pin_cipher";
    private static final String PIN_IV = "pin_iv";
    private static final String BIO_CIPHER = "bio_cipher";
    private static final String BIO_IV = "bio_iv";
    private static final String CHALLENGE = "mustajer-device-lock-biometric-v1";

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private SecretKey getOrCreateStoreKey() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore"); ks.load(null);
        if (ks.containsAlias(STORE_ALIAS)) return (SecretKey) ks.getKey(STORE_ALIAS, null);
        KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        gen.init(new KeyGenParameterSpec.Builder(STORE_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true).build());
        return gen.generateKey();
    }

    private SecretKey createOrGetBioKey() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore"); ks.load(null);
        if (ks.containsAlias(BIO_ALIAS)) return (SecretKey) ks.getKey(BIO_ALIAS, null);
        KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        KeyGenParameterSpec.Builder spec = new KeyGenParameterSpec.Builder(BIO_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true).setUserAuthenticationRequired(true);
        if (Build.VERSION.SDK_INT >= 30) spec.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG);
        else spec.setUserAuthenticationValidityDurationSeconds(-1);
        if (Build.VERSION.SDK_INT >= 24) spec.setInvalidatedByBiometricEnrollment(true);
        gen.init(spec.build()); return gen.generateKey();
    }

    @PluginMethod public void storePinHash(PluginCall call) {
        String value = call.getString("value");
        if (value == null || value.length() < 32) { call.reject("بيانات القفل غير صالحة."); return; }
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding"); cipher.init(Cipher.ENCRYPT_MODE, getOrCreateStoreKey());
            byte[] encrypted = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            prefs().edit().putString(PIN_CIPHER, android.util.Base64.encodeToString(encrypted, android.util.Base64.NO_WRAP))
                .putString(PIN_IV, android.util.Base64.encodeToString(cipher.getIV(), android.util.Base64.NO_WRAP)).apply();
            call.resolve(new JSObject().put("saved", true));
        } catch (Exception e) { call.reject("تعذر حفظ القفل في Android Keystore.", "ERR_KEYSTORE", e); }
    }

    @PluginMethod public void loadPinHash(PluginCall call) {
        try {
            String encrypted = prefs().getString(PIN_CIPHER, null), iv = prefs().getString(PIN_IV, null);
            if (encrypted == null || iv == null) { call.resolve(new JSObject().put("value", "")); return; }
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateStoreKey(), new GCMParameterSpec(128, android.util.Base64.decode(iv, android.util.Base64.NO_WRAP)));
            String value = new String(cipher.doFinal(android.util.Base64.decode(encrypted, android.util.Base64.NO_WRAP)), StandardCharsets.UTF_8);
            call.resolve(new JSObject().put("value", value));
        } catch (Exception e) { call.reject("تعذر قراءة القفل الآمن. أعد ضبط القفل من وسيلة الاستعادة.", "ERR_KEYSTORE", e); }
    }

    @PluginMethod public void clearPinHash(PluginCall call) {
        prefs().edit().remove(PIN_CIPHER).remove(PIN_IV).remove(BIO_CIPHER).remove(BIO_IV).apply();
        call.resolve(new JSObject().put("cleared", true));
    }

    @PluginMethod public void lockoutStatus(PluginCall call) {
        long until = prefs().getLong("lockout_until", 0L);
        call.resolve(new JSObject().put("lockedUntil", until).put("remainingMs", Math.max(0L, until - System.currentTimeMillis())));
    }

    @PluginMethod public void recordFailedAttempt(PluginCall call) {
        int failures = prefs().getInt("failed_attempts", 0) + 1;
        long delay = failures < 5 ? 0L : Math.min(300000L, 30000L * (1L << Math.min(3, failures - 5)));
        long until = delay > 0 ? System.currentTimeMillis() + delay : 0L;
        prefs().edit().putInt("failed_attempts", failures).putLong("lockout_until", until).apply();
        call.resolve(new JSObject().put("failures", failures).put("lockedUntil", until).put("remainingMs", delay));
    }

    @PluginMethod public void resetFailedAttempts(PluginCall call) {
        prefs().edit().remove("failed_attempts").remove("lockout_until").apply();
        call.resolve(new JSObject().put("reset", true));
    }

    @PluginMethod public void biometricAvailable(PluginCall call) {
        int result = BiometricManager.from(getContext()).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG);
        call.resolve(new JSObject().put("available", result == BiometricManager.BIOMETRIC_SUCCESS).put("code", result));
    }

    @PluginMethod public void biometricConfigured(PluginCall call) {
        boolean configured = prefs().contains(BIO_CIPHER) && prefs().contains(BIO_IV);
        call.resolve(new JSObject().put("configured", configured));
    }

    @PluginMethod public void enableBiometric(PluginCall call) { runBiometric(call, true); }
    @PluginMethod public void authenticateBiometric(PluginCall call) { runBiometric(call, false); }

    private void runBiometric(PluginCall call, boolean enroll) {
        int availability = BiometricManager.from(getContext()).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG);
        if (availability != BiometricManager.BIOMETRIC_SUCCESS) { call.reject("البصمة القوية غير متاحة أو غير مسجلة على هذا الجهاز. استخدم الرقم أو النمط."); return; }
        try {
            SecretKey key = createOrGetBioKey();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            if (enroll) cipher.init(Cipher.ENCRYPT_MODE, key);
            else {
                String encoded = prefs().getString(BIO_CIPHER, null), encodedIv = prefs().getString(BIO_IV, null);
                if (encoded == null || encodedIv == null) { call.reject("لم يتم إعداد البصمة لهذا الجهاز."); return; }
                cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, android.util.Base64.decode(encodedIv, android.util.Base64.NO_WRAP)));
            }
            FragmentActivity activity = (FragmentActivity) getActivity();
            Executor executor = ContextCompat.getMainExecutor(activity);
            BiometricPrompt prompt = new BiometricPrompt(activity, executor, new BiometricPrompt.AuthenticationCallback() {
                @Override public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                    try {
                        Cipher authenticated = result.getCryptoObject().getCipher();
                        if (enroll) {
                            byte[] encrypted = authenticated.doFinal(CHALLENGE.getBytes(StandardCharsets.UTF_8));
                            prefs().edit().putString(BIO_CIPHER, android.util.Base64.encodeToString(encrypted, android.util.Base64.NO_WRAP))
                                .putString(BIO_IV, android.util.Base64.encodeToString(authenticated.getIV(), android.util.Base64.NO_WRAP)).apply();
                        } else {
                            String actual = new String(authenticated.doFinal(android.util.Base64.decode(prefs().getString(BIO_CIPHER, ""), android.util.Base64.NO_WRAP)), StandardCharsets.UTF_8);
                            if (!CHALLENGE.equals(actual)) { call.reject("فشل التحقق البيومتري."); return; }
                        }
                        call.resolve(new JSObject().put("authenticated", true));
                    } catch (Exception e) { call.reject("تعذر إكمال التحقق بالبصمة. استخدم الرقم أو النمط.", "ERR_BIOMETRIC", e); }
                }
                @Override public void onAuthenticationError(int errorCode, @NonNull CharSequence errString) { call.reject("تعذر التحقق بالبصمة: " + errString); }
                @Override public void onAuthenticationFailed() { /* BiometricPrompt remains available for another attempt. */ }
            });
            BiometricPrompt.PromptInfo info = new BiometricPrompt.PromptInfo.Builder()
                .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                .setTitle(enroll ? "تفعيل بصمة مُستأجر" : "فتح مُستأجر بالبصمة")
                .setSubtitle("يمكنك استخدام الرقم السري أو النمط إذا تعذرت البصمة")
                .setNegativeButtonText("استخدام الرقم أو النمط").build();
            prompt.authenticate(info, new BiometricPrompt.CryptoObject(cipher));
        } catch (Exception e) { call.reject("تعذر تشغيل بصمة Android. استخدم الرقم أو النمط.", "ERR_BIOMETRIC", e); }
    }
}
