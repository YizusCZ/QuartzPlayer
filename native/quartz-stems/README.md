# quartz-stems: transiciones stem-aware (mezcla inteligente local)

Motor 100 % offline que, a `T − 25 s` del final de la pista A, separa los últimos 15 s de A y los primeros ~19 s de B en 4 stems (`vocals`, `drums`, `bass`, `other`), los alinea rítmicamente y renderiza una transición de 15 s con automatización por stem. El hilo de audio sólo cambia de fuente y copia PCM ya mezclado y limitado a −1 dBTP.

Estado: núcleo DSP, scheduler, worker, lector RT, FFI C/JNI, backend ONNX y decodificador compilan (x86_64 y aarch64-linux-android). Hay 23 pruebas que pasan y un benchmark reproducible. **Falta** probar los backends ONNX contra un modelo exportado real (ver [Validación pendiente](#validación-pendiente)).

```text
cargo test --release                                  # núcleo, sin dependencias externas
cargo test --release --features onnx,decode           # + STFT, ONNX Runtime, Symphonia
cargo run  --release --example bench -- --out t.wav   # benchmark + WAV de escucha
cargo check --target aarch64-linux-android --features onnx
```

---

## 1. Arquitectura de hilos y buffers

```mermaid
flowchart LR
  subgraph UI["Hilo de control (UI / reproductor, tick 100–250 ms)"]
    TICK["TransitionEngine::tick(snapshot, device)"]
    SCHED["Scheduler (máquina de estados pura)"]
    POL["Policy (batería · térmica · RTF)"]
    TICK --> SCHED --> POL
  end

  subgraph W["Worker de inferencia (nice +10 / THREAD_PRIORITY_BACKGROUND)"]
    DEC["Decodificador propio<br/>Symphonia + Rubato<br/>A:[T−15,T]  B:[0,19.2 s]"]
    SEP["Separación ONNX por chunks<br/>overlap-add Hann + residuo→other"]
    AN["Análisis<br/>VAD voces · BPM/fase/downbeat drums<br/>WSOLA de B (1 trayectoria, 4 stems)"]
    MIX["Plan + render por stem<br/>biquads automatizados · limitador TP"]
    DEC --> SEP --> AN --> MIX
  end

  subgraph RT["Hilo de audio (AAudio / AudioTrack / PipeWire / CPAL)"]
    RD["RtReader::begin(a_id) en frame A_len−W<br/>RtReader::read(out) → memcpy"]
    SINK["Sink"]
    RD --> SINK
  end

  TICK -- "mpsc Job {a, b, modo, deadline, cancel}" --> DEC
  MIX -- "Mailbox&lt;Box&lt;TransitionOutcome&gt;&gt; (swap atómico)" --> RD
  RD -- "SPSC de retiro (el RT nunca libera memoria)" --> W
  W -- "mpsc Event {Ready, Failed}" --> TICK
  TICK -. "AtomicBool cancel (seek / cola cambió)" .-> SEP
```

```text
 restante de A:  25 s                    15 s                         0 s
                  │  Submit               │  Arm                       │
 control ─────────●───────────────────────●────────────────────────────●──▶
 worker           ├─decode─┬─separar A─┬─separar B─┬─análisis─┬─render─┤
                  │  ~0,1 s│           │           │  ~0,4 s  │ ~0,25 s│  (presupuesto: 9,5 s)
 audio  ··· A ··· A ··· A ··· A ··· A ·[transición pre-renderizada 15 s]·[B desde b_resume_frame]
                                       ▲ begin() en el frame exacto     ▲ Finished{b_resume_frame}
```

Decisiones:

* **La transición se renderiza entera fuera del hilo de audio.** Como todo es lookahead, no hace falta DSP en el callback. El callback hace un `swap` atómico (`Mailbox`) y un `memcpy`: es wait-free, sin locks ni allocations, y no libera memoria (el `Box` vuelve al worker por una SPSC de retiro).
* **Reconstrucción perfecta.** Tras la separación, el residuo `mezcla − Σstems` se suma a `other`. Con todas las ganancias a 1, la suma de stems es la pista original bit a bit (salvo el redondeo de f32). Los empalmes en `t = 0` (sólo A) y `t = W` (sólo B, tasa 1) son exactos; la prueba `stem_aware_transition_rules` lo verifica.
* **Formas estáticas.** El chunk es fijo (343 980 muestras = 7,8 s, el segmento de entrenamiento de HTDemucs) y lleva 25 % de solape. NNAPI y QNN compilan el grafo una vez; el warm-up se hace al cargar el modelo, nunca a `T − 25 s`.
* **Fecha límite vigilada por chunk.** Tras cada chunk se proyecta el tiempo restante (lineal + 15 %). Si no llega antes de `T − 15 s − 0,5 s`, se aborta y se publica un crossfade de potencia constante.

## 2. Estructura y stack

```text
native/quartz-stems/
├── Cargo.toml                 features: onnx, decode, cuda, tensorrt, openvino, nnapi, qnn
├── src/
│   ├── lib.rs
│   ├── config.rs              W=15 s, trigger=25 s, RTF≤0,25, batería 15 %, ±8 %, −1 dBTP
│   ├── audio.rs               Stereo planar, Stems[4]
│   ├── ring.rs                SPSC lock-free (índices atómicos, cache-padded) + Mailbox
│   ├── scheduler.rs           Idle → Pending → Ready → (Arm | Fallback), cancelación por seek/cola
│   ├── policy.rs              degradación (batería, ahorro, térmica, RTF EWMA con cooldown)
│   ├── engine.rs              worker, run_job, RtReader, PcmSource, MemorySource
│   ├── separation/
│   │   ├── mod.rs             trait Separator, overlap-add Hann, residuo→other
│   │   ├── stft.rs            STFT/iSTFT compatible con torch.stft (rustfft)
│   │   └── onnx.rs            ort 2.0: layouts Waveform / Spectral / HybridDemucs, EPs
│   ├── analysis.rs            VAD + beat grid + decisión de beat-matching + WSOLA de B
│   ├── mix/{plan,render}.rs   curvas por stem, barridos HPF, dip de medios, limitador
│   ├── dsp/
│   │   ├── biquad.rs          RBJ TDF-II + filtro automatizado (coeficientes cada 16 muestras)
│   │   ├── curves.rs          potencia constante, smoothstep, barrido exponencial, follower
│   │   ├── vad.rs             energía 120 Hz–6 kHz, umbral adaptativo, histéresis, hangover
│   │   ├── beat.rs            novedad 2 bandas, autocorrelación + prior, peine periodo×fase
│   │   ├── wsola.rs           WSOLA de tasa variable con correlación normalizada
│   │   └── limiter.rs         true-peak 8× (32 taps/fase), lookahead, sin overshoot
│   ├── decode.rs              Symphonia (seek Accurate) + Rubato FftFixedIn
│   ├── ffi.rs                 C ABI qs_render_transition + JNI StemsNative.render
│   └── synth.rs               pistas sintéticas con stems verdaderos (pruebas/bench)
├── tests/transition.rs        reglas de mezcla, clipping, flujo completo con RtReader
└── examples/bench.rs          latencias p50/p95, RTF, VmHWM, true-peak, WAV
```

| Necesidad | Crate | Motivo |
|---|---|---|
| Inferencia | `ort` 2.0.0-rc.10 (`load-dynamic`) | Usa el `libonnxruntime` de la plataforma (AAR de Android, build con CUDA/TRT/OpenVINO en Linux) sin enlazarlo en compilación |
| FFT | `rustfft` 6 | SIMD (AVX/NEON) en tiempo de ejecución |
| Decodificación | `symphonia` 0.5 | Rust puro, seek preciso, MP3/FLAC/AAC/Vorbis |
| Resampling | `rubato` 0.16 (`FftFixedIn`) | Calidad alta, retardo conocido y compensado |
| Android | `jni` 0.21 | El mismo que `quartz-core` |
| Núcleo DSP | ninguno | Biquads, VAD, beat tracking, WSOLA, limitador y ring buffers propios: auditables y sin dependencias |

## 3. Modelo de separación

| Modelo | SDR medio MUSDB18 (aprox., publicado) | Peso | Encaje en el borde |
|---|---|---|---|
| HTDemucs (4 stems) | ~9,0 dB (ft ~9,2) | ~42 M parámetros | Transformer cruzado y STFT en el grafo: hay que sacar la STFT. INT8 degrada (softmax y LayerNorm), así que mejor FP16. Pesado en CPU móvil. |
| MDX-Net (KUIELab) | ~7,5 dB | una red por stem | U-Net espectral, convoluciones: cuantiza bien |
| Spleeter 4 stems | ~5,9 dB | U-Nets 2D sobre magnitud | Muy rápido, convoluciones puras: ideal INT8/NNAPI |
| Open-Unmix | ~5–6 dB | BiLSTM | Los LSTM cuantizan y delegan mal en NNAPI |

Las cifras de SDR son las de los artículos y repositorios originales y sirven para ordenar los modelos; deben confirmarse con la exportación concreta.

Recomendación, por niveles (`IoLayout` cubre los tres):

1. **Por defecto (Android y Linux sólo CPU): U-Net de máscaras espectrales**, de la clase Spleeter-4stems o un MDX destilado, con cuantización INT8 estática QDQ y calibración con ~200 ventanas reales. `IoLayout::Spectral`; la STFT queda fuera del grafo.
2. **Linux con GPU o NPU potente: HTDemucs FP16** con STFT fuera del grafo (`IoLayout::HybridDemucs`, réplica de `_spec`/`_ispec`).

Por qué basta un SDR de ~6 dB: aquí la separación **no se escucha aislada**. Los stems se vuelven a sumar, con el residuo en `other`, y sólo difieren de la original en las zonas donde las ganancias se reequilibran (por ejemplo, la voz de B silenciada o el bajo cruzado). Ahí los artefactos quedan enmascarados por la otra pista. Además, VAD y beat tracking sólo necesitan stems "suficientemente limpios", y el RTF es lo que decide si la función existe o no en un teléfono de gama media.

Presupuesto: 34,2 s de audio (15 + 19,2) en menos de 0,25 × 34,2 ≈ 8,5 s, de los que ~0,7 s (medidos en escritorio, ×3–4 en móvil) son DSP propio. La red debe separar 34 s en **≤ 5 s en el dispositivo objetivo** (RTF de red ≤ 0,15). Si el benchmark en el teléfono no lo cumple con HTDemucs, el nivel 1 es obligatorio en ese dispositivo. La `Policy` lo aplica sola con el RTF medido.

Delegados (`separation/onnx.rs`), en orden de preferencia. ORT asigna a cada uno los nodos que soporta y el resto cae a CPU:

* Android: `QNN` (HTP, si se pasa `libQnnHtp.so`) → `NNAPI` (fp16) → `XNNPACK` → `CPU`.
* Linux: `TensorRT` (fp16 + caché de engine) → `CUDA` → `OpenVINO` → `XNNPACK` → `CPU` (MLAS con AVX2/AVX-512).

## 4. Pipeline DSP

1. **Lookahead y decodificación** (`decode.rs`). Usa un decodificador independiente del stream activo con seek `Accurate`, y descarta `required_ts − actual_ts` para que el frame 0 sea exactamente `T_end − 15 s`. B se lee con 19,2 s = 15 × 1,08 + 3 s, porque el beat-matching puede consumir hasta +8 % y desplazar un compás. Todo se lleva a 44,1 kHz estéreo con Rubato, compensando el retardo del filtro.
2. **Inferencia por chunks** (`separation/mod.rs`). Relleno de `chunk − hop` en ambos extremos, ventana de Hann sobre cada salida y normalización por la suma de pesos. Los bordes del chunk, donde el modelo ve contexto truncado, pesan casi cero y no hay clics. La prueba `overlap_add_reconstructs_and_is_smooth` usa un separador que cambia de ganancia en cada chunk y comprueba que no haya saltos mayores de 0,003 por muestra.
3. **Alineación rítmica** (`dsp/beat.rs`, `analysis.rs`, `dsp/wsola.rs`):
   * Novedad a 100 fps en dos bandas sobre el stem `drums`; tempo por autocorrelación con armónicos y prior log-gaussiano en 120 BPM; refinado conjunto de periodo y fase por peine (±0,03 BPM y fase exacta en las pruebas); corrección de nivel métrico; downbeat = la fase de compás con más energía de bombo.
   * Se hace beat-matching si `|BPM_A·k / BPM_B − 1| ≤ 8 %` con `k ∈ {1, 2, ½}` (también entre medio y doble tempo) y la confianza de ambos es ≥ 0,25.
   * WSOLA (grano de 23 ms, solape del 50 %, búsqueda de ±5,8 ms con correlación normalizada, que a tasa 1 es exactamente transparente). La **trayectoria se calcula una vez sobre la mezcla de B y se aplica a los 4 stems**: estirar cada stem por separado elegiría desplazamientos distintos y produciría efecto flanger al sumarlos.
   * Tasa `r₀ = BPM_A/BPM_B` hasta 0,72 W y rampa smoothstep a 1 en W. Antes se desplaza B para que su primer downbeat caiga sobre uno de A. `b_resume_frame` = posición de entrada al final + desplazamiento, para que B continúe donde corresponde.
4. **Curvas por stem** (`mix/plan.rs`, `mix/render.rs`):

| Stem | A (saliente) | B (entrante) |
|---|---|---|
| `vocals` | 100 % hasta el fin de la última frase completa (VAD, ≤ W − 1,5 s), luego fade de potencia constante de 0,35 s. Si la última frase invade el final, se corta en el hueco previo o con un fade forzado. | 0 % mientras A canta. Entra 150 ms antes de su siguiente frase (sin cortar palabras) o, si no canta pronto, en cuanto el canal queda libre (fade de 0,6 s). Llega a 1 antes de W. |
| `drums` | HPF barrido de 20 a 400 Hz (el bombo sale) y fade-out en los 2 compases siguientes al swap | HPF barrido de 400 a 20 Hz (el bombo entra), fade-in de 1 compás; al llegar a 20 Hz vuelve a seco en 100 ms |
| `bass` | swap de potencia constante de 30 ms centrado en el downbeat de A más cercano a W/2 | ídem (nunca hay dos líneas de bajo: el solape > −20 dB es ≤ 30 ms, verificado) |
| `other` | potencia constante (−3 dB en el centro) de 0,1 W a 0,9 W | ídem, complementaria |
| dip de medios | campana −3 dB a 1,73 kHz (Q 0,87 ≈ 1–3 kHz) en el `other` de ambas pistas, escalada por la presencia vocal suavizada (50/300 ms) y por `sin(π·p)` del crossfade: vale 0 dB en los empalmes | ídem |

   Sobre el filtro de `drums` de A: la especificación permitía LPF o fade complementario. Se eligió el **barrido HPF complementario**, porque con un LPF el bombo de A seguiría sonando mientras entra el de B: doble bombo y suma de subgraves con el bajo. Con frecuencias de corte espejo (`f_B = 400·(20/400)^p`, `f_A = 20·(400/20)^p`) en cada instante sólo una pista aporta subgraves, y el cambio ocurre en el mismo downbeat que el swap de bajo. Sin beat-matching las baterías **no se solapan**: dos grooves desfasados suenan a *flam*.

5. **Limitador true-peak** (`dsp/limiter.rs`). Detecta con sobremuestreo 8× (sinc-Blackman de 32 taps por fase, más estricto que el 4× de BS.1770). Luego: mínimo simétrico de radio 16, mínimo deslizante hacia delante (lookahead de 1,5 ms), relajación de 80 ms que sólo frena la subida, y media móvil. Cada valor promediado viene de un mínimo que ya contenía la muestra, así que no hay overshoot por construcción. Hace hasta 3 pasadas para los residuos inter-muestra por modulación. Como el render es offline, el lookahead no añade latencia.

## 5. Degradación elegante (`policy.rs`)

| Condición | Resultado |
|---|---|
| Sin modelo cargado | crossfade de potencia constante |
| Batería < 15 % y sin cargar / ahorro de energía | crossfade de potencia constante |
| Térmica ≥ `MODERATE` (Android `THERMAL_STATUS_*`, Linux ≥ 80 °C) | crossfade de potencia constante |
| Térmica `LIGHT` | stems sin WSOLA (lo más prescindible) |
| RTF EWMA > 0,25 | 3 transiciones en crossfade clásico y luego se reintenta (el throttling suele ser transitorio) |
| La proyección por chunk no llega a la fecha límite | se aborta y se publica el crossfade (`Reason::Deadline`) |
| No llegó nada a `T − 15 s` | `Action::Fallback`: el reproductor hace su crossfade |
| Pista < 35 s, o B < 30 s | crossfade (no hay material) |
| Pánico en el pipeline | se captura y se reporta `Failed` → fallback; el worker sigue vivo |

## 6. Integración

**Linux (reproductor nativo):** el reproductor ya decodifica A; con `FileSource` el worker abre su propio decodificador. En el callback de PipeWire o CPAL, cuando la posición de A llega a `A_len − W`, se llama a `rt.begin(a_id)`; mientras `read()` devuelva `Playing` se copia ese PCM; con `Finished{b_resume_frame}` se continúa B desde ese frame. También existe la C ABI `qs_render_transition` para hosts en C/C++.

**Android (Quartz):** expo-audio usa ExoPlayer y Quartz ya inyecta `QuartzFx` en su `DefaultAudioSink` mediante `patches/expo-audio+57.0.5.patch`. El punto de enganche natural es un `StemSpliceProcessor : BaseAudioProcessor` en esa cadena:

1. A `T − 25 s`, un hilo Kotlin en segundo plano decodifica las ventanas (MediaExtractor + MediaCodec, o Symphonia vía JNI) y llama a `StemsNative.render(a, b, sr, modelPath, battery, charging, thermal, meta)`.
2. El processor cuenta los frames de A. En el frame `A_len − W` sustituye la salida por el PCM renderizado (mismo número de frames, así que el reloj de ExoPlayer no se desplaza).
3. Al pasar a B, consume sin emitir los primeros `b_resume_frame` frames (empalme exacto a la muestra) y la UI suma ese desfase a la posición mostrada. La alternativa, `ClippingConfiguration`, sólo tiene precisión de milisegundos (hasta 44 frames de error), lo que obligaría a un microcrossfade.
4. El modelo trabaja a 44,1 kHz. Si la pista es de 48 kHz, la ventana se remuestrea a la entrada y el render a la salida (Rubato, unos 10 ms).

Para compilar `.so` hay que replicar `scripts/build-rust.sh` con `--manifest-path native/quartz-stems/Cargo.toml --features onnx` y añadir `libonnxruntime.so` (AAR `onnxruntime-android`) a `jniLibs`.

## 7. Benchmarking y pruebas

### Métricas

| Métrica | Cómo | Umbral |
|---|---|---|
| Latencia por etapa (decode, separación, análisis, render) | `Report` en cada transición + `examples/bench` (p50/p95 de N corridas) | total p95 < 9,5 s (= 25 − 15 − 0,5) |
| RTF | total / 34,2 s de audio | < 0,25 (Policy lo vigila con EWMA) |
| RAM pico | `VmHWM` de `/proc/self/status` (Linux) · `Debug.getNativeHeapAllocatedSize` + `dumpsys meminfo` (Android) | < 300 MB con modelo |
| Jitter del callback | marca de tiempo en `read()`; contar xruns de PipeWire (`pw-top`) o `AAudioStream_getXRunCount` durante la transición | 0 xruns adicionales |
| True-peak | `true_peak_db` (8×, 64 taps) sobre la salida | ≤ −1,0 dBTP (+0,05 de tolerancia del medidor) |
| Calidad de separación | SDR/SI-SDR por stem en MUSDB18-HQ (test) con `museval`, modelo FP32 contra cuantizado | pérdida por cuantización ≤ 0,5 dB |
| Térmica y batería | 20 transiciones seguidas en el Pixel con `dumpsys batterystats` y `thermalservice` | sin pasar a `MODERATE` |

Medido en este equipo (x86_64, release, separador oráculo, 5 corridas):

```text
separación (OLA, sin red)  p50    89 ms
análisis + WSOLA           p50   361 ms
render + limitador         p50   235 ms
total                      p50   683 ms   p95 767 ms   → RTF 0,022 sin red
RAM pico                   219 MB (incluye las pistas sintéticas completas del bench)
true-peak                  −1,05 dBTP con −4,65 dB de reducción
BPM detectados             124,03 / 128,02 → beat-matching r₀ = 0,9688
```

### Pruebas automatizadas (`cargo test`)

* **Unitarias (19):** respuesta de los biquads frente a la teoría RBJ; potencia constante de las curvas; VAD (frases, fusión de respiraciones, ignora fugas a −50 dB); BPM, fase y downbeat a 98, 124 y 171 BPM; WSOLA transparente a tasa 1 y con el periodo correcto a 0,95; limitador (inter-sample peaks de +3 dB, ráfagas, transparencia bajo el techo); reconstrucción perfecta de STFT; ring buffer con 200 k muestras entre hilos; scheduler (seek atrás, cambio de cola, render tardío); política de degradación.
* **Integración (4):** reglas de mezcla con stems de verdad conocida (voz de B < −60 dB mientras A canta; bajo nunca doble; swap sobre un downbeat; baterías en fase tras WSOLA a < 15 ms; empalmes exactos con A y B); masters calientes (×1,6) bajo el techo; desactivación del beat-matching con 13 % de diferencia; flujo completo scheduler → worker → `Mailbox` → `RtReader` en bloques de 256 frames.

### Pruebas auditivas automatizadas (siguiente paso propuesto)

Un corpus de 50 pares reales, renderizados con `bench --out`, con métricas sin oyente:

* clipping: true-peak ≤ −1 dBTP y 0 muestras con |x| ≥ 1;
* continuidad en los empalmes: energía de la diferencia de primer orden en ±5 ms alrededor de `t=0` y `t=W`, comparada con la del material (detecta clics);
* "doble voz": correlación entre la envolvente de `vocals` de A y la de B tras aplicar ganancias (debe ser ≈ 0);
* sonoridad: LUFS de corto plazo (BS.1770) a lo largo de la transición sin huecos de más de 3 LU (evita el "pozo" del crossfade);
* regresión: hash de los parámetros del plan por par, para detectar cambios no intencionados.

## Integración en Quartz (Android), implementada

| Pieza | Dónde | Qué hace |
|---|---|---|
| Modelo | `src/separation/spleeter.rs` | Spleeter 4stems fp16 (Best-Practice/spleeter-4stems-onnx, ~79 MB), una U-Net por stem, CPU con 4 hilos |
| Empalme | `src/splice.rs` + `QuartzSpliceProcessor` en `patches/expo-audio+57.0.5.patch` | Primer `AudioProcessor` de ExoPlayer. Busca por contenido el inicio de la cola de A (plantilla de 0,5 s, correlación normalizada diezmada ×8 y refinado exacto), sustituye 15 s por el render, emite el resto en el fin de stream de A y retoma B en `b_resume` exacto buscando una plantilla de B |
| Módulo | `modules/quartz-stems` | Decodifica con MediaCodec, llama a Rust, arma el empalme y encola B en ExoPlayer con `ClippingConfiguration` (300 ms antes de `b_resume`) para que el cambio sea gapless |
| JS | `src/audio/stems.ts`, `src/audio/engine.ts` | A 40 s del final prepara, a 17,5 s arma; al pasar a B ajusta índice, metadatos y posición (`stemOffset`) sin recargar |
| Ajustes | Reproductor → «Transiciones inteligentes (beta)» | Interruptor + descarga del modelo + último resultado |

Condiciones: ambas canciones locales, estéreo, misma frecuencia de muestreo, de 45 s o más; fuera de salas, juegos, «repetir una», temporizador al final y bucle A-B. Si algo falla o llega tarde, la canción termina como siempre.

Compilar la biblioteca: `scripts/build-stems.sh` (deja `libquartz_stems.so` en `modules/quartz-stems/android/src/main/jniLibs/arm64-v8a`).

## Validación pendiente

* **Backends ONNX sin probar con modelo real.** `HybridDemucs` replica `_spec`/`_ispec` de demucs 4 (relleno reflejado `hl//2*3`, recorte de 2 frames, bin de Nyquist descartado, complejo como canales), pero el orden y los nombres de entradas y salidas dependen de la exportación. Hay que hacer una prueba de paridad: el mismo chunk por PyTorch y por ORT, con error < 1e-3 por stem. `Spectral` asume máscaras o magnitudes `[1,4,2,F,T]`.
* **Rendimiento en el teléfono:** correr `bench` en el Pixel (`cargo build --target aarch64-linux-android --example bench` y `adb push`) con el modelo INT8 y con FP16.
* **Integración en ExoPlayer** (`StemSpliceProcessor`) sin escribir todavía.
