package com.spikergpt.mobile;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.ImageFormat;
import android.hardware.Camera;
import android.os.Bundle;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.widget.LinearLayout;
import android.widget.TextView;

import com.google.zxing.BinaryBitmap;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.ReaderException;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;

import java.io.IOException;
import java.util.List;

@SuppressWarnings("deprecation")
public final class PairingScanner extends Activity implements SurfaceHolder.Callback, Camera.PreviewCallback {
    private final QRCodeReader reader = new QRCodeReader();
    private Camera camera;
    private TextView tip;
    private long lastFrame;
    private boolean hasSurface;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.BLACK);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            root.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets;
        });
        tip = new TextView(this);
        tip.setText("Aponte a câmera para o QR do SpikerGPT no PC.");
        tip.setTextColor(Color.WHITE);
        tip.setPadding(20, 20, 20, 20);
        root.addView(tip);
        SurfaceView surface = new SurfaceView(this);
        surface.getHolder().addCallback(this);
        root.addView(surface, new LinearLayout.LayoutParams(-1, 0, 1));
        surfaceView = surface;
        setContentView(root);
    }

    private SurfaceView surfaceView;

    @Override protected void onResume() {
        super.onResume();
        if (hasSurface) start(surfaceView.getHolder());
    }

    @Override protected void onPause() {
        release();
        super.onPause();
    }

    @Override public void surfaceCreated(SurfaceHolder holder) {
        hasSurface = true;
        start(holder);
    }

    @Override public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) { }

    @Override public void surfaceDestroyed(SurfaceHolder holder) {
        hasSurface = false;
        release();
    }

    private void start(SurfaceHolder holder) {
        if (camera != null) return;
        int cameraId = -1;
        Camera.CameraInfo info = new Camera.CameraInfo();
        for (int index = 0; index < Camera.getNumberOfCameras(); index++) {
            Camera.getCameraInfo(index, info);
            if (info.facing == Camera.CameraInfo.CAMERA_FACING_BACK) {
                cameraId = index;
                break;
            }
        }
        if (cameraId < 0) {
            tip.setText("Câmera traseira indisponível. Volte para usar a conexão manual.");
            return;
        }
        try {
            camera = Camera.open(cameraId);
            Camera.Parameters parameters = camera.getParameters();
            parameters.setPreviewFormat(ImageFormat.NV21);
            Camera.Size size = parameters.getPreviewSize();
            for (Camera.Size candidate : parameters.getSupportedPreviewSizes()) {
                if (Math.abs(candidate.width * candidate.height - 921600) <
                    Math.abs(size.width * size.height - 921600)) size = candidate;
            }
            parameters.setPreviewSize(size.width, size.height);
            List<String> focus = parameters.getSupportedFocusModes();
            if (focus.contains(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE)) {
                parameters.setFocusMode(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE);
            }
            camera.setParameters(parameters);
            int rotation = getWindowManager().getDefaultDisplay().getRotation();
            int degrees = rotation == Surface.ROTATION_90 ? 90 : rotation == Surface.ROTATION_180 ? 180 :
                rotation == Surface.ROTATION_270 ? 270 : 0;
            camera.setDisplayOrientation((info.orientation - degrees + 360) % 360);
            camera.setPreviewDisplay(holder);
            camera.setPreviewCallback(this);
            camera.startPreview();
        } catch (IOException | RuntimeException ignored) {
            release();
            tip.setText("Não foi possível abrir a câmera. Volte para usar a conexão manual.");
        }
    }

    @Override public void onPreviewFrame(byte[] frame, Camera source) {
        long now = android.os.SystemClock.elapsedRealtime();
        if (now - lastFrame < 220 || camera != source || frame == null) return;
        lastFrame = now;
        Camera.Size size = source.getParameters().getPreviewSize();
        try {
            PlanarYUVLuminanceSource pixels = new PlanarYUVLuminanceSource(frame, size.width, size.height,
                0, 0, size.width, size.height, false);
            String text = reader.decode(new BinaryBitmap(new HybridBinarizer(pixels))).getText();
            if (text.length() <= 1024 && text.startsWith("{\"spikergpt\":1,")) {
                release();
                setResult(RESULT_OK, new Intent().putExtra("pairing", text));
                finish();
            } else {
                tip.setText("Use o QR de conexão mostrado no SpikerGPT do PC.");
            }
        } catch (ReaderException ignored) {
            // Keep scanning while the code is out of view or out of focus.
        } finally {
            reader.reset();
        }
    }

    private void release() {
        if (camera == null) return;
        Camera active = camera;
        camera = null;
        active.setPreviewCallback(null);
        active.stopPreview();
        active.release();
    }
}
