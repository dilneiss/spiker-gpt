# SpikerGPT para Android

Cliente para enviar mensagens ao SpikerGPT do PC pela rede privada Tailscale. Ative o acesso remoto no desktop, gere o QR de pareamento e toque em **Ler QR code** no Android. Consulte o [guia de configuração](../docs/setup.md#acesso-remoto-pelo-android).

## Compilar no Windows

Use PowerShell 7, JDK, Android SDK Platform 36 e Android Build Tools 36. O script espera um keystore com alias `spikergpt-mobile` e a senha na variável `SPIKERGPT_ANDROID_SIGNING_PASSWORD`. Mantenha o mesmo keystore para assinar atualizações.

O leitor usa [ZXing Core 3.5.4](https://github.com/zxing/zxing/releases/tag/zxing-3.5.4), com download e checksum verificado durante o build.

```powershell
.\android\build.ps1 -AndroidJar 'C:\Android\Sdk\platforms\android-36\android.jar' -BuildTools 'C:\Android\Sdk\build-tools\36.0.0' -SigningStore 'C:\assinatura\spikergpt.p12' -Output '.\SpikerGPT-Android.apk'
```
