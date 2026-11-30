#!/usr/bin/env bash
# Compila el APK de prueba (release, arm64) y lo instala en el teléfono por adb.
# Vigila la temperatura: si la CPU llega a PAUSA_C pausa la compilación y la
# reanuda al bajar a REANUDA_C, para que el portátil no se apague.
#
#   scripts/build-test.sh            compila e instala
#   scripts/build-test.sh --no-install   solo compila
#   npm run apk                      lo mismo que el primero
#
# Ajustes opcionales por variable de entorno:
#   PAUSA_C=95 REANUDA_C=88 CPU=1000% RAM=9G WORKERS=4 scripts/build-test.sh
set -uo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD

PAUSA_C=${PAUSA_C:-95}
REANUDA_C=${REANUDA_C:-88}
CPU=${CPU:-1000%}
RAM=${RAM:-9G}
WORKERS=${WORKERS:-4}
INSTALL=1
[[ "${1:-}" == "--no-install" ]] && INSTALL=0

APK="$ROOT/android/app/build/outputs/apk/release/app-release.apk"
LOG="$ROOT/android/build-test.log"
UNIT="quartz-build-$$"
SDK="${ANDROID_HOME:-$HOME/Android/Sdk}"

# Sensor de temperatura del paquete de la CPU
ZONE=""
for z in /sys/class/thermal/thermal_zone*; do
  [[ "$(cat "$z/type" 2>/dev/null)" == x86_pkg_temp ]] && ZONE="$z/temp"
done
temp() { [[ -n "$ZONE" ]] && echo $(( $(cat "$ZONE") / 1000 )) || echo 0; }

# Avisar si falta el teléfono antes de gastar tiempo compilando
if (( INSTALL )); then
  estado=$(adb get-state 2>/dev/null || true)
  if [[ "$estado" != device ]]; then
    echo "! El teléfono no aparece listo en adb (estado: ${estado:-ninguno})."
    echo "  Conéctalo, desbloquéalo y acepta 'Permitir depuración USB'. Sigo compilando igual."
  fi
fi

echo "› Compilando (CPU $CPU, RAM $RAM, $WORKERS workers). Temperatura inicial: $(temp) °C"
echo "  Registro completo: $LOG"
inicio=$(date +%s)

cd "$ROOT/android"
systemd-run --user --scope --quiet --unit="$UNIT" \
  -p MemoryMax="$RAM" -p MemorySwapMax=0 -p CPUQuota="$CPU" \
  env NODE_OPTIONS=--max-old-space-size=3072 CMAKE_BUILD_PARALLEL_LEVEL="$WORKERS" \
  nice -n 5 ./gradlew :app:assembleRelease --no-daemon --max-workers="$WORKERS" \
  -PreactNativeArchitectures=arm64-v8a \
  "-Dorg.gradle.jvmargs=-Xmx3072m -XX:MaxMetaspaceSize=768m" \
  --console=plain >"$LOG" 2>&1 &
BP=$!

# Si cortas con Ctrl+C, reanuda y detiene la compilación para no dejar procesos congelados
cancelar() {
  echo; echo "› Cancelando…"
  systemctl --user kill -s CONT "$UNIT.scope" 2>/dev/null
  systemctl --user stop "$UNIT.scope" 2>/dev/null
  exit 130
}
trap cancelar INT TERM

pausado=0; pausas=0; maxima=0
while kill -0 "$BP" 2>/dev/null; do
  t=$(temp); (( t > maxima )) && maxima=$t
  if (( !pausado && t >= PAUSA_C )); then
    systemctl --user kill -s STOP "$UNIT.scope" 2>/dev/null; pausado=1; pausas=$((pausas + 1))
  elif (( pausado && t <= REANUDA_C )); then
    systemctl --user kill -s CONT "$UNIT.scope" 2>/dev/null; pausado=0
  fi
  printf '\r  %3ss  %3s °C  %s  pausas: %s   ' "$(( $(date +%s) - inicio ))" "$t" \
    "$( (( pausado )) && echo 'en pausa (enfriando)' || echo 'compilando          ')" "$pausas"
  sleep 1
done
wait "$BP"; codigo=$?
echo
trap - INT TERM

if (( codigo != 0 )); then
  echo "✗ La compilación falló (código $codigo). Últimas líneas:"
  grep -E 'What went wrong|error:|FAILURE' -A4 "$LOG" | tail -25
  exit 1
fi
echo "✓ Compilado en $(( $(date +%s) - inicio )) s · máxima $maxima °C · $pausas pausas"

# Firma: debe ser la llave propia, si no no se instala encima de la app
APKSIGNER="$(ls -d "$SDK"/build-tools/* 2>/dev/null | sort -V | tail -1)/apksigner"
if [[ -x "$APKSIGNER" ]] && "$APKSIGNER" verify --print-certs "$APK" | grep -qi 'CN=Android Debug'; then
  echo "✗ El APK quedó firmado con la llave de prueba: faltan las QUARTZ_RELEASE_* en ~/.gradle/gradle.properties"
  exit 1
fi

if (( !INSTALL )); then
  echo "  APK: $APK"
  exit 0
fi

if [[ "$(adb get-state 2>/dev/null)" != device ]]; then
  echo "! No hay teléfono listo. Cuando lo conectes instala con:"
  echo "  adb install -r $APK"
  exit 1
fi
echo "› Instalando en el teléfono…"
adb install -r "$APK" && echo "✓ Instalado. Abre Quartz en el teléfono."
