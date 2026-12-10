package com.spikergpt.mobile;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.os.Bundle;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.text.InputType;
import android.util.Base64;
import android.view.View;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.HttpsURLConnection;

public final class MainActivity extends Activity {
    private static final int SURFACE = Color.rgb(20, 18, 28);
    private static final int INK = Color.rgb(245, 242, 251);
    private static final int MUTED = Color.rgb(196, 187, 211);
    private static final int ACCENT = Color.rgb(202, 176, 255);
    private static final String KEY_ALIAS = "spikergpt-mobile-v1";
    private static final int MAX_INPUT = 56000;
    private static final int SCAN_QR = 23;
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final List<JSONObject> history = new ArrayList<>();
    private LinearLayout setup;
    private EditText address;
    private EditText key;
    private EditText prompt;
    private TextView status;
    private Button send;
    private ScrollView scroll;
    private LinearLayout messages;
    private SharedPreferences preferences;
    private URI endpoint;
    private String token;
    private boolean busy;

    @Override public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        preferences = getSharedPreferences("connection", MODE_PRIVATE);
        LinearLayout root = column();
        root.setBackgroundColor(SURFACE);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            int ime = android.os.Build.VERSION.SDK_INT >= 30 ? insets.getInsets(WindowInsets.Type.ime()).bottom : 0;
            root.setPadding(dp(16) + insets.getSystemWindowInsetLeft(), dp(10) + insets.getSystemWindowInsetTop(),
                dp(16) + insets.getSystemWindowInsetRight(), dp(10) + Math.max(ime, insets.getSystemWindowInsetBottom()));
            return insets;
        });
        setContentView(root);

        LinearLayout header = new LinearLayout(this);
        TextView title = text("SpikerGPT", 24, INK);
        title.setTypeface(null, Typeface.BOLD);
        header.addView(title, new LinearLayout.LayoutParams(0, -2, 1));
        Button connection = button("Conexão", () -> {
            if (!busy) setup.setVisibility(setup.getVisibility() == View.VISIBLE ? View.GONE : View.VISIBLE);
        });
        header.addView(connection);
        root.addView(header);

        setup = column();
        TextView help = text("Use o endereço HTTPS do Tailscale Serve e a chave móvel exibida no SpikerGPT do PC.", 14, MUTED);
        setup.addView(help);
        setup.addView(button("Ler QR code", this::scanQr));
        address = edit("https://seu-pc.sua-rede.ts.net:8443", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setSingleLine(true);
        setup.addView(address);
        key = edit("Chave móvel", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        key.setSingleLine(true);
        setup.addView(key);
        setup.addView(button("Verificar e salvar", this::connect));
        setup.addView(button("Esquecer conexão", this::forget));
        root.addView(setup);
        status = text("", 14, MUTED);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        root.addView(status);

        scroll = new ScrollView(this);
        scroll.setFillViewport(false);
        messages = column();
        scroll.addView(messages);
        root.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));

        prompt = edit("Escreva uma mensagem", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        prompt.setMinLines(2);
        prompt.setMaxLines(5);
        root.addView(prompt);
        LinearLayout actions = new LinearLayout(this);
        actions.addView(button("Novo chat", this::reset), new LinearLayout.LayoutParams(0, -2, 1));
        send = button("Enviar", this::submit);
        actions.addView(send, new LinearLayout.LayoutParams(0, -2, 1));
        root.addView(actions);

        restore();
    }

    private void restore() {
        String savedAddress = preferences.getString("address", "");
        address.setText(savedAddress);
        try {
            String saved = preferences.getString("encrypted", "");
            if (!saved.isEmpty()) {
                String restoredToken = decrypt(saved);
                endpoint = parseAddress(savedAddress);
                token = restoredToken;
                setup.setVisibility(View.GONE);
                status.setText("Conexão salva. Envie uma mensagem para testar o PC.");
            }
        } catch (Exception error) {
            forget();
        }
        if (token == null) status.setText("Configure a conexão com o PC.");
        setBusy(false);
    }

    private void connect() {
        if (busy) return;
        try {
            URI candidate = parseAddress(address.getText().toString());
            String suppliedKey = key.getText().toString().trim();
            if (!suppliedKey.matches("[A-Za-z0-9_-]{43}")) throw new IOException("Cole a chave móvel do SpikerGPT.");
            connect(candidate, suppliedKey, false);
        } catch (Exception error) {
            status.setText(error.getMessage());
        }
    }

    private void scanQr() {
        if (busy) return;
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{ Manifest.permission.CAMERA }, SCAN_QR);
        } else {
            startActivityForResult(new Intent(this, PairingScanner.class), SCAN_QR);
        }
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] grants) {
        super.onRequestPermissionsResult(request, permissions, grants);
        if (request != SCAN_QR) return;
        if (grants.length > 0 && grants[0] == PackageManager.PERMISSION_GRANTED) scanQr();
        else status.setText("Permita o acesso à câmera para ler o QR ou use a conexão manual.");
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent result) {
        super.onActivityResult(requestCode, resultCode, result);
        if (requestCode != SCAN_QR || resultCode != RESULT_OK || result == null || busy) return;
        try {
            String scanned = result.getStringExtra("pairing");
            if (scanned == null || scanned.length() > 1024) throw new IOException();
            JSONObject pairing = new JSONObject(scanned);
            String code = pairing.getString("code");
            if (pairing.getInt("spikergpt") != 1 || !code.matches("[A-Za-z0-9_-]{32}")) throw new IOException();
            URI candidate = parseAddress(pairing.getString("url"));
            connect(candidate, code, true);
        } catch (Exception error) {
            status.setText("QR inválido. Gere outro QR no SpikerGPT do PC.");
        }
    }

    private void connect(URI candidate, String supplied, boolean pairing) {
        setBusy(true);
        status.setText(pairing ? "Pareando com o PC…" : "Verificando conexão com o PC…");
        io.submit(() -> {
            try {
                String accessKey = supplied;
                if (pairing) {
                    accessKey = request(candidate, "/pair", supplied, null).getString("token");
                    if (!accessKey.matches("[A-Za-z0-9_-]{43}")) throw new IOException("O PC não confirmou o pareamento.");
                } else {
                    JSONObject result = request(candidate, "/health", supplied, null);
                    if (!result.optBoolean("ok")) throw new IOException("O PC não respondeu ao teste.");
                    if (!result.optBoolean("actions")) throw new IOException("No PC, ative API de controle local e Permitir ações.");
                }
                String encrypted = encrypt(accessKey);
                String connectedKey = accessKey;
                runOnUiThread(() -> {
                    if (isDestroyed()) return;
                    preferences.edit().putString("address", candidate.toString()).putString("encrypted", encrypted).apply();
                    setBusy(false);
                    if (!candidate.equals(endpoint) || !connectedKey.equals(token)) reset();
                    endpoint = candidate;
                    token = connectedKey;
                    address.setText(candidate.toString());
                    key.setText("");
                    setup.setVisibility(View.GONE);
                    setBusy(false);
                    status.setText("PC conectado.");
                });
            } catch (Exception error) {
                showFailure(error);
            }
        });
    }

    private void submit() {
        if (busy || endpoint == null || token == null) return;
        String text = prompt.getText().toString().trim();
        if (text.isEmpty()) return;
        URI pc = endpoint;
        String secret = token;
        try {
            List<JSONObject> input = new ArrayList<>(history);
            input.add(message("user", text));
            int characters = 0;
            for (JSONObject item : input) characters += item.getString("content").length() + 24;
            if (characters > MAX_INPUT) {
                status.setText("O histórico atingiu o limite. Abra um novo chat ou reduza a mensagem.");
                return;
            }
            JSONObject payload = new JSONObject().put("model", "auto").put("messages", new JSONArray(input));
            setBusy(true);
            status.setText("Aguardando a resposta do PC…");
            io.submit(() -> {
                try {
                    JSONObject answer = request(pc, "/chat", secret, payload);
                    String reply = answer.getJSONArray("choices").getJSONObject(0).getJSONObject("message").getString("content");
                    JSONObject assistant = message("assistant", reply);
                    runOnUiThread(() -> {
                        if (isDestroyed()) return;
                        history.clear();
                        history.addAll(input);
                        history.add(assistant);
                        addMessage("Você", text);
                        addMessage("SpikerGPT", reply);
                        prompt.setText("");
                        setBusy(false);
                        status.setText("PC conectado.");
                    });
                } catch (Exception error) {
                    showFailure(error);
                }
            });
        } catch (Exception error) {
            status.setText("Não foi possível preparar a mensagem.");
        }
    }

    private void showFailure(Exception failure) {
        String message = failure instanceof IOException ? failure.getMessage() : null;
        runOnUiThread(() -> {
            if (isDestroyed()) return;
            setBusy(false);
            status.setText(message == null ? "Falha na comunicação. Confira o SpikerGPT no PC." : message);
        });
    }

    private void reset() {
        if (busy) return;
        history.clear();
        messages.removeAllViews();
        prompt.setText("");
    }

    private void forget() {
        if (busy) return;
        endpoint = null;
        token = null;
        preferences.edit().clear().apply();
        key.setText("");
        reset();
        setBusy(false);
        status.setText("Conexão removida deste aparelho.");
    }

    private void setBusy(boolean active) {
        busy = active;
        send.setEnabled(!active && token != null);
        prompt.setEnabled(!active);
    }

    private static URI parseAddress(String value) throws IOException {
        try {
            URI uri = URI.create(value.trim());
            String host = uri.getHost();
            String path = uri.getRawPath();
            if ("https".equals(uri.getScheme()) && host != null && host.endsWith(".ts.net") &&
                uri.getRawUserInfo() == null && uri.getRawFragment() == null && uri.getRawQuery() == null &&
                (path == null || path.isEmpty() || "/".equals(path))) {
                return new URI("https", null, host, uri.getPort(), null, null, null);
            }
        } catch (Exception ignored) { }
        throw new IOException("Use a URL HTTPS terminada em .ts.net exibida pelo Tailscale Serve.");
    }

    private static JSONObject request(URI pc, String route, String secret, JSONObject payload) throws Exception {
        HttpsURLConnection connection = (HttpsURLConnection) pc.resolve(route).toURL().openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(15000);
        connection.setReadTimeout(320000);
        connection.setRequestProperty("Authorization", "Bearer " + secret);
        connection.setRequestProperty("Accept", "application/json");
        try {
            if ("/pair".equals(route)) connection.setRequestMethod("POST");
            if (payload != null) {
                connection.setRequestMethod("POST");
                connection.setRequestProperty("Content-Type", "application/json");
                connection.setDoOutput(true);
                byte[] bytes = payload.toString().getBytes(StandardCharsets.UTF_8);
                connection.setFixedLengthStreamingMode(bytes.length);
                try (java.io.OutputStream out = connection.getOutputStream()) { out.write(bytes); }
            }
            int code = connection.getResponseCode();
            if (code == 401) throw new IOException("/pair".equals(route) ? "QR expirado ou já usado. Gere outro no PC." :
                "Chave móvel inválida. Gere um novo QR no PC.");
            if (code == 403) throw new IOException("Ações bloqueadas no PC. Confira o acesso remoto e Permitir ações.");
            if (code == 429) throw new IOException("O PC ou o ChatGPT atingiu o limite. Aguarde e confira o chat no PC.");
            if (code == 504) throw new IOException("O PC não confirmou resposta. Confira o chat no PC antes de reenviar.");
            if (code < 200 || code >= 300) throw new IOException("O PC respondeu com HTTP " + code + ". Confira o chat no SpikerGPT.");
            try (InputStream stream = connection.getInputStream();
                 BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
                StringBuilder text = new StringBuilder();
                char[] buffer = new char[4096];
                for (int count; (count = reader.read(buffer)) != -1; ) {
                    if (text.length() + count > 1_000_000) throw new IOException("A resposta excedeu o limite do aplicativo.");
                    text.append(buffer, 0, count);
                }
                return new JSONObject(text.toString());
            }
        } catch (java.net.SocketTimeoutException error) {
            throw new IOException("A conexão expirou. Confira o SpikerGPT no PC antes de reenviar.");
        } finally {
            connection.disconnect();
        }
    }

    private SecretKey localKey() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(KEY_ALIAS)) return (SecretKey) store.getKey(KEY_ALIAS, null);
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }

    private String encrypt(String value) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, localKey());
        return Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + "." +
            Base64.encodeToString(cipher.doFinal(value.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
    }

    private String decrypt(String value) throws Exception {
        String[] parts = value.split("\\.", 2);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, localKey(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
        return new String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8);
    }

    private static JSONObject message(String role, String content) throws Exception {
        return new JSONObject().put("role", role).put("content", content);
    }
    private int dp(int value) { return (int) (getResources().getDisplayMetrics().density * value + .5f); }
    private LinearLayout column() {
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        return layout;
    }
    private TextView text(String content, int size, int color) {
        TextView view = new TextView(this);
        view.setText(content);
        view.setTextColor(color);
        view.setTextSize(size);
        return view;
    }
    private Button button(String label, Runnable task) {
        Button view = new Button(this);
        view.setText(label);
        view.setTextColor(ACCENT);
        view.setAllCaps(false);
        view.setOnClickListener(ignored -> task.run());
        return view;
    }
    private EditText edit(String hint, int type) {
        EditText view = new EditText(this);
        view.setTextColor(INK);
        view.setHintTextColor(MUTED);
        view.setHint(hint);
        view.setTextSize(16);
        view.setInputType(type);
        return view;
    }
    private void addMessage(String author, String content) {
        TextView label = text(author, 14, ACCENT);
        label.setPadding(0, dp(14), 0, dp(3));
        messages.addView(label);
        TextView reply = text(content, 16, INK);
        reply.setTextIsSelectable(true);
        messages.addView(reply);
        scroll.post(() -> scroll.fullScroll(View.FOCUS_DOWN));
    }

    @Override protected void onDestroy() {
        io.shutdownNow();
        super.onDestroy();
    }
}
