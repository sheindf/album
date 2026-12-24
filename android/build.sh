#!/usr/bin/env bash
# Build APK tanpa Gradle, memakai JDK Android Studio + Android SDK. Jalankan dari Git Bash.
set -euo pipefail
cd "$(dirname "$0")"
JBR="/c/Program Files/Android/Android Studio/jbr/bin"
SDK="$(cygpath -m "${ANDROID_HOME:-$LOCALAPPDATA/Android/Sdk}")"
BT="$SDK/build-tools/36.0.0"
JAR="$SDK/platforms/android-36/android.jar"
rm -rf build && mkdir -p build/classes build/dex
"$BT/aapt2.exe" compile --dir res -o build/res.zip
"$BT/aapt2.exe" link -o build/unsigned.apk -I "$JAR" --manifest AndroidManifest.xml build/res.zip
"$JBR/javac.exe" -encoding utf-8 --release 11 -classpath "$JAR" -d build/classes src/id/anwar/albumkeluarga/*.java
"$JBR/java.exe" -cp "$BT/lib/d8.jar" com.android.tools.r8.D8 --release --min-api 29 --lib "$JAR" --output build/dex $(find build/classes -name '*.class')
"$JBR/jar.exe" uf build/unsigned.apk -C build/dex classes.dex
"$BT/zipalign.exe" -f -p 4 build/unsigned.apk build/aligned.apk
# Kunci tanda tangan: dibuat sekali, simpan baik-baik (dibutuhkan untuk update aplikasi)
if [ ! -f signing/release.jks ]; then
  mkdir -p signing
  head -c 24 /dev/urandom | base64 | tr -d '/+=\n' > signing/password.txt
  "$JBR/keytool.exe" -genkeypair -keystore signing/release.jks -alias album -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass "$(cat signing/password.txt)" -keypass "$(cat signing/password.txt)" -dname "CN=Album Keluarga"
fi
"$JBR/java.exe" -jar "$BT/lib/apksigner.jar" sign --ks signing/release.jks --ks-key-alias album \
  --ks-pass file:signing/password.txt --out build/AlbumKeluarga.apk build/aligned.apk
"$JBR/java.exe" -jar "$BT/lib/apksigner.jar" verify build/AlbumKeluarga.apk
echo "OK: android/build/AlbumKeluarga.apk"
