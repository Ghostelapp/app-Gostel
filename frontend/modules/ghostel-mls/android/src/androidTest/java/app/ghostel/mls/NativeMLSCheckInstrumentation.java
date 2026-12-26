package app.ghostel.mls;

import android.app.Activity;
import android.app.Instrumentation;
import android.app.KeyguardManager;
import android.os.Bundle;
import android.os.PowerManager;
import android.util.AtomicFile;
import android.util.Base64;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.UUID;

/** Offline JNI verification in a separate test APK, never a production account.
 * Persisted keys belong ONLY to synthetic test identities in this test APK's
 * private directory. This is not a replacement or test of the app's secure vault.
 */
public class NativeMLSCheckInstrumentation extends Instrumentation {
    private String phase = "startup";

    @Override public void onCreate(Bundle arguments) { super.onCreate(arguments); start(); }

    private static void require(boolean condition) {
        if (!condition) throw new AssertionError("Native MLS functional check failed");
    }

    private static class Party {
        final JSONObject device;
        final String master;
        String state;
        JSONObject identity;

        Party(String name, JSONObject stored) throws Exception {
            if (stored != null) {
                device = stored.getJSONObject("device"); master = stored.getString("master");
                state = stored.getString("state"); identity = stored.getJSONObject("identity");
            } else {
                device = new JSONObject().put("user_id", name).put("device_id", "synthetic-phone");
                byte[] key = new byte[32]; new SecureRandom().nextBytes(key);
                master = Base64.encodeToString(key, Base64.NO_WRAP);
                java.util.Arrays.fill(key, (byte) 0);
            }
        }

        Object command(JSONObject command) throws Exception {
            String request = new JSONObject().put("device", device).put("master", master)
                .put("state", state == null ? JSONObject.NULL : state).put("command", command).toString();
            JSONObject reply = new JSONObject(NativeMls.INSTANCE.invoke(request));
            require(!reply.has("error") && reply.has("state") && reply.has("output"));
            state = reply.getString("state");
            return reply.get("output");
        }

        JSONObject saved() throws Exception {
            return new JSONObject().put("device", device).put("master", master)
                .put("state", state).put("identity", identity);
        }
    }

    private static JSONObject op(String name) throws Exception { return new JSONObject().put("op", name); }

    @Override public void onStart() {
        Bundle result = new Bundle();
        try {
            KeyguardManager keyguard = (KeyguardManager) getContext().getSystemService(android.content.Context.KEYGUARD_SERVICE);
            PowerManager power = (PowerManager) getContext().getSystemService(android.content.Context.POWER_SERVICE);
            result.putBoolean("deviceLockedAtStart", keyguard.isDeviceLocked());
            result.putBoolean("interactiveAtStart", power.isInteractive());
            require(NativeMls.INSTANCE.version() == 1);
            AtomicFile store = new AtomicFile(new File(getContext().getFilesDir(), "synthetic-mls-check.json"));
            JSONObject previous = store.getBaseFile().exists()
                ? new JSONObject(new String(store.readFully(), StandardCharsets.UTF_8)) : new JSONObject();
            Party alice = new Party("android-check-alice", previous.optJSONObject("alice"));
            Party bob = new Party("android-check-bob", previous.optJSONObject("bob"));
            phase = "persisted identity";
            for (Party party : new Party[]{alice, bob}) {
                JSONObject identity = (JSONObject) party.command(op("identity"));
                if (party.identity != null) {
                    require(identity.getJSONArray("signature_key").toString().equals(party.identity.getJSONArray("signature_key").toString()));
                    JSONObject device = identity.getJSONObject("device");
                    require(device.getString("user_id").equals(party.device.getString("user_id")));
                    require(device.getString("device_id").equals(party.device.getString("device_id")));
                }
                party.identity = identity;
            }
            phase = "group";
            alice.command(op("verify").put("peer", bob.identity));
            bob.command(op("verify").put("peer", alice.identity));
            Object keyPackage = bob.command(op("key_package"));
            String conversation = "jni-check-" + UUID.randomUUID();
            JSONArray roster = new JSONArray().put(alice.device).put(bob.device);
            alice.command(op("create").put("conversation", conversation));
            JSONObject added = (JSONObject) alice.command(op("add").put("conversation", conversation)
                .put("packages", new JSONArray().put(keyPackage)).put("roster", roster));
            alice.command(op("accept").put("conversation", conversation).put("roster", roster));
            bob.command(op("join").put("conversation", conversation).put("welcome", added.get("welcome")).put("roster", roster));
            StringBuilder text = new StringBuilder();
            for (int i = 0; i < 1000; i++) text.append("Synthetic native MLS exchange zażółć 👻 日本語 ");
            String body = text.toString();
            phase = "Unicode exchange";
            for (Party[] direction : new Party[][]{{alice, bob}, {bob, alice}}) {
                Object message = direction[0].command(op("encrypt").put("conversation", conversation).put("body", body).put("roster", roster));
                JSONObject received = (JSONObject) direction[1].command(op("receive").put("conversation", conversation).put("message", message).put("roster", roster));
                require(body.equals(received.getString("body")));
            }
            int runs = previous.optInt("runs", 0) + 1;
            JSONObject saved = new JSONObject().put("alice", alice.saved()).put("bob", bob.saved()).put("runs", runs);
            phase = "test persistence";
            FileOutputStream output = store.startWrite();
            try { output.write(saved.toString().getBytes(StandardCharsets.UTF_8)); store.finishWrite(output); }
            catch (Exception error) { store.failWrite(output); throw error; }
            result.putString("status", "PASS"); result.putString("engine", "native-jni");
            result.putInt("persistedRuns", runs); result.putInt("bytes", body.getBytes(StandardCharsets.UTF_8).length);
            result.putInt("pid", android.os.Process.myPid());
            result.putBoolean("deviceLockedAtEnd", keyguard.isDeviceLocked());
            finish(Activity.RESULT_OK, result);
        } catch (Throwable error) {
            result.putString("status", "FAIL"); result.putString("phase", phase);
            result.putString("error", error.getClass().getSimpleName());
            finish(Activity.RESULT_CANCELED, result);
        }
    }
}
